// Dispo-Tab: beste Tageseinteilung rund um die vom Admin festgelegten Fahrten. Reine Rechnung, keine Datenbank.
// Ziele: niemand wartet > möglichst viel Verdienst auf eigenen Wagen (jede abgegebene Fahrt kostet zusätzlich HANDOVER)
// > wenig Leerfahrt, Luft zwischen zwei Fahrten und keine überlangen Fahrertage.
import { Job, transfer } from './fleetPlan';

export const OPEN = -1;
export const PARTNER = -2;

export interface Day {
  jobs: Job[];
  go: number[][];    // go[a][b] = Leerfahrt in Minuten vom Ziel von a zum Abholort von b
  worth: number[];   // Verdienst je Fahrt in € nach Fahreranteil und Diesel
  van: boolean[];    // Fahrt braucht Van/Großraum
  vanCar: boolean[]; // je Wagen: kann Van-Fahrten übernehmen
  crew: (Bound | null)[]; // Fahrer laut Kalender; null = noch niemand eingeteilt, die Fahrt darf auch offen bleiben
}
/**
 * Fahrer steht im Kalender: price = Aufpreis je Wagen (Infinity = geht nicht), after = seine Fahrt davor (−1 = keine),
 * lag = so lange wartet der Gast ohnehin, weil der Fahrer selbst zu spät kommt.
 */
export interface Bound { driver: string; price: number[]; after: number; lag: number }
export interface Stop { slack: number | null; late: number; free: number; direct: boolean }

const LATE = 1e6, LATE_MIN = 1e4;
const HANDOVER = 60;     // € je abgegebener Fahrt: Partner suchen, Absprache, Risiko
const MIN_WORTH = 25;    // auch billige Fahrten nie abgeben, solange ein Wagen Zeit hat
const EMPTY_MIN = 0.2;   // € Diesel je Minute Leerfahrt
const BUFFER = 15, BUFFER_FLIGHT = 25; // gewünschte Luft; nach einer Abholung vom Flug mehr (Verspätung, Gepäck)
const TIGHT = 10;         // darunter gilt der Anschluss als eng (gelb im Tab) und wird viel stärker gemieden
const WAIT_MIN = 0.1;    // € je Minute Warten vor Ort (z. B. am Flughafen), statt leer nach München zu fahren
const SHIFT = 10 * 60;    // so lange darf ein Fahrertag dauern (von der ersten Anfahrt bis zurück in München)
const SHIFT_MIN = 0.03;  // € je Minute darüber; auch 24 Stunden kosten weniger als eine abgegebene Fahrt
const SWAP = 15;         // € wenn sich zwei Fahrer einen Wagen unterwegs übergeben statt in München
const SELF_LATE = 5;     // € je Minute, die ein Gast wartet, weil sein Fahrer aus der Fahrt davor nicht früher kommt
const CHANGE = 100;      // € wenn ein Fahrer unterwegs den Wagen wechselt, ohne Zeit für den Weg über München
const shiftCost = (span: number) => Math.max(0, span - SHIFT) * SHIFT_MIN;
const byPickup = (jobs: Job[]) => (a: number, b: number) => jobs[a].pickup - jobs[b].pickup || a - b;

/**
 * Grenzen für die Strecke Ziel a → Abholort b aus schon bekannten Fahrzeiten (Dreiecksungleichung über München und
 * den Flughafen). low = high heißt genau bekannt; sonst entscheidet eine echte Abfrage.
 */
export function transferBounds(a: Job, b: Job): { low: number; high: number } {
  const viaTown: [number, number] = [a.back, b.approach];
  const fromAirport = a.toAir ? 0 : a.fromAir ? a.ride : null;
  const toPickup = b.fromAir ? 0 : b.toAir ? b.ride : null;
  const refs = fromAirport !== null && toPickup !== null ? [viaTown, [fromAirport, toPickup] as [number, number]] : [viaTown];
  if (refs[1]?.includes(0)) return { low: transfer(a, b), high: transfer(a, b) };
  const high = Math.min(...refs.map(([x, y]) => x + y));
  return { low: Math.min(high, Math.max(...refs.map(([x, y]) => Math.abs(x - y)))), high };
}

