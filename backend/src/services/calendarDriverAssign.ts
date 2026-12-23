// Fahrer aus dem Dashboard („Leitstand“) in den Google Kalender schreiben: der Name kommt ans Ende des
// „Ort“-Felds, genau so, wie ihn der Disponent von Hand einträgt (utils/calendarDriver.ts).
// Schreibt nur auf ausdrücklichen Klick, nie von selbst; alles andere im Termin bleibt unberührt.
import type { calendar_v3 } from 'googleapis';
import { query, run } from '../db';
import { berlinDateSql, berlinNowSql } from '../utils/berlinTime';
import { driverTokens, FREMDTAXI, withDrivers } from '../utils/calendarDriver';
import { calendarApi, calendarWriteEnabled } from './calendarInvoice';
import { calendarId, clearCalendarWindowCache, RE_CAL_CANCELLED } from './calendarRides';
import { driverKind, loadCostSettings, nameKey } from './netEarnings';

const TIMEOUT_MS = 12_000;

// Names that stand at the end of „Ort“ at least six times in the last 180 days, in their usual spelling
let driverCache: { at: number; names: Map<string, string> } | null = null;
export async function knownDrivers(): Promise<Map<string, string>> {
  if (driverCache && Date.now() - driverCache.at < 60 * 60_000) return driverCache.names;
  const rows = await query<{ location: string }>(
    `SELECT location FROM calendar_rides WHERE ride_time >= ? AND location IS NOT NULL AND location <> ''`,
    [`${berlinDateSql(-180)}T00:00`]);
  const freq = new Map<string, Map<string, number>>();
  for (const r of rows) {
    for (const t of driverTokens(r.location)) {
      const k = t.toLowerCase();
      const spellings = freq.get(k) || new Map<string, number>();
      spellings.set(t, (spellings.get(t) || 0) + 1);
      freq.set(k, spellings);
    }
  }
  const names = new Map<string, string>();
  for (const [k, spellings] of Array.from(freq.entries())) {
    const total = Array.from(spellings.values()).reduce((a, b) => a + b, 0);
    if (total < 6) continue;
    const display = Array.from(spellings.entries()).sort((a, b) => b[1] - a[1])[0][0];
    names.set(k, display);
  }
  driverCache = { at: Date.now(), names };
  return names;
}

/** Names the admin can pick: everyone who drives regularly plus the drivers from the cost settings. */
export async function driverChoices(): Promise<Array<{ name: string; kind: 'own' | 'partner' | 'fremd' | 'unknown' }>> {
  const [names, costs] = await Promise.all([knownDrivers(), loadCostSettings()]);
  const out = new Map<string, string>();
  for (const n of [...names.values(), ...costs.partners, ...costs.ownDrivers]) {
    // The calendar is read word by word, so a name with a space would not be found again
    if (n !== FREMDTAXI && !/\s/.test(n) && n.length >= 3 && !out.has(nameKey(n))) out.set(nameKey(n), n);
  }
  const rank = { own: 0, partner: 1, unknown: 2, fremd: 3 };
  return [...[...out.values()].map((name) => ({ name, kind: driverKind(name, costs) })), { name: FREMDTAXI, kind: 'fremd' as const }]
    .sort((a, b) => rank[a.kind] - rank[b.kind]);
}

/** Warum nicht geschrieben wurde, für Oberflächen mit eigenem Text (Dispo-Tab) */
export type AssignProblem = 'gone' | 'series' | 'moved' | 'cancelled' | 'changed' | 'unclear' | 'off' | 'rights' | 'timeout' | 'failed';
export type AssignResult = { ok: true; location: string; drivers: string[] } | { ok: false; status: number; error: string; why: AssignProblem };
const fail = (status: number, why: AssignProblem, error: string): AssignResult => ({ ok: false, status, error, why });

