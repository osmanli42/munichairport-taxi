// Cancelled ride → ❌ in the Google Calendar, the way the operator did it by hand:
//   title "Kanalstraße 8, 80538 …"  → "❌ Kanalstraße 8, 80538 …"
//   Ort   "Bus5 Sitzgr."            → "❌ Bus5 Sitzgr. iptal"
// Runs after a cancellation by the customer, a company or the admin (not for rides cancelled *in* the
// calendar). A round trip gets both entries. Setting the booking active again takes our ❌ back out.
//
// A wrong ❌ means nobody picks the customer up, so writing is stricter than for "KK ödendi":
//   - only entries that carry this booking's number (or were imported from it) — never by name, because
//     customers who cancel often book again at once and the entry by that name is then the NEW ride
//   - second check: the entry must also sit at the ride's time (± 3 h) and name the same customer. A
//     copied entry that still carries the old number fails here → nothing is written, the admin is told
//     (Dec 2026: of 920 entries with a number all name the customer, 912 are within 3 h)
//   - a round trip whose outbound ride is already done: only the return entry
//   - if the same customer has another active ride that day without an entry of its own, the drivers may
//     be using this entry for it → nothing is written, the admin is told
// Never throws: the booking is already cancelled at this point.

import cron from 'node-cron';
import type { calendar_v3 } from 'googleapis';
import { query, run } from '../db';
import { berlinNowSql } from '../utils/berlinTime';
import { calendarApi, calendarWriteEnabled, fetchEventsRange, CalendarPermissionError, CalEvent } from './calendarInvoice';
import { calendarId, clearCalendarWindowCache, RE_CAL_CANCELLED } from './calendarRides';

export const CANCEL_MARK_SETTING = 'calendar_cancel_mark_enabled';

const DAYS_AROUND = 3; // entries get moved by a day now and then — found, but then only reported
const MAX_OFF_MIN = 180;
const TIMEOUT_MS = 12_000;

export type CancelMarkStatus =
  | 'marked' // ❌ written, none missing
  | 'already' // was marked by hand
  | 'partial' // round trip, only one of the two entries found
  | 'not_found' // no entry with this booking number
  | 'mismatch' // number fits, time or customer does not → left alone
  | 'rebooked' // entry may belong to the customer's new booking → left alone
  | 'restored' // booking active again, ❌ removed
  | 'restore_failed'
  | 'off' // switched off in the admin
  | 'disabled' // no write-back outside production
  | 'no_permission'
  | 'error'; // tried again by the job
export interface CancelMarkResult { status: CancelMarkStatus; changed: number; found: number; expected: number; name?: string; other?: string }

interface CancelBooking {
  id: number; booking_number: string; status: string; name: string; email: string | null; phone: string | null;
  trip_type: string | null; pickup_datetime: string; return_datetime: string | null;
  calendar_event_uid: string | null; calendar_return_uid: string | null;
}

const RE_X = /^\s*❌\uFE0F?\s*/u;
const RE_WORD = /ipta+l+|an+ul+iert|storn|cancel|abgesagt/iu;

/** What to write for one entry; null = already looks cancelled. Everything already there stays. */
export function cancelEdit(summary: string, location: string): { summary?: string; location?: string } | null {
  const edit: { summary?: string; location?: string } = {};
  if (!RE_X.test(summary)) edit.summary = `❌ ${summary}`.trim();
  if (!RE_X.test(location)) edit.location = `❌ ${location.trim()}${RE_WORD.test(location) ? '' : ' iptal'}`.replace(/\s{2,}iptal$/, ' iptal');
  return Object.keys(edit).length ? edit : null;
}

/** Takes back what cancelEdit wrote. */
export function restoreEdit(summary: string, location: string): { summary?: string; location?: string } | null {
  const s = summary.replace(RE_X, '');
  const l = location.replace(RE_X, '').replace(/\s*\bipta+l+\s*$/iu, '');
  const edit = { ...(s !== summary && { summary: s }), ...(l !== location && { location: l }) };
  return Object.keys(edit).length ? edit : null;
}

