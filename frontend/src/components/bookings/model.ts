// Buchungen, neue Ansicht: Filter, Arbeitslisten, nächster Schritt je Buchung und Tagesgruppen (ohne Oberfläche).
// Zeiten sind Berliner Wanduhr-Strings ('YYYY-MM-DDTHH:mm'), siehe dashboard/shared.
import type { Booking, CalendarListLeg } from '@/lib/api';
import { returnLeg } from '@/lib/returnLeg';
import { stopLegs } from '@/lib/stopLeg';
import { addDays, dayLabel, hhmm, isAirport, wall, wallMinutes } from '../dashboard/shared';
import { VEHICLE, type Ride, type Tone } from '../dashboard/cockpit/model';

/** Buchung mit den Feldern, die nur die Admin-Liste mitschickt. */
export type Row = Booking & {
  confirmed_email_sent_at?: string | null; mail_attempts?: number | null; mail_customer_sent_at?: string | null; mail_last_error?: string | null;
  mail_opened_at?: string | null; mail_open_client?: string | null; mail_open_count?: number | null; mail_scan_count?: number | null;
  cancel_mail_opened_at?: string | null; cancel_mail_open_client?: string | null; cancel_mail_scan_count?: number | null;
  rechnung_attempts?: number | null; source?: string | null; cancel_reason?: string | null; cancel_note?: string | null; cancelled_at?: string | null;
};
/** Ohne stornierte, mit abgegebenen Fahrten. given = Preis der an Fremdfirmen abgegebenen davon, cancelled = stornierte, die nicht mitzählen. */
export type Sum = { count: number; revenue: number; cancelled?: number; given?: number; given_count?: number };
export type QueueKey = 'charge_failed' | 'mail_failed' | 'invoice' | 'unconfirmed' | 'confirm_mail' | 'charge' | 'transfer' | 'open_status' | 'flight' | 'tax';
export type Overview = {
  today: string; now: string; last_id: number;
  queues: Array<{ key: QueueKey } & Sum>;
  booked: { today: Sum; yesterday_by_now: Sum; yesterday: Sum };
  rides: { today: Sum & { legs: number; left: number; next: string | null }; tomorrow: Sum & { legs: number; next: string | null }; week: Sum };
  strip: Array<{ date: string } & Sum>;
};
export type MonthLeg = { id: number; name: string; status: Booking['status']; vehicle: string; leg: 'hin' | 'rueck'; time: string; from: string; to: string; price: number };
export type Customer = {
  key: number; name: string; phone: string | null; phone_e164: string | null; email: string | null; language: string | null; company: string | null;
  count: number; cancelled: number; revenue: number; first: string; last: string | null; next: string | null; days_since: number | null;
  route: { from: string; to: string; count: number } | null; ids: number[]; lost: boolean;
};
export type CustomerPage = {
  summary: { customers: number; revenue: number; repeat: number; repeat_revenue: number; company: number; upcoming: number; lost: number; lost_revenue: number; lost_after: number };
  total: number; customers: Customer[];
};
export type CustomerOf = { customer: Customer; bookings: Array<Pick<Booking, 'id' | 'booking_number' | 'status' | 'price' | 'pickup_datetime' | 'pickup_address' | 'dropoff_address'>> };

// ---- Filter ---------------------------------------------------------------------------

const KEYS = ['q', 'queue', 'status', 'vehicle_type', 'date_from', 'date_to', 'booked_from', 'booked_to', 'payment', 'customer', 'rechnung', 'paid',
  'source', 'trip', 'repeat', 'same_as', 'same_as_label', 'ids', 'ids_label', 'live', 'sort'] as const;
export type FilterKey = typeof KEYS[number];
export type Filters = Partial<Record<FilterKey, string>>;

/** Leere Werte weglassen, damit sich zwei Filter vergleichen lassen. */
export const tidy = (f: Filters): Filters => Object.fromEntries(KEYS.filter(k => f[k]).map(k => [k, f[k]]));
export const sameFilters = (a: Filters, b: Filters) => KEYS.every(k => (a[k] || '') === (b[k] || ''));
export const apiParams = (f: Filters) => { const { same_as_label: _a, ids_label: _b, ...rest } = tidy(f); return rest; };

