// Fahrten, die nur im Google Kalender stehen (Telefon, WhatsApp, Partner), werden automatisch zu
// Buchungen: Buchungsnummer MAT…, in der Buchungen-Liste bearbeitbar, Endgültige Bestätigung und
// Rechnung wie bei Web-Buchungen — aber nur von Hand, nie automatisch (calendar_auto = 1 ist in
// Erinnerung, Auto-Rechnung und Tracking-Mail ausgeschlossen).
//
// Regeln:
// - Zeitraum: ab dem 1. des laufenden Monats bis +60 Tage, alle 15 Minuten.
// - Nicht übernommen: Termine mit Buchungsnummer / Duplikate einer Buchung (classifyEvents),
//   Rechnungsfahrten ("Rechnung" im Titel/Ort → bleiben in der Kalender-Sammelrechnung),
//   abgesagte Termine und Nicht-Fahrten (Werkstatt …).
// - Der Kalender bleibt führend, solange der Admin die Fahrtdaten nicht geändert hat
//   (calendar_locked): geänderte Zeit/Adresse/Preis wird übernommen, ❌/iptal oder ein gelöschter
//   Termin storniert die Buchung still (keine Mail).
// - Zahlungsart immer Bar: „card“ würde Stripe-Abbuchungen und Abbuchungs-Mails anstoßen.
import crypto from 'crypto';
import cron from 'node-cron';
import { query, run } from '../db';
import { berlinDateSql, berlinNowSql } from '../utils/berlinTime';
import { toE164 } from '../utils/phone';
import { calendarId, classifyEvents, loadBookingRefs, RE_CAL_CANCELLED } from './calendarRides';
import { estimateCalendarPrices } from './calendarPriceEstimate';
import { fetchEventsRange, classifyEvent, parseInvoiceRide, routeDistanceKm, steuersatzForDistance, CalEvent } from './calendarInvoice';

export const AUTO_BOOKING_SETTING = 'calendar_auto_booking';
const AHEAD_DAYS = 60;
// Schutz gegen eine halbe Antwort von Google: nie mehr als so viele Buchungen in einem Lauf stornieren.
const MAX_CANCEL_PER_RUN = 5;

const VIA = ' → ';
const OWN_MAIL = /flughafen-muenchen|freising\.?taxi|freisingtaxi|taxifreising|munichairport/i;

export interface AutoDetails {
  name: string | null;
  phone: string | null;
  email: string | null;
  passengers: number | null;
  luggage: number | null;
  flight: string | null;
  vehicle: 'kombi' | 'van' | 'grossraumtaxi' | null;
  sign: string | null;
  price: number | null;
}

const plain = (s: string) => s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