const wall = (s: unknown) => String(s || '').replace(' ', 'T').slice(0, 16);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const legDays = (b: Pick<CancelBooking, 'trip_type' | 'pickup_datetime' | 'return_datetime'>) =>
  [wall(b.pickup_datetime), ...(b.trip_type === 'roundtrip' && b.return_datetime ? [wall(b.return_datetime)] : [])].map((t) => t.slice(0, 10));
const RE_BOOKING_NO = /\b[A-Z]{3}\d{6}-\d{4}\b/g;
const numbersIn = (e: CalEvent): string[] => `${e.summary}\n${e.location}\n${e.description}`.match(RE_BOOKING_NO) || [];
const isMarked = (e: CalEvent) => RE_CAL_CANCELLED.test(`${e.summary}\n${e.location}`);
const belongsTo = (e: CalEvent, b: Pick<CancelBooking, 'booking_number' | 'calendar_event_uid' | 'calendar_return_uid'>) =>
  numbersIn(e).includes(b.booking_number) || (!!e.uid && (e.uid === b.calendar_event_uid || e.uid === b.calendar_return_uid));

const fold = (s: unknown) => String(s || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim();
const phoneTail = (s: unknown) => { const d = String(s || '').replace(/\D/g, ''); return d.length >= 7 ? d.slice(-7) : ''; };
export function sameCustomer(a: Pick<CancelBooking, 'name' | 'email' | 'phone'>, b: Pick<CancelBooking, 'name' | 'email' | 'phone'>): boolean {
  return (!!fold(a.email) && fold(a.email) === fold(b.email))
    || (!!phoneTail(a.phone) && phoneTail(a.phone) === phoneTail(b.phone))
    || (!!fold(a.name) && fold(a.name) === fold(b.name));
}

const minutes = (t: string) => Date.parse(`${t}:00Z`) / 60000;
/** Second check besides the number: right time and right customer. */
export function fitsBooking(e: CalEvent, b: CancelBooking): boolean {
  const legs = [wall(b.pickup_datetime), ...(b.trip_type === 'roundtrip' && b.return_datetime ? [wall(b.return_datetime)] : [])];
  if (!legs.some((t) => Math.abs(minutes(e.start!) - minutes(t)) <= MAX_OFF_MIN)) return false;
  // Imported from this very entry: the event id is proof enough, a name may be missing there
  if (e.uid === b.calendar_event_uid || e.uid === b.calendar_return_uid) return true;
  const raw = `${e.summary}\n${e.location}\n${e.description}`;
  const text = fold(raw);
  return (!!fold(b.email) && text.includes(fold(b.email)))
    || (!!phoneTail(b.phone) && raw.replace(/\D/g, '').includes(phoneTail(b.phone)))
    || fold(b.name).split(/[^\p{L}]+/u).some((n) => n.length >= 3 && new RegExp(`(?<!\\p{L})${n}(?!\\p{L})`, 'u').test(text));
}

/**
 * Which entries of a cancelled booking get the ❌. `active` = the not cancelled bookings on the same days.
 * nowWall = Munich wall time 'YYYY-MM-DDTHH:MM'. blockedBy = the active booking whose ride might be running under this entry.
 */
export function entriesToCancel(events: CalEvent[], booking: CancelBooking, active: CancelBooking[], nowWall: string): { events: CalEvent[]; found: number; expected: number; blockedBy: string | null; mismatch: boolean } {
  const ahead = [wall(booking.pickup_datetime), wall(booking.return_datetime)].filter((t) => t > nowWall).length;
  const onlyReturn = legDays(booking).length === 2 && ahead === 1;
  const own = events.filter((e) => e.start && belongsTo(e, booking) && (!onlyReturn || e.start > nowWall));
  let blockedBy: string | null = null;
  let mismatch = false;
  const free = own.filter((e) => {
    if (!fitsBooking(e, booking)) { mismatch ||= !isMarked(e); return false; }
    if (isMarked(e)) return true;
    const day = e.start!.slice(0, 10);
    const other = active.find((o) => o.id !== booking.id && (
      numbersIn(e).includes(o.booking_number)
      || (sameCustomer(o, booking) && legDays(o).includes(day)
        && !events.some((x) => x.start?.slice(0, 10) === day && belongsTo(x, o) && !belongsTo(x, booking) && !isMarked(x)))
    ));
    if (other) blockedBy ??= other.booking_number;
    return !other;
  });
  const expected = onlyReturn ? 1 : legDays(booking).length;
  return { events: free, found: Math.min(own.length, expected), expected, blockedBy, mismatch };
}

let tableReady: Promise<unknown> | null = null;
const ensureTable = () => (tableReady ??= run(`CREATE TABLE IF NOT EXISTS calendar_cancel_marks (
  booking_id INT PRIMARY KEY, status VARCHAR(20) NOT NULL, uids TEXT, tries INT NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`)
  .catch((e) => { tableReady = null; throw e; }));

const none = (status: CancelMarkStatus): CancelMarkResult => ({ status, changed: 0, found: 0, expected: 0 });

/** The live entry, read right before writing. Repeating entries are left alone: a change would hit every date. */
async function liveEvent(api: calendar_v3.Calendar, id: string, uid: string): Promise<calendar_v3.Schema$Event | null> {
  const { data } = await api.events.list({ calendarId: id, iCalUID: uid, maxResults: 5 });
  const items = (data.items || []).filter((e) => e.status !== 'cancelled');
  return items.length && items[0].id && !items.some((e) => e.recurrence || e.recurringEventId) ? items[0] : null;
}

async function patch(api: calendar_v3.Calendar, id: string, eventId: string, requestBody: calendar_v3.Schema$Event): Promise<void> {
  try {
    await api.events.patch({ calendarId: id, eventId, sendUpdates: 'none', requestBody });
  } catch (e: any) {
    if (e?.code === 403 || e?.response?.status === 403) throw new CalendarPermissionError('Keine Schreibrechte auf den Kalender');
    throw e;
  }
}

async function mark(bookingId: number): Promise<CancelMarkResult | null> {
  const id = await calendarId();
  if (!id) return none('disabled');
  const [booking] = await query<CancelBooking>('SELECT * FROM bookings WHERE id = ?', [bookingId]);
  if (booking?.status !== 'cancelled') return null; // active again in the meantime
  const days = legDays(booking);
  const [active, ...ranges] = await Promise.all([
    query<CancelBooking>(
      `SELECT id, booking_number, status, name, email, phone, trip_type, pickup_datetime, return_datetime, calendar_event_uid, calendar_return_uid
         FROM bookings WHERE status <> 'cancelled' AND id <> ?
          AND (LEFT(pickup_datetime, 10) BETWEEN ? AND ? OR LEFT(return_datetime, 10) BETWEEN ? AND ?)`,
      [bookingId, addDays(days[0], -DAYS_AROUND), addDays(days[days.length - 1], DAYS_AROUND), addDays(days[0], -DAYS_AROUND), addDays(days[days.length - 1], DAYS_AROUND)]),
    ...days.map((d) => fetchEventsRange(id, addDays(d, -DAYS_AROUND), addDays(d, DAYS_AROUND))),
  ]);
  const byUid = new Map<string, CalEvent>();
  for (const r of ranges) for (const e of r.events) byUid.set(`${e.uid}|${e.start}`, e);
  const plan = entriesToCancel([...byUid.values()], booking, active, wall(berlinNowSql()));
  const base = { found: plan.found, expected: plan.expected, name: booking.name };
  if (!plan.found) return { ...base, status: 'not_found', changed: 0 };

  const api = await calendarApi(true);
  const done: string[] = [];
  let changed = 0;
  let untouched = 0;
  for (const uid of new Set(plan.events.map((e) => e.uid))) {
    const ev = await liveEvent(api, id, uid);
    if (!ev) { untouched++; continue; }
    const byHand = RE_CAL_CANCELLED.test(`${ev.summary || ''}\n${ev.location || ''}`);
    const edit = cancelEdit(ev.summary || '', ev.location || '');
    if (!edit) continue;
    await patch(api, id, ev.id!, edit);
    changed++;
    // Remember only entries that were clean before — those may be cleaned again if the ride comes back
    if (!byHand) {
      done.push(uid);
      await run('UPDATE calendar_cancel_marks SET uids = ? WHERE booking_id = ?', [JSON.stringify(done), bookingId]);
    }
  }
  if (changed) clearCalendarWindowCache();
  if (changed) console.log(`[calendarCancel] ${booking.booking_number}: ❌ in ${changed} Termin(en)`);
  if (plan.blockedBy) return { ...base, status: 'rebooked', changed, other: plan.blockedBy };
  if (plan.mismatch) return { ...base, status: 'mismatch', changed };
  return { ...base, changed, status: plan.found < plan.expected || untouched ? 'partial' : changed ? 'marked' : 'already' };
}

async function restore(bookingId: number): Promise<CancelMarkResult | null> {
  await ensureTable();
  const [row] = await query<{ uids: string | null }>('SELECT uids FROM calendar_cancel_marks WHERE booking_id = ?', [bookingId]);
  const [booking] = await query<{ status: string; name: string }>('SELECT status, name FROM bookings WHERE id = ?', [bookingId]);
  if (!row || !booking || booking.status === 'cancelled') return null;
  const uids: string[] = JSON.parse(row.uids || '[]');
  const id = uids.length && calendarWriteEnabled() ? await calendarId() : null;
  let changed = 0;
  if (id) {
    const api = await calendarApi(true);
    for (const uid of uids) {
      const ev = await liveEvent(api, id, uid);
      const edit = ev && restoreEdit(ev.summary || '', ev.location || '');
      if (!edit) continue;
      await patch(api, id, ev.id!, edit);
      changed++;
    }
    if (changed) clearCalendarWindowCache();
  }
  await run('DELETE FROM calendar_cancel_marks WHERE booking_id = ?', [bookingId]);
  return uids.length ? { status: 'restored', changed, found: uids.length, expected: uids.length, name: booking.name } : null;
}

async function withTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS); })]);
  } finally {
    clearTimeout(timer);
  }
}