/** Fahrten eines Wagens (Indizes nach Abholzeit): slack = Minuten Luft bis zur Abholung, late = Gast wartet, Verspätung läuft weiter. */
export function driveRow(day: Day, row: number[]): Stop[] {
  let prev = -1, free = 0;
  return row.map(i => {
    const j = day.jobs[i];
    const slack = prev >= 0 ? j.latest - (free + day.go[prev][i]) : null;
    const direct = prev >= 0 && free + day.jobs[prev].back > j.pickup - j.approach; // keine Zeit für den Umweg über München
    const late = Math.max(0, -(slack ?? 0));
    prev = i;
    free = j.arrive + late;
    return { slack, late, free, direct };
  });
}

const tightness = (slack: number, afterFlight: boolean) => Math.max(0, (afterFlight ? BUFFER_FLIGHT : BUFFER) - slack) + 4 * Math.max(0, TIGHT - slack);

/** Mögliche Abholzeit einer Fahrt: um `by` Minuten verschoben; cost = was die Bitte an den Gast in € wert sein muss. */
export interface Move { by: number; cost: number }
export interface Plan { lanes: number[]; by: number[]; cost: number; open: number }

// Möglicher Stand eines Wagens nach seiner letzten Fahrt. start = Beginn des Fahrertags (Infinity = noch nicht gefahren),
// over = schon bezahlte Arbeitszeit über SHIFT, before = Stand nach der Fahrt davor
interface Stand { ride: number; by: number; free: number; start: number; over: number; cost: number; before: Stand | null }
// last −1 = wieder in München, die vorige Fahrt spielt keine Rolle mehr; stands = je Verschiebung einer, ohne sicher schlechtere
interface Car { last: number; stands: Stand[]; least: number }
interface State { cars: Car[]; open: number }

const STAY: Move[] = [{ by: 0, cost: 0 }];
const FRESH: Car = { last: -1, least: 0, stands: [{ ride: -1, by: 0, free: 0, start: Infinity, over: 0, cost: 0, before: null }] };
const MAX_STATES = 20000, QUICK_STATES = 60, MAX_BOUNDS = 200000; // nur als Bremse; echte Tage brauchen weit weniger

/**
 * Bester Plan: Zeile je Fahrt (0…Wagen−1, OPEN oder PARTNER) und Verschiebung in Minuten. `fixed` bleibt, wo es ist — auch
 * wenn es dadurch eng wird. `moves`: erlaubte Abholzeiten je Fahrt; ohne sie gilt nur die gebuchte.
 */
export function planDay(day: Day, fixed: Map<number, number>, moves?: Move[][]): Plan {
  const asBooked = search(day, fixed, undefined, Infinity, MAX_STATES)!;
  if (!moves) return asBooked;
  // Erst grob suchen: je besser der bekannte Plan, desto mehr fällt danach weg
  const quick = search(day, fixed, moves, asBooked.cost, QUICK_STATES) ?? asBooked;
  return search(day, fixed, moves, quick.cost, MAX_STATES) ?? quick;
}

/**
 * Fahrt für Fahrt nach Abholzeit; behalten werden alle Zustände, die nicht sicher schlechter sind als ein anderer und
 * noch unter `worst` bleiben können. null = nichts Besseres als `worst` gefunden.
 */