export const SELECTS: Array<{ key: FilterKey; label: string; options: Array<[string, string]> }> = [
  { key: 'status', label: 'Status', options: [['new', 'Neu'], ['confirmed', 'Bestätigt'], ['completed', 'Abgeschlossen'], ['cancelled', 'Storniert']] },
  { key: 'vehicle_type', label: 'Fahrzeug', options: [['kombi', 'Kombi'], ['van', 'Van'], ['grossraumtaxi', 'Großraumtaxi']] },
  { key: 'payment', label: 'Zahlungsart', options: [['cash', 'Bar'], ['card', 'Kreditkarte'], ['ueberweisung', 'Überweisung'], ['rechnung', 'Auf Rechnung (B2B)']] },
  { key: 'paid', label: 'Bezahlung', options: [['transfer_open', 'Überweisung offen'], ['transfer_paid', 'Überweisung bezahlt'], ['card_paid', 'Karte belastet'], ['card_failed', 'Karte fehlgeschlagen']] },
  { key: 'rechnung', label: 'Rechnung', options: [['requested', 'Rechnung gewünscht'], ['pending', 'Rechnung ausstehend'], ['sent', 'Rechnung gesendet'], ['failed', 'Rechnung fehlgeschlagen'], ['none', 'Keine Rechnung']] },
  { key: 'customer', label: 'Kunde', options: [['private', 'Privatkunde'], ['company', 'Firmenkunde (B2B)'], ['invoice', 'Rechnungskunde']] },
  { key: 'repeat', label: 'Häufigkeit', options: [['repeat2', 'Stammkunde (2+ Buchungen)'], ['repeat3', 'Vielfahrer (3+ Buchungen)'], ['once', 'Einmalkunde']] },
  { key: 'trip', label: 'Fahrt', options: [['oneway', 'Einfache Fahrt'], ['roundtrip', 'Hin & Rück'], ['flight', 'Mit Flugnummer']] },
  { key: 'source', label: 'Quelle', options: [['web', 'Website'], ['portal', 'Firmenportal'], ['calendar', 'Kalender'], ['admin', 'Admin / manuell']] },
];
export const SORTS: Array<[string, string]> = [['', 'Zuletzt gebucht'], ['pickup_asc', 'Abholzeit, nächste zuerst'], ['pickup_desc', 'Abholzeit, letzte zuerst'], ['price_desc', 'Höchster Preis zuerst']];

/** Schnellauswahl über der Liste */
export type Preset = { key: string; label: string; filters: (today: string) => Filters };
export const PRESETS: Preset[] = [
  { key: 'latest', label: 'Zuletzt gebucht', filters: () => ({}) },
  { key: 'next', label: 'Nächste Fahrten', filters: t => ({ date_from: t, live: '1', sort: 'pickup_asc' }) },
  { key: 'past', label: 'Vergangene', filters: t => ({ date_to: addDays(t, -1), live: '1', sort: 'pickup_desc' }) },
  { key: 'cancelled', label: 'Storniert', filters: () => ({ status: 'cancelled' }) },
];
export const dayFilter = (from: string, to = from): Filters => ({ date_from: from, date_to: to, live: '1', sort: 'pickup_asc' });

const short = (d: string) => dayLabel(d, { day: '2-digit', month: '2-digit' }) + (d.slice(0, 4) === new Date().toISOString().slice(0, 4) ? '' : d.slice(0, 4));
export function relDay(d: string, today: string): string | null {
  return d === today ? 'Heute' : d === addDays(today, 1) ? 'Morgen' : d === addDays(today, -1) ? 'Gestern' : null;
}
function rangeText(from: string | undefined, to: string | undefined, today: string): string {
  if (from && to) return from === to ? relDay(from, today)?.toLowerCase() || short(from) : `${short(from)} bis ${short(to)}`;
  return from ? `ab ${relDay(from, today)?.toLowerCase() || short(from)}` : `bis ${relDay(to!, today)?.toLowerCase() || short(to!)}`;
}

