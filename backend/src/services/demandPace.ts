// Auslastung eines Fahrtdatums für "Ruhiger-Tag"-Rabatte (Rabatte-Tab).
//
// Ein reiner Schwellenwert ("weniger als X Fahrten") taugt nicht: Kunden buchen meist
// 1–3 Tage vorher, also sieht jedes Datum in einer Woche leer aus. Verglichen wird daher
// wie im Revenue Management (Pickup/Pace): Fahrten, die für dieses Datum JETZT schon
// feststehen, gegen die Fahrten, die an den letzten gleichen Wochentagen mit demselben
// Vorlauf schon feststanden. pace = gebucht / erwartet.
//
// Gezählt werden Fahrten (Legs) wie im Dashboard: Buchungen (Hin- und Rückfahrt, ohne
// Stornos) plus reine Kalenderfahrten (calendar_rides.kind = 'ride' — Kopien von Buchungen
// und Nicht-Fahrten sind dort anders markiert, also nichts doppelt).

import crypto from 'crypto';
import { query } from '../db';
import { berlinDateSql, berlinNowSql } from '../utils/berlinTime';
import { AIRPORT_RE } from './calendarInvoice';
import { RE_CAL_CANCELLED } from './calendarRides';
import { DriveTimes, driveTimes } from './driveTimes';
import { PARTNER } from './dispoPlan';
import { assignCars, carsBusyDuring, Job } from './fleetPlan';
import { FlightRef, Landing, landings } from './flightLanding';
import { normalizeFlightNumber } from './flightStatus';

export interface DayPace {
  date: string; // YYYY-MM-DD
  booked: number; // Fahrten, die für dieses Datum jetzt feststehen
  expected: number; // Median der Vergleichstage mit gleichem Vorlauf
  pace: number | null; // booked / expected; null = kein belastbares Signal
  leadHours: number; // Vorlauf bis 00:00 des Datums (negativ = Tag läuft schon)
  samples: number[]; // Werte der Vergleichstage (neuester zuerst)
}

const HISTORY_WEEKS = 8;
const CACHE_MS = 5 * 60_000;
const SETTINGS_CACHE_MS = 30_000;

// Wanduhr-Strings ('YYYY-MM-DDTHH:MM') als Minuten rechnen — naiv über UTC, die eine
// Stunde Sommer-/Winterzeit-Versatz ist für den Vorlauf ohne Bedeutung.
const wall = (s: unknown) => String(s || '').replace(' ', 'T').slice(0, 16);
const wallMs = (w: string) => Date.parse(`${w.length === 10 ? `${w}T00:00` : w}:00Z`);
const msWall = (ms: number) => new Date(ms).toISOString().slice(0, 16);
const addDays = (date: string, n: number) => msWall(wallMs(date) + n * 86_400_000).slice(0, 10);

type DemandSettings = { enabled: boolean; minExpected: number; horizonDays: number; gapEnabled: boolean; leerEnabled: boolean; leerOwnCar: boolean; leerToAirport: boolean; capacityEnabled: boolean; capacityVehicles: number; capacityByCars: boolean; capacityWindow: number; rideMin: number; rideMinWork: number; workFrom: number; workTo: number };
let settingsCache: (DemandSettings & { at: number }) | null = null;

