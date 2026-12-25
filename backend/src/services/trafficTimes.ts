// Fahrzeiten mit Googles Verkehrsprognose für Tag und Uhrzeit (Dispo-Tab). Jede Strecke wird je Viertelstunde einmal
// gefragt und in traffic_cache gespeichert. Google berechnet diese Abfragen ab der 5.001. im Monat: vorher ist Schluss,
// dann gelten wieder die Zeiten ohne Verkehr plus Zuschlag.
import { query, run } from '../db';
import { berlinEpoch } from '../utils/berlinTime';
import { distanceAddress } from './calendarInvoice';
import { Pair, place } from './driveTimes';
import { pairKey } from './netEarnings';

export const MONTH_LIMIT = 4000;
const SLOT = 15 * 60;
const FRESH_DAYS = 7;
const PAUSE_MS = 10 * 60_000; // nach einem Google-/Netzfehler nicht sofort weiterfragen
const PARALLEL = 10;
let pausedUntil = 0;

export interface Count { known: number; total: number } // Strecken mit Prognose, Strecken insgesamt
export interface Leg { from: string | null; to: string | null; minute: number } // Abfahrt in Minuten ab 00:00 des Fahrttags

/** In diesem Monat gestellte Abfragen. */
export async function asksThisMonth(): Promise<number> {
  const [r] = await query<{ n: string | null }>(`SELECT SUM(asks) n FROM traffic_cache WHERE asked_at >= DATE_FORMAT(NOW(), '%Y-%m-01')`);
  return Number(r?.n) || 0;
}

/** Minuten im Verkehr; null = Google kennt die Strecke nicht, undefined = Abfrage fehlgeschlagen. */
async function ask([from, to]: Pair, departs: number): Promise<number | null | undefined> {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) return undefined;
  try {
    const url = new URL('https://maps.googleapis.com/maps/api/distancematrix/json');
    url.search = new URLSearchParams({
      origins: distanceAddress(from), destinations: distanceAddress(to), mode: 'driving', region: 'de',
      traffic_model: 'best_guess', // „pessimistic“ liegt im Mittel 20 % darüber, im Berufsverkehr bis 56 %; damit galten Anschlüsse als unmöglich, die die Fahrer schaffen
      departure_time: String(Math.max(departs, Math.floor(Date.now() / 1000) + 60)), key,
    }).toString();
    const data = await (await fetch(url, { signal: AbortSignal.timeout(6000) })).json() as { status: string; rows?: { elements: { status: string; duration_in_traffic?: { value: number } }[] }[] };
    if (data.status !== 'OK') return undefined;
    const el = data.rows?.[0]?.elements?.[0];
    return el?.status === 'OK' && el.duration_in_traffic ? Math.round(el.duration_in_traffic.value / 60) : null;
  } catch { return undefined; }
}

/** Fahrzeit je Strecke (gleiche Reihenfolge); null = nicht bekannt. Vergangene Abfahrten und mayAsk = false nur aus dem Speicher. */
export async function trafficMinutes(date: string, legs: Leg[], count: Count, mayAsk = true): Promise<(number | null)[]> {
  const want = new Map<string, { pair: Pair; hash: string; departs: number }>();
  const ids = legs.map(l => {
    const from = place(l.from), to = place(l.to);
    if (!from || !to || from === to) return null;
    const departs = Math.floor(berlinEpoch(date, l.minute) / SLOT) * SLOT;
    const hash = pairKey(from, to), id = `${hash}@${departs}`;
    want.set(id, { pair: [from, to], hash, departs });
    return id;
  });
  if (!want.size) return legs.map(() => null);
  const all = [...want.values()];
  const rows = await query<{ pair_key: string; departs: number; minutes: number | null; fresh: number }>(
    `SELECT pair_key, departs, minutes, asked_at > NOW() - INTERVAL ${FRESH_DAYS} DAY AS fresh FROM traffic_cache
      WHERE usual = 1 AND departs BETWEEN ? AND ? AND pair_key IN (${all.map(() => '?').join(',')})`,
    [Math.min(...all.map(w => w.departs)), Math.max(...all.map(w => w.departs)), ...all.map(w => w.hash)]);
  const known = new Map(rows.map(r => [`${r.pair_key}@${r.departs}`, r]));
  const minutes = new Map([...known].map(([id, r]) => [id, r.minutes]));

  const open = !mayAsk ? [] : [...want].filter(([id, w]) => w.departs + SLOT > Date.now() / 1000 && !known.get(id)?.fresh);
  const allowed = open.length && Date.now() >= pausedUntil ? open.slice(0, Math.max(0, MONTH_LIMIT - await asksThisMonth())) : [];
  for (let i = 0; i < allowed.length && Date.now() >= pausedUntil; i += PARALLEL) {
    await Promise.all(allowed.slice(i, i + PARALLEL).map(async ([id, w]) => {
      const m = await ask(w.pair, w.departs);
      if (m === undefined) { pausedUntil = Date.now() + PAUSE_MS; return; }
      minutes.set(id, m);
      await run(`INSERT INTO traffic_cache (pair_key, departs, minutes, usual) VALUES (?, ?, ?, 1)
        ON DUPLICATE KEY UPDATE minutes = VALUES(minutes), usual = 1, asks = asks + 1, asked_at = NOW()`, [w.hash, w.departs, m]);
    }));
  }
  return ids.map(id => {
    if (!id) return null;
    const m = minutes.get(id) ?? null;
    count.total++;
    if (m !== null) count.known++;
    return m;
  });
}