function search(day: Day, fixed: Map<number, number>, moves: Move[][] | undefined, worst: number, maxStates: number): Plan | null {
  const { jobs, go, worth, vanCar, crew } = day;
  const order = jobs.map((_, i) => i).filter(i => fixed.get(i) !== PARTNER).sort(byPickup(jobs));
  const must = jobs.map((_, i) => fixed.has(i) || !!crew[i]); // wird gefahren, auch wenn es eng wird
  const alike = ![...fixed.values()].some(l => l >= 0) && !crew.some(Boolean); // sonst sind Wagen desselben Typs gleich
  const laneAt = vanCar.map((_, c) => c);
  if (alike) laneAt.sort((a, b) => Number(vanCar[b]) - Number(vanCar[a]) || a - b);
  const type = laneAt.map(c => vanCar[c]);
  const options = jobs.map((_, i) => (moves?.[i]?.length ? moves[i] : STAY));
  const first = options.map(o => Math.min(...o.map(m => m.by))), last = options.map(o => Math.max(...o.map(m => m.by)));
  const air = jobs.map(j => (j.fromAir ? BUFFER_FLIGHT : BUFFER));
  const giveAway = worth.map(w => HANDOVER + Math.max(MIN_WORTH, w));
  const extra = (i: number, c: number) => (fixed.has(i) ? 0 : crew[i]?.price[laneAt[c]] ?? 0);
  const mayDrive = (i: number, c: number) => (fixed.has(i) ? laneAt[c] === fixed.get(i) : crew[i] ? extra(i, c) < Infinity : type[c] || !day.van[i]);
  // Bleibt der Fahrer nach seiner Fahrt davor im selben Wagen? Sonst braucht er Zeit, um in München umzusteigen
  const change = jobs.map((j, i) => { const a = crew[i]?.after ?? -1; return a >= 0 && j.latest - jobs[a].arrive < jobs[a].back + j.approach ? CHANGE : 0; });
  const waiting = (i: number, minutes: number) => { const m = minutes - (crew[i]?.lag ?? 0); return m > 0 ? LATE + m * LATE_MIN : 0; };
  // Wer erst ab hier anfängt, bekommt keinen überlangen Tag mehr (feste Fahrten können sich beliebig verspäten)
  const calm = alike ? Math.max(0, ...jobs.map((j, i) => j.arrive + last[i] + j.back)) - SHIFT : 1e5;
  // home[i][p]: ist der Wagen nach Fahrt i bis dahin frei, spielt sie für die Fahrten ab Stelle p keine Rolle mehr
  const home = jobs.map((j, i) => {
    const until = new Array<number>(order.length + 1).fill(Infinity);
    for (let p = order.length - 1; p >= 0; p--) {
      const k = order[p], detour = j.back + jobs[k].approach - go[i][k];
      until[p] = Math.min(until[p + 1], jobs[k].latest + first[k] - go[i][k] - Math.max(air[i], (detour * EMPTY_MIN) / WAIT_MIN));
    }
    return until;
  });

  /** Höchstens so viel mehr kostet der Rest des Tages von Stand a statt von b aus (gleiche letzte Fahrt). */
  const behind = (a: Stand, b: Stand, onTheRoad: boolean) =>
    (onTheRoad ? (a.free > b.free ? Infinity : (b.free - a.free) * WAIT_MIN) : 0)
    + Math.max(0, b.over - a.over + Math.max(0, Math.min(b.start, calm) - Math.min(a.start, calm)) * SHIFT_MIN);
  const carOf = (last: number, stands: Stand[]): Car => {
    const kept: Stand[] = [];
    for (const s of stands.sort((a, b) => a.cost - b.cost)) if (!kept.some(k => k.cost + behind(k, s, last >= 0) <= s.cost)) kept.push(s);
    return { last, stands: kept, least: kept[0].cost };
  };
  /** Was auch immer Wagen b noch vorhat: Wagen a schafft es für höchstens so viel mehr. */
  const worse = (a: Car, b: Car): number => {
    if (a === b) return 0;
    let most = -Infinity;
    for (const y of b.stands) {
      let least = Infinity;
      for (const x of a.stands) least = Math.min(least, x.cost + behind(x, y, a.last >= 0) - y.cost);
      most = Math.max(most, least);
    }
    return most;
  };
  const beats = (a: State, b: State) => {
    let more = a.open - b.open;
    for (let c = 0; c < a.cars.length && more < Infinity; c++) more += worse(a.cars[c], b.cars[c]);
    return more <= 1e-9;
  };

  /** Wagen übernimmt Fahrt i; null = schafft er mit keiner erlaubten Abholzeit. */
  const drive = (car: Car, i: number, p: number): Car | null => {
    const j = jobs[i], a = car.last, stands: Stand[] = [];
    for (const s of car.stands) {
      const room = a < 0 ? Infinity : j.latest - s.free - go[a][i]; // Luft zur gebuchten Zeit
      for (const { by, cost: asking } of options[i]) {
        if (by > 0 && room >= air[a]) continue;                          // später bringt nichts
        if (by < 0 && j.arrive <= home[i][p + 1] && room >= 0) continue; // früher frei sein auch nicht
        const slack = room + by;
        if (slack < 0 && !must[i]) continue;
        const empty = a < 0 ? j.approach * EMPTY_MIN
          : Math.min((jobs[a].back + j.approach) * EMPTY_MIN, go[a][i] * EMPTY_MIN + Math.max(0, slack) * WAIT_MIN);
        const tight = a < 0 ? 0 : tightness(Math.max(0, slack), jobs[a].fromAir);
        const swap = a >= 0 && crew[a] && crew[i] && crew[a]!.driver !== crew[i]!.driver && slack < jobs[a].back + j.approach - go[a][i] ? SWAP : 0;
        const b = crew[i], same = !b || a === b.after;
        const other = b ? (same ? 0 : change[i]) + Math.max(0, Math.min(b.lag, same ? -slack : b.lag - by)) * SELF_LATE : 0;
        const start = s.start === Infinity ? j.pickup + by - j.approach : s.start;
        const free = j.arrive + by + Math.max(0, -slack);
        const over = shiftCost(free + j.back - start);
        stands.push({ ride: i, by, free, start, over, before: s, cost: s.cost + empty + tight + swap + other + asking + over - s.over + waiting(i, -slack) });
      }
    }
    return stands.length ? carOf(i, stands) : null;
  };
  /** Spielt die letzte Fahrt ab Stelle p keine Rolle mehr, steht der Wagen wieder in München. */
  const settle = (car: Car, p: number): Car => (car.last < 0 || car.stands.some(s => s.free > home[car.last][p]) ? car
    : carOf(-1, car.stands.map(s => ({ ...s, cost: s.cost + jobs[car.last].back * EMPTY_MIN }))));

  // Untergrenze für den Rest des Tages ab Stelle p: jeder Gast kommt so weit entgegen wie möglich, Bitten und Arbeitszeit kosten nichts
  const linkAtLeast = (a: number, i: number): number => {
    if (a < 0) return jobs[i].approach * EMPTY_MIN;
    const room = jobs[i].latest - jobs[a].arrive - go[a][i];
    const most = room + last[i] - first[a], wait = alike ? Math.max(0, room + first[i] - last[a]) : 0;
    if (most < 0 && !must[i]) return Infinity;
    return Math.min((jobs[a].back + jobs[i].approach) * EMPTY_MIN, go[a][i] * EMPTY_MIN + wait * WAIT_MIN)
      + tightness(Math.max(0, most), jobs[a].fromAir) + waiting(i, -most);
  };
  const link = worst < Infinity ? [-1, ...jobs.keys()].map(a => jobs.map((_, i) => linkAtLeast(a, i))) : [];
  const bounds = new Map<string, number>();
  const atLeast = (p: number, lasts: number[]): number => {
    if (p === order.length) return lasts.reduce((sum, a) => sum + (a < 0 ? 0 : jobs[a].back * EMPTY_MIN), 0);
    const key = `${p}:${lasts}`, known = bounds.get(key);
    if (known !== undefined) return known;
    if (bounds.size > MAX_BOUNDS) return 0;
    const i = order[p];
    let least = must[i] ? Infinity : giveAway[i] + atLeast(p + 1, lasts);
    for (let c = 0; c < lasts.length; c++) {
      if (!mayDrive(i, c) || (alike && c > 0 && type[c] === type[c - 1] && lasts[c] === lasts[c - 1])) continue;
      const cost = link[lasts[c] + 1][i];
      if (cost < least) least = Math.min(least, cost + atLeast(p + 1, tidy(lasts.map((a, k) => (k === c ? i : a)), a => a)));
    }
    bounds.set(key, least);
    return least;
  };
  /** Gleiche Wagen in fester Reihenfolge, damit derselbe Stand nur einmal vorkommt. */
  const tidy = <T,>(cars: T[], lastOf: (car: T) => number): T[] => {
    if (!alike) return cars;
    for (let c = 1; c < cars.length; c++) for (let k = c; k > 0 && type[k] === type[k - 1] && lastOf(cars[k]) < lastOf(cars[k - 1]); k--) [cars[k - 1], cars[k]] = [cars[k], cars[k - 1]];
    return cars;
  };

  let states: State[] = [{ cars: type.map(() => FRESH), open: 0 }];
  order.forEach((i, p) => {
    const groups = new Map<string, { rest: number; states: State[] }>();
    const settled = new Map<Car, Car>(), driven = new Map<Car, Car | null>(); // viele Zustände teilen sich dieselben Wagen
    const once = <V,>(known: Map<Car, V>, car: Car, work: () => V): V => { let v = known.get(car); if (v === undefined) known.set(car, v = work()); return v; };
    const keep = (cars: Car[], open: number) => {
      const s: State = { cars: tidy(cars.map(car => once(settled, car, () => settle(car, p + 1))), car => car.last), open };
      const lasts = s.cars.map(car => car.last), key = lasts.join();
      let group = groups.get(key);
      if (!group) groups.set(key, group = { rest: worst < Infinity ? atLeast(p + 1, lasts) : 0, states: [] });
      if (s.cars.reduce((sum, car) => sum + car.least, open + group.rest) > worst + 1e-6 || group.states.some(r => beats(r, s))) return;
      group.states = [...group.states.filter(r => !beats(s, r)), s];
    };
    for (const s of states) {
      if (!must[i]) keep(s.cars, s.open + giveAway[i]);
      s.cars.forEach((car, c) => {
        if (!mayDrive(i, c) || (alike && c > 0 && car === s.cars[c - 1] && type[c] === type[c - 1])) return;
        const next = once(driven, car, () => drive(car, i, p));
        if (next) keep(s.cars.map((x, k) => (k === c ? next : x)), s.open + extra(i, c));
      });
    }
    const costs = new Map([...groups.values()].flatMap(g => g.states.map((s): [State, number] => [s, s.cars.reduce((sum, car) => sum + car.least, s.open + g.rest)])));
    states = [...costs.keys()];
    if (states.length > maxStates) states = states.sort((a, b) => costs.get(a)! - costs.get(b)!).slice(0, maxStates);
  });

  // Ende: jeder Wagen fährt nach Hause; je Wagen der günstigste Stand, von hinten nach vorn abgelesen
  const homeCost = (car: Car, s: Stand) => s.cost + (car.last < 0 ? 0 : jobs[car.last].back * EMPTY_MIN);
  const bestOf = (car: Car) => car.stands.reduce((a, b) => (homeCost(car, b) < homeCost(car, a) ? b : a));
  const total = (s: State) => s.cars.reduce((sum, car) => sum + homeCost(car, bestOf(car)), s.open);
  if (!states.length) return null;
  const end = states.reduce((a, b) => (total(b) < total(a) ? b : a));
  const lanes = jobs.map((_, i) => fixed.get(i) ?? OPEN), by = jobs.map(() => 0);
  end.cars.forEach((car, c) => { for (let s: Stand | null = bestOf(car); s && s.ride >= 0; s = s.before) { lanes[s.ride] = laneAt[c]; by[s.ride] = s.by; } });
  if (!crew.some(Boolean)) nameByStart(day, lanes, fixed);
  return { lanes, by, cost: total(end), open: lanes.filter(l => l === OPEN).length };
}

