// Dispo-Tab: Tagesplan mit festen Entscheidungen des Admins (dispo_plan). Ändert keine Buchung und verschickt nichts;
// an den Partner gegebene Fahrten zählen nicht mehr als eigenes Fahrzeug (auch nicht beim Smart Rabatt).
import { query, run } from '../db';
import { berlinDateSql, berlinNowSql } from '../utils/berlinTime';
import { demandSettings, forgetDay, plannedRides } from './demandPace';
import { driveRow, leastLate, OPEN, PARTNER, planDay } from './dispoPlan';

type Detail = { name: string | null; vehicle: string | null; passengers: number | null; flight: string | null };

async function detailsOf(keys: string[]): Promise<Map<string, Detail>> {
  const out = new Map<string, Detail>();
  const ids = [...new Set(keys.filter(k => k.startsWith('b')).map(k => Number(k.slice(1).split(':')[0])))];
  if (!ids.length) return out;
  const rows = await query<any>(`SELECT id, name, vehicle_type, passengers, flight_number, return_flight_number FROM bookings WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
  for (const r of rows) {
    const d = { name: r.name, vehicle: r.vehicle_type, passengers: r.passengers };
    out.set(`b${r.id}:out`, { ...d, flight: r.flight_number || null });
    out.set(`b${r.id}:back`, { ...d, flight: r.return_flight_number || null });
  }
  return out;
}

async function carNames(cars: number): Promise<string[]> {
  const [row] = await query<{ setting_value: string }>(`SELECT setting_value FROM settings WHERE setting_key = 'dispo_car_names'`);
  let saved: unknown = [];
  try { saved = JSON.parse(row?.setting_value || '[]'); } catch { /* leer */ }
  return Array.from({ length: cars }, (_, i) => String((Array.isArray(saved) && saved[i]) || `Araç ${i + 1}`));
}

export async function dispoDay(date: string) {
  const [{ capacityVehicles: cars }, rides] = await Promise.all([demandSettings(), plannedRides(date)]);
  const [saved, details, names] = await Promise.all([
    query<{ ride_key: string; lane: number }>(`SELECT ride_key, lane FROM dispo_plan WHERE ride_date = ?`, [date]),
    detailsOf(rides.map(r => r.info.key)), carNames(cars),
  ]);
  const laneOf = new Map(saved.map(s => [s.ride_key, Number(s.lane)]));
  const jobs = rides.map(r => r.job);
  // Fester Wagen, den es nach einer kleineren Fahrzeugzahl nicht mehr gibt → wieder frei planen
  const fixed = new Map(rides.flatMap((r, i): [number, number][] => { const l = laneOf.get(r.info.key); return l !== undefined && l < cars ? [[i, l]] : []; }));
  const lanes = planDay(jobs, cars, fixed);
  const stops = new Map<number, ReturnType<typeof driveRow>[number]>();
  for (let c = 0; c < cars; c++) {
    const row = jobs.map((_, i) => i).filter(i => lanes[i] === c); // rides sind nach Abholzeit sortiert
    driveRow(row.map(i => jobs[i])).forEach((s, k) => stops.set(row[k], s));
  }
  const nextOf = (i: number) => lanes.findIndex((l, k) => k > i && l === lanes[i]);
  return {
    date, cars: names, now: date === berlinDateSql(0) ? minuteNow() : null,
    rides: rides.map((r, i) => {
      const j = jobs[i], s = stops.get(i);
      const before = s?.direct && i > 0 ? lanes.lastIndexOf(lanes[i], i - 1) : -1;
      const next = s ? nextOf(i) : -1;
      const free = s?.free ?? j.arrive;
      return {
        key: r.info.key, ref: r.info.ref, from: r.info.from, to: r.info.to, km: r.km, real: r.real,
        ...(details.get(r.info.key) ?? { name: null, vehicle: null, passengers: null, flight: null }),
        lane: lanes[i], fixed: fixed.has(i),
        pickup: j.pickup, arrive: free,
        start: before >= 0 ? stops.get(before)!.free : j.pickup - j.approach,
        end: next >= 0 && stops.get(next)!.direct ? free : free + j.back,
        slack: s?.slack == null ? null : Math.round(s.slack), late: Math.round(s?.late ?? 0), direct: !!s?.direct,
        alternative: lanes[i] === OPEN ? leastLate(jobs, lanes, cars, i) : null,
      };
    }),
  };
}
const minuteNow = () => { const n = berlinNowSql(); return Number(n.slice(11, 13)) * 60 + Number(n.slice(14, 16)); };

/** lane: Wagen (0…), PARTNER oder null = wieder automatisch planen. */
export async function setLane(date: string, key: string, lane: number | null): Promise<void> {
  if (lane === null) await run(`DELETE FROM dispo_plan WHERE ride_key = ?`, [key]);
  else await run(`INSERT INTO dispo_plan (ride_key, ride_date, lane) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE ride_date = VALUES(ride_date), lane = VALUES(lane)`, [key, date, lane]);
  forgetDay(date);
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
}

export async function saveCarNames(names: string[]): Promise<void> {
  await run(`INSERT INTO settings (setting_key, setting_value) VALUES ('dispo_car_names', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`, [JSON.stringify(names)]);
}