async function markSafe(bookingId: number): Promise<CancelMarkResult | null> {
  try {
    const [row] = await query<{ setting_value: string }>('SELECT setting_value FROM settings WHERE setting_key = ?', [CANCEL_MARK_SETTING]);
    if ((row?.setting_value ?? '1') !== '1') return none('off');
    if (!calendarWriteEnabled()) return none('disabled');
    await ensureTable();
    // Noted before writing, so a restart or a Google outage in between is caught up by the job
    await run(`INSERT INTO calendar_cancel_marks (booking_id, status) VALUES (?, 'pending') ON DUPLICATE KEY UPDATE status = 'pending', tries = tries + 1`, [bookingId]);
    const r = await withTimeout(mark(bookingId));
    if (r) await run('UPDATE calendar_cancel_marks SET status = ? WHERE booking_id = ?', [r.status, bookingId]);
    else await run('DELETE FROM calendar_cancel_marks WHERE booking_id = ? AND uids IS NULL', [bookingId]);
    return r;
  } catch (e: any) {
    console.error(`[calendarCancel] Buchung ${bookingId}:`, e?.message || e);
    if (!(e instanceof CalendarPermissionError)) return none('error');
    await run(`UPDATE calendar_cancel_marks SET status = 'no_permission' WHERE booking_id = ?`, [bookingId]).catch(() => {});
    return none('no_permission');
  }
}

