// Was wünscht der Kunde laut Chat? Die KI liest nur Strecke, Termin und Personen heraus; Adresse, Fahrzeit und Fahrtenplan prüft der Server selbst.
// Preise rechnet danach die Admin-Seite mit derselben Rechnung wie die Karte im Chat (frontend: live/chat/quote.ts).
import { query } from '../db';
import { berlinDateSql, berlinNowSql } from '../utils/berlinTime';
import { drivingRoute } from './calendarInvoice';
import { directionOf, occupancyAt, ridesNear } from './demandPace';
import { type AiContext, askWish, type Meter, type Wish } from './liveAi';
import type { ChatMessage } from './liveChat';

export type LegPlan = { date: string; time: string; busy: number; vehicles: number; near: number; state: 'free' | 'tight' | 'full' };
export type ChatFacts = {
  trip: { pickup: string; dropoff: string; date: string; time: string; passengers: number; roundtrip: boolean; return_date: string; return_time: string };
  /** route = andere Strecke als in seiner Suche (oder keine Suche); fresh = irgendetwas ist anders: dann lohnt eine Karte */
  route: boolean; fresh: boolean; exact: boolean; missing: string[]; notFound: string[]; flightTime: boolean;
  /** null = Termin fehlt; calendar false = Google Kalender dafür nicht gelesen, nur Buchungen gezählt */
  plan: LegPlan[] | null; calendar: boolean;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/, CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/, CALENDAR_DAYS = 60; // so weit reicht der Spiegel (calendarRides.ts)
const AIRPORT: Record<string, string> = { MUC: 'Flughafen München, 85356 München-Flughafen', MUC1: 'Flughafen München, Terminal 1, 85356 München-Flughafen', MUC2: 'Flughafen München, Terminal 2 E03, 85356 München-Flughafen' };
type Place = { address: string; exact: boolean };
const places = new Map<string, Place | null>();

/** Freitext → Adresse mit PLZ (davon hängen Zuschlag, Mindestpreis und Pflichttarif ab); null = nicht gefunden, undefined = Abfrage fehlgeschlagen */
async function findPlace(text: string): Promise<Place | null | undefined> {
  const airport = AIRPORT[text.toUpperCase().replace(/[^A-Z0-9]/g, '')];
  if (airport) return { address: airport, exact: true };
  const id = text.toLowerCase(), key = process.env.GOOGLE_MAPS_API_KEY;
  if (places.has(id)) return places.get(id);
  if (!key) return undefined;
  try {
    // bounds = Raum München: „Bahnhofstraße 1“ soll nicht in Hamburg landen
    const r = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?${new URLSearchParams({ address: text, region: 'de', language: 'de', bounds: '47.4,10.4|49.0,12.9', key })}`, { signal: AbortSignal.timeout(8000) });
    const j = await r.json() as { status: string; results?: Array<{ formatted_address: string; partial_match?: boolean; types: string[]; address_components: Array<{ types: string[] }> }> };
    if (j.status !== 'OK' && j.status !== 'ZERO_RESULTS') return undefined;
    const hit = j.results?.[0], vague = !hit || hit.types.some((t) => t === 'country' || t.startsWith('administrative_area'));
    const place = vague ? null : { address: hit!.formatted_address, exact: !hit!.partial_match && (hit!.address_components.some((c) => c.types.includes('street_number')) || hit!.types.includes('establishment')) };
    if (places.size > 500) places.clear();
    places.set(id, place);
    return place;
  } catch { return undefined; }
}

async function legPlan(date: string, time: string, from: string, to: string, km: number | null): Promise<LegPlan> {
  const minute = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const [o, near] = await Promise.all([occupancyAt(date, minute, km, directionOf(from, to)), ridesNear(date, minute, 60)]);
  return { date, time, busy: o.busy, vehicles: o.vehicles, near, state: o.full ? 'full' : o.likelyFull ? 'tight' : 'free' };
}
async function calendarFresh(last: string): Promise<boolean> {
  if (last > berlinDateSql(CALENDAR_DAYS)) return false;
  const [r] = await query<{ ok: number }>('SELECT MAX(synced_at) > NOW() - INTERVAL 2 HOUR AS ok FROM calendar_rides');
  return Number(r?.ok) === 1;
}

const wishes = new Map<string, Wish>();
/** Gleiche Nachricht → gleiche Auskunft; der Fahrtenplan wird jedes Mal neu gelesen */
export async function chatFacts(sessionId: string, thread: ChatMessage[], ctx: AiContext['trip'], meter?: Meter): Promise<ChatFacts | null> {
  const msgs = thread.filter((m) => m.source !== 'auto' && m.template !== 'close').slice(-30), key = `${sessionId}:${msgs[msgs.length - 1]?.id || 0}`;
  if (!msgs.some((m) => m.source === 'visitor' && m.body)) return null;
  let w = wishes.get(key);
  if (!w) {
    w = await askWish(msgs, ctx, berlinNowSql().slice(0, 16), meter);
    if (wishes.size > 300) wishes.clear();
    wishes.set(key, w);
  }
  const text = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 200), today = berlinDateSql(0), last = berlinDateSql(365);
  const day = (s: unknown) => (DAY.test(text(s)) && text(s) >= today && text(s) <= last ? text(s) : ''), clock = (s: unknown) => (CLOCK.test(text(s)) ? text(s) : '');
  const asked = { pickup: text(w.pickup), dropoff: text(w.dropoff) };
  const [from, to] = await Promise.all([asked.pickup, asked.dropoff].map((a) => (a ? findPlace(a) : null)));
  const notFound = [asked.pickup && !from ? asked.pickup : '', asked.dropoff && !to ? asked.dropoff : ''].filter(Boolean);
  // Ein Ort, der nicht gefunden wurde, darf nie still durch den aus der alten Suche ersetzt werden
  const pickup = asked.pickup ? from?.address || '' : ctx?.pickup || '', dropoff = asked.dropoff ? to?.address || '' : ctx?.dropoff || '';
  const route = pickup !== (ctx?.pickup || '') || dropoff !== (ctx?.dropoff || '');
  const had = { date: day(ctx?.date), time: clock(ctx?.time?.slice(0, 5)), passengers: ctx?.passengers || 0, roundtrip: ctx?.trip_type === 'roundtrip', return_date: day(ctx?.return_date), return_time: clock(ctx?.return_time?.slice(0, 5)) };
  const roundtrip = w.trip === 'roundtrip' || (w.trip !== 'oneway' && had.roundtrip), pax = Math.round(Number(w.passengers) || 0);
  const trip: ChatFacts['trip'] = {
    pickup, dropoff, date: day(w.date) || had.date, time: clock(w.time) || (w.flight_time ? '' : had.time), passengers: pax >= 1 && pax <= 20 ? pax : had.passengers, roundtrip,
    return_date: roundtrip ? day(w.return_date) || had.return_date : '', return_time: roundtrip ? clock(w.return_time) || had.return_time : '',
  };
  const missing = [!pickup && 'pickup', !dropoff && 'dropoff', !trip.date && 'date', !trip.time && 'time', !trip.passengers && 'passengers', roundtrip && !trip.return_date && 'return_date', roundtrip && !trip.return_time && 'return_time'].filter((x): x is string => !!x);
  const fresh = route || (['date', 'time', 'passengers', 'roundtrip', 'return_date', 'return_time'] as const).some((k) => trip[k] !== had[k]);

  let plan: LegPlan[] | null = null, calendar = false;
  if (trip.date && trip.time && `${trip.date} ${trip.time}` > berlinNowSql().slice(0, 16)) try {
    const km = route ? (pickup && dropoff ? (await drivingRoute(pickup, dropoff))?.km ?? null : null) : ctx?.distance_km ?? null, back = !!trip.return_date && !!trip.return_time;
    [plan, calendar] = await Promise.all([
      Promise.all([legPlan(trip.date, trip.time, pickup, dropoff, km), ...(back ? [legPlan(trip.return_date, trip.return_time, dropoff, pickup, km)] : [])]),
      calendarFresh(back && trip.return_date > trip.date ? trip.return_date : trip.date),
    ]);
  } catch (e) { console.error('[live-wish] Fahrtenplan:', e instanceof Error ? e.message : e); }
  return { trip, route, fresh, exact: (!asked.pickup || !!from?.exact) && (!asked.dropoff || !!to?.exact), missing, notFound, flightTime: !!w.flight_time && !trip.time, plan, calendar };
}
