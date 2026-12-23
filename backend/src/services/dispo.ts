// Dispo-Tab: Tagesplan mit festen Entscheidungen des Admins (dispo_plan). Verschickt nichts; an den Partner gegebene
// Fahrten zählen nicht mehr als eigenes Fahrzeug (auch nicht beim Smart Rabatt). `offer` = Plan, wenn die gefragten Gäste
// eine andere Abholzeit annehmen (dispoShift.ts); alles andere rechnet nur mit den gebuchten Zeiten.
import { query, run } from '../db';
import { berlinDateSql } from '../utils/berlinTime';
import { stopLegs } from '../utils/stopLeg';
import { RE_CAL_CANCELLED } from './calendarRides';
import { calendarRideKey, demandSettings, forgetDay, plannedRides, rideMinutesOn, shift, trafficAt } from './demandPace';
import { Day, driveRow, fit, OPEN, PARTNER, Plan, planDay, transferBounds } from './dispoPlan';
import { answersOf, askFrom, minuteNow, movesOf, saveAnswer, SHIFT_DEFAULT, undoAnswer } from './dispoShift';
import { BASE, pairMinutes } from './driveTimes';
import { Job } from './fleetPlan';
import { loadCostSettings } from './netEarnings';
import { asksThisMonth, Count, MONTH_LIMIT, trafficMinutes } from './trafficTimes';

// price = Anteil dieser Fahrt, total = Gesamtpreis bei Hin- und Rückfahrt (nur den kassiert der Fahrer)
type Detail = {
  name: string | null; phone: string | null; lang: string | null; vehicle: string | null; passengers: number | null; luggage: number | null; childSeat: string | null;
  flight: string | null; sign: string | null; stop: string | null; notes: string | null; payment: string | null; price: number | null; total: number | null;
};
const NOBODY: Detail = { name: null, phone: null, lang: null, vehicle: null, passengers: null, luggage: null, childSeat: null, flight: null, sign: null, stop: null, notes: null, payment: null, price: null, total: null };
type Planned = Awaited<ReturnType<typeof plannedRides>>;

async function detailsOf(date: string, keys: string[]): Promise<Map<string, Detail>> {
  const out = new Map<string, Detail>();
  const ids = [...new Set(keys.filter(k => k.startsWith('b')).map(k => Number(k.slice(1).split(':')[0])))];
  const [rows, calendar] = await Promise.all([
    ids.length ? query<any>(`SELECT id, name, phone, phone_e164, language, vehicle_type, passengers, luggage_count, child_seat, child_seat_details, flight_number, return_flight_number, pickup_sign,
      zwischenstopp_address, zwischenstopp_leg, notes, payment_method, trip_type, price, return_price FROM bookings WHERE id IN (${ids.map(() => '?').join(',')})`, ids) : [],
    keys.some(k => k.startsWith('c')) ? query<{ uid: string; price: string | null; guest_name: string | null }>(`SELECT uid, price, guest_name FROM calendar_rides WHERE kind = 'ride' AND LEFT(ride_time, 10) = ?`, [date]) : [],
  ]);
  for (const r of rows) {
    const total = Number(r.price) || null, both = r.trip_type === 'roundtrip', stop = stopLegs(r);
    const back = !both || !total ? null : Number(r.return_price) || total / 2;
    const d = {
      name: r.name, phone: r.phone_e164 || r.phone || null, lang: r.language, vehicle: r.vehicle_type, passengers: r.passengers, luggage: r.luggage_count,
      childSeat: Number(r.child_seat) > 0 ? r.child_seat_details || 'Kindersitz' : null, sign: r.pickup_sign || null, notes: r.notes || null, payment: r.payment_method, total: both ? total : null,
    };
    out.set(`b${r.id}:out`, { ...d, flight: r.flight_number || null, stop: stop.hin ? r.zwischenstopp_address : null, price: total && total - (back ?? 0) });
    out.set(`b${r.id}:back`, { ...d, flight: r.return_flight_number || null, stop: stop.rueck ? r.zwischenstopp_address : null, price: back });
  }
  for (const c of calendar) out.set(calendarRideKey(c.uid, date), { ...NOBODY, name: c.guest_name, price: Number(c.price) || null });
  return out;
}