/** Aktive Filter als einzelne, entfernbare Marken */
export function chips(f: Filters, today: string): Array<{ keys: FilterKey[]; label: string }> {
  const out: Array<{ keys: FilterKey[]; label: string }> = [];
  if (f.queue) out.push({ keys: ['queue'], label: `Zu erledigen: ${QUEUE[f.queue as QueueKey]?.label || f.queue}` });
  if (f.booked_from || f.booked_to) out.push({ keys: ['booked_from', 'booked_to'], label: `Gebucht ${rangeText(f.booked_from, f.booked_to, today)}` });
  if (f.date_from || f.date_to) out.push({ keys: ['date_from', 'date_to'], label: `Abholung ${rangeText(f.date_from, f.date_to, today)}` });
  if (f.same_as) out.push({ keys: ['same_as', 'same_as_label'], label: `Kunde: ${f.same_as_label || 'gleicher Kunde'}` });
  if (f.ids) out.push({ keys: ['ids', 'ids_label'], label: f.ids_label || 'Auswahl' });
  for (const s of SELECTS) if (f[s.key]) out.push({ keys: [s.key], label: `${s.label}: ${s.options.find(o => o[0] === f[s.key])?.[1] || f[s.key]}` });
  if (f.live) out.push({ keys: ['live'], label: 'ohne stornierte' });
  return out;
}

/** rel: Tage ab heute, damit „morgen“ auch nächste Woche noch morgen heißt */
export type SavedView = { name: string; filters: Filters; rel?: Partial<Record<FilterKey, number>> };
const DAY_KEYS = ['date_from', 'date_to', 'booked_from', 'booked_to'] as const;
const dayNo = (d: string) => Date.parse(`${d}T12:00:00Z`) / 864e5;
export function toSaved(name: string, f: Filters, today: string): SavedView {
  const rel: SavedView['rel'] = {};
  for (const k of DAY_KEYS) { const n = f[k] ? Math.round(dayNo(f[k]!) - dayNo(today)) : NaN; if (Math.abs(n) <= 31) rel[k] = n; }
  return { name, filters: f, rel };
}
export const fromSaved = (v: SavedView, today: string): SavedView => ({ ...v, filters: { ...v.filters, ...Object.fromEntries(Object.entries(v.rel || {}).map(([k, n]) => [k, addDays(today, n as number)])) } });

// ---- Arbeitslisten und nächster Schritt -------------------------------------------------

export type StepKey = 'charge' | 'mail' | 'invoice' | 'confirm' | 'confirm_mail' | 'transfer' | 'complete' | 'flight' | 'tax';
export const QUEUE: Record<QueueKey, { label: string; hint: string; tone: Tone; step: StepKey }> = {
  charge_failed: { label: 'Abbuchung fehlgeschlagen', hint: 'Die Karte wurde abgelehnt. Erneut versuchen oder den Kunden anrufen.', tone: 'bad', step: 'charge' },
  mail_failed: { label: 'E-Mail nicht angekommen', hint: 'Die Buchungsbestätigung ging mehrmals nicht raus.', tone: 'bad', step: 'mail' },
  invoice: { label: 'Rechnung fehlgeschlagen', hint: 'Die automatische Rechnung konnte nicht gesendet werden.', tone: 'bad', step: 'invoice' },
  unconfirmed: { label: 'Neue bestätigen', hint: 'Buchungen mit dem Status „Neu“.', tone: 'warn', step: 'confirm' },
  confirm_mail: { label: 'Bestätigung senden', hint: 'Kunde hat noch keine endgültige Bestätigung bekommen.', tone: 'warn', step: 'confirm_mail' },
  charge: { label: 'Karte abbuchen', hint: 'Fahrten bis morgen, deren Karte noch nicht belastet ist.', tone: 'warn', step: 'charge' },
  transfer: { label: 'Überweisung offen', hint: 'Geld noch nicht als eingegangen markiert.', tone: 'warn', step: 'transfer' },
  open_status: { label: 'Fahrt abschließen', hint: 'Die Fahrt ist vorbei, die Buchung aber noch offen.', tone: 'info', step: 'complete' },
  flight: { label: 'Flugnummer fehlt', hint: 'Abholung am Terminal in den nächsten 14 Tagen ohne Flugnummer.', tone: 'info', step: 'flight' },
  tax: { label: 'MwSt fehlt', hint: 'Für diese Buchung ist noch kein Steuersatz gewählt.', tone: 'info', step: 'tax' },
};
export const STEP: Record<StepKey, { button: string; title: string }> = {
  charge: { button: 'Abbuchen', title: 'Karte abbuchen' },
  mail: { button: 'E-Mail prüfen', title: 'Buchungs-E-Mail erneut senden' },
  invoice: { button: 'Rechnung prüfen', title: 'Rechnung konnte nicht gesendet werden' },
  confirm: { button: 'Bestätigen', title: 'Buchung bestätigen' },
  confirm_mail: { button: 'Bestätigung', title: 'Endgültige Bestätigung senden' },
  transfer: { button: 'Zahlung prüfen', title: 'Ist die Überweisung eingegangen?' },
  complete: { button: 'Abschließen', title: 'Fahrt abschließen' },
  flight: { button: 'Flug erfragen', title: 'Flugnummer fehlt' },
  tax: { button: 'MwSt wählen', title: 'Steuersatz wählen' },
};

