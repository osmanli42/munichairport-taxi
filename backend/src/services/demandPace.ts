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

import { query } from '../db';
import { berlinDateSql, berlinNowSql } from '../utils/berlinTime';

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

type DemandSettings = { enabled: boolean; minExpected: number; horizonDays: number; gapEnabled: boolean; leerEnabled: boolean; capacityEnabled: boolean; capacityVehicles: number; capacityByCars: boolean; capacityWindow: number; rideMin: number; rideMinWork: number; workFrom: number; workTo: number };
let settingsCache: (DemandSettings & { at: number }) | null = null;

export async function demandSettings(): Promise<DemandSettings> {
  if (settingsCache && Date.now() - settingsCache.at < SETTINGS_CACHE_MS) return settingsCache;
  const rows = await query<{ setting_key: string; setting_value: string }>(
    `SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('demand_discount_enabled', 'demand_min_expected', 'demand_horizon_days', 'gap_discount_enabled', 'leer_discount_enabled', 'auto_discount_capacity_enabled', 'auto_discount_capacity_vehicles', 'auto_discount_capacity_window', 'capacity_by_cars', 'capacity_ride_min', 'capacity_ride_min_work', 'capacity_work_from', 'capacity_work_to')`
  );
  const m = Object.fromEntries(rows.map(r => [r.setting_key, r.setting_value]));
  const num = (v: unknown, d: number) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
  settingsCache = {
    enabled: m.demand_discount_enabled === '1',
    gapEnabled: m.gap_discount_enabled === '1',
    leerEnabled: m.leer_discount_enabled === '1',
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
  historyCache = null;
}

// bookedAt = Berlin-Wanduhr; minute = Abholzeit als Minute des Tages (0–1439)
type Leg = { date: string; bookedAt: string; minute: number; km: number | null; info: RideInfo };
/** Nur für die Anzeige in der Admin-Simulation; ref = Buchungsnummer, null = reine Kalenderfahrt. */
export interface RideInfo { from: string | null; to: string | null; ref: string | null }
const minuteOf = (w: string) => Number(w.slice(11, 13)) * 60 + Number(w.slice(14, 16));

// Alle Fahrten an den gegebenen Tagen, jeweils mit dem Zeitpunkt, ab dem sie feststanden.
async function legsOn(dates: string[]): Promise<Leg[]> {
  if (dates.length === 0) return [];
  const set = new Set(dates);
  const ph = dates.map(() => '?').join(',');
  const legs: Leg[] = [];

  const bookings = await query<{ pickup_datetime: string; return_datetime: string | null; trip_type: string; distance_km: string | null; return_distance_km: string | null; created_utc: string;
    booking_number: string; pickup_address: string | null; dropoff_address: string | null; return_pickup_address: string | null; return_dropoff_address: string | null }>(
    `SELECT pickup_datetime, return_datetime, trip_type, distance_km, return_distance_km,
            booking_number, pickup_address, dropoff_address, return_pickup_address, return_dropoff_address,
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
    if (set.has(out.slice(0, 10))) legs.push({ date: out.slice(0, 10), bookedAt, minute: minuteOf(out), km: Number(b.distance_km) || null,
      info: { from: b.pickup_address, to: b.dropoff_address, ref: b.booking_number } });
    if (b.trip_type === 'roundtrip' && b.return_datetime) {
      const back = wall(b.return_datetime);
      if (set.has(back.slice(0, 10))) legs.push({ date: back.slice(0, 10), bookedAt, minute: minuteOf(back), km: Number(b.return_distance_km ?? b.distance_km) || null,
        info: { from: b.return_pickup_address || b.dropoff_address, to: b.return_dropoff_address || b.pickup_address, ref: b.booking_number } });
    }
  }

  const cal = await query<{ ride_time: string; entered_at: string | null; pickup_address: string | null; dropoff_address: string | null; location: string | null }>(
    `SELECT ride_time, entered_at, pickup_address, dropoff_address, location FROM calendar_rides
      WHERE kind = 'ride' AND LEFT(ride_time, 10) IN (${ph})`,
    dates
  );
  for (const c of cal) {
    const rideTime = wall(c.ride_time);
    // Ältere Spiegelzeilen ohne Google-"created": typischer Vorlauf von einem Tag angenommen
    const bookedAt = c.entered_at ? wall(c.entered_at) : msWall(wallMs(rideTime) - 86_400_000);
    legs.push({ date: rideTime.slice(0, 10), bookedAt, minute: minuteOf(rideTime), km: null,
      info: { from: c.pickup_address || c.location, to: c.dropoff_address, ref: null } });
  }
  return legs;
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
type Ride = { minute: number; km: number | null; info: RideInfo };

/** Abholzeiten (Minute des Tages) aller Fahrten an einem Datum. */
export async function rideMinutesOn(date: string): Promise<number[]> {
  return (await ridesOn(date)).map(r => r.minute);
}

async function ridesOn(date: string): Promise<Ride[]> {
  const hit = gapCache.get(date);
  if (hit && Date.now() - hit.at < GAP_CACHE_MS) return hit.rides;
  const rides = (await legsOn([date])).map(l => ({ minute: l.minute, km: l.km, info: l.info })).sort((a, b) => a.minute - b.minute);
  gapCache.set(date, { rides, at: Date.now() });
  return rides;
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
// 105 Min. (90 + Puffer), in der Arbeitszeit 120 Min. (Admin). Längere Strecken anteilig mehr. Gezählt wird,
// wie viele Fahrzeuge gleichzeitig unterwegs sind, während die neue Fahrt laufen würde.

const HISTORY_CACHE_MS = 10 * 60_000;
const ROUND_TRIP_KM = 45; // bis zu dieser Strecke gilt die eingestellte Dauer
const FULL_RISK = 0.3;    // ab dieser Wahrscheinlichkeit füllen sich die Fahrzeuge auch ohne Rabatt
const isWeekend = (date: string) => [0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay());

type Busy = [start: number, end: number]; // Minuten ab 00:00 des Fahrttags

function busyTime(s: DemandSettings, date: string, minute: number, km: number | null): number {
  const work = !isWeekend(date) && minute >= s.workFrom && minute < s.workTo;
  return (work ? s.rideMinWork : s.rideMin) * Math.max(1, (km ?? 0) / ROUND_TRIP_KM);
}

/** Höchste Zahl gleichzeitig belegter Fahrzeuge im Zeitraum [from, to). */
export function peakBusy(rides: Busy[], from: number, to: number): number {
  const hits = rides.filter(([a, b]) => a < to && b > from);
  return Math.max(0, ...hits.map(([a]) => Math.max(a, from)).map(p => hits.filter(([a, b]) => a <= p && b > p).length));
}

/** Belegungen rund um ein Datum; Vor- und Folgetag zählen mit (Fahrten über Mitternacht). */
async function busyAround(s: DemandSettings, date: string): Promise<Busy[]> {
  return (await ridesAround(s, date)).map(r => [r.start, r.end]);
}

export interface SimulatedRide extends RideInfo { start: number; end: number; km: number | null }

async function ridesAround(s: DemandSettings, date: string): Promise<SimulatedRide[]> {
  const days = await Promise.all([-1, 0, 1].map(async o => {
    const d = addDays(date, o);
    return (await ridesOn(d)).map((r): SimulatedRide => ({ start: o * 1440 + r.minute, end: o * 1440 + r.minute + busyTime(s, d, r.minute, r.km), km: r.km, ...r.info }));
  }));
  return days.flat();
}

let historyCache: { byDate: Map<string, Leg[]>; days: string[]; at: number } | null = null;
async function history() {
  if (historyCache && Date.now() - historyCache.at < HISTORY_CACHE_MS) return historyCache;
  const today = berlinDateSql(0);
  const days = Array.from({ length: HISTORY_WEEKS * 7 }, (_, i) => addDays(today, -1 - i));
  const byDate = new Map<string, Leg[]>();
  for (const l of await legsOn(days)) byDate.set(l.date, [...(byDate.get(l.date) || []), l]);
  historyCache = { byDate, days, at: Date.now() };
  return historyCache;
}

/** Nur Admin-Simulation: gedachte Fahrten (Minute des Tages) und abweichende Fahrzeugzahl/Fahrtdauer. */
export interface OccupancySim { extra: number[]; override: Partial<Pick<DemandSettings, 'capacityVehicles' | 'rideMin' | 'rideMinWork'>> }
const extraBusy = (s: DemandSettings, date: string, sim?: OccupancySim) => (sim?.extra || []).map((m): Busy => [m, m + busyTime(s, date, m, null)]);

/** Belegungen des Tages für die Zeitleiste der Simulation: echte Fahrten und gedachte (Reihenfolge wie sim.extra). */
export async function simulatedRides(date: string, sim: OccupancySim): Promise<{ real: SimulatedRide[]; extra: Busy[] }> {
  const s = { ...(await demandSettings()), ...sim.override };
  return { real: (await ridesAround(s, date)).filter(r => r.start < 1440 && r.end > 0), extra: extraBusy(s, date, sim) };
}

export interface Occupancy { busy: number; vehicles: number; full: boolean; risk: number; likelyFull: boolean }

/**
 * Belegung für eine neue Fahrt. busy = Fahrzeuge, die dann schon unterwegs sind.
 * risk = Anteil der letzten 8 Wochen (Mo–Fr bzw. Wochenende), an denen der heutige Plan plus die
 * Fahrten, die dort bei gleichem Vorlauf noch dazukamen, alle Fahrzeuge belegt hätte.
 */
export async function occupancyFor(date: string, minutes: { minute: number; km?: number | null }[], sim?: OccupancySim): Promise<Occupancy[]> {
  const s = { ...(await demandSettings()), ...sim?.override };
  const [real, h] = await Promise.all([busyAround(s, date), history()]);
  const planned = [...real, ...extraBusy(s, date, sim)];
  const leadMs = wallMs(date) - wallMs(wall(berlinNowSql()));
  const similar = h.days.filter(d => isWeekend(d) === isWeekend(date)).map(d => {
    const cutoff = msWall(wallMs(d) - leadMs);
    return (h.byDate.get(d) || []).filter(l => l.bookedAt > cutoff).map((l): Busy => [l.minute, l.minute + busyTime(s, d, l.minute, l.km)]);
  });
  return minutes.map(({ minute, km }) => {
    const end = minute + busyTime(s, date, minute, km ?? null);
    const busy = peakBusy(planned, minute, end);
    const full = busy >= s.capacityVehicles;
    const risk = full ? 1 : similar.filter(later => peakBusy([...planned, ...later], minute, end) >= s.capacityVehicles).length / similar.length;
    return { busy, vehicles: s.capacityVehicles, full, risk, likelyFull: risk >= FULL_RISK };
  });
}

export async function occupancyAt(date: string, minute: number, km: number | null = null): Promise<Occupancy> {
  return (await occupancyFor(date, [{ minute, km }]))[0];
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
