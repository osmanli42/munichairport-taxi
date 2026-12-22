// "KK bende" → "KK ödendi": after a card was charged with "Abbuchen", the operator used to change
// the note in the calendar entry (Ort field) by hand. Same idea as "Rechnung gön"
// (calendarInvoice.ts → markEventsInvoiced), which writes back after an invoice was created.
//
// "✅ Bus6 KK bende M.ALi" → "✅ Bus6 KK ödendi M.ALi" — only that word changes, the driver at the
// end and everything else stays. A round trip is charged as one amount, so both entries are marked.
//
// Never throws: the money is already taken, a calendar problem must not look like a failed charge.

import { query } from '../db';
import {
  calendarApi, calendarWriteEnabled, fetchEventsRange, CalendarPermissionError, CalEvent,
} from './calendarInvoice';
import {
  calendarId, classifyEvents, clearCalendarWindowCache, loadBookingRefs, BookingRef, ClassifiedEvent, RE_CAL_CANCELLED,
} from './calendarRides';
import { softMatch, MissingBooking } from './calendarMissingAlert';

export const CARD_PAID_SETTING = 'calendar_card_paid_enabled';

// Entries get moved by a day now and then; by booking number they are still found.
const DAYS_AROUND = 3;
// An entry without the booking number must sit this close to the ride AND name the customer.
const SOFT_WINDOW_MIN = 90;
const TIMEOUT_MS = 12_000;

export type CardPaidStatus =
  | 'marked' // at least one entry changed, none missing
  | 'already' // stood there already
  | 'partial' // round trip, only one of the two entries found
  | 'not_found'
  | 'off' // switched off in the admin
  | 'disabled' // no write-back outside production
  | 'no_permission'
  | 'error';
export interface CardPaidResult { status: CardPaidStatus; changed: number; found: number; expected: number; name?: string }

const KK = String.raw`(?<![\p{L}\p{N}])(k\.?\s?k\.?)`;
// "kk bende ödendi" also occurs — the word must not end up there twice.
const RE_KK_OPEN = new RegExp(String.raw`${KK}([\s:–-]*)(?:bende|[çc]ekilemedi)(?:\s+ödendi)?(?![\p{L}])`, 'iu');
const RE_KK_PAID = new RegExp(String.raw`${KK}[\s:–-]*[öo]de(?:n)?di(?![\p{L}])`, 'iu');
const RE_INVOICE = /(?<![\p{L}])rechnung/iu;
const LEADING_SIGNS = /^[^\p{L}\p{N}]*/u;

export type CardPaidEdit = { location: string } | { summary: string } | 'already' | null;

/** What to write for one entry. null = leave it alone (cancelled, or an invoice ride without a KK note). */
export function cardPaidEdit(rawSummary: string, rawLocation: string): CardPaidEdit {
  // Typed on a Mac/iPhone "ö" can arrive as "o" + dots
  const summary = rawSummary.normalize('NFC');
  const location = rawLocation.normalize('NFC');
  if (RE_CAL_CANCELLED.test(`${summary}\n${location}`)) return null;
  const swap = (s: string) => s.replace(RE_KK_OPEN, (_m, kk: string, gap: string) => `${kk}${gap || ' '}ödendi`);
  if (RE_KK_OPEN.test(location)) return { location: swap(location) };
  if (RE_KK_OPEN.test(summary)) return { summary: swap(summary) };
  if (RE_KK_PAID.test(`${summary}\n${location}`)) return 'already';
  // "KK ödendi" on an invoice ride would take it out of the open invoices — leave that to the operator.
  if (RE_INVOICE.test(`${summary}\n${location}`)) return null;
  // No note yet: put it in front, because the driver is read from the end of the field.
  const signs = location.match(LEADING_SIGNS)?.[0] ?? '';
  return { location: `${signs}KK ödendi ${location.slice(signs.length)}`.trim() };
}

const wall = (s: unknown) => String(s || '').replace(' ', 'T').slice(0, 16);
const minutes = (s: string) => Date.parse(`${s}:00Z`) / 60000;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * The calendar entries of one booking. Writing needs more certainty than counting: linked by
 * booking number or event id — or, without either, exactly one entry close to the ride that names
 * the customer (surname, phone or flight). Same time + same street alone is not enough here.
 */