// wie backend utils/recipient.ts: unsere eigene Adresse ist kein Kunde
const OWN_MAIL = /^freisingtaxi@gmail\.com$|@flughafen-muenchen\.taxi$|@flughafen-muenchen-taxi\.de$|@taxifreising\.de$/i;
export const isCard = (b: Row) => b.payment_method === 'card';
export const isTransfer = (b: Row) => b.payment_method === 'ueberweisung' || b.payment_method === 'transfer';
export const cardPaid = (b: Row) => isCard(b) && (b.charge_status === 'succeeded' || !!b.stripe_charge_id || !!b.stripe_payment_date);
export const canCharge = (b: Row) => isCard(b) && b.status !== 'cancelled' && !cardPaid(b) && !!(b.stripe_payment_method_id || b.company_id);
export const lastLeg = (b: Row) => wall(b.trip_type === 'roundtrip' && b.return_datetime ? b.return_datetime : b.pickup_datetime);
/** Ende der letzten Fahrt, grob: Abholzeit + Fahrtdauer */
export const isOver = (b: Row, now: string) => wallMinutes(lastLeg(b)) + (Number(b.duration_minutes) || 45) <= wallMinutes(now);
/** Bekommt dieser Kunde eine endgültige Bestätigung? Kalender-Fahrten und Firmen nicht. */
export const wantsConfirmMail = (b: Row) => !!b.email && !OWN_MAIL.test(b.email) && !b.calendar_auto && !b.company_id;
const terminalPickup = (a?: string | null) => isAirport(a) && !/hotel|hilton|novotel/i.test(a || '');
/** Fahrt, die am Terminal beginnt und noch keine Flugnummer hat */
export function flightLeg(b: Row, now: string): LegKind | null {
  const due = (t: string) => t >= now && t.slice(0, 10) <= addDays(now.slice(0, 10), 14);
  if (!b.flight_number && terminalPickup(b.pickup_address) && due(wall(b.pickup_datetime))) return 'hin';
  return b.trip_type === 'roundtrip' && b.return_datetime && !b.return_flight_number && terminalPickup(returnLeg(b).from) && due(wall(b.return_datetime)) ? 'rueck' : null;
}
/** Gilt der Schritt der Arbeitsliste noch, oder ist er gerade erledigt worden? */
function queueOpen(b: Row, q: QueueKey, now: string): boolean {
  switch (q) {
    case 'charge': case 'charge_failed': return b.charge_status !== 'succeeded';
    case 'transfer': return !b.ueberweisung_paid_at;
    case 'unconfirmed': return b.status === 'new';
    case 'confirm_mail': return !b.confirmed_email_sent_at;
    case 'open_status': return b.status === 'confirmed';
    case 'tax': return b.steuersatz == null;
    case 'invoice': return !b.rechnung_number;
    case 'mail_failed': return !b.mail_customer_sent_at;
    case 'flight': return !!flightLeg(b, now);
  }
}