// Erster Betrag: „189,50 €“, „€227,00“, „412.50 €“, „99€“
function euro(v: string | null): number | null {
  const m = v?.match(/(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:€|eur)|€\s*(\d{1,4}(?:[.,]\d{1,2})?)/i);
  const n = m ? Number((m[1] || m[2]).replace(',', '.')) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

function field(text: string, labels: string): string | null {
  const m = text.match(new RegExp(`^\\s*(?:${labels})\\s*\\.?\\s*:\\s*(.+)$`, 'im'));
  return m ? m[1].trim() : null;
}

// „Gepäck“, „Anzahl des Gepäcks“, „Anzahl Fahrgepäck“, „No. of luggage“, „Pieces of luggage“ …
const LUGGAGE_LABELS = '(?:Anzahl\\s+(?:des\\s+)?)?(?:Fahr|Reise)?gepäcks?|(?:(?:No\\.?|Number|Pieces)\\s+of\\s+)?Luggage';

/** Felder aus unserer Bestätigung im Termin („Mobilnummer: …“, „Anzahl Fahrgäste: 2“, „Passagiere: 6“ …). */
export function parseAutoDetails(ev: Pick<CalEvent, 'summary' | 'description'>): AutoDetails {
  const d = plain(ev.description || '');
  const num = (v: string | null) => { const n = v ? parseInt(v, 10) : NaN; return Number.isFinite(n) && n > 0 && n < 60 ? n : null; };
  // Unsere eigene Nummer steht in der Signatur („Tel.: +49 151 41620000“) — nie als Kundennummer nehmen.
  const own = (v: string) => /41620000/.test(v.replace(/\D/g, ''));
  const phoneRaw = [field(d, 'Mobilnummer|Telefon|Handy|Mobil|Phone|Mobile'), field(d, 'Tel')].find((v) => v && !own(v)) || null;
  const phone = phoneRaw && /\d{6,}/.test(phoneRaw.replace(/[\s\/-]/g, '')) ? phoneRaw.replace(/[^\d+\s\/-]/g, '').trim() : null;
  const sal = d.match(/^\s*(?:Sehr geehrte[r]?|Dear|Hello|Hallo|Guten Tag)\s+(?:(?:Herr|Frau|Mr\.?|Mrs\.?|Ms\.?)\s+)?([^\n,]{2,60})/im);
  const salName = sal ? sal[1].trim().replace(/[,.]$/, '') : null;
  const emails = (d.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) || []).filter((e) => !OWN_MAIL.test(e));
  const veh = (field(d, 'Fahrzeug|Vehicle') || '').toLowerCase();
  const flight = field(d, 'Flugnummer|Flight number|Flight');
  return {
    name: salName && !/^(damen und herren|kunde|customer)$/i.test(salName) ? salName : null,
    phone,
    email: emails[0] || null,
    passengers: num(field(d, 'Anzahl Fahrgäste|Passagiere|Personen|Passengers|Fahrgäste')),
    luggage: num(field(d, LUGGAGE_LABELS)),
    flight: flight ? flight.split(/[·|,]/)[0].trim().slice(0, 20) : null,
    vehicle: /gro(ß|ss)raum/.test(veh) ? 'grossraumtaxi' : /van|v-klasse|vito/.test(veh) ? 'van' : veh ? 'kombi' : null,
    sign: field(d, 'Abholschild|Name sign|Namensschild'),
    price: euro(field(d, 'Fahrpreis|Fare|Preis|Price|Gesamtpreis|Total')),
  };
}

const eventHash = (ev: CalEvent) => crypto.createHash('sha1')
  .update([ev.start, ev.summary, ev.location, ev.description].join('\u0001')).digest('hex');

async function settingOn(): Promise<boolean> {
  const [row] = await query<{ setting_value: string }>(`SELECT setting_value FROM settings WHERE setting_key = ?`, [AUTO_BOOKING_SETTING]);
  return (row?.setting_value ?? '1') === '1';
}

function berlinBookingDate(): string {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', year: '2-digit', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const m: Record<string, string> = {};
  for (const x of p) m[x.type] = x.value;
  return `${m.year}${m.month}${m.day}`;
}