export async function demandSettings(): Promise<DemandSettings> {
  if (settingsCache && Date.now() - settingsCache.at < SETTINGS_CACHE_MS) return settingsCache;
  const rows = await query<{ setting_key: string; setting_value: string }>(
    `SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('demand_discount_enabled', 'demand_min_expected', 'demand_horizon_days', 'gap_discount_enabled', 'leer_discount_enabled', 'leer_own_car_only', 'leer_to_airport_only', 'auto_discount_capacity_enabled', 'auto_discount_capacity_vehicles', 'auto_discount_capacity_window', 'capacity_by_cars', 'capacity_ride_min', 'capacity_ride_min_work', 'capacity_work_from', 'capacity_work_to')`
  );
  const m = Object.fromEntries(rows.map(r => [r.setting_key, r.setting_value]));
  const num = (v: unknown, d: number) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
  settingsCache = {
    enabled: m.demand_discount_enabled === '1',
    gapEnabled: m.gap_discount_enabled === '1',
    leerEnabled: m.leer_discount_enabled === '1',
    leerOwnCar: m.leer_own_car_only !== '0',
    leerToAirport: m.leer_to_airport_only !== '0',
    minExpected: num(m.demand_min_expected, 2),
    horizonDays: num(m.demand_horizon_days, 14),
    capacityEnabled: m.auto_discount_capacity_enabled === '1',
    capacityVehicles: num(m.auto_discount_capacity_vehicles, 3),
    capacityByCars: m.capacity_by_cars !== '0', // aus = alte Zählung im Zeitfenster (Admin „Eski hesaba dön“)
    capacityWindow: num(m.auto_discount_capacity_window, 45),
    rideMin: num(m.capacity_ride_min, 105),
    rideMinWork: num(m.capacity_ride_min_work, 120),
    workFrom: num(m.capacity_work_from, 420),
    workTo: num(m.capacity_work_to, 1140),
    at: Date.now(),
  };
  return settingsCache;
}

export function invalidateDemandCache(): void {
  settingsCache = null;
  paceCache.clear();
  gapCache.clear();
  countCache.clear();
  historyCache = null;
}

// bookedAt = Berlin-Wanduhr; minute = Abholzeit als Minute des Tages (0–1439)
type Leg = { date: string; bookedAt: string; minute: number; km: number | null; driveMin: number | null; info: RideInfo; flight: FlightRef };
/** Für Admin-Simulation und Dispo; key = feste Kennung der Fahrt, ref = Buchungsnummer, null = reine Kalenderfahrt. */
export interface RideInfo { key: string; from: string | null; to: string | null; ref: string | null }
export const calendarRideKey = (uid: string, date: string) => `c${crypto.createHash('sha1').update(uid).digest('hex').slice(0, 24)}:${date}`;
const minuteOf = (w: string) => Number(w.slice(11, 13)) * 60 + Number(w.slice(14, 16));