async function restoreSafe(bookingId: number): Promise<CancelMarkResult | null> {
  try {
    return await withTimeout(restore(bookingId));
  } catch (e: any) {
    console.error(`[calendarCancel] zurücknehmen, Buchung ${bookingId}:`, e?.message || e);
    return none('restore_failed');
  }
}

// One after the other per booking (cancel, then active again right away); the result stays a few
// minutes for the admin page and the notification mail.
const KEEP_MS = 5 * 60_000;
const running = new Map<number, Promise<CancelMarkResult | null>>();
function enqueue(bookingId: number, work: () => Promise<CancelMarkResult | null>): Promise<CancelMarkResult | null> {
  const p = (running.get(bookingId) ?? Promise.resolve(null)).then(work);
  running.set(bookingId, p);
  setTimeout(() => { if (running.get(bookingId) === p) running.delete(bookingId); }, KEEP_MS).unref();
  return p;
}

/** After a booking was cancelled; returns at once. */
export function startCancelMark(bookingId: number): void { void enqueue(bookingId, () => markSafe(bookingId)); }
/** After a cancelled booking was set active again; returns at once. */
export function startCancelRestore(bookingId: number): void { void enqueue(bookingId, () => restoreSafe(bookingId)); }

export async function cancelMarkResult(bookingId: number): Promise<CancelMarkResult | null> {
  return (await running.get(bookingId)) ?? null;
}

