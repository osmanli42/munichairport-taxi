// Dispo-Tab: Tagesplan mit festen Entscheidungen des Admins (dispo_plan). Ändert keine Buchung und verschickt nichts;
// an den Partner gegebene Fahrten zählen nicht mehr als eigenes Fahrzeug (auch nicht beim Smart Rabatt).
import { query, run } from '../db';
import { berlinDateSql, berlinNowSql } from '../utils/berlinTime';
import { calendarRideKey, demandSettings, forgetDay, plannedRides, trafficAt } from './demandPace';
import { Day, driveRow, leastLate, OPEN, PARTNER, planDay, transferBounds } from './dispoPlan';
import { BASE, pairMinutes } from './driveTimes';
import { Job } from './fleetPlan';
import { loadCostSettings } from './netEarnings';
import { asksThisMonth, Count, MONTH_LIMIT, trafficMinutes } from './trafficTimes';

type Detail = { name: string | null; vehicle: string | null; passengers: number | null; flight: string | null; price: number | null };
const NOBODY: Detail = { name: null, vehicle: null, passengers: null, flight: null, price: null };
type Planned = Awaited<ReturnType<typeof plannedRides>>;

async function detailsOf(date: string, keys: string[]): Promise<Map<string, Detail>> {
  const out = new Map<string, Detail>();
  const ids = [...new Set(keys.filter(k => k.startsWith('b')).map(k => Number(k.slice(1).split(':')[0])))];
  const [rows, calendar] = await Promise.all([
    ids.length ? query<any>(`SELECT id, name, vehicle_type, passengers, flight_number, return_flight_number, trip_type, price, return_price FROM bookings WHERE id IN (${ids.map(() => '?').join(',')})`, ids) : [],
    keys.some(k => k.startsWith('c')) ? query<{ uid: string; price: string | null }>(`SELECT uid, price FROM calendar_rides WHERE kind = 'ride' AND LEFT(ride_time, 10) = ?`, [date]) : [],
  ]);
  for (const r of rows) {
    const d = { name: r.name, vehicle: r.vehicle_type, passengers: r.passengers };
    const total = Number(r.price) || null;
    const back = r.trip_type !== 'roundtrip' || !total ? null : Number(r.return_price) || total / 2;
    out.set(`b${r.id}:out`, { ...d, flight: r.flight_number || null, price: total && total - (back ?? 0) });
    out.set(`b${r.id}:back`, { ...d, flight: r.return_flight_number || null, price: back });
  }
  for (const c of calendar) out.set(calendarRideKey(c.uid, date), { ...NOBODY, price: Number(c.price) || null });
  return out;
}

