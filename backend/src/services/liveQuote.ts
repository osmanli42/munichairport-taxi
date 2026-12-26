// Fahrt für einen Besucher der Live-Seite: Streckenpreise aus derselben Rechnung wie /ergebnisse und die Fahrtkarte, die der Admin im Chat schickt.
import type { Request } from 'express';
import { query } from '../db';

export type LiveTrip = {
  pickup: string; dropoff: string; date: string; time: string; passengers: number; distance_km: number; duration: number;
  roundtrip: boolean; return_date: string | null; return_time: string | null; anfahrt_km: number | null;
};
export type CarPrice = { car: string; exact: number; roundtrip_discount: number; max_passengers: number | null };

/** Anfrage im Namen des Besuchers: der Preis hängt von seinem Standort ab, nicht von dem des Admins */
function asVisitor(visit: any): Request {
  const at = visit?.lat != null && visit?.lng != null ? { lat: Number(visit.lat), lng: Number(visit.lng) } : { lat: null, lng: null };
  return { headers: {}, ip: '', socket: { remoteAddress: '' }, query: {}, body: {}, cookies: {}, visitorGeo: at } as unknown as Request;
}

/** Einfache Fahrt je Fahrzeug, ohne Maut, Anfahrt, PLZ-Zuschlag und ohne automatische Rabatte (die entscheidet erst die Seite des Kunden) */
export async function visitorPrices(sessionId: string, pickup: string, dropoff: string, km: number): Promise<CarPrice[]> {
  const [[visit], cars] = await Promise.all([
    query<any>('SELECT lat, lng FROM visitor_sessions WHERE session_id = ?', [sessionId]),
    query<any>('SELECT * FROM prices'),
  ]);
  const visitor = asVisitor(visit);
  const { computeRoutePrice } = await import('../routes/bookings'); // dynamisch: kein Import-Zyklus
  const one = async (c: any): Promise<CarPrice | null> => {
    const est = await computeRoutePrice(visitor, c.vehicle_type, km, pickup, dropoff, undefined, undefined, undefined, undefined, { skipAutoDiscount: true });
    return est && { car: c.vehicle_type, exact: est.exact_price, roundtrip_discount: Number(c.roundtrip_discount) || 0, max_passengers: c.max_passengers != null ? Number(c.max_passengers) : null };
  };
  if (!cars.length) return [];
  const first = await one(cars[0]); // schlägt die Adressen nach, die übrigen Fahrzeuge finden sie dann im Speicher
  return [first, ...(await Promise.all(cars.slice(1).map(one)))].filter((x): x is CarPrice => !!x);
}

let offCache: { at: number; map: Record<string, number> } | null = null;
/** Hin-&-Rück-Rabatt je Fahrzeug in Prozent (Admin: Preise), eine Minute gemerkt */
export async function returnDiscounts(): Promise<Record<string, number>> {
  if (offCache && Date.now() - offCache.at < 60_000) return offCache.map;
  const map: Record<string, number> = {};
  for (const r of await query<any>('SELECT vehicle_type, roundtrip_discount FROM prices')) map[r.vehicle_type] = Number(r.roundtrip_discount) || 5; // 5 wie /buchen
  offCache = { at: Date.now(), map };
  return map;
}

/**
 * Preis, den /buchen anzeigt. In der Adresse steht nur die einfache Fahrt; Rückfahrt, Rabatt und Anfahrt rechnet erst die Seite dazu.
 * Dieselbe Rechnung: app/[locale]/buchen/page.tsx (roundtripPrice) und components/live/board/model.ts (formPrice).
 */
export function formPrice(q: URLSearchParams, off: Record<string, number>, cut?: VisitorDiscount | null): number | null {
  const sum = formSum(q, off);
  return sum == null ? null : up50(sum - discountOf(cut, sum));
}
function formSum(q: URLSearchParams, off: Record<string, number>): number | null {
  const n = (k: string) => Number(q.get(k)) || 0, one = n('price'), usual = off[q.get('vehicle') || ''] || 5, cut = (k: string) => 1 - (q.get(k) != null ? n(k) : usual) / 100;
  if (!(one > 0)) return null;
  let sum = one;
  if (q.get('trip_type') === 'roundtrip') {
    const other = q.get('return_pickup') && q.get('return_dropoff') && n('return_price') > 0; // Rückfahrt mit eigenen Adressen
    sum = other ? one * cut('out_disc') + n('return_price') * cut('ret_disc') + n('return_anfahrt_cost') : one * 2 * (1 - usual / 100);
  }
  return sum + n('anfahrt_cost');
}

// ---- Automatischer Rabatt dieses Besuchers (Smart Rabatt, Leerfahrt …) --------------------------

/** value: Prozent oder fester Betrag, max: Höchstbetrag der Regel */
export type VisitorDiscount = { id: number; name: string; type: 'percent' | 'fixed'; value: number; max: number | null };
export type DiscountTrip = { pickup: string; dropoff: string; date: string | null; time: string | null; km: number; car: string; roundtrip: boolean };

const up50 = (n: number) => Math.ceil(n * 2 - 1e-9) / 2;

/** Abzug vom vollen Preis, wie /buchen ihn rechnet (dieselbe Rechnung: components/live/board/model.ts, minusOf) */
export function discountOf(d: VisitorDiscount | null | undefined, sum: number): number {
  if (!d) return 0;
  const raw = d.type === 'percent' ? sum * d.value / 100 : d.value;
  return Math.round(Math.min(raw, d.max ?? raw, sum) * 100) / 100;
}

