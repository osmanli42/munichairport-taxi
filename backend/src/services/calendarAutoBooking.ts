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
}

const plain = (s: string) => s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');

function field(text: string, labels: string): string | null {
  const m = text.match(new RegExp(`^\\s*(?:${labels})\\s*\\.?\\s*:\\s*(.+)$`, 'im'));
  return m ? m[1].trim() : null;
}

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
    luggage: num(field(d, 'Anzahl des Gepäcks|Gepäck|Luggage')),
    flight: flight ? flight.split(/[·|,]/)[0].trim().slice(0, 20) : null,
    vehicle: /gro(ß|ss)raum/.test(veh) ? 'grossraumtaxi' : /van|v-klasse|vito/.test(veh) ? 'van' : veh ? 'kombi' : null,
    sign: field(d, 'Abholschild|Name sign|Namensschild'),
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

/** Fahrtdaten eines Termins — dieselben Felder, die bei einer Kalenderänderung überschrieben werden. */
async function rideFields(ev: CalEvent, c: { price: number | null; from: string | null; to: string | null; via: string[] }) {
  const det = parseAutoDetails(ev);
  const from = c.from || '';
  const to = c.to || '';
  let price = c.price;
  if (price == null) {
    const [est] = await query<{ price: number }>(
      `SELECT price FROM calendar_rides WHERE uid = ? AND ride_time = ? AND price IS NOT NULL`, [ev.uid, ev.start]).catch(() => []);
    price = est ? Number(est.price) : null;
  }
  let km: number | null = null;
  if (from && to) km = await routeDistanceKm([from, ...c.via, to]).catch(() => null);
  const pax = det.passengers;
  return {
    det,
    fields: {
      pickup_datetime: `${ev.start!.replace('T', ' ')}:00`,
      pickup_address: from,
      dropoff_address: to,
      zwischenstopp_address: c.via.length ? c.via.join(VIA) : null,
      price: price ?? 0,
      passengers: pax ?? 1,
      luggage_count: det.luggage ?? 0,
      vehicle_type: det.vehicle || (pax && pax > 4 ? 'van' : 'kombi'),
      flight_number: det.flight,
      distance_km: km,
      steuersatz: km != null ? steuersatzForDistance(km) : null,
      calendar_info: [ev.summary.trim(), ev.location.trim()].filter(Boolean).join(' · ').slice(0, 1000),
      calendar_hash: eventHash(ev),
    } as Record<string, unknown>,
  };
}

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

    const autos = await query<any>(
      `SELECT id, booking_number, calendar_event_uid, calendar_locked, calendar_hash, status,
              DATE_FORMAT(pickup_datetime, '%Y-%m-%dT%H:%i') AS pickup
         FROM bookings WHERE calendar_auto = 1 AND calendar_event_uid IS NOT NULL`);
    const autoByUid = new Map(autos.map((a: any) => [a.calendar_event_uid, a]));
    const seen = new Set<string>();
    const uidCount = new Map<string, number>();
    for (const e of events) if (inWindow(e.start)) uidCount.set(e.uid, (uidCount.get(e.uid) || 0) + 1);

    for (const c of classifyEvents(events, await loadBookingRefs())) {
      const ev = c.event;
      if (!inWindow(ev.start)) continue;
      seen.add(ev.uid);
      const markers = `${ev.summary}\n${ev.location}`;
      const auto = autoByUid.get(ev.uid);

      if (auto) {
        if (auto.calendar_locked || auto.status === 'cancelled') continue;
        // Wiederkehrende Termine teilen sich die UID — dann zählt nur der übernommene Termin.
        if ((uidCount.get(ev.uid) || 0) > 1 && auto.pickup !== ev.start) continue;
        if (RE_CAL_CANCELLED.test(markers)) {
          await run(`UPDATE bookings SET status = 'cancelled', cancel_reason = 'calendar', cancelled_at = NOW() WHERE id = ? AND calendar_locked = 0`, [auto.id]);
          res.cancelled++;
          continue;
        }
        if (auto.calendar_hash === eventHash(ev)) continue;
        const { fields } = await rideFields(ev, c);
        const keys = Object.keys(fields);
        await run(`UPDATE bookings SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND calendar_locked = 0`,
          [...keys.map((k) => fields[k]), auto.id]);
        res.updated++;
        continue;
      }

      if (c.kind !== 'ride') continue;                 // Buchung, Duplikat, abgesagt, keine Fahrt, schon übernommen
      if (classifyEvent(ev) !== 'none') continue;      // Rechnungsfahrt → Kalender-Sammelrechnung
      if (!c.from && !c.to) continue;

      const p = parseInvoiceRide(ev, [], []);
      const { det, fields } = await rideFields(ev, c);
      // Anrede in unserer Bestätigung zuerst — der Gast-Text des Termins ist oft das Abholschild oder „2 Erwachsene …“
      const guest = c.guest && !/^\d|erwachsen|kind|baby|person|pax/i.test(c.guest) ? c.guest : null;
      const name = (det.name || guest || '').trim() || 'Kalender-Fahrt';
      const bn = await uniqueMatNumber();
      const past = String(fields.pickup_datetime) <= berlinNowSql();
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
        trip_type: 'oneway',
        source: 'calendar',
        calendar_event_uid: ev.uid,
        calendar_auto: 1,
        ...fields,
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
      && inWindow(a.pickup) && a.pickup >= berlinNowSql().replace(' ', 'T').slice(0, 16) && !seen.has(a.calendar_event_uid));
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
  if (res.created || res.updated || res.cancelled) console.log(`[calendar-auto] +${res.created} neu, ${res.updated} geändert, ${res.cancelled} storniert`);
  lastRun = res;
  return res;
}

export function startCalendarAutoBookingJob(): void {
  setTimeout(() => { syncCalendarAutoBookings(); }, 45_000);
  cron.schedule('3,18,33,48 * * * *', () => { syncCalendarAutoBookings(); });
}
