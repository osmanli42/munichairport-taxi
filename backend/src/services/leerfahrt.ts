// Leerfahrt-Rabatt (Rabatte-Tab): Ein Auto wird dort frei, wo eine bereits geplante Fahrt
// endet (z. B. 08:00 Abholung am Flughafen → ~08:45 in Schwabing). Bucht jemand kurz danach
// in der Nähe dieses Ziels, fährt das Auto nicht leer zurück — dafür gibt es Rabatt.
//
// Grundlage: Buchungen (Hin- und Rückfahrt einzeln) + reine Kalenderfahrten. Adressen werden
// einmal geokodiert und in geo_cache gespeichert; im Preisaufruf werden nur gespeicherte
// Koordinaten benutzt (kein Google-Aufruf pro Kunde), ein Job füllt den Cache im Voraus.

import crypto from 'crypto';
import cron from 'node-cron';
import { query, run } from '../db';
import { berlinDateSql } from '../utils/berlinTime';
import { haversineKm } from '../utils/geo';
import { geocodeAddress } from '../routes/maps';
import { returnLeg } from '../utils/returnLeg';
import { calendarRideKey } from './demandPace';
import { lanesOfDay } from './dispo';
import { PARTNER } from './dispoPlan';

export type Coords = { lat: number; lng: number };

const wall = (s: unknown) => String(s || '').replace(' ', 'T').slice(0, 16);
const wallMs = (w: string) => Date.parse(`${w}:00Z`);
const msWall = (ms: number) => new Date(ms).toISOString().slice(0, 16);

// ---- Geocode-Cache -------------------------------------------------------------------------

const norm = (a: string) => a.trim().toLowerCase().replace(/\s+/g, ' ');
const keyOf = (a: string) => crypto.createHash('sha1').update(norm(a)).digest('hex');

/** Gespeicherte Koordinaten zu Adressen (ohne Google-Aufruf). Fehlende fehlen in der Map. */
export async function cachedCoords(addresses: string[]): Promise<Map<string, Coords>> {
  const out = new Map<string, Coords>();
  const uniq = [...new Set(addresses.filter(a => a && a.trim()))];
  if (uniq.length === 0) return out;
  const keys = uniq.map(keyOf);
  const rows = await query<{ addr_key: string; lat: number | null; lng: number | null }>(
    `SELECT addr_key, lat, lng FROM geo_cache WHERE addr_key IN (${keys.map(() => '?').join(',')})`, keys
  );
  const byKey = new Map(rows.map(r => [r.addr_key, r]));
  for (const a of uniq) {
    const r = byKey.get(keyOf(a));
    if (r && r.lat != null && r.lng != null) out.set(norm(a), { lat: Number(r.lat), lng: Number(r.lng) });
  }
  return out;
}