export function entriesOfBooking(events: CalEvent[], bookings: BookingRef[], booking: MissingBooking): { events: CalEvent[]; expected: number; found: number } {
  const classified = classifyEvents(events, bookings);
  const active = (c: ClassifiedEvent) => !RE_CAL_CANCELLED.test(`${c.event.summary}\n${c.event.location}`);
  const linked = classified.filter((c) => (c.kind === 'booking' || c.kind === 'imported') && c.booking?.id === booking.id && active(c)).map((c) => c.event);
  const free = classified.filter((c) => c.kind !== 'booking' && c.kind !== 'imported' && active(c)).map((c) => c.event);

  const legs = [wall(booking.pickup_datetime)];
  if (booking.trip_type === 'roundtrip' && booking.return_datetime) legs.push(wall(booking.return_datetime));

  const out = new Set(linked);
  // Each leg takes one linked entry: its own day first, then one from another day (a moved ride)
  let rest = [...linked];
  let uncovered = legs.filter((t) => {
    const i = rest.findIndex((e) => e.start!.slice(0, 10) === t.slice(0, 10));
    if (i < 0) return true;
    rest.splice(i, 1);
    return false;
  });
  rest = rest.filter((e) => !legs.some((t) => t.slice(0, 10) === e.start!.slice(0, 10)));
  uncovered = uncovered.filter(() => !rest.shift());
  let found = legs.length - uncovered.length;
  for (const t of uncovered) {
    const hits = free.filter((e) => !out.has(e) && Math.abs(minutes(e.start!) - minutes(t)) <= SOFT_WINDOW_MIN
      && softMatch(booking, `${e.summary}\n${e.location}\n${e.description}`));
    if (hits.length === 1) { out.add(hits[0]); found++; }
  }
  return { events: [...out], expected: legs.length, found };
}

async function settingOn(): Promise<boolean> {
  const [row] = await query<{ setting_value: string }>('SELECT setting_value FROM settings WHERE setting_key = ?', [CARD_PAID_SETTING]);
  return (row?.setting_value ?? '1') === '1';
}

async function mark(bookingId: number): Promise<CardPaidResult> {
  const none = (status: CardPaidStatus): CardPaidResult => ({ status, changed: 0, found: 0, expected: 0 });
  if (!(await settingOn())) return none('off');
  if (!calendarWriteEnabled()) return none('disabled');
  const id = await calendarId();
  if (!id) return none('disabled');
  const [booking] = await query<MissingBooking>('SELECT * FROM bookings WHERE id = ?', [bookingId]);
  if (!booking) return none('not_found');

  // One request per leg: the return can be weeks later
  const days = [wall(booking.pickup_datetime).slice(0, 10)];
  if (booking.trip_type === 'roundtrip' && booking.return_datetime) days.push(wall(booking.return_datetime).slice(0, 10));
  const [refs, ...ranges] = await Promise.all([
    loadBookingRefs(),
    ...days.map((d) => fetchEventsRange(id, addDays(d, -DAYS_AROUND), addDays(d, DAYS_AROUND))),
  ]);
  const byUid = new Map<string, CalEvent>();
  for (const r of ranges) for (const e of r.events) byUid.set(`${e.uid}|${e.start}`, e);
  const { events, expected, found } = entriesOfBooking([...byUid.values()], refs, booking);
  if (!events.length) return { status: 'not_found', changed: 0, found: 0, expected, name: booking.name };

  const api = await calendarApi(true);
  let changed = 0;
  let untouched = 0;
  for (const uid of new Set(events.map((e) => e.uid))) {
    // Read again right before writing, so an edit made in the meantime is not overwritten
    const res = await api.events.list({ calendarId: id, iCalUID: uid, maxResults: 5 });
    const ev = (res.data.items || []).find((e) => e.status !== 'cancelled');
    if (!ev?.id) { untouched++; continue; }
    const edit = cardPaidEdit(ev.summary || '', ev.location || '');
    if (edit === 'already') continue;
    if (!edit) { untouched++; continue; }
    try {
      await api.events.patch({ calendarId: id, eventId: ev.id, sendUpdates: 'none', requestBody: edit });
    } catch (e: any) {
      if (e?.code === 403 || e?.response?.status === 403) throw new CalendarPermissionError('Keine Schreibrechte auf den Kalender');
      throw e;
    }
    changed++;
  }
  if (changed) clearCalendarWindowCache();
  const complete = found >= expected && !untouched;
  return { status: complete ? (changed ? 'marked' : 'already') : 'partial', changed, found, expected, name: booking.name };
}

/** Always resolves, never rejects. */
async function markCardPaidInCalendar(bookingId: number): Promise<CardPaidResult> {
  const failed = (status: CardPaidStatus): CardPaidResult => ({ status, changed: 0, found: 0, expected: 0 });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      mark(bookingId),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS); }),
    ]);
  } catch (e: any) {
    console.error(`[calendarCardPaid] Buchung ${bookingId}:`, e?.message || e);
    return failed(e instanceof CalendarPermissionError ? 'no_permission' : 'error');
  } finally {
    clearTimeout(timer);
  }
}

// The admin page asks for the outcome right after the charge; kept a few minutes for that.
const KEEP_MS = 5 * 60_000;
const running = new Map<number, Promise<CardPaidResult>>();

/** After a successful charge; returns at once. */
export function startCardPaidMark(bookingId: number): void {
  const p = markCardPaidInCalendar(bookingId);
  running.set(bookingId, p);
  setTimeout(() => { if (running.get(bookingId) === p) running.delete(bookingId); }, KEEP_MS).unref();
}

export async function cardPaidMarkResult(bookingId: number): Promise<CardPaidResult | null> {
  return (await running.get(bookingId)) ?? null;
}
