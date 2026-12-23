// Dashboard „Neue Ansicht“: eine Fahrt = eine Zeile, egal ob aus einer Buchung oder nur aus dem Google Kalender.
// Zeiten sind Berliner Wanduhr-Strings ('YYYY-MM-DDTHH:mm'), siehe ../shared.
import { formatPrice } from '@/lib/utils';
import { legRoute, type CalLeg, type DashboardData, type Leg } from '../../DashboardTab';
import { dayLabel, hhmm, isAirport, wallMinutes } from '../shared';
import type { FlightRow, Flights, PlanEntry, WeekPlan } from '../types';

export const FREMD = 'Fremdtaxi';
export const VEHICLE: Record<string, string> = { kombi: 'Kombi', van: 'Van', grossraumtaxi: 'Großraum' };
const PAY: Record<string, string> = { cash: 'Bar', card: 'Karte', ueberweisung: 'Überweisung', transfer: 'Überweisung', rechnung: 'Rechnung', invoice: 'Rechnung' };

export type Ride = {
  key: string; time: string; end: string; date: string;
  name: string; phone: string | null; lang: 'de' | 'en';
  from: string | null; to: string | null; via: string | null; fromAir: boolean; toAir: boolean;
  flight: string | null; flightRow: FlightRow | null;
  /** Preis der Buchung; bei Hin- und Rückfahrt steht der Gesamtpreis bei beiden, gezählt wird er bei der Hinfahrt. */
  price: number | null; estimated: boolean; counts: boolean;
  /** Unser Anteil am Preis: 1 = wir fahren, 0 = ganz an eine Fremdfirma abgegeben */
  own: number; roundtrip: 'hin' | 'rueck' | null;
  pay: string | null; payOpen: boolean; payFailed: boolean; paid: boolean;
  bus: boolean; vehicle: string | null; passengers: number | null;
  status: string | null; booking: Leg | null; cal: CalLeg | null; link: string | null;
  drivers: string[];
  /** Termin, in den ein Fahrer geschrieben werden kann. */
  entry: { uid: string; time: string } | null;
  /** Warum kein Fahrer eingetragen werden kann. */
  locked: string | null;
  note: string | null;
  conflict: string | null;
};
export type RideState = 'past' | 'running' | 'upcoming';

const plus = (time: string, min: number) => new Date(wallMinutes(time) * 60_000 + min * 60_000).toISOString().slice(0, 16);
const flightKey = (s?: string | null) => String(s || '').replace(/\s+/g, '').toUpperCase();