/** Fahrten, die im Google Kalender zu einer anderen Zeit stehen als in der Buchung — danach fahren die Fahrer. */
async function calendarTimes(date: string): Promise<(key: string, pickup: number) => number | null> {
  const rows = await query<{ booking_id: number; ride_time: string; summary: string | null; location: string | null }>(
    `SELECT booking_id, ride_time, summary, location FROM calendar_rides WHERE booking_id IS NOT NULL AND LEFT(ride_time, 10) = ?`, [date]);
  const times = rows.filter(r => !RE_CAL_CANCELLED.test(`${r.summary || ''}\n${r.location || ''}`)).map(r => ({ id: String(r.booking_id), at: Number(r.ride_time.slice(11, 13)) * 60 + Number(r.ride_time.slice(14, 16)) }));
  return (key, pickup) => {
    const own = times.filter(t => t.id === /^b(\d+):/.exec(key)?.[1]).map(t => t.at).sort((a, b) => Math.abs(a - pickup) - Math.abs(b - pickup));
    return own.length && own[0] !== pickup ? own[0] : null;
  };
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
async function emptyLegs(date: string, rides: Planned, jobs: Job[], count: Count | null, nearMiss: number): Promise<number[][]> {
  const bounds = jobs.map(a => jobs.map(b => transferBounds(a, b)));
  const go = bounds.map(row => row.map(b => b.high));
  const near = jobs.flatMap((a, i) => jobs.flatMap((b, k) => {
    const room = b.latest - a.arrive;
    return k > i && !(a.toAir && b.fromAir) && bounds[i][k].low * 0.9 <= room + nearMiss && room <= LOOK_AHEAD ? [{ i, k, room }] : [];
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

/** Alles, was der Planer über einen Tag wissen muss. */
export async function readDay(date: string) {
  const [{ capacityVehicles: cars }, rides, cost, [limit]] = await Promise.all([demandSettings(), plannedRides(date), loadCostSettings(), setting('dispo_shift_max')]);
  const shiftMax = typeof limit === 'number' ? limit : SHIFT_DEFAULT;
  const count: Count | null = (await setting('dispo_traffic'))[0] === false ? null : { known: 0, total: 0 };
  const jobs = count ? await withTraffic(date, rides, count) : rides.map(r => r.job);
  const [saved, details, vans, go] = await Promise.all([
    query<{ ride_key: string; lane: number }>(`SELECT ride_key, lane FROM dispo_plan WHERE ride_date = ?`, [date]),
    detailsOf(date, rides.map(r => r.info.key)), setting('dispo_car_vans'), emptyLegs(date, rides, jobs, count, Math.max(NEAR_MISS, 2 * shiftMax)),
  ]);
  const laneOf = new Map(saved.map(s => [s.ride_key, Number(s.lane)]));
  const who = rides.map(r => details.get(r.info.key) ?? NOBODY);
  const day: Day = {
    jobs, go, van: who.map(needsVan), vanCar: Array.from({ length: cars }, (_, c) => vans[c] !== false),
    worth: rides.map((r, i) => (who[i].price ?? Math.max(MIN_PRICE, (r.km ?? 0) * KM_PRICE)) * (1 - cost.driverPct / 100) - (r.km ?? 0) * (cost.lPer100 / 100) * cost.eurPerL),
  };
  // Fester Wagen, den es nach einer kleineren Fahrzeugzahl nicht mehr gibt → wieder frei planen
  const fixed = new Map(rides.flatMap((r, i): [number, number][] => { const l = laneOf.get(r.info.key); return l !== undefined && l < cars ? [[i, l]] : []; }));
  return { rides, who, day, fixed, count, shiftMax };
}
type Input = Awaited<ReturnType<typeof readDay>>;

/** Plan für die Anzeige; verschobene Fahrten (plan.by) stehen zur neuen Zeit darin. */
function show({ rides, who, day: booked, fixed }: Input, { lanes, by }: Plan) {
  const jobs = booked.jobs.map((j, i) => (by[i] ? shift(j, by[i]) : j));
  const day: Day = { ...booked, jobs };
  const stops = new Map<number, ReturnType<typeof driveRow>[number]>();
  for (let c = 0; c < day.vanCar.length; c++) {
    const row = jobs.map((_, i) => i).filter(i => lanes[i] === c); // rides sind nach gebuchter Abholzeit sortiert
    driveRow(day, row).forEach((s, k) => stops.set(row[k], s));
  }
  const nextOf = (i: number) => lanes.findIndex((l, k) => k > i && l === lanes[i]);
  const cars = day.vanCar.map((_, c) => c);
  return rides.map((r, i) => {
    const j = jobs[i], s = stops.get(i);
    const before = s?.direct && i > 0 ? lanes.lastIndexOf(lanes[i], i - 1) : -1;
    const next = s ? nextOf(i) : -1;
    const free = s?.free ?? j.arrive;
    return {
      key: r.info.key, ref: r.info.ref, from: r.info.from, to: r.info.to, km: r.km, real: r.real, ...who[i],
      lane: lanes[i], fixed: fixed.has(i), wrongCar: lanes[i] >= 0 && day.van[i] && !day.vanCar[lanes[i]],
      pickup: j.pickup, arrive: free, by: by[i], fromAir: j.fromAir, toAir: j.toAir,
      start: before >= 0 ? stops.get(before)!.free : j.pickup - j.approach,
      end: next >= 0 && stops.get(next)!.direct ? free : free + j.back,
      empty: Math.round(before >= 0 ? day.go[before][i] : j.approach), // Leerfahrt bis zum Abholort
      slack: s?.slack == null ? null : Math.round(s.slack), late: Math.round(s?.late ?? 0), direct: !!s?.direct,
      // Je Wagen: was wäre, wenn er diese Fahrt übernimmt und sonst alles bleibt
      fits: cars.map(c => { const f = fit(day, lanes, i, c); return { late: Math.round(f.late), others: Math.round(f.others), slack: f.slack === null ? null : Math.round(f.slack), van: !day.van[i] || day.vanCar[c] }; }),
    };
  });
}

export async function dispoDay(date: string) {
  const [input, names, answers, inCalendar] = await Promise.all([readDay(date), setting('dispo_car_names'), answersOf(date), calendarTimes(date)]);
  const { rides, day, fixed, count, shiftMax } = input;
  const answered = rides.map((r, i) => { const a = answers.get(r.info.key); return a?.to === day.jobs[i].pickup ? a : null; });
  const from = askFrom(date);
  const moves = day.jobs.map((j, i) => (answered[i] ? [] : movesOf(j, shiftMax, from)));
  const better = moves.some(m => m.length) ? planDay(day, fixed, moves) : null;
  // Hilft diese Zusage auch dann, wenn die anderen Gäste ablehnen?
  const alone = (i: number) => planDay(day, fixed, moves.map((m, k) => (k === i ? m.filter(x => !x.by || x.by === better!.by[i]) : []))).by[i] !== 0;
  return {
    date, cars: Array.from({ length: day.vanCar.length }, (_, i) => String(names[i] || `Araç ${i + 1}`)), vans: day.vanCar, now: date === berlinDateSql(0) ? minuteNow() : null,
    traffic: count && { ...count, asks: await asksThisMonth(), limit: MONTH_LIMIT }, shiftMax,
    rides: show(input, planDay(day, fixed)).map((r, i) => ({ ...r, answer: answered[i], inCalendar: r.fromAir ? null : inCalendar(r.key, r.pickup) })),
    offer: better?.by.some(b => b) ? show(input, better).map((r, i) => ({ ...r, alone: r.by !== 0 && alone(i) })) : null,
  };
}

/** Zahl der Fahrten je Tag für die Wochenleiste. */
export const ridesPerDay = (dates: string[]) => Promise.all(dates.map(async date => ({ date, rides: (await rideMinutesOn(date)).length })));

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
    const lanes = readDay(date).then(({ rides, day, fixed }) => { const plan = planDay(day, fixed); return new Map(rides.map((r, i) => [r.info.key, plan.lanes[i]])); });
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
  forget(date);
}
function forget(date: string): void {
  forgetDay(date);
  ownRides.delete(date);
}

/** Antwort des Gasts auf eine andere Abholzeit: von `from` auf `to` (gleich = abgelehnt), null = Antwort zurücknehmen. */
export async function answerShift(date: string, key: string, from: number, to: number | null): Promise<{ error: string } | { note: string }> {
  try { return await (to === null ? undoAnswer(date, key) : saveAnswer(date, key, from, to)); } finally { forget(date); }
}

/** Aktuelle Einteilung festhalten; Fahrten ohne Wagen bleiben offen. */
export async function lockDay(date: string): Promise<void> {
  const { rides, day, fixed } = await readDay(date);
  const { lanes } = planDay(day, fixed);
  for (const [i, r] of rides.entries()) if (lanes[i] >= 0 && !fixed.has(i)) await setLane(date, r.info.key, lanes[i]);
}

/** Wagen neu planen lassen; was beim Partner ist, bleibt dort. */
export async function unlockDay(date: string): Promise<void> {
  await run(`DELETE FROM dispo_plan WHERE ride_date = ? AND lane <> ?`, [date, PARTNER]);
  forget(date);
}

export const saveCarNames = (names: string[]) => saveSetting('dispo_car_names', names);
/** true = Van/Großraum, false = nur Kombi-Fahrten. */
export const saveCarVans = (vans: boolean[]) => saveSetting('dispo_car_vans', vans);
/** Googles Verkehrsprognose an/aus; aus = Zeiten ohne Verkehr plus Zuschlag. */
export const saveTraffic = (on: boolean) => saveSetting('dispo_traffic', [on]);
/** Um so viele Minuten darf der Plan Gäste verschieben wollen; 0 = aus. */
export const saveShiftMax = (minutes: number) => saveSetting('dispo_shift_max', [minutes]);