async function uniqueMatNumber(): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const n = `MAT${berlinBookingDate()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const [hit] = await query('SELECT id FROM bookings WHERE booking_number = ?', [n]);
    if (!hit) return n;
  }
  throw new Error('Keine freie Buchungsnummer');
}

// ---- Hin- & Rückfahrt -----------------------------------------------------------------
// Unsere Bestätigung steht oft mit Hin- UND Rückfahrt in ZWEI Terminen (einer je Fahrt), der Preis
// gilt für beide („189,50 € (round trip)“). Daraus wird EINE Buchung mit trip_type 'roundtrip';
// der Rückfahrt-Termin hängt über calendar_return_uid an ihr.

export interface RoundTrip {
  out: string | null;          // 'YYYY-MM-DDTHH:mm'
  ret: string;
  outFrom: string | null; outTo: string | null;
  retFrom: string | null; retTo: string | null;
}

const RE_OUT_MARK = /^\s*(?:departure|abfahrt(?: am)?|hinfahrt(?: am)?)\s*:/i;
const RE_RET_MARK = /^\s*(?:return trip|return|rückfahrt(?: am)?)\s*:/i;
const RE_FROM = /^\s*(?:pickup|abholung|abholort|rückfahrt-abholung)\s*\.?\s*:\s*(.*)$/i;
const RE_TO = /^\s*(?:destination|ziel|rückfahrt-ziel)\s*\.?\s*:\s*(.*)$/i;
const RE_END = /^\s*(?:flugnummer|flight|fahrzeug|vehicle|passagiere|passengers|anzahl|gepäck|luggage|telefon|phone|mobil|fahrpreis|fare|preis|zahlungsart|payment|abholschild|kindersitz|uhrzeit|time)\b/i;

function dateTimeAt(lines: string[], i: number): string | null {
  const v = lines[i].replace(/^[^:]*:/, '');
  const d = v.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (!d) return null;
  let t = v.slice(v.indexOf(d[0]) + d[0].length).match(/(\d{1,2}):(\d{2})/);
  for (let k = i + 1; !t && k < Math.min(lines.length, i + 4); k++) {
    const m = lines[k].match(/^\s*(?:uhrzeit|time)\s*:\s*(\d{1,2}):(\d{2})/i);
    if (m) t = m;
  }
  if (!t) return null;
  const p2 = (x: string) => x.padStart(2, '0');
  return `${d[3]}-${p2(d[2])}-${p2(d[1])}T${p2(t[1])}:${t[2]}`;
}

// Adresse aus "Pickup:"/"Ziel:" — eine Folgezeile gehört dazu, wenn die Zeile mit Komma endet oder die nächste mit PLZ beginnt.
function addrIn(lines: string[], re: RegExp): string | null {
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (!m) continue;
    let v = m[1].trim();
    const next = (lines[i + 1] || '').trim();
    if (next && !next.includes(':') && (/,$/.test(v) || /^\d{5}\b/.test(next) || !v)) v = `${v.replace(/,$/, '')}${v ? ', ' : ''}${next}`;
    v = v.replace(/,\s*(Deutschland|Germany)\s*$/i, '').trim();
    return v || null;
  }
  return null;
}

export function parseRoundTrip(description: string): RoundTrip | null {
  const lines = plain(description || '').split('\n');
  const ri = lines.findIndex((l) => RE_RET_MARK.test(l));
  if (ri < 0) return null;
  const ret = dateTimeAt(lines, ri);
  if (!ret) return null;
  const oi = lines.findIndex((l, i) => i < ri && RE_OUT_MARK.test(l));
  const out = oi >= 0 ? dateTimeAt(lines, oi) : null;
  const outBlock = lines.slice(Math.max(0, oi), ri);
  let endI = lines.findIndex((l, i) => i > ri && RE_END.test(l) && !/^\s*(uhrzeit|time)\b/i.test(l));
  if (endI < 0) endI = lines.length;
  const retBlock = lines.slice(ri + 1, endI);
  // "Rückfahrt-Abholung:" / "Rückfahrt-Ziel:" können auch weiter unten stehen
  const extraFrom = addrIn(lines, /^\s*rückfahrt-abholung\s*:\s*(.*)$/i);
  const extraTo = addrIn(lines, /^\s*rückfahrt-ziel\s*:\s*(.*)$/i);
  return {
    out, ret,
    outFrom: addrIn(outBlock, RE_FROM), outTo: addrIn(outBlock, RE_TO),
    retFrom: extraFrom || addrIn(retBlock, RE_FROM), retTo: extraTo || addrIn(retBlock, RE_TO),
  };
}

const looseAddr = (a: string | null | undefined) => String(a || '').toLowerCase()
  .replace(/flughafen münchen|munich airport|\bmuc\b/g, 'muc').replace(/[^a-z0-9äöüß]/g, '');
const sameAddr = (a: string | null | undefined, b: string | null | undefined) => {
  const x = looseAddr(a); const y = looseAddr(b);
  return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x) || (x.startsWith('muc') && y.startsWith('muc')));
};

type Leg = { ev: CalEvent; role: 'out' | 'ret' | 'single'; rt: RoundTrip | null; partner: CalEvent | null };

/** Rolle jedes Termins: einfache Fahrt, Hin- oder Rückfahrt (mit Partner-Termin, falls im Kalender). */
function pairLegs(events: CalEvent[]): Map<string, Leg> {
  const legs = new Map<string, Leg>();
  const byRetDay = new Map<string, Leg[]>();
  const mins = (t: string | null) => (t ? Date.parse(`${t}:00Z`) : NaN);
  for (const ev of events) {
    const k = `${ev.uid}|${ev.start}`;
    const rt = ev.start ? parseRoundTrip(ev.description) : null;
    if (!rt) { legs.set(k, { ev, role: 'single', rt: null, partner: null }); continue; }
    // Rolle über das Datum; liegen Hin und Rück am selben Tag, entscheidet die nähere Uhrzeit
    const day = ev.start!.slice(0, 10);
    let role: 'out' | 'ret';
    if (rt.out && day === rt.out.slice(0, 10) && day !== rt.ret.slice(0, 10)) role = 'out';
    else if (day === rt.ret.slice(0, 10) && (!rt.out || day !== rt.out.slice(0, 10))) role = 'ret';
    else role = Math.abs(mins(ev.start) - mins(rt.out)) <= Math.abs(mins(ev.start) - mins(rt.ret)) ? 'out' : 'ret';
    const leg: Leg = { ev, role, rt, partner: null };
    legs.set(k, leg);
    const rd = rt.ret.slice(0, 10);
    byRetDay.set(rd, [...(byRetDay.get(rd) || []), leg]);
  }
  // Partner: gleicher Rückfahrt-Tag und gleicher Kunde (Telefon oder Name). Die Texte der beiden
  // Termine weichen manchmal ab (Tippfehler im Datum, Telefon anders geschrieben).
  const who = (l: Leg) => { const d = parseAutoDetails(l.ev); return { tel: (d.phone || '').replace(/\D/g, '').slice(-8), name: (d.name || '').toLowerCase() }; };
  for (const group of byRetDay.values()) {
    const outs = group.filter((l) => l.role === 'out');
    const rets = group.filter((l) => l.role === 'ret');
    for (const o of outs) {
      const wo = who(o);
      const cands = rets.filter((r) => !r.partner);
      const hit = cands.find((r) => { const wr = who(r); return (!!wo.tel && wo.tel === wr.tel) || (!!wo.name && wo.name === wr.name); })
        || (outs.length === 1 && cands.length === 1 ? cands[0] : undefined);
      if (hit) { o.partner = hit.ev; hit.partner = o.ev; }
    }
  }
  return legs;
}

/** Fahrtdaten eines Termins — dieselben Felder, die bei einer Kalenderänderung überschrieben werden. */
async function rideFields(ev: CalEvent, c: { price: number | null; from: string | null; to: string | null; via: string[] }, leg: Leg) {
  const det = parseAutoDetails(ev);
  const price = det.price ?? c.price;
  const pax = det.passengers;
  const rt = leg.rt;
  let from = c.from || '';
  let to = c.to || '';
  let pickupAt = ev.start!;
  let round: Record<string, unknown> = {
    trip_type: 'oneway', return_datetime: null, return_pickup_address: null, return_dropoff_address: null,
    return_distance_km: null, calendar_return_uid: null,
  };
  let retKm: number | null = null;
  if (rt) {
    // Hinfahrt-Termin: Zeit/Adressen aus dem Termin; Rückfahrt-Termin als Anker (Hinfahrt liegt
    // vor dem Zeitraum oder fehlt im Kalender): Hinfahrt aus dem Text
    const outEv = leg.role === 'out' ? ev : leg.partner;
    const retEv = leg.role === 'ret' ? ev : leg.partner;
    if (leg.role === 'ret') {
      from = rt.outFrom || rt.retTo || from;
      to = rt.outTo || rt.retFrom || to;
      pickupAt = outEv?.start || rt.out || ev.start!;
    } else {
      from = from || rt.outFrom || '';
      to = to || rt.outTo || '';
    }
    const retAt = retEv?.start || rt.ret;
    const retFrom = rt.retFrom; const retTo = rt.retTo;
    const custom = (retFrom && !sameAddr(retFrom, to)) || (retTo && !sameAddr(retTo, from));
    round = {
      trip_type: 'roundtrip',
      return_datetime: `${retAt.replace('T', ' ')}:00`,
      return_pickup_address: custom ? (retFrom || to) : null,
      return_dropoff_address: custom ? (retTo || from) : null,
      return_distance_km: null,
      calendar_return_uid: leg.role === 'out' ? (leg.partner?.uid || null) : null,
    };
    if (custom) {
      retKm = await routeDistanceKm([String(round.return_pickup_address), String(round.return_dropoff_address)]).catch(() => null);
      round.return_distance_km = retKm;
    }
  }
  // Kein Preis im Termin: mit dem Website-Tarif schätzen (wie „Suchen“ auf der Startseite). Der Kalender bleibt unverändert.
  const vehicle = det.vehicle || (pax && pax > 4 ? 'van' : 'kombi');
  let finalPrice = price;
  let estimated = 0;
  if (finalPrice == null) {
    finalPrice = await estimatePrice(vehicle, from, to, round.trip_type === 'roundtrip'
      ? [String(round.return_pickup_address || to), String(round.return_dropoff_address || from)] : null);
    estimated = finalPrice != null ? 1 : 0;
  }
  let km: number | null = null;
  if (from && to) km = await routeDistanceKm([from, ...(leg.role === 'ret' ? [] : c.via), to]).catch(() => null);
  const maxKm = Math.max(km ?? 0, retKm ?? 0);
  const info = [ev, leg.partner].filter((e): e is CalEvent => !!e)
    .map((e) => [e.summary.trim(), e.location.trim()].filter(Boolean).join(' · ')).join(' | ');
  return {
    det,
    fields: {
      pickup_datetime: `${pickupAt.replace('T', ' ')}:00`,
      pickup_address: from,
      dropoff_address: to,
      zwischenstopp_address: leg.role !== 'ret' && c.via.length ? c.via.join(VIA) : null,
      price: finalPrice,
      calendar_price_estimated: estimated,
      passengers: pax ?? 1,
      luggage_count: det.luggage ?? 0,
      vehicle_type: vehicle,
      flight_number: det.flight,
      distance_km: km,
      steuersatz: km != null ? steuersatzForDistance(maxKm) : null,
      ...round,
      calendar_info: info.slice(0, 1000),
      calendar_hash: legHash(leg),
    } as Record<string, unknown>,
  };
}

/** Website-Tarif für eine Fahrt (bei Hin & Rück: beide Strecken minus Hin- & Rückfahrt-Rabatt des Fahrzeugs). */
async function estimatePrice(vehicle: string, from: string, to: string, back: [string, string] | null): Promise<number | null> {
  if (!from || !to) return null;
  // vehicleOf() im Schätzer erkennt das Fahrzeug am Text
  const hint = vehicle === 'grossraumtaxi' ? 'Großraum' : vehicle === 'van' ? 'van' : '';
  const legs = [{ from, to, summary: hint, location: '' }, ...(back ? [{ from: back[0], to: back[1], summary: hint, location: '' }] : [])];
  const est = await estimateCalendarPrices(legs, { left: 4 }).catch(() => new Map<number, number>());
  if (est.size !== legs.length) return null;
  let total = [...est.values()].reduce((a, b) => a + b, 0);
  if (back) {
    const [row] = await query<{ roundtrip_discount: number }>(`SELECT roundtrip_discount FROM prices WHERE vehicle_type = ?`, [vehicle]).catch(() => []);
    total = total * (1 - (Number(row?.roundtrip_discount) || 0) / 100);
  }
  return Math.ceil(total * 2) / 2;
}

// v3: Preis-Schätzung — einmalige Neuberechnung aller bisher übernommenen Buchungen
const legHash = (leg: Leg) => crypto.createHash('sha1')
  .update(['v3', ...[leg.ev, leg.partner].filter((e): e is CalEvent => !!e).map(eventHash)].join('|')).digest('hex');

let running = false;
let lastRun: { at: string; created: number; updated: number; cancelled: number; error: string | null } | null = null;
export const calendarAutoBookingStatus = () => lastRun;

export async function syncCalendarAutoBookings(opts: { force?: boolean } = {}): Promise<typeof lastRun> {
  if (running) return lastRun;
  running = true;
  const res = { at: berlinNowSql(), created: 0, updated: 0, cancelled: 0, error: null as string | null };
  try {
    if (!opts.force && !(await settingOn())) return lastRun;
    const id = await calendarId();
    if (!id) return lastRun;
    const today = berlinDateSql(0);
    const from = `${today.slice(0, 7)}-01`;
    const to = berlinDateSql(AHEAD_DAYS);
    const { events } = await fetchEventsRange(id, from, to);
    const inWindow = (t: string | null | undefined) => !!t && t.slice(0, 10) >= from && t.slice(0, 10) <= to;
    const legs = pairLegs(events.filter((e) => inWindow(e.start)));

    let autos = await query<any>(
      `SELECT id, booking_number, calendar_event_uid, calendar_return_uid, calendar_locked, calendar_hash, status,
              confirmed_email_sent_at, rechnung_number, assigned_driver_id, luggage_count,
              DATE_FORMAT(pickup_datetime, '%Y-%m-%dT%H:%i') AS pickup
         FROM bookings WHERE calendar_auto = 1 AND calendar_event_uid IS NOT NULL`);

    // Früher (vor Hin & Rück) als eigene Buchung übernommene Rückfahrt-Termine: gehören jetzt zur
    // Buchung der Hinfahrt. Unberührte Buchungen löschen; bearbeitete/bestätigte/abgerechnete bleiben.
    for (const leg of legs.values()) {
      if (leg.role !== 'ret' || !leg.partner) continue;
      const dup = autos.find((a: any) => a.calendar_event_uid === leg.ev.uid);
      if (!dup) continue;
      if (!dup.calendar_locked && !dup.confirmed_email_sent_at && !dup.rechnung_number && !dup.assigned_driver_id) {
        await run(`DELETE FROM bookings WHERE id = ? AND calendar_auto = 1 AND calendar_locked = 0`, [dup.id]);
        autos = autos.filter((a: any) => a.id !== dup.id);
        res.cancelled++;
        console.log(`[calendar-auto] ${dup.booking_number} entfernt — Rückfahrt gehört zur Hin- & Rückfahrt-Buchung`);
      } else {
        console.warn(`[calendar-auto] ${dup.booking_number} ist Rückfahrt einer Hin- & Rückfahrt, aber schon bearbeitet — bitte von Hand prüfen`);
      }
    }

    const nowLocal = berlinNowSql().replace(' ', 'T').slice(0, 16);
    const autoByUid = new Map(autos.map((a: any) => [a.calendar_event_uid, a]));
    const seen = new Set<string>();
    const uidCount = new Map<string, number>();
    for (const e of events) if (inWindow(e.start)) uidCount.set(e.uid, (uidCount.get(e.uid) || 0) + 1);
    const classified = classifyEvents(events, await loadBookingRefs());
    const kindOf = new Map(classified.map((c) => [`${c.event.uid}|${c.event.start}`, c.kind]));

    for (const c of classified) {
      const ev = c.event;
      if (!inWindow(ev.start)) continue;
      seen.add(ev.uid);
      const leg = legs.get(`${ev.uid}|${ev.start}`)!;
      const markers = `${ev.summary}\n${ev.location}`;
      const auto = autoByUid.get(ev.uid);
      // Rückfahrt mit Hinfahrt-Termin im Kalender: läuft über die Buchung der Hinfahrt
      if (leg.role === 'ret' && leg.partner) continue;

      if (auto) {
        if (auto.calendar_locked || auto.status === 'cancelled') continue;
        // Wiederkehrende Termine teilen sich die UID — dann zählt nur der übernommene Termin.
        if ((uidCount.get(ev.uid) || 0) > 1 && auto.pickup !== ev.start) continue;
        if (RE_CAL_CANCELLED.test(markers)) {
          await run(`UPDATE bookings SET status = 'cancelled', cancel_reason = 'calendar', cancelled_at = NOW() WHERE id = ? AND calendar_locked = 0`, [auto.id]);
          res.cancelled++;
          continue;
        }
        if (auto.calendar_hash === legHash(leg)) {
          // Termin unverändert, Gepäck früher nicht erkannt („Anzahl Fahrgepäck“) → nur diese Zahl nachtragen, Preis & Co. bleiben
          const luggage = auto.luggage_count || auto.pickup < nowLocal ? null : parseAutoDetails(ev).luggage;
          if (luggage) {
            await run(`UPDATE bookings SET luggage_count = ? WHERE id = ? AND calendar_locked = 0`, [luggage, auto.id]);
            res.updated++;
          }
          continue;
        }
        const { fields } = await rideFields(ev, c, leg);
        if (fields.price == null) { delete fields.price; delete fields.calendar_price_estimated; }   // weder Preis noch Schätzung → vorhandenen Preis behalten
        const keys = Object.keys(fields);
        await run(`UPDATE bookings SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND calendar_locked = 0`,
          [...keys.map((k) => fields[k]), auto.id]);
        res.updated++;
        continue;
      }

      if (c.kind !== 'ride') continue;                 // Buchung, Duplikat, abgesagt, keine Fahrt, schon übernommen
      if (classifyEvent(ev) !== 'none') continue;      // Rechnungsfahrt → Kalender-Sammelrechnung
      if (!c.from && !c.to && !leg.rt) continue;
      // Hinfahrt gehört zu einer Web-Buchung (Duplikat erkannt) → Rückfahrt-Termin nicht separat übernehmen
      if (leg.partner && kindOf.get(`${leg.partner.uid}|${leg.partner.start}`) !== 'ride') continue;

      const p = parseInvoiceRide(ev, [], []);
      const { det, fields } = await rideFields(ev, c, leg);
      // Anrede in unserer Bestätigung zuerst — der Gast-Text des Termins ist oft das Abholschild oder „2 Erwachsene …“
      const guest = c.guest && !/^\d|erwachsen|kind|baby|person|pax/i.test(c.guest) ? c.guest : null;
      const name = (det.name || guest || '').trim() || 'Kalender-Fahrt';
      const bn = await uniqueMatNumber();
      const lastLeg = String(fields.return_datetime || fields.pickup_datetime);
      const past = lastLeg <= berlinNowSql();
      const cols = {
        booking_number: bn,
        status: past ? 'completed' : 'confirmed',
        name: name.slice(0, 190),
        phone: det.phone || '',
        phone_e164: det.phone ? toE164(det.phone) : null,
        email: det.email || '',
        pickup_sign: det.sign,
        payment_method: 'cash',
        language: p.lang,
        source: 'calendar',
        calendar_event_uid: ev.uid,
        calendar_auto: 1,
        ...fields,
        price: fields.price ?? 0,
      } as Record<string, unknown>;
      const keys = Object.keys(cols);
      try {
        await run(`INSERT INTO bookings (${keys.join(', ')}, imported_at, created_at) VALUES (${keys.map(() => '?').join(', ')}, NOW(), NOW())`,
          keys.map((k) => cols[k]));
        res.created++;
      } catch (e: any) {
        if (!String(e?.message).includes('Duplicate')) throw e;   // UID schon vergeben (Wiederholung / paralleler Lauf)
      }
    }

    // Im Kalender gelöscht → still stornieren (nur kommende, nicht gesperrte)
    const gone = autos.filter((a: any) => !a.calendar_locked && a.status !== 'cancelled'
      && inWindow(a.pickup) && a.pickup >= nowLocal && !seen.has(a.calendar_event_uid));
    if (gone.length && events.length && gone.length <= MAX_CANCEL_PER_RUN) {
      for (const a of gone) {
        await run(`UPDATE bookings SET status = 'cancelled', cancel_reason = 'calendar', cancelled_at = NOW() WHERE id = ? AND calendar_locked = 0`, [a.id]);
        res.cancelled++;
      }
    } else if (gone.length > MAX_CANCEL_PER_RUN) {
      console.warn(`[calendar-auto] ${gone.length} Termine fehlen im Kalender — zu viele, nichts storniert`);
    }
  } catch (e: any) {
    res.error = e?.message || String(e);
    console.error('[calendar-auto]', res.error);
  } finally {
    running = false;
  }
  if (res.created || res.updated || res.cancelled) console.log(`[calendar-auto] +${res.created} neu, ${res.updated} geändert, ${res.cancelled} storniert/zusammengeführt`);
  lastRun = res;
  return res;
}

export function startCalendarAutoBookingJob(): void {
  setTimeout(() => { syncCalendarAutoBookings(); }, 45_000);
  cron.schedule('3,18,33,48 * * * *', () => { syncCalendarAutoBookings(); });
}
