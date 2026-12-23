// Neue Abholzeit in den Google Kalender schreiben (Dispo-Tab, „Kabul etti“) — nach ihm fahren die Fahrer. Beginn und Ende
// rücken um dieselben Minuten; im Text wird nur die Uhrzeit beim Datum der Fahrt ersetzt, alles andere bleibt.
// Wirft nie: die Buchung ist da schon geändert, der Admin bekommt den Hinweis, den Kalender von Hand zu ändern.
import type { calendar_v3 } from 'googleapis';
import { query, run } from '../db';
import { berlinNowSql } from '../utils/berlinTime';
import { entriesOfBooking } from './calendarCardPaid';
import { calendarApi, calendarWriteEnabled, fetchEventsRange } from './calendarInvoice';
import { MissingBooking } from './calendarMissingAlert';
import { calendarId, clearCalendarWindowCache, loadBookingRefs } from './calendarRides';

const TIMEOUT_MS = 12_000;
const MONTHS = ['Jan(?:uar|uary)?', 'Feb(?:ruar|ruary)?', 'M(?:är|ar|rz)[a-z]*', 'Apr(?:il)?', 'Ma[iy]', 'Jun[ie]?', 'Jul[iy]?', 'Aug(?:ust)?', 'Sep[a-z]*', 'O[ck]t(?:ober)?', 'Nov(?:ember)?', 'De[zc](?:ember)?'];
export const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const timeRe = (m: number) => `(?<!\\d)0?${Math.floor(m / 60)}[:.]${String(m % 60).padStart(2, '0')}(?!\\d)`;

/** „Abfahrt am: 24.12.2026, 09:30 Uhr“ → „… 09:15 Uhr“; ohne Datum davor bleibt eine Uhrzeit stehen (Flugzeiten, Rückfahrt). */
export function moveText(text: string, date: string, from: number, to: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const month = MONTHS[m - 1];
  const day = `(?:0?${d}\\.\\s?0?${m}\\.\\s?${y}|0?${d}\\.?\\s(?:${month})\\.?,?\\s${y}|(?:${month})\\.?\\s0?${d},?\\s${y})`;
  return [`(?<!\\d)${day}[^\\n\\d]{0,20}`, `(?<!\\d)${day}[^\\n]*\\n\\s*(?:Uhrzeit|Time|Saat)\\s*:?\\s*`]
    .reduce((s, before) => s.replace(new RegExp(`(${before})${timeRe(from)}`, 'gi'), `$1${hhmm(to)}`), text);
}

/** Änderung für einen Eintrag: patch null = steht schon auf der neuen Zeit; stale = im Text steht noch die alte. null = nicht anfassen. */
export function movedEvent(ev: calendar_v3.Schema$Event, date: string, from: number, to: number): { patch: calendar_v3.Schema$Event | null; stale: boolean } | null {
  const start = ev.start?.dateTime, end = ev.end?.dateTime;
  if (!start || !end || ev.recurrence || ev.recurringEventId) return null;
  const wall = berlinNowSql(new Date(start)).slice(0, 16);
  const old = ev.description || '', description = moveText(old, date, from, to);
  const stale = description === old && old.split('\n').some(l => new RegExp(timeRe(from)).test(l) && !/flug|flight|ankunft|arrival|landung|landing/i.test(l));
  if (wall === `${date} ${hhmm(to)}`) return { patch: null, stale };
  if (wall !== `${date} ${hhmm(from)}`) return null;
  const by = (at: string) => new Date(Date.parse(at) + (to - from) * 60_000).toISOString();
  return { stale, patch: {
    start: { dateTime: by(start), timeZone: ev.start!.timeZone || 'Europe/Berlin' }, end: { dateTime: by(end), timeZone: ev.end!.timeZone || 'Europe/Berlin' },
    ...(description === old ? {} : { description }),
  } };
}

/** moved = Kalender stimmt; text = Zeit stimmt, im Text steht noch die alte; failed = von Hand ändern. */
export type CalendarMove = 'moved' | 'text' | 'failed';

async function move(ride: { booking: number } | { uid: string }, date: string, from: number, to: number): Promise<CalendarMove> {
  const id = calendarWriteEnabled() ? await calendarId() : null;
  if (!id) return 'failed';
  let uids: string[] = [];
  if ('uid' in ride) uids = [ride.uid];
  else {
    const [[booking], refs, { events }] = await Promise.all([query<MissingBooking>('SELECT * FROM bookings WHERE id = ?', [ride.booking]), loadBookingRefs(), fetchEventsRange(id, date, date)]);
    const times = [from, to].map(m => `${date}T${hhmm(m)}`);
    if (booking) uids = [...new Set(entriesOfBooking(events, refs, booking).events.filter(e => times.includes(e.start!)).map(e => e.uid))];
  }
  const api = await calendarApi(true);
  let done = 0, stale = false;
  for (const uid of uids) {
    // Direkt vor dem Schreiben noch einmal lesen, damit eine Änderung von eben nicht überschrieben wird
    const { data } = await api.events.list({ calendarId: id, iCalUID: uid, maxResults: 5 });
    const ev = (data.items || []).find(e => e.status !== 'cancelled');
    const change = ev?.id ? movedEvent(ev, date, from, to) : null;
    if (!change) continue;
    if (change.patch) await api.events.patch({ calendarId: id, eventId: ev!.id!, sendUpdates: 'none', requestBody: change.patch });
    await run(`UPDATE IGNORE calendar_rides SET ride_time = ? WHERE uid = ? AND ride_time = ?`, [`${date}T${hhmm(to)}`, uid.slice(0, 255), `${date}T${hhmm(from)}`]);
    done++;
    stale ||= change.stale;
  }
  if (done) clearCalendarWindowCache();
  return !done || done < uids.length ? 'failed' : stale ? 'text' : 'moved';
}

/** Eintrag einer Buchung (alle Kopien an diesem Tag) oder einer reinen Kalenderfahrt auf die neue Abholzeit setzen. */
export async function moveInCalendar(ride: { booking: number } | { uid: string }, date: string, from: number, to: number): Promise<CalendarMove> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([move(ride, date, from, to),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS); })]);
  } catch (e: any) {
    console.error('[calendarMove]', ride, date, e?.message || e);
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}