export function buildRides(data: DashboardData, plan: WeekPlan | null, flights: Flights | null, moved: Record<string, string[]>): Ride[] {
  const byBooking = new Map<number, PlanEntry[]>(), byUid = new Map<string, PlanEntry>();
  for (const e of plan?.entries || []) {
    if (e.booking_id) byBooking.set(e.booking_id, [...(byBooking.get(e.booking_id) || []), e]);
    else if (e.uid) byUid.set(`${e.uid}|${e.time}`, e);
  }
  const clash = new Map<string, string>();
  for (const c of plan?.conflicts || []) clash.set(`${c.second.uid || c.second.booking_id}|${c.second.time}`, `${c.driver}: nur ${Math.max(0, c.gap)} Min nach der Fahrt um ${hhmm(c.first.time)}, nötig wären etwa ${c.need}`);
  const flightOf = (id: number | null, time: string, no: string | null) => (flights?.flights || []).find(f => f.time === time && (id ? f.booking_id === id : flightKey(f.flight) === flightKey(no))) || null;

  const finish = (r: Omit<Ride, 'end' | 'date' | 'fromAir' | 'toAir' | 'drivers' | 'entry' | 'locked' | 'conflict' | 'flightRow'>, entries: PlanEntry[], minutes: number | null): Ride => {
    const linked = entries.filter(e => e.uid);
    const one = linked.length === 1 ? linked[0] : null;
    const row = flightOf(r.booking?.id ?? null, r.time, r.flight);
    return {
      ...r, date: r.time.slice(0, 10), end: plus(r.time, Math.max(minutes || 0, 45)), fromAir: isAirport(r.from), toAir: isAirport(r.to),
      flight: r.flight || row?.flight || null, flightRow: row,
      drivers: moved[r.key] || Array.from(new Set(entries.flatMap(e => e.drivers))),
      entry: one ? { uid: one.uid!, time: one.time } : null,
      locked: !plan?.calendar ? 'Google Kalender ist nicht verbunden' : one ? null : linked.length ? 'Mehrere Termine zu dieser Fahrt – bitte im Kalender ändern' : 'Steht noch nicht im Google Kalender',
      note: r.note ?? (linked[0]?.location || null),
      conflict: entries.map(e => clash.get(`${e.uid || e.booking_id}|${e.time}`)).find(Boolean) || null,
    };
  };

  const rides = data.legs.map(l => {
    const route = legRoute(l), back = l.leg === 'rueck';
    const mine = (byBooking.get(l.id) || []).filter(e => e.time.slice(0, 10) === l.leg_time.slice(0, 10));
    const exact = mine.filter(e => e.time === l.leg_time);
    const card = l.payment_method === 'card', paid = l.charge_status === 'succeeded' || !!l.ueberweisung_paid_at;
    return finish({
      key: `b${l.id}:${l.leg}`, time: l.leg_time, name: l.name, phone: l.phone || null, lang: (l.language || 'de') === 'de' ? 'de' : 'en',
      from: route.from || null, to: route.to || null, via: route.via || null, flight: (back ? l.return_flight_number : l.flight_number) || null,
      price: Number(l.price) || null, estimated: false, counts: !back, own: l.own ?? 1, roundtrip: l.trip_type === 'roundtrip' ? l.leg : null,
      pay: PAY[l.payment_method || 'cash'] || l.payment_method || null, payOpen: card && !paid, payFailed: card && l.charge_status === 'failed', paid,
      bus: l.vehicle_type !== 'kombi', vehicle: VEHICLE[l.vehicle_type] || l.vehicle_type || null, passengers: l.passengers || null,
      status: l.status, booking: l, cal: null, link: mine.find(e => e.html_link)?.html_link || null, note: null,
    }, exact.length ? exact : mine.slice(0, 1), l.duration_minutes || null);
  });
  for (const c of data.calendar?.enabled ? data.calendar.legs : []) {
    const e = byUid.get(`${c.uid}|${c.leg_time}`);
    const flight = /^(?:[A-Z]{2}|[A-Z]\d|\d[A-Z])\s?\d{1,4}[A-Z]?$/.test(c.summary.trim()) ? c.summary.trim() : null;
    rides.push(finish({
      key: `c${c.uid}:${c.leg_time}`, time: c.leg_time, name: c.guest || c.summary || 'Kalender-Fahrt', phone: null, lang: 'de',
      from: c.from, to: c.to, via: c.via.join(' · ') || null, flight, price: c.price, estimated: !!c.price_estimated, counts: true, own: c.own ?? 1, roundtrip: null,
      pay: null, payOpen: /kk\s*bende/i.test(c.location), payFailed: false, paid: /kk\s*[öo]de?ndi/i.test(c.location),
      bus: /bus/i.test(c.location), vehicle: /bus/i.test(c.location) ? 'Bus' : null, passengers: null, status: null, booking: null, cal: c, link: c.html_link, note: c.location || null,
    }, e ? [e] : [], null));
  }
  return rides.sort((a, b) => a.time.localeCompare(b.time) || a.key.localeCompare(b.key));
}

/** Umsatz dieser Fahrten (nur unser Teil) und was davon abgegeben ist */
export const sumRides = (rides: Ride[]) => rides.reduce((a, r) => {
  const p = r.counts ? r.price || 0 : 0, given = p * (1 - r.own);
  return { revenue: a.revenue + p - given, given: a.given + given, given_count: a.given_count + (given > 0 ? 1 : 0) };
}, { revenue: 0, given: 0, given_count: 0 });

export const stateOf = (r: Ride, now: string): RideState => (r.end <= now ? 'past' : r.time <= now ? 'running' : 'upcoming');