// Alle Fahrten an den gegebenen Tagen, jeweils mit dem Zeitpunkt, ab dem sie feststanden.
async function legsOn(dates: string[]): Promise<Leg[]> {
  if (dates.length === 0) return [];
  const set = new Set(dates);
  const ph = dates.map(() => '?').join(',');
  const legs: Leg[] = [];

  const bookings = await query<{ pickup_datetime: string; return_datetime: string | null; trip_type: string; distance_km: string | null; return_distance_km: string | null; duration_minutes: number | null; return_duration_minutes: number | null; created_utc: string; id: number; flight_number: string | null; flight_info: string | null; return_flight_number: string | null;
    booking_number: string; pickup_address: string | null; dropoff_address: string | null; return_pickup_address: string | null; return_dropoff_address: string | null }>(
    `SELECT pickup_datetime, return_datetime, trip_type, distance_km, return_distance_km, duration_minutes, return_duration_minutes,
            id, booking_number, flight_number, flight_info, return_flight_number, pickup_address, dropoff_address, return_pickup_address, return_dropoff_address,
            DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_utc
       FROM bookings
      WHERE status != 'cancelled'
        AND (LEFT(REPLACE(pickup_datetime, ' ', 'T'), 10) IN (${ph})
             OR (trip_type = 'roundtrip' AND LEFT(REPLACE(return_datetime, ' ', 'T'), 10) IN (${ph})))`,
    [...dates, ...dates]
  );
  for (const b of bookings) {
    // created_at ist UTC → Berliner Wanduhr, damit alles in derselben Uhr verglichen wird
    const bookedAt = wall(berlinNowSql(new Date(b.created_utc)));
    const out = wall(b.pickup_datetime);
    // Bei „hin zum Flughafen und zurück“ prüft die Buchungsseite den Rückflug; ohne „→ MUC“ hat der Gast den Hinflug eingetragen
    const flight = { number: b.flight_number, info: b.flight_info };
    if (set.has(out.slice(0, 10))) legs.push({ date: out.slice(0, 10), bookedAt, minute: minuteOf(out), km: Number(b.distance_km) || null, driveMin: Number(b.duration_minutes) || null, flight,
      info: { key: `b${b.id}:out`, from: b.pickup_address, to: b.dropoff_address, ref: b.booking_number } });
    if (b.trip_type === 'roundtrip' && b.return_datetime) {
      const back = wall(b.return_datetime);
      if (set.has(back.slice(0, 10))) legs.push({ date: back.slice(0, 10), bookedAt, minute: minuteOf(back), km: Number(b.return_distance_km ?? b.distance_km) || null,
        driveMin: Number(b.return_duration_minutes ?? b.duration_minutes) || null, flight: b.return_flight_number ? { number: b.return_flight_number, info: null } : flight.info && !flight.info.includes('→ MUC') ? { number: null, info: null } : flight,
        info: { key: `b${b.id}:back`, from: b.return_pickup_address || b.dropoff_address, to: b.return_dropoff_address || b.pickup_address, ref: b.booking_number } });
    }
  }

  const cal = await query<{ uid: string; ride_time: string; entered_at: string | null; pickup_address: string | null; dropoff_address: string | null; location: string | null; summary: string | null }>(
    `SELECT uid, ride_time, entered_at, pickup_address, dropoff_address, location, summary FROM calendar_rides
      WHERE kind = 'ride' AND LEFT(ride_time, 10) IN (${ph})`,
    dates
  );
  for (const c of cal) {
    const rideTime = wall(c.ride_time);
    // Ältere Spiegelzeilen ohne Google-"created": typischer Vorlauf von einem Tag angenommen
    const bookedAt = c.entered_at ? wall(c.entered_at) : msWall(wallMs(rideTime) - 86_400_000);
    legs.push({ date: rideTime.slice(0, 10), bookedAt, minute: minuteOf(rideTime), km: null, driveMin: null, flight: { number: c.summary, info: null }, // Titel „LH 2309“
      info: { key: calendarRideKey(c.uid, rideTime.slice(0, 10)), from: c.pickup_address || c.location, to: c.dropoff_address, ref: null } });
  }
  return legs;
}

// ---- Tagesziel -------------------------------------------------------------------------------
const COUNT_CACHE_MS = 60_000;
const countCache = new Map<string, { n: number; at: number }>();

/**
 * Fahrten eines Tages, wie sie im Google Kalender stehen: Hin- und Rückfahrt einzeln, abgegebene
 * inklusive. Neue Web-Buchungen zählen sofort, auch wenn sie noch nicht eingetragen sind; im Kalender
 * mit ❌ markierte zählen nicht, auch wenn die Buchung im Admin noch offen ist.
 */