export function nextStep(b: Row, now: string, queue?: string): StepKey | null {
  if (b.status === 'cancelled') return null;
  if (queue && QUEUE[queue as QueueKey] && queueOpen(b, queue as QueueKey, now)) return QUEUE[queue as QueueKey].step;
  const time = wall(b.pickup_datetime), today = now.slice(0, 10), recent = time.slice(0, 10) >= addDays(today, -14), upcoming = time >= now;
  if (canCharge(b) && b.charge_status === 'failed' && recent) return 'charge';
  if ((b.rechnung_attempts || 0) > 0 && !b.rechnung_number && time.slice(0, 10) >= addDays(today, -60)) return 'invoice';
  if (b.status === 'new' && lastLeg(b).slice(0, 10) >= today) return 'confirm';
  if (b.status === 'confirmed' && upcoming && !b.confirmed_email_sent_at && wantsConfirmMail(b)) return 'confirm_mail';
  // Firmenkarten werden je nach Firma erst nach der Fahrt belastet, die Arbeitsliste kennt den Unterschied
  if (canCharge(b) && !b.company_id && recent && time.slice(0, 10) <= addDays(today, 1)) return 'charge';
  if (b.status === 'confirmed' && isOver(b, now) && recent) return 'complete';
  if (isTransfer(b) && !b.ueberweisung_paid_at && time.slice(0, 10) >= addDays(today, -60)) return 'transfer';
  if (flightLeg(b, now)) return 'flight';
  if (b.steuersatz == null && time.slice(0, 10) >= addDays(today, -60)) return 'tax';
  return null;
}

export type Stage = { key: 'confirm' | 'pay' | 'ride' | 'invoice'; label: string; state: 'done' | 'open' | 'bad' | 'none'; text: string };
/** Zahlungsart-Automatik (Tab Rechnung), falls sie für diese Fahrt gilt */
export type AutoVia = 'card' | 'cash' | null;
/** Wie autoRechnungJob.ts: Abholung + Fahrzeit + 15 Minuten, höchstens drei Versuche */
export const MAX_INVOICE_TRIES = 3;
export function autoSendAt(b: Row): string | null {
  const d = new Date(`${wall(b.pickup_datetime)}:00Z`);
  return Number.isNaN(d.getTime()) ? null : new Date(d.getTime() + ((Number(b.duration_minutes) || 0) + 15) * 60000).toISOString().slice(0, 16);
}
/** Die vier Stationen einer Buchung */
export function stages(b: Row, now: string, autoInvoice: boolean): Stage[] {
  const over = isOver(b, now), done = b.status === 'completed';
  const confirm: Stage = { key: 'confirm', label: 'Bestätigt', ...(b.confirmed_email_sent_at ? { state: 'done', text: 'Endgültige Bestätigung gesendet' }
    : b.status === 'new' ? { state: 'open', text: 'Noch nicht bestätigt' }
    : !wantsConfirmMail(b) || done || over ? { state: 'none', text: b.calendar_auto ? 'Kalender-Fahrt, keine Mail nötig' : b.company_id ? 'Firmenkunde, keine Mail nötig' : 'Keine Bestätigungsmail gesendet' }
    : { state: 'open', text: 'Endgültige Bestätigung fehlt' }) };
  const pay: Stage = { key: 'pay', label: 'Bezahlt', ...(isCard(b) ? cardPaid(b) ? { state: 'done', text: 'Karte belastet' } : b.charge_status === 'failed' ? { state: 'bad', text: 'Abbuchung fehlgeschlagen' } : { state: 'open', text: 'Karte noch nicht belastet' }
    : isTransfer(b) ? b.ueberweisung_paid_at ? { state: 'done', text: 'Überweisung eingegangen' } : { state: 'open', text: 'Überweisung offen' }
    : b.payment_method === 'rechnung' || b.payment_method === 'invoice' ? { state: 'none', text: 'Auf Rechnung' }
    : done ? { state: 'done', text: 'Bar beim Fahrer bezahlt' } : { state: 'none', text: 'Bar beim Fahrer' }) };
  const ride: Stage = { key: 'ride', label: 'Gefahren', ...(done ? { state: 'done', text: 'Fahrt abgeschlossen' } : { state: over ? 'open' : 'none', text: over ? 'Fahrt vorbei, noch nicht abgeschlossen' : 'Fahrt steht noch an' }) };
  const invoice: Stage = { key: 'invoice', label: 'Rechnung', ...(b.rechnung_number ? { state: 'done', text: `Rechnung ${b.rechnung_number} gesendet` }
    : (b.rechnung_attempts || 0) > 0 || b.rechnung_error ? { state: 'bad', text: 'Rechnung fehlgeschlagen' }
    : (b.rechnung_required || autoInvoice) && !b.calendar_auto ? { state: 'open', text: 'Rechnung geht nach der Fahrt raus' } : { state: 'none', text: 'Keine Rechnung gewünscht' }) };
  return ([confirm, pay, ride, invoice] as Stage[]);
}

