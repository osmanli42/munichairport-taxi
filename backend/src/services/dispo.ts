// Dispo-Tab: Tagesplan mit festen Entscheidungen des Admins (dispo_plan). Verschickt nichts; an den Partner gegebene
// Fahrten zählen nicht mehr als eigenes Fahrzeug (auch nicht beim Smart Rabatt). `offer` = Plan, wenn die gefragten Gäste
// eine andere Abholzeit annehmen (dispoShift.ts); alles andere rechnet nur mit den gebuchten Zeiten.
import { query, run } from '../db';
import { berlinDateSql } from '../utils/berlinTime';
import { stopLegs } from '../utils/stopLeg';
import { syncCalendarRides } from './calendarRides';
import { calendarRideKey, demandSettings, directionOf, forgetDay, jobFor, plannedRides, rideMinutesOn, shift, trafficAt } from './demandPace';
import { calendarOf, Crew, crewReader, Driver, keyOf, NO_CREW } from './dispoDrivers';
import { Bound, Day, driveRow, fit, OPEN, PARTNER, Plan, planDay, transferBounds } from './dispoPlan';
import { answersOf, askFrom, minuteNow, movesOf, saveAnswer, SHIFT_DEFAULT, undoAnswer, validAnswer, writeAnswer } from './dispoShift';
import { unwriteDriver, writeDriver, writeNames } from './dispoWrite';
import { BASE, driveTimes, pairMinutes } from './driveTimes';
import { Job } from './fleetPlan';
import { flightApiState } from './flightLanding';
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
    ids.length ? query<any>(`SELECT id, name, phone, phone_e164, language, vehicle_type, passengers, luggage_count, child_seat, child_seat_details, flight_number, flight_info, return_flight_number, pickup_address, pickup_sign,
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
    out.set(`b${r.id}:out`, { ...d, flight: both && r.flight_info?.includes('→ MUC') && !directionOf(r.pickup_address, null).fromAir ? null : r.flight_number || null, stop: stop.hin ? r.zwischenstopp_address : null, price: total && total - (back ?? 0) });
    out.set(`b${r.id}:back`, { ...d, flight: r.return_flight_number || null, stop: stop.rueck ? r.zwischenstopp_address : null, price: back });
  }
  for (const c of calendar) out.set(calendarRideKey(c.uid, date), { ...NOBODY, name: c.guest_name, price: Number(c.price) || null });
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
async function withTraffic(date: string, rides: Planned, count: Count, ask: boolean): Promise<Job[]> {
  const stop = (j: Job) => j.arrive - j.latest - j.ride;
  const there = await trafficMinutes(date, rides.flatMap(({ job: j, info }) => [
    { from: BASE, to: info.from, minute: j.pickup - j.approach },
    { from: info.from, to: info.to, minute: j.latest + stop(j) },
  ]), count, ask);
  const jobs = rides.map(({ job: j }, i): Job => {
    const ride = there[2 * i + 1] ?? j.ride;
    return { ...j, approach: there[2 * i] ?? j.approach, ride, arrive: j.latest + stop(j) + ride };
  });
  const back = await trafficMinutes(date, rides.map(({ info }, i) => ({ from: info.to, to: BASE, minute: jobs[i].arrive })), count, ask);
  return jobs.map((j, i) => ({ ...j, back: back[i] ?? j.back }));
}

/** Leerfahrten zwischen allen Fahrten: direkt gemessen, wo die schon bekannten Zeiten die Frage nicht entscheiden. */
async function emptyLegs(date: string, rides: Planned, jobs: Job[], count: Count | null, nearMiss: number, mayAsk: boolean): Promise<number[][]> {
  const bounds = jobs.map(a => jobs.map(b => transferBounds(a, b)));
  const go = bounds.map(row => row.map(b => b.high));
  const near = jobs.flatMap((a, i) => jobs.flatMap((b, k) => {
    const room = b.latest - a.arrive;
    return k > i && !(a.toAir && b.fromAir) && bounds[i][k].low * 0.9 <= room + nearMiss && room <= LOOK_AHEAD ? [{ i, k, room }] : [];
  })).sort((x, y) => x.room - y.room);
  const forecast = count ? await trafficMinutes(date, near.map(({ i, k }) => ({ from: rides[i].info.to, to: rides[k].info.from, minute: jobs[i].arrive })), count, mayAsk) : near.map(() => null);
  near.forEach(({ i, k }, n) => { go[i][k] = forecast[n] ?? go[i][k]; });
  const ask = near.filter(({ i, k }, n) => forecast[n] === null && bounds[i][k].high - bounds[i][k].low >= 5);
  const [minutes, traffic] = await Promise.all([pairMinutes(ask.map(({ i, k }) => [rides[i].info.to, rides[k].info.from]), mayAsk ? MAX_NEW_DIRECT : 0), trafficAt(date)]);
  ask.forEach(({ i, k }, n) => { const m = minutes[n]; if (m !== null) go[i][k] = m * traffic(jobs[i].arrive); });
  return go;
}

const KM_PRICE = 2.4, MIN_PRICE = 40; // Schätzung für Kalenderfahrten ohne Preis
const needsVan = (d: Detail) => d.vehicle === 'van' || d.vehicle === 'grossraumtaxi' || (d.passengers ?? 0) > 4;

const OTHER_CAR = 1000; // € Aufpreis: einen fremden Wagen bekommt ein Fahrer nur, wenn sonst jemand warten müsste

/** Alles, was der Planer über einen Tag wissen muss. ask = false: ohne Verkehrs- und Flugabfragen, nur mit schon bekannten Zeiten. */
export async function readDay(date: string, ask = true) {
  const [{ capacityVehicles: cars }, booked, cost, [limit], names, [useCalendar], calendar, answers] = await Promise.all([
    demandSettings(), plannedRides(date, ask), loadCostSettings(), setting('dispo_shift_max'), setting('dispo_car_names'), setting('dispo_calendar_drivers'), calendarOf(date), answersOf(date)]);
  // Zusagen, die nur im Dispo-Tab gelten, verschieben die Fahrt hier; at = gebuchte Zeit
  const planned = booked.map(r => {
    const at = r.job.pickup, answer = validAnswer(answers.get(r.info.key), at);
    return { ...r, at, answer, job: answer?.local ? shift(r.job, answer.to - at) : r.job };
  }).sort((a, b) => a.job.pickup - b.job.pickup);
  const shiftMax = typeof limit === 'number' ? limit : SHIFT_DEFAULT, byCalendar = useCalendar !== false;
  const reader = crewReader(Array.from({ length: cars }, (_, c) => String(names[c] || '')), cost);
  // Fahren zwei Wagen dieselbe Fahrt („M.Ali & Saban“), steht sie je Wagen einmal im Plan
  const rides = planned.flatMap(r => {
    const entry = calendar(r.info.key, r.at), crew: Crew = byCalendar ? reader.read(entry.entries.map(e => e.location)) : NO_CREW;
    return (crew.drivers.length ? crew.drivers : [null]).map((driver, n) => ({
      ...r, info: n ? { ...r.info, key: `${r.info.key}+${n + 1}` } : r.info, base: r.info.key, driver, unknown: crew.unknown, shared: crew.drivers.length > 1, inCalendar: entry.at, entries: entry.entries, answer: n ? null : r.answer,
    }));
  });
  const count: Count | null = (await setting('dispo_traffic'))[0] === false ? null : { known: 0, total: 0 };
  const jobs = count ? await withTraffic(date, rides, count, ask) : rides.map(r => r.job);
  const [saved, details, vans, go] = await Promise.all([
    query<{ ride_key: string; lane: number; driver: string; was: string | null }>(`SELECT ride_key, lane, driver, was FROM dispo_plan WHERE ride_date = ?`, [date]),
    detailsOf(date, planned.map(r => r.info.key)), setting('dispo_car_vans'), emptyLegs(date, rides, jobs, count, Math.max(NEAR_MISS, 2 * shiftMax), ask),
  ]);
  const who = rides.map(r => { const d = details.get(r.base) ?? NOBODY; return r.base === r.info.key ? d : { ...d, price: null, total: null }; });
  const van = who.map(needsVan), vanCar = Array.from({ length: cars }, (_, c) => vans[c] !== false);
  const day: Day = {
    jobs, go, van, vanCar, crew: rides.map(() => null),
    worth: rides.map((r, i) => (who[i].price ?? Math.max(MIN_PRICE, (r.km ?? 0) * KM_PRICE)) * (1 - cost.driverPct / 100) - (r.km ?? 0) * (cost.lPer100 / 100) * cost.eurPerL),
  };
  // Von Hand festgelegt: gilt, solange im Kalender noch derselbe Fahrer steht (und es den Wagen noch gibt)
  const laneOf = new Map(saved.filter(s => !byCalendar || s.driver === driverKey(rides.find(r => r.info.key === s.ride_key)?.driver)).map(s => [s.ride_key, Number(s.lane)]));
  const locked = new Map(rides.flatMap((r, i): [number, number][] => { const l = laneOf.get(r.info.key); return l !== undefined && l < cars ? [[i, l]] : []; }));
  const fixed = new Map([...rides.flatMap((r, i): [number, number][] => (r.driver?.out ? [[i, PARTNER]] : [])), ...locked]);
  const chain = new Map<number, { after: number; lag: number }>();
  for (const row of rowsByDriver(rides, i => fixed.get(i) !== PARTNER)) driveRow(day, row).forEach((s, k) => chain.set(row[k], { after: row[k - 1] ?? -1, lag: s.late }));
  day.crew = rides.map(({ driver: d }, i): Bound | null => d && !d.out ? {
    driver: d.key, ...(chain.get(i) ?? { after: -1, lag: 0 }),
    price: vanCar.map((big, c) => (van[i] && !big && vanCar.includes(true) ? Infinity : d.cars.length && !d.cars.includes(c) ? OTHER_CAR : 0)),
  } : null);
  // Von Hand anders geplant als im Kalender: wartet auf „Takvime yaz“. wrote = schon geschrieben, vorher stand dort dieser Name
  const open = rides.map(({ driver: d, entries }, i) => byCalendar && entries.length > 0 && locked.has(i) && !(d && usualLane(d, locked.get(i)!)));
  const wrote = rides.map((r, i) => (byCalendar && locked.has(i) && !open[i] ? saved.find(s => s.ride_key === r.info.key)?.was ?? null : null));
  return { rides, who, day, fixed, locked, count, shiftMax, names, byCalendar, reader, open, wrote };
}
/** Fährt er diesen Wagen? (fremde Fahrer: Partner-Zeile) */
const usualLane = (d: Driver, lane: number) => (d.out ? lane < 0 : lane >= 0 && (!d.cars.length || d.cars.includes(lane)));
const driverKey = (d?: Driver | null) => d?.key ?? '';
/** Fahrten je eigenem Fahrer laut Kalender (Indizes nach Abholzeit). */
function rowsByDriver(rides: { driver: Driver | null }[], own: (i: number) => boolean): number[][] {
  const rows = new Map<string, number[]>();
  rides.forEach(({ driver: d }, i) => { if (d && !d.out && own(i)) rows.set(d.key, [...rows.get(d.key) ?? [], i]); });
  return [...rows.values()];
}
type Input = Awaited<ReturnType<typeof readDay>>;

/** Plan für die Anzeige; verschobene Fahrten (plan.by) stehen zur neuen Zeit darin. */
function show({ rides, who, day: booked, locked }: Input, { lanes, by }: Plan) {
  const jobs = booked.jobs.map((j, i) => (by[i] ? shift(j, by[i]) : j));
  const day: Day = { ...booked, jobs };
  const stops = new Map<number, ReturnType<typeof driveRow>[number]>();
  for (let c = 0; c < day.vanCar.length; c++) {
    const row = jobs.map((_, i) => i).filter(i => lanes[i] === c); // rides sind nach gebuchter Abholzeit sortiert
    driveRow(day, row).forEach((s, k) => stops.set(row[k], s));
  }
  // Ein Fahrer kann nicht schneller sein als er selbst, auch wenn er zwischendurch den Wagen wechselt
  const self = new Map<number, ReturnType<typeof driveRow>[number]>();
  for (const row of rowsByDriver(rides, i => lanes[i] >= 0)) driveRow(day, row).forEach((s, k) => self.set(row[k], s));
  const nextOf = (i: number) => lanes.findIndex((l, k) => k > i && l === lanes[i]);
  const cars = day.vanCar.map((_, c) => c);
  return rides.map((r, i) => {
    const j = jobs[i], s = stops.get(i), own = self.get(i), d = r.driver;
    const before = s?.direct && i > 0 ? lanes.lastIndexOf(lanes[i], i - 1) : -1;
    const next = s ? nextOf(i) : -1;
    const late = Math.max(s?.late ?? 0, own?.late ?? 0), slack = [s?.slack, own?.slack].filter((m): m is number => m != null);
    const free = Math.max(s?.free ?? j.arrive, j.arrive + late), usual = !d || usualLane(d, lanes[i]);
    return {
      key: r.info.key, ref: r.info.ref, from: r.info.from, to: r.info.to, km: r.km, real: r.real, ...who[i],
      flight: who[i].flight ?? r.flight, landing: r.landing && { at: r.landing.at, schengen: r.landing.schengen, label: r.landing.label, odd: !!r.landing.odd },
      driver: d?.name ?? null, out: !!d?.out, unknown: r.unknown, shared: r.shared, // Name im Kalender; clash = von Hand anders geplant, away = sein Wagen ist belegt
      clash: !usual && locked.has(i), away: !usual && !locked.has(i),
      lane: lanes[i], fixed: locked.has(i), wrongCar: lanes[i] >= 0 && day.van[i] && !day.vanCar[lanes[i]],
      pickup: j.pickup, arrive: free, by: by[i], fromAir: j.fromAir, toAir: j.toAir,
      exit: Math.round(j.latest - j.pickup), drive: Math.round(j.ride), // davon Warten am Ausgang und reine Fahrzeit; der Rest ist Ein- und Aussteigen
      start: before >= 0 ? stops.get(before)!.free : j.pickup - j.approach,
      end: next >= 0 && stops.get(next)!.direct ? free : free + j.back,
      empty: Math.round(before >= 0 ? day.go[before][i] : j.approach), // Leerfahrt bis zum Abholort
      slack: slack.length ? Math.round(Math.min(...slack)) : null, late: Math.round(late), direct: !!s?.direct,
      // Je Wagen: was wäre, wenn er diese Fahrt übernimmt und sonst alles bleibt
      fits: cars.map(c => { const f = fit(day, lanes, i, c); return { late: Math.round(f.late), others: Math.round(f.others), slack: f.slack === null ? null : Math.round(f.slack), van: !day.van[i] || day.vanCar[c] }; }),
    };
  });
}

export async function dispoDay(date: string) {
  const [input, connected] = await Promise.all([readDay(date), calendarConnected()]), flights = await flightApiState();
  const { rides, day, fixed, count, shiftMax, names, byCalendar, reader, open, wrote } = input;
  const plan = planDay(day, fixed), writable = await writeNames(reader, day.vanCar.length);
  // Vorschlag für den Kalender: wer zu der Zeit frei ist, dann wer den Wagen zur nächstgelegenen Zeit fährt, dann wer nur zu ihm gehört
  const by = rides.map((r, i) => (open[i] ? '' : r.driver?.key ?? '')); // Fahrer je Fahrt, mit den Vorschlägen davor
  const suggest = (i: number): string => {
    const lane = plan.lanes[i];
    if (lane < 0) return writable.out[0];
    const reaches = (a: number, b: number) => day.jobs[a].arrive + day.go[a][b] <= day.jobs[b].latest;
    const rank = writable.cars[lane].map(name => {
      const mine = by.flatMap((key, k) => (key === keyOf(name) && k !== i ? [k] : []));
      const near = Math.min(...mine.filter(k => plan.lanes[k] === lane).map(k => Math.abs(day.jobs[k].pickup - day.jobs[i].pickup)), 1440);
      return { name, score: (mine.every(k => (k < i ? reaches(k, i) : reaches(i, k))) ? 0 : 10_000) + near + (writable.cars.some((c, k) => k !== lane && c.includes(name)) ? 0.5 : 0) };
    }).sort((x, y) => x.score - y.score);
    if (rank.length) by[i] = keyOf(rank[0].name);
    return rank[0]?.name ?? '';
  };
  const write = rides.map((_, i) => (open[i] ? suggest(i) : null));
  const from = askFrom(date);
  const moves = day.jobs.map((j, i) => (rides[i].answer || rides[i].shared ? [] : movesOf(j, shiftMax, from)));
  const better = moves.some(m => m.length) ? planDay(day, fixed, moves) : null;
  // Hilft diese Zusage auch dann, wenn die anderen Gäste ablehnen?
  const alone = (i: number) => planDay(day, fixed, moves.map((m, k) => (k === i ? m.filter(x => !x.by || x.by === better!.by[i]) : []))).by[i] !== 0;
  return {
    date, cars: Array.from({ length: day.vanCar.length }, (_, i) => String(names[i] || `Araç ${i + 1}`)), vans: day.vanCar, now: date === berlinDateSql(0) ? minuteNow() : null,
    traffic: count && { ...count, asks: await asksThisMonth(), limit: MONTH_LIMIT }, flights, shiftMax, byCalendar, connected, names: writable,
    rides: show(input, plan).map((r, i) => ({ ...r, answer: rides[i].answer, inCalendar: r.fromAir ? null : rides[i].inCalendar, entry: rides[i].entries.length > 0, write: write[i], wrote: wrote[i] })),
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

// ---- Wunschzeit eines Gasts, der noch nicht gebucht hat (slotOffer.ts) ----
const QUIET_CACHE_MS = 2 * 60_000;
type Quiet = Input & { plan: Plan };
const quietDays = new Map<string, { day: Promise<Quiet>; at: number }>();
/** Tagesplan ohne neue Verkehrs- und Flugabfragen, damit Besucher der Seite nichts kosten. */
function quietDay(date: string): Promise<Quiet> {
  const hit = quietDays.get(date);
  if (hit && Date.now() - hit.at < QUIET_CACHE_MS) return hit.day;
  const day = readDay(date, false).then(d => ({ ...d, plan: planDay(d.day, d.fixed) }));
  for (const [d, h] of quietDays) if (Date.now() - h.at >= QUIET_CACHE_MS) quietDays.delete(d);
  quietDays.set(date, { day, at: Date.now() });
  day.catch(() => { if (quietDays.get(date)?.day === day) quietDays.delete(date); });
  return day;
}

/** Nach einer neuen Buchung, damit der nächste Gast sie schon im Plan hat. */
export function forgetQuietDay(date: string): void { quietDays.delete(date); }

export interface Trip { from: string; to: string; minute: number; minutes: number | null; km: number | null; van: boolean }
/**
 * Findet diese Fahrt um `minute` einen eigenen Wagen, ohne dass eine andere ihren verliert oder später kommt? null = ja.
 * Sonst by = erste passende Verschiebung aus `shifts` (Minuten, die nächste zuerst), 0 = keine. skip = Buchung, die selbst schon im Plan steht.
 * Neue Google-Abfragen (ohne Verkehr): höchstens `maxNew`; jede Strecke wird nur einmal gefragt.
 */
export async function slotFor(date: string, trip: Trip, shifts: number[], maxNew: number, skip?: number): Promise<{ by: number } | null> {
  const input = await quietDay(date), { rides, day } = input, n = rides.length;
  const mine = skip === undefined ? [] : rides.flatMap((r, i) => (r.info.key.startsWith(`b${skip}:`) ? [i] : []));
  const fixed = mine.length ? new Map([...input.fixed, ...mine.map((i): [number, number] => [i, PARTNER])]) : input.fixed;
  const [traffic, { times: [drive] }] = await Promise.all([trafficAt(date), driveTimes([{ from: trip.from, to: trip.to, minutes: trip.minutes }], maxNew)]);
  const job = await jobFor(date, { minute: trip.minute, km: trip.km, drive }, directionOf(trip.from, trip.to));

  // Leerfahrten von und zu den anderen; gefragt wird nur, wo die bekannten Zeiten die Frage nicht entscheiden
  const reach = Math.max(0, ...shifts.map(Math.abs)) + NEAR_MISS;
  const legs = day.jobs.flatMap((o, i) => {
    if (fixed.get(i) === PARTNER) return [];
    const [a, b] = o.pickup <= job.pickup ? [o, job] : [job, o], { low, high } = transferBounds(a, b), room = b.latest - a.arrive;
    return high - low >= 5 && low * 0.9 <= room + reach && high > room - reach ? [{ i, before: a === o, from: a.arrive, room }] : [];
  }).sort((x, y) => Math.abs(x.room) - Math.abs(y.room));
  const measured = await pairMinutes(legs.map(l => (l.before ? [rides[l.i].info.to, trip.from] : [trip.to, rides[l.i].info.from])), maxNew);
  const go = [...day.go.map((row, i) => [...row, transferBounds(day.jobs[i], job).high]), [...day.jobs.map(o => transferBounds(job, o).high), 0]];
  legs.forEach((l, k) => { const m = measured[k]; if (m !== null) go[l.before ? l.i : n][l.before ? n : l.i] = m * traffic(l.from); });

  const more: Day = { ...day, jobs: [...day.jobs, job], go, worth: [...day.worth, Math.max(MIN_PRICE, (trip.km ?? 0) * KM_PRICE)], van: [...day.van, trip.van], crew: [...day.crew, null] };
  const before = tally(day, mine.length ? planDay(day, fixed) : input.plan);
  const works = (by: number) => {
    const at = by ? { ...more, jobs: [...day.jobs, shift(job, by)] } : more, plan = planDay(at, fixed), t = tally(at, plan);
    return plan.lanes[n] >= 0 && t.open <= before.open && t.late <= before.late + 0.5;
  };
  return works(0) ? null : { by: shifts.find(works) ?? 0 };
}
/** Fahrten ohne Wagen und Minuten, die Gäste warten. */
function tally(day: Day, { lanes }: Plan): { open: number; late: number } {
  const late = day.vanCar.flatMap((_, c) => driveRow(day, lanes.flatMap((l, i) => (l === c ? [i] : [])).sort((a, b) => day.jobs[a].pickup - day.jobs[b].pickup || a - b)));
  return { open: lanes.filter(l => l === OPEN).length, late: late.reduce((sum, s) => sum + s.late, 0) };
}

/** Fahrt von Hand festlegen. lane: Wagen (0…), PARTNER oder null = wieder automatisch planen; driver = Fahrer, der dabei im Kalender steht. */
export async function setLane(date: string, { info, driver }: Pick<Input['rides'][number], 'info' | 'driver'>, lane: number | null): Promise<void> {
  if (lane === null) await run(`DELETE FROM dispo_plan WHERE ride_key = ?`, [info.key]);
  else await run(`INSERT INTO dispo_plan (ride_key, ride_date, lane, driver) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE ride_date = VALUES(ride_date), lane = VALUES(lane), driver = VALUES(driver)`,
    [info.key, date, lane, driverKey(driver)]);
  forget(date);
}
function forget(date: string): void {
  forgetDay(date);
  quietDays.delete(date);
  ownRides.delete(date);
}

/** Antwort des Gasts auf eine andere Abholzeit: von `from` auf `to` (gleich = abgelehnt), null = Antwort zurücknehmen. */
export async function answerShift(date: string, key: string, from: number, to: number | null): Promise<{ error: string } | { note: string }> {
  try { return await (to === null ? undoAnswer(date, key) : saveAnswer(date, key, from, to, await calendarConnected())); } finally { forget(date); }
}
/** Zusage, die bisher nur im Dispo-Tab gilt, in Buchung und Kalender eintragen. */
export async function writeShift(date: string, key: string): Promise<{ error: string } | { note: string }> {
  try { return await writeAnswer(date, key); } finally { forget(date); }
}

/** Fahrer der von Hand geplanten Fahrten in den Kalender eintragen; name null = den Eintrag vom Dispo-Tab wieder zurücknehmen. */
export async function writeDrivers(date: string, writes: { key: string; name: string | null }[]): Promise<{ error: string } | { note: string }> {
  const input = await readDay(date), { rides, locked, open, wrote, reader } = input;
  const names = await writeNames(reader, input.day.vanCar.length), failed: string[] = [];
  const todo = writes.flatMap(({ key, name }) => {
    const i = rides.findIndex(r => r.info.key === key), lane = locked.get(i);
    const ok = lane !== undefined && (name === null ? wrote[i] !== null : open[i] && (lane < 0 ? names.out : names.cars[lane]).includes(name));
    if (!ok) failed.push(`${i < 0 ? 'Bir' : i + 1} numara: bu arada değişmiş, sayfayı yenile`);
    return ok ? [{ i, name, ride: { key, base: rides[i].base, driver: rides[i].driver, entries: rides[i].entries } }] : [];
  });
  try {
    // Zwei Wagen einer Fahrt stehen im selben Termin: der zweite wartet, bis der erste eingetragen ist
    const first = (t: typeof todo[number], k: number) => todo.findIndex(x => x.ride.base === t.ride.base) === k;
    for (const second of [false, true]) {
      const turn = todo.filter((t, k) => first(t, k) !== second);
      for (let k = 0; k < turn.length; k += 4) await Promise.all(turn.slice(k, k + 4).map(async ({ i, name, ride }) => {
        const fresh = second ? { ...ride, entries: (await calendarOf(date))(ride.base, rides[i].at).entries } : ride;
        const error = await (name === null ? unwriteDriver(fresh, wrote[i]!, reader) : writeDriver(fresh, name, reader));
        if (error) failed.push(`${i + 1} numara: ${error}`);
      }));
    }
  } finally { forget(date); }
  const done = writes.length - failed.length, back = writes.every(w => w.name === null);
  if (!done) return { error: `Takvime yazılamadı. ${failed.join('. ')}.` };
  return { note: [back ? (done > 1 ? `${done} fahrtta takvim eski haline döndü.` : 'Takvim eski haline döndü.') : `${done > 1 ? `${done} şoför` : 'Şoför'} takvime yazıldı.`, ...(failed.length ? [`Yazılamayan: ${failed.join('. ')}.`] : [])].join(' ') };
}

/** Aktuelle Einteilung festhalten; Fahrten ohne Wagen bleiben offen. */
export async function lockDay(date: string): Promise<void> {
  const { rides, day, fixed } = await readDay(date);
  const { lanes } = planDay(day, fixed);
  for (const [i, r] of rides.entries()) if (lanes[i] >= 0 && !fixed.has(i)) await setLane(date, r, lanes[i]);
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
/** Fahrer aus dem Kalender übernehmen oder alle Wagen frei planen. */
export const saveCalendarDrivers = (on: boolean) => saveSetting('dispo_calendar_drivers', [on]);
/** Verbunden = eine Zusage ändert auch Buchung und Kalender; sonst (Standard) nur den Plan. Gelesen wird der Kalender immer. */
const calendarConnected = async () => (await setting('dispo_calendar_write'))[0] === true;
export const saveCalendarConnected = (on: boolean) => saveSetting('dispo_calendar_write', [on]);
/** Kalender dieses Tages sofort neu lesen (sonst alle 15 Minuten). */
export async function rereadCalendar(date: string): Promise<void> {
  await syncCalendarRides(date, date);
  forget(date);
}
/** Um so viele Minuten darf der Plan Gäste verschieben wollen; 0 = aus. */
export const saveShiftMax = (minutes: number) => saveSetting('dispo_shift_max', [minutes]);