/** Koordinaten einer Adresse — aus dem Cache, sonst einmal geokodieren und merken. */
export async function geocodeCached(address: string | null | undefined): Promise<Coords | null> {
  if (!address || !address.trim()) return null;
  const hit = (await cachedCoords([address])).get(norm(address));
  if (hit) return hit;
  const [known] = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM geo_cache WHERE addr_key = ?`, [keyOf(address)]);
  if (Number(known?.n)) return null; // schon versucht, nicht auffindbar
  const c = await geocodeAddress(address);
  await run(
    `INSERT INTO geo_cache (addr_key, address, lat, lng) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE lat = VALUES(lat), lng = VALUES(lng)`,
    [keyOf(address), address.slice(0, 500), c?.lat ?? null, c?.lng ?? null]
  );
  return c;
}

// ---- Gebiete -------------------------------------------------------------------------------
// Bereich 'muenchen': nur Fahrten Flughafen → Stadt München, und die neue Abholung muss in der
// Stadt München liegen — andere Städte zählen nicht.

const AIRPORT: Coords = { lat: 48.3538, lng: 11.7861 };
const MARIENPLATZ: Coords = { lat: 48.1372, lng: 11.5756 };
const RE_AIRPORT = /flughafen|airport|\bmuc\b|terminal [12]/i;

export type LeerArea = 'muenchen' | null;

export function isAirport(address: string | null | undefined, c?: Coords | null): boolean {
  if (address && RE_AIRPORT.test(address)) return true;
  return !!c && haversineKm(c.lat, c.lng, AIRPORT.lat, AIRPORT.lng) <= 3;
}

/** Stadt München: PLZ 80331–81929; ohne PLZ in der Adresse höchstens 12 km vom Marienplatz. */
export function isMunichCity(address: string | null | undefined, c?: Coords | null): boolean {
  const plz = address?.match(/\b(\d{5})\b/)?.[1];
  if (plz) return Number(plz) >= 80331 && Number(plz) <= 81929;
  return !!c && haversineKm(c.lat, c.lng, MARIENPLATZ.lat, MARIENPLATZ.lng) <= 12;
}

/**
 * Wo darf das Auto frei werden: Stadt München oder höchstens endKm vom Marienplatz (z. B. Pullach,
 * Grünwald, Unterhaching) — auf dem Rückweg fährt es ohnehin durch die Stadt.
 */
export function isMunichArea(
  address: string | null | undefined, c: Coords | null | undefined, endKm: number, excludePlz: string[] = [],
): boolean {
  const plz = address?.match(/\b(\d{5})\b/)?.[1];
  if (plz && excludePlz.some(p => plz.startsWith(p))) return false;
  if (isMunichCity(address, c)) return true;
  return !!c && haversineKm(c.lat, c.lng, MARIENPLATZ.lat, MARIENPLATZ.lng) <= endKm;
}

export const DEFAULT_LEER_END_KM = 15;

/**
 * Orte im Umland, die nicht zählen (Rückweg führt nicht durch die Stadt): Dachau, Karlsfeld,
 * Unterschleißheim, Oberschleißheim. Gilt, solange die Regel keine eigene Liste hat.
 */
export const DEFAULT_LEER_EXCLUDE_PLZ = ['85221', '85757', '85716', '85764'];

/** Regelwert → PLZ-Liste: NULL = Standardliste, '' = keine Ausschlüsse. */
export function parsePlzList(v: string | null | undefined): string[] {
  if (v == null) return DEFAULT_LEER_EXCLUDE_PLZ;
  return v.split(/[\s,;]+/).map(s => s.trim()).filter(s => /^\d{2,5}$/.test(s));
}

// ---- Fahrten der nächsten Tage -------------------------------------------------------------

export interface PlannedLeg {
  key: string; // Kennung wie im Dispo-Tab (ride_key)
  start: string; // Abholzeit, Berliner Wanduhr 'YYYY-MM-DDTHH:MM'
  from: string;
  to: string;
  durationMin: number | null;
  label: string; // Kurzinfo für den Admin (Buchungsnummer oder Kalender)
}

async function legsBetween(fromDate: string, toDate: string): Promise<PlannedLeg[]> {
  const legs: PlannedLeg[] = [];
  const lo = `${fromDate}T00:00`;
  const hi = `${toDate}T23:59`;
  const bookings = await query<{ id: number; booking_number: string; pickup_address: string; dropoff_address: string;
    pickup_datetime: string; return_datetime: string | null; trip_type: string; duration_minutes: number | null;
    return_pickup_address: string | null; return_dropoff_address: string | null }>(
    `SELECT id, booking_number, pickup_address, dropoff_address, pickup_datetime, return_datetime, trip_type, duration_minutes,
            return_pickup_address, return_dropoff_address
       FROM bookings
      WHERE status != 'cancelled'
        AND (REPLACE(pickup_datetime, ' ', 'T') BETWEEN ? AND ?
             OR (trip_type = 'roundtrip' AND REPLACE(return_datetime, ' ', 'T') BETWEEN ? AND ?))`,
    [lo, hi, lo, hi]
  );
  for (const b of bookings) {
    const dur = b.duration_minutes != null ? Number(b.duration_minutes) : null;
    const out = wall(b.pickup_datetime);
    if (out >= lo && out <= hi) legs.push({ key: `b${b.id}:out`, start: out, from: b.pickup_address, to: b.dropoff_address, durationMin: dur, label: b.booking_number });
    if (b.trip_type === 'roundtrip' && b.return_datetime) {
      const back = wall(b.return_datetime);
      if (back >= lo && back <= hi) legs.push({ key: `b${b.id}:back`, start: back, from: returnLeg(b).from, to: returnLeg(b).to, durationMin: dur, label: `${b.booking_number} (Rück)` });
    }
  }
  const cal = await query<{ uid: string; ride_time: string; pickup_address: string | null; dropoff_address: string | null; summary: string | null }>(
    `SELECT uid, ride_time, pickup_address, dropoff_address, summary FROM calendar_rides
      WHERE kind = 'ride' AND ride_time BETWEEN ? AND ?`, [lo, hi]
  );
  for (const c of cal) {
    legs.push({ key: calendarRideKey(c.uid, wall(c.ride_time).slice(0, 10)), start: wall(c.ride_time), from: c.pickup_address || '', to: c.dropoff_address || '', durationMin: null,
      label: (c.summary || 'Kalender').trim().slice(0, 40) });
  }
  return legs.sort((a, b) => a.start.localeCompare(b.start));
}

// Fahrzeit ohne gespeicherte Dauer: Luftlinie × 1,35 bei ~60 km/h + 10 Min. Rangieren
function estimateMinutes(a: Coords | undefined, b: Coords | undefined): number {
  if (!a || !b) return 45;
  return Math.round((haversineKm(a.lat, a.lng, b.lat, b.lng) * 1.35) / 60 * 60 + 10);
}

export interface Vacancy {
  leg: PlannedLeg;
  at: Coords; // wo das Auto frei wird (Ziel der Fahrt)
  freeAt: string; // geschätzte Ankunft (Wanduhr)
  usedBy: PlannedLeg | null; // eine bereits geplante Fahrt nutzt das freie Auto schon
}

const legCache = new Map<string, { legs: PlannedLeg[]; at: number }>();
const LEG_CACHE_MS = 2 * 60_000;

async function legsCached(fromDate: string, toDate: string): Promise<PlannedLeg[]> {
  const k = `${fromDate}|${toDate}`;
  const hit = legCache.get(k);
  if (hit && Date.now() - hit.at < LEG_CACHE_MS) return hit.legs;
  const legs = await legsBetween(fromDate, toDate);
  legCache.set(k, { legs, at: Date.now() });
  return legs;
}

export function invalidateLeerCache(): void { legCache.clear(); }

/**
 * Freie Autos rund um ein Datum. Eine Fahrt am Vortag kann ein Auto erst nach Mitternacht
 * freigeben, daher wird ab dem Vortag gelesen. Als "schon genutzt" gilt ein freies Auto, wenn
 * eine andere geplante Fahrt nahe am Ziel innerhalb von beforeMin nach der Ankunft startet.
 */
export async function vacanciesAround(
  date: string, radiusKm: number, beforeMin: number, area: LeerArea = null, endKm: number = DEFAULT_LEER_END_KM,
  excludePlz: string[] = DEFAULT_LEER_EXCLUDE_PLZ,
): Promise<Vacancy[]> {
  const prev = msWall(wallMs(`${date}T00:00`) - 86_400_000).slice(0, 10);
  const legs = await legsCached(prev, date);
  const coords = await cachedCoords(legs.flatMap(l => [l.from, l.to]));
  const c = (a: string) => coords.get(norm(a || ''));
  const out: Vacancy[] = [];
  for (const leg of legs) {
    const at = c(leg.to);
    if (!at) continue;
    // München-Modus: nur Flughafen → München (Stadt oder nahes Umland) zählt als freies Auto
    if (area === 'muenchen' && !(isAirport(leg.from, c(leg.from)) && isMunichArea(leg.to, at, endKm, excludePlz))) continue;
    const dur = leg.durationMin ?? estimateMinutes(c(leg.from), at);
    const freeMs = wallMs(leg.start) + dur * 60_000;
    const freeAt = msWall(freeMs);
    const usedBy = legs.find(o => {
      if (o === leg) return false;
      const t = wallMs(o.start);
      if (t < freeMs || t > freeMs + beforeMin * 60_000) return false;
      const p = c(o.from);
      return !!p && haversineKm(p.lat, p.lng, at.lat, at.lng) <= radiusKm;
    }) ?? null;
    out.push({ leg, at, freeAt, usedBy });
  }
  return out;
}

/**
 * Passt eine neue Abholung (Ort + Zeit) zu einem freien, noch ungenutzten Auto?
 * Fenster: [Ankunft + afterMin, Ankunft + beforeMin], Abstand ≤ radiusKm.
 * toAirportOnly: im München-Modus nur, wenn die neue Fahrt zum Flughafen geht (sonst spart sie keinen Rückweg).
 * ownCarOnly: nur Autos, die laut Dispo-Plan uns gehören. Partnerfahrten und Fahrten ohne Auto machen
 * in München kein Auto frei. Ist der Plan nicht rechtzeitig da, gibt es keinen Treffer.
 */
export async function leerMatch(params: {
  pickup: Coords; pickupAddress?: string | null; pickupWall: string; radiusKm: number; afterMin: number; beforeMin: number;
  area?: LeerArea; endKm?: number; excludePlz?: string[];
  dropoffAddress?: string | null; toAirportOnly?: boolean; ownCarOnly?: boolean;
}): Promise<Vacancy | null> {
  // München-Modus: die neue Abholung muss selbst in der Stadt München liegen
  if (params.area === 'muenchen' && !isMunichCity(params.pickupAddress, params.pickup)) return null;
  if (params.area === 'muenchen' && params.toAirportOnly && !isAirport(params.dropoffAddress)) return null;
  const date = params.pickupWall.slice(0, 10);
  const t = wallMs(params.pickupWall);
  const vac = await vacanciesAround(date, params.radiusKm, params.beforeMin, params.area ?? null, params.endKm ?? DEFAULT_LEER_END_KM,
    params.excludePlz ?? DEFAULT_LEER_EXCLUDE_PLZ);
  const fits = vac.filter(v => {
    if (v.usedBy) return false;
    const free = wallMs(v.freeAt);
    if (t < free + params.afterMin * 60_000 || t > free + params.beforeMin * 60_000) return false;
    return haversineKm(v.at.lat, v.at.lng, params.pickup.lat, params.pickup.lng) <= params.radiusKm;
  });
  if (!params.ownCarOnly) return fits[0] ?? null;
  for (const v of fits) if (await carOf(v.leg, PLAN_WAIT_MS) === 'own') return v;
  return null;
}

const PLAN_WAIT_MS = 2500; // so lange darf eine Preisanfrage höchstens auf den Tagesplan warten

export type LeerCar = 'own' | 'partner' | 'none' | 'unknown';
/** Wer fährt diese Fahrt laut Dispo-Tab? */
export async function carOf(leg: PlannedLeg, waitMs: number): Promise<LeerCar> {
  const lane = (await lanesOfDay(leg.start.slice(0, 10), waitMs))?.get(leg.key);
  if (lane === undefined) return 'unknown';
  return lane >= 0 ? 'own' : lane === PARTNER ? 'partner' : 'none';
}

// ---- Cache im Voraus füllen ----------------------------------------------------------------

const WARM_DAYS = 4;
const WARM_MAX_PER_RUN = 60;

export async function warmGeoCache(): Promise<number> {
  const legs = await legsBetween(berlinDateSql(-1), berlinDateSql(WARM_DAYS));
  const addrs = [...new Set(legs.flatMap(l => [l.from, l.to]).filter(a => a && a.trim()))];
  if (addrs.length === 0) return 0;
  const keys = addrs.map(keyOf);
  const known = new Set((await query<{ addr_key: string }>(
    `SELECT addr_key FROM geo_cache WHERE addr_key IN (${keys.map(() => '?').join(',')})`, keys
  )).map(r => r.addr_key));
  let n = 0;
  for (const a of addrs) {
    if (known.has(keyOf(a))) continue;
    if (n >= WARM_MAX_PER_RUN) break;
    await geocodeCached(a);
    n++;
  }
  return n;
}

export function startLeerfahrtJob(): void {
  setTimeout(() => { warmGeoCache().catch(e => console.error('[leerfahrt] warm failed:', e?.message)); }, 60_000);
  // Kurz nach dem Kalender-Abgleich (alle 15 Minuten) neue Adressen geokodieren
  cron.schedule('5,20,35,50 * * * *', () => {
    warmGeoCache().catch(e => console.error('[leerfahrt] warm failed:', e?.message));
  });
}