/** Was „Abschließen“ außer dem Status noch auslöst (backend routes/admin.ts PATCH /status). */
export function completeEffects(b: Row, now: string): string[] {
  const out: string[] = [];
  if (!isOver(b, now)) out.push('Die Fahrt ist noch nicht vorbei.');
  if (b.company_id && isCard(b) && !cardPaid(b)) out.push('Die Firmenkarte wird belastet, wenn die Firma nach der Fahrt zahlt.');
  if (b.rechnung_required && !b.rechnung_number && b.email && isOver(b, now)) out.push(`Die Rechnung geht sofort an ${b.email}.`);
  return out;
}

export const STATUS: Record<Booking['status'], { label: string; tone: Tone }> = {
  new: { label: 'Neu', tone: 'warn' }, confirmed: { label: 'Bestätigt', tone: 'info' }, completed: { label: 'Erledigt', tone: 'good' }, cancelled: { label: 'Storniert', tone: 'bad' },
};
export const PAY: Record<string, string> = { cash: 'Bar', card: 'Karte', ueberweisung: 'Überweisung', transfer: 'Überweisung', rechnung: 'Auf Rechnung', invoice: 'Auf Rechnung' };
export const payLabel = (b: Row) => PAY[b.payment_method || 'cash'] || b.payment_method;

// ---- Zeit und Gruppen -------------------------------------------------------------------

const BERLIN = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
/** UTC-Zeitstempel aus der Datenbank → Berliner Wanduhr */
export const berlin = (utc?: string | null) => { const d = new Date(String(utc || '')); return Number.isNaN(d.getTime()) ? '' : BERLIN.format(d).replace(' ', 'T'); };

export type LegKind = 'hin' | 'rueck';
/** Welche Fahrt der Buchung zum gefilterten Zeitraum gehört. */
export function legOf(b: Row, f: Filters): { leg: LegKind; time: string } {
  const out = wall(b.pickup_datetime), back = b.trip_type === 'roundtrip' && b.return_datetime ? wall(b.return_datetime) : null;
  const inside = (t: string) => (!f.date_from || t.slice(0, 10) >= f.date_from) && (!f.date_to || t.slice(0, 10) <= f.date_to);
  return back && (f.date_from || f.date_to) && !inside(out) && inside(back) ? { leg: 'rueck', time: back } : { leg: 'hin', time: out };
}
export function routeOf(b: Row, leg: LegKind): { from: string; to: string; via: string | null } {
  const stops = stopLegs(b);
  return leg === 'rueck' ? { ...returnLeg(b), via: stops.rueck ? b.zwischenstopp_address || null : null }
    : { from: b.pickup_address, to: b.dropoff_address, via: stops.hin ? b.zwischenstopp_address || null : null };
}

export type Item = { key: string; time: string } & ({ kind: 'booking'; b: Row; leg: LegKind } | { kind: 'cal'; cal: CalendarListLeg });
export type Group = { key: string; title: string; sub: string; items: Item[]; count: number; sum: number; complete: boolean };