async function setting(key: string): Promise<unknown[]> {
  const [row] = await query<{ setting_value: string }>(`SELECT setting_value FROM settings WHERE setting_key = ?`, [key]);
  try { const v = JSON.parse(row?.setting_value || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
const saveSetting = (key: string, value: unknown[]) =>
  run(`INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`, [key, JSON.stringify(value)]);

const MAX_NEW_DIRECT = 40;  // neue Google-Abfragen je Aufruf; jedes Paar wird nur einmal gefragt
const LOOK_AHEAD = 240;     // liegt mehr dazwischen, fährt der Wagen ohnehin zurück
const NEAR_MISS = 30;       // auch knapp unmögliche Anschlüsse messen, damit „x dk bekler“ stimmt

/** Fahrzeiten der Fahrten mit Googles Prognose für die jeweilige Abfahrt; was fehlt, bleibt bei der Zeit ohne Verkehr plus Zuschlag. */
async function withTraffic(date: string, rides: Planned, count: Count): Promise<Job[]> {
  const stop = (j: Job) => j.arrive - j.latest - j.ride;
  const there = await trafficMinutes(date, rides.flatMap(({ job: j, info }) => [
    { from: BASE, to: info.from, minute: j.pickup - j.approach },
    { from: info.from, to: info.to, minute: j.latest + stop(j) },
  ]), count);
  const jobs = rides.map(({ job: j }, i): Job => {
    const ride = there[2 * i + 1] ?? j.ride;
    return { ...j, approach: there[2 * i] ?? j.approach, ride, arrive: j.latest + stop(j) + ride };
  });
  const back = await trafficMinutes(date, rides.map(({ info }, i) => ({ from: info.to, to: BASE, minute: jobs[i].arrive })), count);
  return jobs.map((j, i) => ({ ...j, back: back[i] ?? j.back }));
}

/** Leerfahrten zwischen allen Fahrten: direkt gemessen, wo die schon bekannten Zeiten die Frage nicht entscheiden. */
async function emptyLegs(date: string, rides: Planned, jobs: Job[], count: Count | null): Promise<number[][]> {
  const bounds = jobs.map(a => jobs.map(b => transferBounds(a, b)));
  const go = bounds.map(row => row.map(b => b.high));
  const near = jobs.flatMap((a, i) => jobs.flatMap((b, k) => {
    const room = b.latest - a.arrive;
    return k > i && !(a.toAir && b.fromAir) && bounds[i][k].low * 0.9 <= room + NEAR_MISS && room <= LOOK_AHEAD ? [{ i, k, room }] : [];
  })).sort((x, y) => x.room - y.room);
  const forecast = count ? await trafficMinutes(date, near.map(({ i, k }) => ({ from: rides[i].info.to, to: rides[k].info.from, minute: jobs[i].arrive })), count) : near.map(() => null);
  near.forEach(({ i, k }, n) => { go[i][k] = forecast[n] ?? go[i][k]; });
  const ask = near.filter(({ i, k }, n) => forecast[n] === null && bounds[i][k].high - bounds[i][k].low >= 5);
  const [minutes, traffic] = await Promise.all([pairMinutes(ask.map(({ i, k }) => [rides[i].info.to, rides[k].info.from]), MAX_NEW_DIRECT), trafficAt(date)]);
  ask.forEach(({ i, k }, n) => { const m = minutes[n]; if (m !== null) go[i][k] = m * traffic(jobs[i].arrive); });
  return go;
}

const KM_PRICE = 2.4, MIN_PRICE = 40; // Schätzung für Kalenderfahrten ohne Preis
const needsVan = (d: Detail) => d.vehicle === 'van' || d.vehicle === 'grossraumtaxi' || (d.passengers ?? 0) > 4;

export async function dispoDay(date: string) {
  const [{ capacityVehicles: cars }, rides, cost] = await Promise.all([demandSettings(), plannedRides(date), loadCostSettings()]);
  const count: Count | null = (await setting('dispo_traffic'))[0] === false ? null : { known: 0, total: 0 };
  const jobs = count ? await withTraffic(date, rides, count) : rides.map(r => r.job);
  const [saved, details, names, vans, go] = await Promise.all([
    query<{ ride_key: string; lane: number }>(`SELECT ride_key, lane FROM dispo_plan WHERE ride_date = ?`, [date]),
    detailsOf(date, rides.map(r => r.info.key)), setting('dispo_car_names'), setting('dispo_car_vans'), emptyLegs(date, rides, jobs, count),
  ]);
  const laneOf = new Map(saved.map(s => [s.ride_key, Number(s.lane)]));
  const who = rides.map(r => details.get(r.info.key) ?? NOBODY);
  const day: Day = {
    jobs, go, van: who.map(needsVan), vanCar: Array.from({ length: cars }, (_, c) => vans[c] !== false),
    worth: rides.map((r, i) => (who[i].price ?? Math.max(MIN_PRICE, (r.km ?? 0) * KM_PRICE)) * (1 - cost.driverPct / 100) - (r.km ?? 0) * (cost.lPer100 / 100) * cost.eurPerL),
  };
  // Fester Wagen, den es nach einer kleineren Fahrzeugzahl nicht mehr gibt → wieder frei planen
  const fixed = new Map(rides.flatMap((r, i): [number, number][] => { const l = laneOf.get(r.info.key); return l !== undefined && l < cars ? [[i, l]] : []; }));
  const { lanes } = planDay(day, fixed);
  const stops = new Map<number, ReturnType<typeof driveRow>[number]>();
  for (let c = 0; c < cars; c++) {
    const row = jobs.map((_, i) => i).filter(i => lanes[i] === c); // rides sind nach Abholzeit sortiert
    driveRow(day, row).forEach((s, k) => stops.set(row[k], s));
  }
  const nextOf = (i: number) => lanes.findIndex((l, k) => k > i && l === lanes[i]);
  return {
    date, cars: Array.from({ length: cars }, (_, i) => String(names[i] || `Araç ${i + 1}`)), vans: day.vanCar, now: date === berlinDateSql(0) ? minuteNow() : null,
    traffic: count && { ...count, asks: await asksThisMonth(), limit: MONTH_LIMIT },
    rides: rides.map((r, i) => {
      const j = jobs[i], s = stops.get(i);
      const before = s?.direct && i > 0 ? lanes.lastIndexOf(lanes[i], i - 1) : -1;
      const next = s ? nextOf(i) : -1;
      const free = s?.free ?? j.arrive;
      return {
        key: r.info.key, ref: r.info.ref, from: r.info.from, to: r.info.to, km: r.km, real: r.real, ...who[i],
        lane: lanes[i], fixed: fixed.has(i), wrongCar: lanes[i] >= 0 && day.van[i] && !day.vanCar[lanes[i]],
        pickup: j.pickup, arrive: free,
        start: before >= 0 ? stops.get(before)!.free : j.pickup - j.approach,
        end: next >= 0 && stops.get(next)!.direct ? free : free + j.back,
        slack: s?.slack == null ? null : Math.round(s.slack), late: Math.round(s?.late ?? 0), direct: !!s?.direct,
        alternative: lanes[i] === OPEN ? leastLate(day, lanes, i) : null,
      };
    }),
  };
}
const minuteNow = () => { const n = berlinNowSql(); return Number(n.slice(11, 13)) * 60 + Number(n.slice(14, 16)); };

// ---- Für den Leerfahrt-Rabatt: welche Fahrten fährt ein eigenes Auto? ----
const OWN_CACHE_MS = 3 * 60_000;
const ownRides = new Map<string, { lanes: Promise<Map<string, number>>; at: number }>();

/**
 * Zeile je Fahrt (ride_key) wie im Dispo-Tab: 0… = eigenes Auto, OPEN = kein Auto, PARTNER.
 * null = Plan (noch) nicht da; er wird im Hintergrund fertig gerechnet und ist beim nächsten Mal bereit.
 */
export async function lanesOfDay(date: string, waitMs: number): Promise<Map<string, number> | null> {
  let hit = ownRides.get(date);
  if (!hit || Date.now() - hit.at >= OWN_CACHE_MS) {
    const lanes = dispoDay(date).then(d => new Map(d.rides.map(r => [r.key, r.lane])));
    hit = { lanes, at: Date.now() };
    for (const [d, h] of ownRides) if (Date.now() - h.at >= OWN_CACHE_MS) ownRides.delete(d);
    ownRides.set(date, hit);
    lanes.catch(e => { console.error('[dispo] Plan für Leerfahrt:', e?.message || e); if (ownRides.get(date)?.lanes === lanes) ownRides.delete(date); });
  }
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>(done => { timer = setTimeout(() => done(null), waitMs); });
  return Promise.race([hit.lanes.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/** lane: Wagen (0…), PARTNER oder null = wieder automatisch planen. */
export async function setLane(date: string, key: string, lane: number | null): Promise<void> {
  if (lane === null) await run(`DELETE FROM dispo_plan WHERE ride_key = ?`, [key]);
  else await run(`INSERT INTO dispo_plan (ride_key, ride_date, lane) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE ride_date = VALUES(ride_date), lane = VALUES(lane)`, [key, date, lane]);
  forgetDay(date);
  ownRides.delete(date);
}

/** Aktuelle Einteilung festhalten; Fahrten ohne Wagen bleiben offen. */
export async function lockDay(date: string): Promise<void> {
  const { rides } = await dispoDay(date);
  for (const r of rides) if (r.lane >= 0 && !r.fixed) await setLane(date, r.key, r.lane);
}

/** Wagen neu planen lassen; was beim Partner ist, bleibt dort. */
export async function unlockDay(date: string): Promise<void> {
  await run(`DELETE FROM dispo_plan WHERE ride_date = ? AND lane <> ?`, [date, PARTNER]);
  forgetDay(date);
  ownRides.delete(date);
}

export const saveCarNames = (names: string[]) => saveSetting('dispo_car_names', names);
/** true = Van/Großraum, false = nur Kombi-Fahrten. */
export const saveCarVans = (vans: boolean[]) => saveSetting('dispo_car_vans', vans);
/** Googles Verkehrsprognose an/aus; aus = Zeiten ohne Verkehr plus Zuschlag. */
export const saveTraffic = (on: boolean) => saveSetting('dispo_traffic', [on]);