export async function ridesOnDay(date: string): Promise<number> {
  const hit = countCache.get(date);
  if (hit && Date.now() - hit.at < COUNT_CACHE_MS) return hit.n;
  const [legs, copies] = await Promise.all([legsOn([date]),
    query<{ booking_id: number; summary: string | null; location: string | null }>(
      `SELECT booking_id, summary, location FROM calendar_rides WHERE booking_id IS NOT NULL AND LEFT(ride_time, 10) = ?`, [date])]);
  const perBooking = new Map<string, number>();
  for (const l of legs) { const b = /^b(\d+):/.exec(l.info.key)?.[1]; if (b) perBooking.set(b, (perBooking.get(b) || 0) + 1); }
  let n = legs.length;
  for (const [id, count] of perBooking) {
    const own = copies.filter(c => String(c.booking_id) === id);
    const cancelled = own.filter(c => RE_CAL_CANCELLED.test(`${c.summary || ''}\n${c.location || ''}`)).length;
    // Verschobene Fahrt (alter Eintrag ❌, neuer daneben) bleibt gezählt
    n -= Math.min(cancelled, Math.max(0, count - (own.length - cancelled)));
  }
  countCache.set(date, { n, at: Date.now() });
  return n;
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const paceCache = new Map<string, { value: DayPace; at: number }>();

/**
 * Auslastung eines Fahrtdatums. Vergleichstage: die letzten 8 gleichen Wochentage vor
 * heute, jeweils mit demselben Vorlauf (Stand "so viele Stunden vor 00:00 des Tages").
 * Median statt Mittelwert, damit einzelne Ausreißerwochen (Oktoberfest, Messe) den
 * Maßstab nicht verschieben.
 */
export async function getDayPace(date: string): Promise<DayPace> {
  const hit = paceCache.get(date);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const { minExpected } = await demandSettings();
  const nowWall = wall(berlinNowSql());
  const today = berlinDateSql(0);
  const leadMs = wallMs(date) - wallMs(nowWall);

  // Vergleichstage: gleiche Wochentage strikt vor heute (dort ist das Ergebnis vollständig)
  const compare: string[] = [];
  let d = addDays(date, -7);
  while (d >= today) d = addDays(d, -7);
  for (let i = 0; i < HISTORY_WEEKS; i++, d = addDays(d, -7)) compare.push(d);

  const legs = await legsOn([date, ...compare]);
  const booked = legs.filter(l => l.date === date).length;
  const samples = compare.map(cd => {
    const cutoff = msWall(wallMs(cd) - leadMs);
    return legs.filter(l => l.date === cd && l.bookedAt <= cutoff).length;
  });
  const expected = median(samples);

  const value: DayPace = {
    date,
    booked,
    expected,
    pace: expected >= minExpected ? Math.round((booked / expected) * 100) / 100 : null,
    leadHours: Math.round(leadMs / 3_600_000),
    samples,
  };
  paceCache.set(date, { value, at: Date.now() });
  return value;
}

/**
 * Pace für ein Fahrtdatum innerhalb des Horizonts, sonst null (= kein Ruhiger-Tag-Rabatt).
 * Hauptschalter aus → immer null, alle Ruhiger-Tag-Regeln ruhen.
 */
export async function paceForTrip(date: string | null): Promise<number | null> {
  if (!date) return null;
  const { enabled, horizonDays } = await demandSettings();
  if (!enabled) return null;
  const today = berlinDateSql(0);
  if (date < today || date > berlinDateSql(horizonDays)) return null;
  return (await getDayPace(date)).pace;
}

/** Rabattierte Buchungen einer Regel für dasselbe Fahrtdatum (trip_date_max_uses). */
export async function ruleUsesOnTripDate(ruleId: number, date: string): Promise<number> {
  const rows = await query<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM bookings
      WHERE auto_discount_id = ? AND status != 'cancelled'
        AND LEFT(REPLACE(pickup_datetime, ' ', 'T'), 10) = ?`,
    [ruleId, date]
  );
  return Number(rows[0]?.cnt || 0);
}

// ---- Lücken im Tagesplan ("Boş saat") ---------------------------------------------------
// Grundlage ist der echte Plan des Tages (Buchungen + Kalender), nicht der Vergleich mit
// früheren Wochen: eine Abholzeit gilt als Lücke, wenn rundherum keine Fahrt eingetragen ist.

const GAP_CACHE_MS = 2 * 60_000; // kurz, damit eine neue Buchung die Lücke schnell schließt
const gapCache = new Map<string, { rides: Ride[]; at: number }>();
type Ride = Pick<Leg, 'minute' | 'km' | 'driveMin' | 'info' | 'flight'> & { drive: DriveTimes | null; partner: boolean };

/** Abholzeiten (Minute des Tages) aller Fahrten an einem Datum. */
export async function rideMinutesOn(date: string): Promise<number[]> {
  return (await ridesOn(date)).map(r => r.minute);
}

async function ridesOn(date: string): Promise<Ride[]> {
  const hit = gapCache.get(date);
  if (hit && Date.now() - hit.at < GAP_CACHE_MS) return hit.rides;
  const { rides, missing } = await readDay(date, 0);
  if (missing) void loadDriveTimes(date);
  return rides;
}

async function readDay(date: string, maxNew: number): Promise<{ rides: Ride[]; missing: number }> {
  const [legs, given] = await Promise.all([legsOn([date]),
    // Darf nie eine Preisanfrage stören (z. B. direkt nach dem Start, bevor die Tabelle angelegt ist)
    query<{ ride_key: string }>(`SELECT ride_key FROM dispo_plan WHERE ride_date = ? AND lane = ?`, [date, PARTNER])
      .catch(e => { console.error('[demandPace] dispo_plan:', e?.message || e); return []; })]);
  const partner = new Set(given.map(g => g.ride_key));
  const { rides: driven, missing } = await withDrive(legs, maxNew);
  const rides = driven.map(r => ({ ...r, partner: partner.has(r.info.key) })).sort((a, b) => a.minute - b.minute);
  gapCache.set(date, { rides, at: Date.now() });
  return { rides, missing };
}

/** Nach einer Änderung im Dispo-Tab. */
export function forgetDay(date: string): void { gapCache.delete(date); }

/** Dispo-Tab: Fahrten eines Tages mit echten Fahrzeiten, nach Abholzeit. */
export async function plannedRides(date: string, ask = true): Promise<{ job: Job; info: RideInfo; km: number | null; real: boolean; flight: string | null; landing: Landing | null }[]> {
  forgetDay(date); // immer der aktuelle Stand
  await ridesOn(date);
  await loading.get(date);
  const s = await demandSettings(), rides = (await ridesOn(date)).map(r => ({ ...r, dir: directionOf(r.info.from, r.info.to) }));
  const byAir = rides.filter(r => r.dir.fromAir), landed = new Map((await landings(date, byAir.map(r => ({ pickup: r.minute, flight: r.flight })), ask)).map((l, i) => [byAir[i], l]));
  return rides.map(r => ({ r, landing: landed.get(r) ?? null })).map(({ r, landing }) => ({
    job: jobOf(s, date, r, r.dir, { ...DRIVEN, exit: landing && !landing.odd ? Math.max(0, landing.out - r.minute) : 0 }), info: r.info, flight: r.dir.fromAir && normalizeFlightNumber(r.flight.number) ? r.flight.number : null, landing, km: r.km ?? r.drive?.km ?? null, real: !!r.drive,
  }));
}

async function withDrive<T extends Leg>(legs: T[], maxNew: number): Promise<{ rides: (T & { drive: DriveTimes | null })[]; missing: number }> {
  const { times, missing } = await driveTimes(legs.map(l => ({ from: l.info.from, to: l.info.to, minutes: l.driveMin })), maxNew);
  return { rides: legs.map((l, i) => ({ ...l, drive: times[i] })), missing };
}

// Fehlende Fahrzeiten bei Google holen: für Preisanfragen im Hintergrund, die Admin-Simulation wartet darauf.
const MAX_NEW_ROUTES = 40;
const loading = new Map<string, Promise<void>>();
function loadDriveTimes(date: string): Promise<void> {
  const running = loading.get(date);
  if (running) return running;
  const p = readDay(date, MAX_NEW_ROUTES).then(() => {}).catch(e => console.error('[demandPace] Fahrzeiten:', e?.message || e)).finally(() => loading.delete(date));
  loading.set(date, p);
  return p;
}

/**
 * Fahrten mit Abholzeit im Fenster [minute − window, minute + window]. Fenster, die über
 * Mitternacht reichen, schauen in den Vor- bzw. Folgetag.
 */
export async function ridesNear(date: string, minute: number, windowMin: number): Promise<number> {
  const from = minute - windowMin;
  const to = minute + windowMin;
  let n = (await rideMinutesOn(date)).filter(m => m >= from && m <= to).length;
  if (from < 0) n += (await rideMinutesOn(addDays(date, -1))).filter(m => m >= 1440 + from).length;
  if (to > 1439) n += (await rideMinutesOn(addDays(date, 1))).filter(m => m <= to - 1440).length;
  return n;
}

// ---- Freie Fahrzeuge -----------------------------------------------------------------------
// Eine Fahrt belegt ein Fahrzeug für Hin- UND Rückweg (München–Flughafen–München): ohne Verkehr
// 105 Min. (90 + Puffer), in der Arbeitszeit 120 Min. (Admin). Längere Strecken anteilig mehr. Sind die echten
// Fahrzeiten bekannt (driveTimes), gelten diese. Anschlussfahrten direkt vom Zielort aus: fleetPlan.
// Gezählt wird, wie viele Fahrzeuge unterwegs sind, während die neue Fahrt laufen würde.

const HISTORY_CACHE_MS = 10 * 60_000;
const ROUND_TRIP_KM = 45;  // bis zu dieser Strecke gilt die eingestellte Dauer
/** stop = Ein-/Aussteigen, Gepäck; exit = Warten auf Fluggäste ab der Abholzeit; traffic = Zuschlag auf Google-Zeiten (ohne Verkehr) in der Arbeitszeit. */
interface Pace { stop: number; exit: number; traffic: number }
// Belegung und Smart Rabatt: lieber zu viel als zu wenig Zeit, sonst gibt es Rabatt für Fahrten, die niemand fahren kann
const CAREFUL: Pace = { stop: 15, exit: 30, traffic: 1.15 };
// Dispo-Tab: an 493 Anschlüssen gemessen, die eigene Fahrer von Juni bis Dezember 2026 laut Kalender gefahren sind. Mit CAREFUL
// und Googles Prognose für schlechten Verkehr galten davon 96 als „zu spät“, so noch 44 (vermutlich ging es da früher los).
// Der Gast steht zur Abholzeit draußen; nur wenn der Flug dafür zu spät landet, kommt exit dazu (flightLanding.ts).
const DRIVEN: Pace = { stop: 5, exit: 0, traffic: 1.05 };
const FULL_RISK = 0.5;     // ab dieser Wahrscheinlichkeit füllen sich die Fahrzeuge auch ohne Rabatt
const isWeekend = (date: string) => [0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay());

export interface Direction { fromAir: boolean; toAir: boolean }
const TO_AIRPORT: Direction = { fromAir: false, toAir: true };
export const directionOf = (from: string | null, to: string | null): Direction => ({ fromAir: AIRPORT_RE.test(from || ''), toAir: AIRPORT_RE.test(to || '') });

const inWork = (s: DemandSettings, date: string, minute: number) => !isWeekend(date) && minute >= s.workFrom && minute < s.workTo;
/** Dispo-Tab: Zuschlag auf Google-Zeiten (ohne Verkehr) zu einer Uhrzeit. */
export async function trafficAt(date: string): Promise<(minute: number) => number> {
  const s = await demandSettings();
  return minute => (inWork(s, date, minute) ? DRIVEN.traffic : 1);
}

/** Dispo-Zeiten einer noch nicht gebuchten Fahrt; drive null = Google-Zeiten nicht bekannt. */
export const jobFor = async (date: string, trip: { minute: number; km: number | null; drive: DriveTimes | null }, dir: Direction): Promise<Job> => jobOf(await demandSettings(), date, trip, dir, DRIVEN);

function jobOf(s: DemandSettings, date: string, r: { minute: number; km: number | null; drive?: DriveTimes | null }, dir: Direction, pace = CAREFUL): Job {
  const work = inWork(s, date, r.minute);
  const f = work ? pace.traffic : 1;
  // Eingestellte Dauer = eine Strecke mit Gast, eine leer
  const half = ((work ? s.rideMinWork : s.rideMin) * Math.max(1, (r.km ?? 0) / ROUND_TRIP_KM) - CAREFUL.stop) / 2;
  const t = r.drive ? { approach: r.drive.approach * f, ride: r.drive.ride * f, back: r.drive.back * f }
    : dir.fromAir ? { approach: half, ride: half, back: 0 } : { approach: 0, ride: half, back: half };
  const latest = r.minute + (dir.fromAir ? pace.exit : 0);
  return { pickup: r.minute, latest, arrive: latest + pace.stop + t.ride, ...t, ...dir };
}
export const shift = (j: Job, by: number): Job => ({ ...j, pickup: j.pickup + by, latest: j.latest + by, arrive: j.arrive + by });

/** Eigene Fahrten rund um ein Datum (ohne die beim Partner; mit partner = true nur diese); Vor- und Folgetag zählen mit (Fahrten über Mitternacht). */
async function planAround(s: DemandSettings, date: string, partner = false): Promise<{ job: Job; ride: Ride }[]> {
  const days = await Promise.all([-1, 0, 1].map(async o => {
    const d = addDays(date, o);
    return (await ridesOn(d)).filter(r => r.partner === partner).map(ride => ({ ride, job: shift(jobOf(s, d, ride, directionOf(ride.info.from, ride.info.to)), o * 1440) }));
  }));
  return days.flat();
}

type HistoryLeg = Leg & { drive: DriveTimes | null };
let historyCache: { byDate: Map<string, HistoryLeg[]>; days: string[]; at: number } | null = null;
async function history() {
  if (historyCache && Date.now() - historyCache.at < HISTORY_CACHE_MS) return historyCache;
  const today = berlinDateSql(0);
  const days = Array.from({ length: HISTORY_WEEKS * 7 }, (_, i) => addDays(today, -1 - i));
  const byDate = new Map<string, HistoryLeg[]>();
  for (const l of (await withDrive(await legsOn(days), 0)).rides) byDate.set(l.date, [...(byDate.get(l.date) || []), l]);
  historyCache = { byDate, days, at: Date.now() };
  return historyCache;
}

/** Nur Admin-Simulation: gedachte Fahrten (Minute des Tages, zum Flughafen) und abweichende Fahrzeugzahl/Fahrtdauer. */
export interface OccupancySim { extra: number[]; override: Partial<Pick<DemandSettings, 'capacityVehicles' | 'rideMin' | 'rideMinWork'>>; direction?: Direction }
const extraJobs = (s: DemandSettings, date: string, sim?: OccupancySim) => (sim?.extra || []).map(minute => jobOf(s, date, { minute, km: null }, TO_AIRPORT));

/** start/end = Fahrzeug belegt; extra = Index in sim.extra; direct = vom letzten Ziel direkt zu dieser Fahrt; real = Zeiten von Google;
 *  given = im Dispo-Tab abgegeben: nur Anzeige (lane −1), belegt kein eigenes Fahrzeug. */
export interface SimulatedRide extends Omit<RideInfo, 'key'> {
  start: number; end: number; pickup: number; arrive: number; lane: number; direct: boolean; real: boolean; km: number | null; extra: number | null; given: boolean;
}

/** Zeitleiste der Simulation: alle Fahrten des Tages auf Fahrzeuge verteilt; lane ab Fahrzeugzahl = kein Fahrzeug frei. */
export async function simulatedRides(date: string, sim: OccupancySim): Promise<SimulatedRide[]> {
  const s = { ...(await demandSettings()), ...sim.override };
  const around = [-1, 0, 1].map(o => addDays(date, o));
  await Promise.all(around.map(ridesOn));
  await Promise.all(around.map(d => loading.get(d)));
  const all: { job: Job; ride: Ride | null; extra: number | null }[] = [
    ...(await planAround(s, date)).map(x => ({ ...x, extra: null })),
    ...extraJobs(s, date, sim).map((job, extra) => ({ job: { ...job, optional: true }, ride: null, extra })),
  ].filter(({ job }) => job.pickup - job.approach < 1440 && job.arrive + job.back > 0);
  const given = (await planAround(s, date, true)).filter(({ job }) => job.pickup >= 0 && job.pickup < 1440).map(({ job, ride }): SimulatedRide => ({
    start: job.pickup - job.approach, end: job.arrive + job.back, pickup: job.pickup, arrive: job.arrive, lane: -1, direct: false, real: !!ride.drive,
    km: ride.km ?? ride.drive?.km ?? null, extra: null, given: true, from: ride.info.from, to: ride.info.to, ref: ride.info.ref,
  }));
  return given.concat(assignCars(all.map(x => x.job), s.capacityVehicles).flatMap((row, lane) => row.map((i, k) => {
    const { job, ride, extra } = all[i];
    const before = k > 0 ? all[row[k - 1]].job : null;
    const after = k < row.length - 1 ? all[row[k + 1]].job : null;
    const direct = (a: Job, b: Job) => a.arrive + a.back > b.pickup - b.approach; // keine Zeit für den Umweg über München
    const chained = !!before && direct(before, job);
    return {
      start: chained ? before.arrive : job.pickup - job.approach,
      end: after && direct(job, after) ? job.arrive : job.arrive + job.back,
      pickup: job.pickup, arrive: job.arrive, lane, direct: chained, real: !!ride?.drive, km: ride?.km ?? ride?.drive?.km ?? null, extra, given: false,
      from: ride?.info.from ?? null, to: ride?.info.to ?? null, ref: ride?.info.ref ?? null,
    };
  })));
}

export interface Occupancy { busy: number; vehicles: number; full: boolean; risk: number; likelyFull: boolean }

/**
 * Belegung für eine neue Fahrt. busy = Fahrzeuge, die dann schon unterwegs sind.
 * risk = Anteil der letzten 8 Wochen (Mo–Fr bzw. Wochenende), an denen der heutige Plan plus die
 * Fahrten, die dort bei gleichem Vorlauf noch dazukamen, alle Fahrzeuge belegt hätte.
 */
export async function occupancyFor(date: string, minutes: { minute: number; km?: number | null }[], sim?: OccupancySim): Promise<Occupancy[]> {
  const s = { ...(await demandSettings()), ...sim?.override };
  const [real, h] = await Promise.all([planAround(s, date), history()]);
  const planned = [...real.map(x => x.job), ...extraJobs(s, date, sim)];
  const leadMs = wallMs(date) - wallMs(wall(berlinNowSql()));
  const similar = h.days.filter(d => isWeekend(d) === isWeekend(date)).map(d => {
    const cutoff = msWall(wallMs(d) - leadMs);
    return (h.byDate.get(d) || []).filter(l => l.bookedAt > cutoff).map(l => jobOf(s, d, l, directionOf(l.info.from, l.info.to)));
  });
  return minutes.map(({ minute, km }) => {
    const job = jobOf(s, date, { minute, km: km ?? null }, sim?.direction ?? TO_AIRPORT);
    const busy = carsBusyDuring(job, planned);
    const full = busy >= s.capacityVehicles;
    const risk = full ? 1 : similar.filter(later => carsBusyDuring(job, [...planned, ...later]) >= s.capacityVehicles).length / similar.length;
    return { busy, vehicles: s.capacityVehicles, full, risk, likelyFull: risk >= FULL_RISK };
  });
}

export async function occupancyAt(date: string, minute: number, km: number | null = null, direction: Direction = TO_AIRPORT): Promise<Occupancy> {
  return (await occupancyFor(date, [{ minute, km }], { extra: [], override: {}, direction }))[0];
}

/** Zeiten ohne Rabatt an einem Tag für den Admin, z. B. { full: ["07:00–08:30"], likely: [...] }. */
export async function occupancyRanges(date: string): Promise<{ date: string; full: string[]; likely: string[] }> {
  const slots = await occupancyFor(date, Array.from({ length: 48 }, (_, i) => ({ minute: i * 30 })));
  const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const ranges = (hit: (o: Occupancy) => boolean) => {
    const out: string[] = [];
    for (let i = 0; i < 48; i++) {
      if (!hit(slots[i]) || (i > 0 && hit(slots[i - 1]))) continue;
      let e = i;
      while (e < 47 && hit(slots[e + 1])) e++;
      out.push(e === i ? hhmm(i * 30) : `${hhmm(i * 30)}–${hhmm(e * 30)}`);
    }
    return out;
  };
  return { date, full: ranges(o => o.full), likely: ranges(o => !o.full && o.likelyFull) };
}
