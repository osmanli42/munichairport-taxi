// Fahrt für einen Besucher der Live-Seite: Streckenpreise aus derselben Rechnung wie /ergebnisse und die Fahrtkarte, die der Admin im Chat schickt.
import type { Request } from 'express';
import { query } from '../db';

export type LiveTrip = {
  pickup: string; dropoff: string; date: string; time: string; passengers: number; distance_km: number; duration: number;
  roundtrip: boolean; return_date: string | null; return_time: string | null; anfahrt_km: number | null;
};
export type CarPrice = { car: string; exact: number; roundtrip_discount: number; max_passengers: number | null };

/** Einfache Fahrt je Fahrzeug, ohne Maut, Anfahrt, PLZ-Zuschlag und ohne automatische Rabatte (die entscheidet erst die Seite des Kunden) */
export async function visitorPrices(sessionId: string, pickup: string, dropoff: string, km: number): Promise<CarPrice[]> {
  const [[visit], cars] = await Promise.all([
    query<any>('SELECT lat, lng FROM visitor_sessions WHERE session_id = ?', [sessionId]),
    query<any>('SELECT * FROM prices'),
  ]);
  const at = visit?.lat != null && visit?.lng != null ? { lat: Number(visit.lat), lng: Number(visit.lng) } : { lat: null, lng: null };
  const asVisitor = { headers: {}, ip: '', socket: { remoteAddress: '' }, query: {}, body: {}, cookies: {}, visitorGeo: at } as unknown as Request;
  const { computeRoutePrice } = await import('../routes/bookings'); // dynamisch: kein Import-Zyklus
  const one = async (c: any): Promise<CarPrice | null> => {
    const est = await computeRoutePrice(asVisitor, c.vehicle_type, km, pickup, dropoff, undefined, undefined, undefined, undefined, { skipAutoDiscount: true });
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
export function formPrice(q: URLSearchParams, off: Record<string, number>): number | null {
  const n = (k: string) => Number(q.get(k)) || 0, one = n('price'), usual = off[q.get('vehicle') || ''] || 5, cut = (k: string) => 1 - (q.get(k) != null ? n(k) : usual) / 100;
  if (!(one > 0)) return null;
  let sum = one;
  if (q.get('trip_type') === 'roundtrip') {
    const other = q.get('return_pickup') && q.get('return_dropoff') && n('return_price') > 0; // Rückfahrt mit eigenen Adressen
    sum = other ? one * cut('out_disc') + n('return_price') * cut('ret_disc') + n('return_anfahrt_cost') : one * 2 * (1 - usual / 100);
  }
  return Math.ceil((sum + n('anfahrt_cost')) * 2) / 2;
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