export const isPickupSort = (f: Filters) => f.sort === 'pickup_asc' || f.sort === 'pickup_desc';
/** Liste in Tage teilen: nach Abholtag oder (Standard) nach Buchungstag. */
export function group(bookings: Row[], cals: CalendarListLeg[], f: Filters, today: string, allLoaded: boolean): Group[] {
  const pickup = isPickupSort(f), dir = f.sort === 'pickup_desc' ? -1 : 1;
  const mine: Item[] = bookings.map(b => { const { leg, time } = legOf(b, f); return { kind: 'booking', key: `b${b.id}`, b, leg, time }; });
  const extra: Item[] = cals.map(cal => ({ kind: 'cal', key: `c${cal.uid}|${cal.leg_time}`, cal, time: wall(cal.leg_time) }));
  const make = (key: string, title: string, sub: string, items: Item[], complete: boolean): Group => {
    const kept = items.filter(i => i.kind === 'booking' && i.b.status !== 'cancelled') as Array<Item & { kind: 'booking' }>;
    return { key, title, sub, items, complete, count: items.length, sum: kept.reduce((a, i) => a + (Number(i.b.price) || 0), 0) };
  };
  if (f.sort === 'price_desc') return mine.length ? [make('price', 'Höchster Preis zuerst', '', mine, false)] : [];
  const items = pickup ? [...mine, ...extra].sort((a, b) => dir * a.time.localeCompare(b.time)) : mine;
  const dayOf = (i: Item) => (pickup || i.kind === 'cal' ? i.time.slice(0, 10) : berlin(i.b.created_at).slice(0, 10));
  const days = new Map<string, Item[]>();
  for (const i of items) { const d = dayOf(i); days.set(d, [...(days.get(d) || []), i]); }
  const last = mine.length ? dayOf(mine[mine.length - 1]) : '';
  const out = Array.from(days, ([d, list]) => {
    const rel = relDay(d, today), long = d ? dayLabel(d, { weekday: 'long', day: '2-digit', month: 'long', ...(d.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) }) : 'Ohne Datum';
    // Der Tag am Ende der geladenen Seite kann weitergehen, deshalb dort keine Summe
    return make(d, rel ? (pickup ? rel : `${rel} gebucht`) : pickup ? long : `Gebucht am ${long}`, rel ? long : '', list, allLoaded || d !== last);
  });
  if (!pickup && extra.length) out.push(make('cal', 'Nur im Google Kalender', 'ohne Buchung', extra, true));
  return out;
}

/** Fahrt im Format des Dashboards, damit WhatsApp-Texte und Fahrerdaten dieselben sind. */
export function rideOf(b: Row, leg: LegKind = 'hin'): Ride {
  const r = routeOf(b, leg), back = leg === 'rueck', time = wall(back ? b.return_datetime : b.pickup_datetime), paid = cardPaid(b) || !!b.ueberweisung_paid_at;
  return {
    key: `b${b.id}:${leg}`, time, end: time, date: time.slice(0, 10), name: b.name, phone: b.phone || null, lang: (b.language || 'de') === 'de' ? 'de' : 'en',
    from: r.from || null, to: r.to || null, via: r.via, fromAir: isAirport(r.from), toAir: isAirport(r.to), flight: (back ? b.return_flight_number : b.flight_number) || null, flightRow: null,
    price: Number(b.price) || null, estimated: !!b.calendar_price_estimated, counts: !back, own: 1, roundtrip: b.trip_type === 'roundtrip' ? leg : null,
    pay: payLabel(b), payOpen: isCard(b) && !paid, payFailed: b.charge_status === 'failed', paid, bus: b.vehicle_type !== 'kombi', vehicle: VEHICLE[b.vehicle_type] || b.vehicle_type, passengers: b.passengers || null,
    status: b.status, booking: { ...b, leg, leg_time: time }, cal: null, link: null, drivers: [], entry: null, locked: null, note: null, conflict: null,
  };
}