/** One line for the cancellation mails; ok=false needs a look. null = nothing to say (switched off). */
export function cancelMarkText(r: CancelMarkResult | null): { ok: boolean; text: string } | null {
  switch (r?.status) {
    case 'marked': return { ok: true, text: r.changed > 1 ? `Kalender: ❌ in ${r.changed} Terminen eingetragen` : 'Kalender: ❌ eingetragen' };
    case 'already': return { ok: true, text: 'Kalender: ❌ stand schon dort' };
    case 'partial': return { ok: false, text: 'Kalender: nur einer der Termine gefunden – bitte den anderen prüfen' };
    case 'not_found': return { ok: false, text: 'Kalender: kein Termin mit dieser Buchungsnummer – falls er eingetragen ist, bitte ❌ von Hand' };
    case 'mismatch': return { ok: false, text: 'Kalender: Termin mit dieser Nummer passt nicht zu Zeit oder Kunde – ❌ nicht gesetzt, bitte prüfen' };
    case 'rebooked': return { ok: false, text: `Kalender: Kunde hat neu gebucht (${r.other}) – ❌ nicht überall gesetzt, bitte Termin prüfen` };
    case 'no_permission': return { ok: false, text: 'Kalender: keine Schreibrechte – bitte ❌ von Hand' };
    case 'restored': return r.changed < r.found
      ? { ok: false, text: 'Kalender: ❌ nicht überall entfernt – bitte Termin prüfen' }
      : { ok: true, text: 'Kalender: ❌ wieder entfernt' };
    case 'restore_failed': return { ok: false, text: 'Kalender nicht erreichbar – bitte ❌ von Hand entfernen' };
    case 'error': return { ok: false, text: 'Kalender gerade nicht erreichbar – ❌ wird automatisch nachgetragen' };
    default: return null;
  }
}

/** Google was unreachable or the server restarted in between: try again for two days. */
export async function retryCancelMarks(): Promise<void> {
  if (!calendarWriteEnabled()) return;
  await ensureTable();
  const rows = await query<{ booking_id: number }>(
    `SELECT booking_id FROM calendar_cancel_marks
      WHERE status = 'pending' AND updated_at < NOW() - INTERVAL 2 MINUTE AND created_at > NOW() - INTERVAL 2 DAY LIMIT 20`);
  for (const r of rows) await enqueue(r.booking_id, () => markSafe(r.booking_id));
}

export function startCalendarCancelJob(): void {
  cron.schedule('*/5 * * * *', () => { retryCancelMarks().catch((e) => console.error('[calendarCancel]', e?.message || e)); });
}