/** Gleiche Wagen ohne feste Fahrt nach ihrer ersten Fahrt nummerieren, damit derselbe Plan immer gleich aussieht. */
function nameByStart({ jobs, vanCar }: Day, lanes: number[], fixed: Map<number, number>): void {
  const pinned = new Set(fixed.values());
  const first = (c: number) => Math.min(...lanes.flatMap((l, i) => (l === c ? [jobs[i].pickup] : [])), Infinity);
  const to = new Map<number, number>();
  for (const type of [true, false]) {
    const group = vanCar.flatMap((v, c) => (v === type && !pinned.has(c) ? [c] : []));
    [...group].sort((a, b) => { const x = first(a), y = first(b); return x === y ? a - b : x - y; }).forEach((c, k) => to.set(c, group[k]));
  }
  lanes.forEach((l, i) => { lanes[i] = to.get(l) ?? l; });
}

/** Übernähme Wagen c die Fahrt i und bliebe sonst alles gleich: wie lange wartet ihr Gast, wie lange ein anderer, wie viel Luft bleibt? */
export function fit(day: Day, lanes: number[], i: number, c: number): { late: number; others: number; slack: number | null } {
  const row = lanes.map((_, k) => k).filter(k => k === i || lanes[k] === c).sort(byPickup(day.jobs));
  const stops = driveRow(day, row), at = row.indexOf(i);
  const near = [stops[at], stops[at + 1]].flatMap(s => (s?.slack == null ? [] : [s.slack]));
  return { late: stops[at].late, others: Math.max(0, ...stops.filter((_, k) => k !== at).map(s => s.late)), slack: near.length ? Math.min(...near) : null };
}