/** Welcher Text käme in „Ort“? Fehlertext, wenn der Termin nicht angefasst werden darf. */
export function planAssign(ev: calendar_v3.Schema$Event | undefined, a: { time: string; drivers: string[]; expect: string[]; choices: string[] }): { location: string } | { error: string; why: AssignProblem } {
  if (!ev?.id) return { why: 'gone', error: 'Termin nicht mehr im Kalender – bitte neu laden' };
  if (ev.recurrence || ev.recurringEventId) return { why: 'series', error: 'Serientermin – bitte direkt im Kalender ändern' };
  const start = ev.start?.dateTime ? berlinNowSql(new Date(ev.start.dateTime)).slice(0, 16).replace(' ', 'T') : '';
  if (start !== a.time) return { why: 'moved', error: 'Termin wurde inzwischen verschoben – bitte neu laden' };
  if (RE_CAL_CANCELLED.test(`${ev.summary || ''}\n${ev.location || ''}`)) return { why: 'cancelled', error: 'Termin ist im Kalender storniert' };
  const keys = new Set(a.choices.map(nameKey));
  const isDriver = (n: string) => keys.has(nameKey(n));
  const now = driverTokens((ev.location || '').normalize('NFC')).filter((t) => t === FREMDTAXI || isDriver(t));
  const same = (x: string[], y: string[]) => x.map(nameKey).sort().join('|') === y.map(nameKey).sort().join('|');
  // Jemand hat in der Zwischenzeit im Kalender selbst eingeteilt: nicht überschreiben
  if (!same(now, a.expect) && !same(now, a.drivers)) return { why: 'changed', error: now.length ? `Im Kalender steht inzwischen ${now.join(' & ')} – bitte neu laden` : 'Fahrer wurde im Kalender entfernt – bitte neu laden' };
  const location = withDrivers(ev.location || '', a.drivers, isDriver);
  return location === null ? { why: 'unclear', error: 'Fahrer steht im Termin nicht eindeutig am Ende – bitte direkt im Kalender ändern' } : { location };
}

async function assign(a: { uid: string; time: string; drivers: string[]; expect: string[]; choices: string[] }): Promise<AssignResult> {
  const id = await calendarId();
  if (!id) return fail(400, 'off', 'Kalender nicht verbunden');
  const api = await calendarApi(true);
  // Direkt vor dem Schreiben lesen, damit eine Änderung von eben nicht überschrieben wird
  const { data } = await api.events.list({ calendarId: id, iCalUID: a.uid, maxResults: 5 });
  const ev = (data.items || []).find((e) => e.status !== 'cancelled');
  const plan = planAssign(ev, a);
  if ('error' in plan) return fail(409, plan.why, plan.error);
  if (plan.location !== (ev!.location || '')) {
    await api.events.patch({ calendarId: id, eventId: ev!.id!, sendUpdates: 'none', requestBody: { location: plan.location } });
    await run(`UPDATE calendar_rides SET location = ? WHERE uid = ? AND ride_time = ?`, [plan.location.slice(0, 255), a.uid.slice(0, 255), a.time]);
    clearCalendarWindowCache();
  }
  return { ok: true, location: plan.location, drivers: a.drivers };
}

/** Wirft nie. expect = Fahrer, die der Admin gerade vor sich sieht. */
export async function assignCalendarDriver(a: { uid: string; time: string; drivers: string[]; expect: string[]; choices: string[] }): Promise<AssignResult> {
  if (!calendarWriteEnabled()) return fail(409, 'off', 'Schreiben in den Kalender ist auf diesem Server aus');
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([assign(a),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS); })]);
  } catch (e: any) {
    console.error('[calendarDriverAssign]', a.uid, a.time, e?.message || e);
    if (e?.code === 403 || e?.response?.status === 403) return fail(403, 'rights', 'Keine Schreibrechte auf den Kalender');
    return fail(502, e?.message === 'timeout' ? 'timeout' : 'failed', e?.message === 'timeout' ? 'Google antwortet nicht – bitte im Kalender prüfen, ob der Fahrer eingetragen ist' : 'Kalender konnte nicht geändert werden');
  } finally {
    clearTimeout(timer);
  }
}