const cutCache = new Map<string, { at: number; job: Promise<VisitorDiscount | null> }>();
/** Rabatt, den dieser Besucher für diese Fahrt auf der Seite hat. Liest nur, vergibt nichts Neues. Halbe Minute gemerkt. */
export function visitorDiscount(sessionId: string, t: DiscountTrip): Promise<VisitorDiscount | null> {
  const key = JSON.stringify([sessionId, t.pickup, t.dropoff, t.date, t.time, t.km, t.car, t.roundtrip]), hit = cutCache.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.job;
  if (cutCache.size > 300) cutCache.clear();
  const job = findDiscount(sessionId, t).catch((e) => { console.error('[live] discount', e?.message || e); cutCache.delete(key); return null; });
  cutCache.set(key, { at: Date.now(), job });
  return job;
}

async function findDiscount(sessionId: string, t: DiscountTrip): Promise<VisitorDiscount | null> {
  if (!t.pickup || !t.dropoff || !(t.km > 0)) return null;
  const [visit] = await query<any>(
    `SELECT s.visitor_id, s.lat, s.lng, s.site,
            EXISTS (SELECT 1 FROM visitor_events e WHERE e.session_id = s.session_id AND e.type = 'discount_shown'
              AND e.occurred_at >= COALESCE((SELECT MAX(p.viewed_at) FROM visitor_pageviews p WHERE p.session_id = s.session_id AND p.path LIKE '%/ergebnisse%'), s.first_seen)) AS shown
       FROM visitor_sessions s WHERE s.session_id = ?`, [sessionId]);
  if (!visit?.visitor_id || visit.site) return null; // Partnerseite: dort gibt es diese Rabatte nicht
  const { computeRoutePrice } = await import('../routes/bookings'); // dynamisch: kein Import-Zyklus
  const est = await computeRoutePrice(asVisitor(visit), t.car, t.km, t.pickup, t.dropoff, undefined, undefined, undefined, undefined, {
    visitorId: visit.visitor_id, sessionId, autopilot: true, autopilotRead: true, discountShown: Number(visit.shown) === 1,
    pickupDatetime: t.date && t.time ? `${t.date}T${t.time.slice(0, 5)}` : null, tripType: t.roundtrip ? 'roundtrip' : 'oneway',
  });
  const d = est?.auto_discount;
  if (!d || !est?.auto_discount_id) return null;
  // Tarifboden oder Höchstbetrag kann den Abzug kleiner machen als den Prozentwert
  const value = d.type === 'percent' ? Math.min(Number(d.value), est.exact_price > 0 ? Math.ceil(d.amount / est.exact_price * 1e4) / 100 : 0) : Number(d.amount);
  return value > 0 ? { id: est.auto_discount_id, name: d.name, type: d.type, value, max: d.max_amount } : null;
}

/** Dasselbe für die Fahrt in der Adresszeile; null, solange kein Fahrzeug gewählt ist (dann steht der Rabatt schon in den gezeigten Preisen) */
export async function pathDiscount(sessionId: string, q: URLSearchParams): Promise<VisitorDiscount | null> {
  const car = q.get('vehicle');
  if (!car || !(Number(q.get('price')) > 0)) return null;
  return visitorDiscount(sessionId, {
    pickup: q.get('pickup') || '', dropoff: q.get('dropoff') || '', date: q.get('date'), time: q.get('time'),
    km: Number(q.get('distance_km')) || 0, car, roundtrip: q.get('trip_type') === 'roundtrip',
  });
}

const DAY = /^\d{4}-\d{2}-\d{2}$/, CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Prüft die Angaben einer Fahrtkarte; null = unvollständig oder unbrauchbar */
export function cleanTrip(v: any): LiveTrip | null {
  if (!v || typeof v !== 'object') return null;
  const text = (x: unknown) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, 300), num = (x: unknown) => Number(x) || 0;
  const roundtrip = !!v.roundtrip, t: LiveTrip = {
    pickup: text(v.pickup), dropoff: text(v.dropoff), date: String(v.date || ''), time: String(v.time || ''), passengers: Math.round(num(v.passengers)), distance_km: num(v.distance_km), duration: Math.round(num(v.duration)),
    roundtrip, return_date: roundtrip ? String(v.return_date || '') : null, return_time: roundtrip ? String(v.return_time || '') : null, anfahrt_km: num(v.anfahrt_km) > 0 ? num(v.anfahrt_km) : null,
  };
  const ok = t.pickup && t.dropoff && DAY.test(t.date) && CLOCK.test(t.time) && t.passengers >= 1 && t.passengers <= 20 && t.distance_km > 0 && t.distance_km < 5000 && t.duration >= 0
    && (!roundtrip || (DAY.test(t.return_date!) && CLOCK.test(t.return_time!)));
  return ok ? t : null;
}

export function readTrip(json: string | null | undefined): LiveTrip | null {
  if (!json) return null;
  try { return cleanTrip(JSON.parse(json)); } catch { return null; }
}

/** Derselbe Link, den die Suche auf der Startseite baut (SearchBar.tsx) */
export function tripPath(t: LiveTrip): string {
  const q = new URLSearchParams({ pickup: t.pickup, dropoff: t.dropoff, date: t.date, time: t.time, passengers: String(t.passengers), distance_km: String(t.distance_km), duration: String(t.duration), trip_type: t.roundtrip ? 'roundtrip' : 'oneway' });
  if (t.anfahrt_km) q.set('anfahrt_km', String(t.anfahrt_km));
  if (t.roundtrip) { q.set('return_date', t.return_date!); q.set('return_time', t.return_time!); }
  return `/ergebnisse?${q.toString()}`;
}
