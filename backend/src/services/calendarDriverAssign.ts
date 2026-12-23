// Fahrer aus dem Dashboard („Leitstand“) in den Google Kalender schreiben: der Name kommt ans Ende des
// „Ort“-Felds, genau so, wie ihn der Disponent von Hand einträgt (utils/calendarDriver.ts).
// Schreibt nur auf ausdrücklichen Klick, nie von selbst; alles andere im Termin bleibt unberührt.
import type { calendar_v3 } from 'googleapis';
import { run } from '../db';
import { berlinNowSql } from '../utils/berlinTime';
import { driverTokens, FREMDTAXI, withDrivers } from '../utils/calendarDriver';
import { calendarApi, calendarWriteEnabled } from './calendarInvoice';
import { calendarId, clearCalendarWindowCache, RE_CAL_CANCELLED } from './calendarRides';
import { nameKey } from './netEarnings';

const TIMEOUT_MS = 12_000;

export type AssignResult = { ok: true; location: string; drivers: string[] } | { ok: false; status: number; error: string };
const fail = (status: number, error: string): AssignResult => ({ ok: false, status, error });

/** Welcher Text käme in „Ort“? Fehlertext, wenn der Termin nicht angefasst werden darf. */
export function planAssign(ev: calendar_v3.Schema$Event | undefined, a: { time: string; drivers: string[]; expect: string[]; choices: string[] }): { location: string } | { error: string } {
  if (!ev?.id) return { error: 'Termin nicht mehr im Kalender – bitte neu laden' };
  if (ev.recurrence || ev.recurringEventId) return { error: 'Serientermin – bitte direkt im Kalender ändern' };
  const start = ev.start?.dateTime ? berlinNowSql(new Date(ev.start.dateTime)).slice(0, 16).replace(' ', 'T') : '';
  if (start !== a.time) return { error: 'Termin wurde inzwischen verschoben – bitte neu laden' };
  if (RE_CAL_CANCELLED.test(`${ev.summary || ''}\n${ev.location || ''}`)) return { error: 'Termin ist im Kalender storniert' };
  const keys = new Set(a.choices.map(nameKey));
  const isDriver = (n: string) => keys.has(nameKey(n));
  const now = driverTokens((ev.location || '').normalize('NFC')).filter((t) => t === FREMDTAXI || isDriver(t));
  const same = (x: string[], y: string[]) => x.map(nameKey).sort().join('|') === y.map(nameKey).sort().join('|');
  // Jemand hat in der Zwischenzeit im Kalender selbst eingeteilt: nicht überschreiben
  if (!same(now, a.expect) && !same(now, a.drivers)) return { error: now.length ? `Im Kalender steht inzwischen ${now.join(' & ')} – bitte neu laden` : 'Fahrer wurde im Kalender entfernt – bitte neu laden' };
  const location = withDrivers(ev.location || '', a.drivers, isDriver);
  return location === null ? { error: 'Fahrer steht im Termin nicht eindeutig am Ende – bitte direkt im Kalender ändern' } : { location };
}

async function assign(a: { uid: string; time: string; drivers: string[]; expect: string[]; choices: string[] }): Promise<AssignResult> {
  const id = await calendarId();
  if (!id) return fail(400, 'Kalender nicht verbunden');
  const api = await calendarApi(true);
  // Direkt vor dem Schreiben lesen, damit eine Änderung von eben nicht überschrieben wird
  const { data } = await api.events.list({ calendarId: id, iCalUID: a.uid, maxResults: 5 });
  const ev = (data.items || []).find((e) => e.status !== 'cancelled');
  const plan = planAssign(ev, a);
  if ('error' in plan) return fail(409, plan.error);
  if (plan.location !== (ev!.location || '')) {
    await api.events.patch({ calendarId: id, eventId: ev!.id!, sendUpdates: 'none', requestBody: { location: plan.location } });
    await run(`UPDATE calendar_rides SET location = ? WHERE uid = ? AND ride_time = ?`, [plan.location.slice(0, 255), a.uid.slice(0, 255), a.time]);
    clearCalendarWindowCache();
  }
  return { ok: true, location: plan.location, drivers: a.drivers };
}

/** Wirft nie. expect = Fahrer, die der Admin gerade vor sich sieht. */
export async function assignCalendarDriver(a: { uid: string; time: string; drivers: string[]; expect: string[]; choices: string[] }): Promise<AssignResult> {
  if (!calendarWriteEnabled()) return fail(409, 'Schreiben in den Kalender ist auf diesem Server aus');
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([assign(a),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS); })]);
  } catch (e: any) {
    console.error('[calendarDriverAssign]', a.uid, a.time, e?.message || e);
    if (e?.code === 403 || e?.response?.status === 403) return fail(403, 'Keine Schreibrechte auf den Kalender');
    return fail(502, e?.message === 'timeout' ? 'Google antwortet nicht – bitte im Kalender prüfen, ob der Fahrer eingetragen ist' : 'Kalender konnte nicht geändert werden');
  } finally {
    clearTimeout(timer);
  }
}
