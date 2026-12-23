// Echte Fahrzeiten (Google Distance Matrix, ohne Verkehr) für die Fahrzeugbelegung: Anfahrt München → Abholort,
// Fahrt, Rückweg Ziel → München. Jedes Adresspaar wird einmal gefragt und bleibt dauerhaft in distance_cache.
import { query, run } from '../db';
import { AIRPORT_RE, drivingRoute, Route } from './calendarInvoice';
import { pairKey } from './netEarnings';

export const BASE = 'Marienplatz 1, 80331 München';
const AIRPORT = 'Flughafen München, 85356 München-Flughafen';
const RETRY_UNKNOWN_DAYS = 7;
const PAUSE_MS = 10 * 60_000; // nach einem Google-/Netzfehler nicht sofort weiterfragen
let pausedUntil = 0;

type Trip = { from: string | null; to: string | null; minutes: number | null };
export interface DriveTimes { approach: number; ride: number; back: number; km: number | null }

/** Alle Terminals = ein Ort; bei mehreren Adressen in einem Feld zählt die erste. */
export function place(a: string | null): string | null {
  const s = (a || '').trim();
  if (!s) return null;
  const first = s.match(/^.*?\b\d{5}\b[^,]*/)?.[0] ?? s;
  return AIRPORT_RE.test(first) ? AIRPORT : first;
}

export type Pair = [from: string, to: string];
const legsOf = (t: Trip): { approach: Pair; ride: Pair; back: Pair } | null => {
  const from = place(t.from), to = place(t.to);
  return from && to ? { approach: [BASE, from], ride: [from, to], back: [to, BASE] } : null;
};

/** Strecken aus distance_cache, fehlende (höchstens `maxNew`) von Google; was in der Map fehlt, ist noch nicht bekannt. */
async function routesFor(want: Map<string, Pair>, maxNew: number): Promise<Map<string, Route | null>> {
  const known = new Map<string, Route | null>();
  const keys = [...want.keys()];
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    const rows = await query<{ pair_key: string; km: number | null; minutes: number | null }>(
      `SELECT pair_key, km, minutes FROM distance_cache
        WHERE pair_key IN (${chunk.map(() => '?').join(',')})
          AND (minutes IS NOT NULL OR (km IS NULL AND created_at > NOW() - INTERVAL ${RETRY_UNKNOWN_DAYS} DAY))`, chunk);
    for (const r of rows) known.set(r.pair_key, r.minutes == null ? null : { km: Number(r.km), minutes: Number(r.minutes) });
  }
  const open = keys.filter(k => !known.has(k));
  const ask = Date.now() < pausedUntil ? [] : open.slice(0, maxNew);
  for (let i = 0; i < ask.length && Date.now() >= pausedUntil; i += 6) {
    await Promise.all(ask.slice(i, i + 6).map(async k => {
      const route = await drivingRoute(...want.get(k)!);
      if (route === undefined) { pausedUntil = Date.now() + PAUSE_MS; return; }
      known.set(k, route);
      await run(`INSERT INTO distance_cache (pair_key, km, minutes) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE km = VALUES(km), minutes = VALUES(minutes), created_at = NOW()`,
        [k, route?.km ?? null, route?.minutes ?? null]);
    }));
  }
  return known;
}

/** Fahrzeit in Minuten je Adresspaar (gleiche Reihenfolge); null = nicht bekannt. Höchstens `maxNew` neue Google-Abfragen. */
export async function pairMinutes(pairs: [from: string | null, to: string | null][], maxNew: number): Promise<(number | null)[]> {
  const keyed = pairs.map(([a, b]): Pair | null => { const from = place(a), to = place(b); return from && to ? [from, to] : null; });
  const known = await routesFor(new Map(keyed.flatMap((p): [string, Pair][] => (p ? [[pairKey(...p), p]] : []))), maxNew);
  return keyed.map(p => (p && known.get(pairKey(...p))?.minutes) ?? null);
}

/** Fahrzeiten je Fahrt (gleiche Reihenfolge); null = (noch) nicht bekannt. Höchstens `maxNew` neue Google-Abfragen. */
export async function driveTimes(trips: Trip[], maxNew: number): Promise<{ times: (DriveTimes | null)[]; missing: number }> {
  const want = new Map<string, Pair>();
  for (const t of trips) {
    const l = legsOf(t);
    if (!l) continue;
    for (const p of t.minutes ? [l.approach, l.back] : [l.approach, l.ride, l.back]) want.set(pairKey(...p), p);
  }
  const known = await routesFor(want, maxNew);
  const times = trips.map((t): DriveTimes | null => {
    const l = legsOf(t);
    if (!l) return null;
    const [approach, ride, back] = [l.approach, l.ride, l.back].map(p => known.get(pairKey(...p)) ?? null);
    const minutes = t.minutes ?? ride?.minutes;
    return approach && back && minutes ? { approach: approach.minutes, ride: minutes, back: back.minutes, km: ride?.km ?? null } : null;
  });
  return { times, missing: [...want.keys()].filter(k => !known.has(k)).length };
}