/** Kurzer Ortsname: Flughafen mit Terminal, Ort außerhalb Münchens, sonst Straße oder Hotel. */
export function place(address: string | null): string {
  if (!address) return '?';
  if (isAirport(address)) { const t = /(?:Terminal|T)\s?([12])\b/i.exec(address)?.[1]; return t ? `Flughafen T${t}` : 'Flughafen'; }
  const town = /\b\d{5}\s+([^,(]+)/.exec(address)?.[1].trim();
  return town && !/^(münchen|munich)/i.test(town) ? town : address.split(',')[0].trim();
}
export const routeText = (r: Ride) => `${place(r.from)} → ${place(r.to)}`;
export const mapsLink = (r: Ride) => {
  const stops = r.via ? `&waypoints=${encodeURIComponent(r.via)}` : '';
  return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(r.from || '')}&destination=${encodeURIComponent(r.to || '')}${stops}&travelmode=driving`;
};
/** Summen und Kosten centgenau. formatPrice rundet auf 0,50 € auf, das gilt nur für den Preis einer Buchung. */
export const money = (n: number) => `${(Math.round(n * 100) / 100 || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}\u00a0€`;
export const euro = (n: number) => `${Math.round(n).toLocaleString('de-DE')}\u00a0€`;
/** Preis einer Fahrt immer mit Cent, geschätzte mit ~ */
export const fare = (r: Pick<Ride, 'price' | 'estimated'>) => (r.price ? `${r.estimated ? '~' : ''}${formatPrice(r.price)}` : '');

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'quiet';
export const TONE: Record<Tone, string> = {
  good: 'bg-emerald-50 text-emerald-800', warn: 'bg-amber-100 text-amber-900', bad: 'bg-red-100 text-red-800', info: 'bg-sky-50 text-sky-800', quiet: 'bg-gray-100 text-gray-600',
};
/** Flugstatus in einem Wort; null = keine Live-Daten. */
export function flightView(f: FlightRow | null): { tone: Tone; text: string; short: string } | null {
  const s = f?.live ? f.status : null;
  if (!s) return null;
  const st = (s.status || '').toLowerCase(), d = s.delay_minutes ?? 0;
  if (st.includes('cancel')) return { tone: 'bad', text: 'Flug annulliert', short: 'annulliert' };
  if (st.includes('divert')) return { tone: 'bad', text: 'Flug umgeleitet', short: 'umgeleitet' };
  if (s.actual || /arrived|landed/.test(st)) return { tone: 'good', text: `gelandet ${s.actual || ''}`.trim(), short: 'gelandet' };
  if (d >= 15) return { tone: d >= 45 ? 'bad' : 'warn', text: `${d} Min Verspätung${s.expected ? `, Landung ${s.expected}` : ''}`, short: `+${d}` };
  if (d <= -10) return { tone: 'info', text: `${-d} Min früher${s.expected ? `, Landung ${s.expected}` : ''}`, short: `−${-d}` };
  return { tone: 'good', text: 'pünktlich', short: 'pünktlich' };
}

// ---- Filter ---------------------------------------------------------------------------

export type FilterKey = 'open' | 'pay' | 'air' | 'bus' | 'cal';
export const FILTERS: Array<{ key: FilterKey; label: string; test: (r: Ride) => boolean }> = [
  { key: 'open', label: 'Ohne Fahrer', test: r => !r.drivers.length },
  { key: 'pay', label: 'Karte offen', test: r => r.payOpen },
  { key: 'air', label: 'Abholung Flughafen', test: r => r.fromAir },
  { key: 'bus', label: 'Van / Bus', test: r => r.bus },
  { key: 'cal', label: 'Nur im Kalender', test: r => !r.booking },
];
export function matches(r: Ride, on: Set<FilterKey>, search: string): boolean {
  if (!FILTERS.every(f => !on.has(f.key) || f.test(r))) return false;
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [r.name, r.from, r.to, r.via, r.flight, flightKey(r.flight), r.phone, r.booking?.booking_number, r.booking?.company_name, r.drivers.join(' '), r.note, hhmm(r.time)].join(' ').toLowerCase();
  return words.every(w => hay.includes(w));
}

/** 95 → „1:35 Std“, 40 → „40 Min“ */
export const countdown = (m: number) => (m < 60 ? { n: String(Math.max(0, m)), u: 'Min' } : m < 1440 ? { n: `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`, u: 'Std' } : { n: String(Math.floor(m / 1440)), u: m < 2880 ? 'Tag' : 'Tagen' });

/** Passt r zu den übrigen Fahrten eines Fahrers? „knapp“ = weniger als 30 Minuten bis zur nächsten oder seit der letzten. */
export function driverFit(others: Ride[], r: Ride): { warn: boolean; text: string } {
  const rest = others.filter(o => o.key !== r.key);
  const clash = rest.find(o => o.time < r.end && r.time < o.end);
  if (clash) return { warn: true, text: `fährt um ${hhmm(clash.time)}` };
  const near = rest.find(o => Math.max(wallMinutes(o.time) - wallMinutes(r.end), wallMinutes(r.time) - wallMinutes(o.end)) < 30);
  return near ? { warn: true, text: `knapp, Fahrt um ${hhmm(near.time)}` } : { warn: false, text: 'frei' };
}

// ---- Fertige Texte (verschickt der Admin selbst über WhatsApp) -------------------------

const BRAND = 'Flughafen München Taxi';
const longDate = (d: string, lang: 'de' | 'en') => (lang === 'de' ? dayLabel(d, { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })
  : new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));

export type TemplateKey = 'remind' | 'onway' | 'here' | 'late';
export const TEMPLATES: Array<[TemplateKey, string]> = [['remind', 'Erinnerung'], ['onway', 'Fahrer unterwegs'], ['here', 'Fahrer ist da'], ['late', 'Verspätung']];
/** Nachricht an den Gast in der Sprache der Buchung (Deutsch, sonst Englisch). */
export function guestText(r: Ride, key: TemplateKey): string {
  const t = hhmm(r.time), from = r.from || '', to = r.to || '';
  if (r.lang === 'en') {
    const body: Record<TemplateKey, string> = {
      remind: `this is a reminder of your ride on ${longDate(r.date, 'en')} at ${t}:\nFrom: ${from}\nTo: ${to}${r.flight ? `\nFlight: ${r.flight}` : ''}\n\nPlease let us know if anything has changed.`,
      onway: `your driver is on the way for your ${t} pickup.\nPickup: ${from}`,
      here: `your driver has arrived at the pickup point.\nPickup: ${from}`,
      late: `your driver is running about 10 minutes late for your ${t} pickup. We apologise for the delay.`,
    };
    return `Hello ${r.name},\n\n${body[key]}\n\nKind regards\n${BRAND}`;
  }
  const body: Record<TemplateKey, string> = {
    remind: `wir erinnern Sie an Ihre Fahrt am ${longDate(r.date, 'de')} um ${t} Uhr:\nVon: ${from}\nNach: ${to}${r.flight ? `\nFlug: ${r.flight}` : ''}\n\nBitte geben Sie uns Bescheid, falls sich etwas geändert hat.`,
    onway: `Ihr Fahrer ist unterwegs zu Ihrer Abholung um ${t} Uhr.\nAbholort: ${from}`,
    here: `Ihr Fahrer ist am Abholort eingetroffen.\nAbholort: ${from}`,
    late: `Ihr Fahrer verspätet sich um etwa 10 Minuten (Abholung ${t} Uhr). Wir bitten um Entschuldigung.`,
  };
  return `Guten Tag ${r.name},\n\n${body[key]}\n\nFreundliche Grüße\n${BRAND}`;
}

/** Fahrtdaten für den Fahrer, eine oder mehrere Fahrten eines Tages. */
export function driverText(rides: Ride[], date: string, driver?: string): string {
  const one = (r: Ride, i: number) => {
    const b = r.booking;
    const pay = r.pay && (r.paid ? `${r.pay}, bereits bezahlt` : r.roundtrip === 'rueck' ? `${r.pay}, Hin- und Rückfahrt zusammen ${r.price?.toFixed(2).replace('.', ',')} €`
      : `${r.pay}${r.price ? `, ${r.price.toFixed(2).replace('.', ',')} €${r.roundtrip ? ' für Hin- und Rückfahrt' : ''}` : ''}`);
    return [
      `${rides.length > 1 ? `${i + 1}) ` : ''}${hhmm(r.time)} Uhr · ${r.name}${r.phone ? ` · ${r.phone}` : ''}`,
      `Von: ${r.from || '?'}`, r.via && `Zwischenstopp: ${r.via}`, `Nach: ${r.to || '?'}`,
      [r.flight && `Flug ${r.flight}`, r.fromAir && b?.pickup_sign && `Abholschild: ${b.pickup_sign}`, r.vehicle, r.passengers && `${r.passengers} ${r.passengers === 1 ? 'Person' : 'Personen'}`,
        b?.luggage_count && `${b.luggage_count} Gepäck`, b?.child_seat && 'Kindersitz'].filter(Boolean).join(' · '),
      pay && `Zahlung: ${pay}`, b?.notes && `Hinweis: ${b.notes.replace(/^\[[^\]]*\]\s*/, '')}`,
    ].filter(Boolean).join('\n');
  };
  return [`Fahrplan ${longDate(date, 'de')}${driver ? `, ${driver}` : ''}`, ...rides.map(one)].join('\n\n');
}