/** Bitte um die Flugnummer (verschickt der Admin selbst über WhatsApp) */
export function askFlightText(b: Row, leg: LegKind = 'hin'): string {
  const d = wall(leg === 'rueck' ? b.return_datetime : b.pickup_datetime), date = dayLabel(d.slice(0, 10), { day: '2-digit', month: '2-digit', year: 'numeric' });
  return (b.language || 'de') === 'de'
    ? `Guten Tag ${b.name},\n\nfür Ihre Abholung am Flughafen München am ${date} um ${hhmm(d)} Uhr fehlt uns noch die Flugnummer. Damit sehen wir, wann Sie landen, und Ihr Fahrer ist auch bei Verspätung rechtzeitig da.\n\nBitte schicken Sie uns die Flugnummer kurz als Antwort.\n\nFreundliche Grüße\nFlughafen München Taxi`
    : `Hello ${b.name},\n\nwe are missing the flight number for your pickup at Munich Airport on ${date} at ${hhmm(d)}. With it we can see when you land, and your driver will be there on time even if the flight is delayed.\n\nPlease reply with your flight number.\n\nKind regards\nFlughafen München Taxi`;
}

/** Bitte um die Rechnungsadresse, wenn der Gast erst später eine Rechnung möchte */
export function askInvoiceText(b: Row): string {
  const date = dayLabel(wall(b.pickup_datetime).slice(0, 10), { day: '2-digit', month: '2-digit', year: 'numeric' });
  return (b.language || 'de') === 'de'
    ? `Guten Tag ${b.name},\n\ngerne schicken wir Ihnen eine Rechnung für Ihre Fahrt am ${date}. Bitte antworten Sie kurz mit der Rechnungsadresse:\n\nFirma (falls gewünscht)\nVor- und Nachname\nStraße und Hausnummer\nPLZ und Ort\n\nSie bekommen die Rechnung dann per E-Mail.\n\nFreundliche Grüße\nFlughafen München Taxi`
    : `Hello ${b.name},\n\nwe are happy to send you an invoice for your ride on ${date}. Please reply with the billing address:\n\nCompany (if needed)\nFull name\nStreet and number\nPostcode, city and country\n\nYou will then receive the invoice by email.\n\nKind regards\nFlughafen München Taxi`;
}

// ---- CSV --------------------------------------------------------------------------------

/** Tabelle für Excel (Semikolon, UTF-8 mit BOM). Zellen, die wie eine Formel anfangen, werden als Text geschrieben. */
export function toCsv(list: Row[]): string {
  const cell = (v: unknown) => { let s = String(v ?? '').replace(/\r?\n/g, ' '); if (/^[=+\-@\t]/.test(s)) s = `'${s}`; return /[;"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const euro = (n: unknown) => (Number(n) || 0).toFixed(2).replace('.', ',');
  const day = (s?: string | null) => (s ? `${wall(s).slice(8, 10)}.${wall(s).slice(5, 7)}.${wall(s).slice(0, 4)}` : '');
  const head = ['Buchungsnummer', 'Status', 'Abholung', 'Uhrzeit', 'Rückfahrt', 'Name', 'Firma', 'Telefon', 'E-Mail', 'Von', 'Nach', 'Zwischenstopp', 'Flug', 'Fahrzeug', 'Personen', 'Gepäck', 'Preis', 'MwSt %', 'Zahlungsart', 'Bezahlt', 'Rechnung', 'Gebucht am'];
  const lines = list.map(b => [b.booking_number, STATUS[b.status]?.label, day(b.pickup_datetime), hhmm(b.pickup_datetime), b.trip_type === 'roundtrip' && b.return_datetime ? `${day(b.return_datetime)} ${hhmm(b.return_datetime)}` : '',
    b.name, b.company_name, b.phone, b.email, b.pickup_address, b.dropoff_address, b.zwischenstopp_address, b.flight_number, VEHICLE[b.vehicle_type] || b.vehicle_type, b.passengers, b.luggage_count,
    euro(b.price), b.steuersatz ?? '', payLabel(b), cardPaid(b) || b.ueberweisung_paid_at ? 'ja' : '', b.rechnung_number, `${day(berlin(b.created_at))} ${hhmm(berlin(b.created_at))}`].map(cell).join(';'));
  return `\uFEFF${[head.join(';'), ...lines].join('\r\n')}`;
}
export function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })), a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
