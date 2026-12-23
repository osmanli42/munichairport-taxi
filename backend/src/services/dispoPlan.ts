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
}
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
const shiftCost = (span: number) => Math.max(0, span - SHIFT) * SHIFT_MIN;
const maxStates = (cars: number) => (cars <= 4 ? 2000 : 800);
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

export interface Plan { lanes: number[]; cost: number; open: number }

/** Zeile je Fahrt: 0…Wagen−1, OPEN oder PARTNER. `fixed` bleibt, wo es ist — auch wenn es dadurch eng wird. */
export function planDay(day: Day, fixed: Map<number, number>): Plan {
  const { jobs, go, worth, van, vanCar } = day;
  const cars = vanCar.length;
  const order = jobs.map((_, i) => i).filter(i => fixed.get(i) !== PARTNER).sort(byPickup(jobs));
  const calm = Math.max(0, ...jobs.map(j => j.arrive + j.back)) - SHIFT; // wer erst ab hier anfängt, bekommt keinen überlangen Tag mehr
  const alike = ![...fixed.values()].some(l => l >= 0); // ohne feste Fahrten sind Wagen desselben Typs gleich
  type State = { last: number[]; free: number[]; start: number[]; cost: number; lane: number; from: State | null };
  let states: State[] = [{ last: new Array(cars).fill(-1), free: new Array(cars).fill(0), start: new Array(cars).fill(0), cost: 0, lane: OPEN, from: null }];
  for (const i of order) {
    const j = jobs[i];
    const best = new Map<string, State>();
    const keep = (s: State) => {
      const slots = s.last.map((l, c) => `${vanCar[c] ? 'v' : 'k'}${l}@${Math.round(s.free[c])}/${Math.round(Math.min(s.start[c], calm))}`);
      const key = (alike ? slots.sort() : slots).join();
      const old = best.get(key);
      if (!old || s.cost < old.cost) best.set(key, s);
    };
    const want = fixed.get(i);
    for (const s of states) {
      if (want === undefined) keep({ ...s, cost: s.cost + HANDOVER + Math.max(MIN_WORTH, worth[i]), lane: OPEN, from: s });
      for (let c = 0; c < cars; c++) {
        if (want !== undefined ? want !== c : van[i] && !vanCar[c]) continue;
        const p = s.last[c];
        const slack = p < 0 ? Infinity : j.latest - s.free[c] - go[p][i];
        if (slack < 0 && want === undefined) continue;
        const empty = p < 0 ? j.approach * EMPTY_MIN
          : Math.min((jobs[p].back + j.approach) * EMPTY_MIN, go[p][i] * EMPTY_MIN + Math.max(0, slack) * WAIT_MIN);
        const tight = p < 0 ? 0 : tightness(Math.max(0, slack), jobs[p].fromAir);
        const last = [...s.last], free = [...s.free], start = [...s.start];
        if (p < 0) start[c] = j.pickup - j.approach;
        last[c] = i;
        free[c] = j.arrive + Math.max(0, -slack);
        const longer = shiftCost(free[c] + j.back - start[c]) - (p < 0 ? 0 : shiftCost(s.free[c] + jobs[p].back - start[c]));
        keep({ last, free, start, cost: s.cost + empty + tight + longer + (slack < 0 ? LATE - slack * LATE_MIN : 0), lane: c, from: s });
      }
    }
    states = [...best.values()].sort((a, b) => a.cost - b.cost).slice(0, maxStates(cars));
  }
  const home = (s: State) => s.cost + s.last.reduce((sum, l) => sum + (l < 0 ? 0 : jobs[l].back * EMPTY_MIN), 0);
  let end = states[0], cost = home(end);
  for (const s of states) { const c = home(s); if (c < cost) { end = s; cost = c; } }
  const lanes = jobs.map((_, i) => fixed.get(i) ?? OPEN);
  let s: State | null = end;
  for (let k = order.length - 1; k >= 0; k--) { lanes[order[k]] = s!.lane; s = s!.from; }
  if (alike) nameByStart(day, lanes);
  return { lanes, cost, open: lanes.filter(l => l === OPEN).length };
}

/** Gleiche Wagen nach ihrer ersten Fahrt nummerieren, damit derselbe Plan immer gleich aussieht. */
function nameByStart({ jobs, vanCar }: Day, lanes: number[]): void {
  const first = (c: number) => Math.min(...lanes.flatMap((l, i) => (l === c ? [jobs[i].pickup] : [])), Infinity);
  const to = new Map<number, number>();
  for (const type of [true, false]) {
    const group = vanCar.flatMap((v, c) => (v === type ? [c] : []));
    [...group].sort((a, b) => { const x = first(a), y = first(b); return x === y ? a - b : x - y; }).forEach((c, k) => to.set(c, group[k]));
  }
  lanes.forEach((l, i) => { if (l >= 0) lanes[i] = to.get(l)!; });
}

/** Für eine Fahrt ohne Wagen: welcher Wagen könnte sie mit der geringsten Verspätung doch noch fahren? */
export function leastLate(day: Day, lanes: number[], i: number): { lane: number; late: number; others: number } | null {
  let best: { lane: number; late: number; others: number } | null = null;
  for (let c = 0; c < day.vanCar.length; c++) {
    if (day.van[i] && !day.vanCar[c]) continue;
    const row = lanes.map((_, k) => k).filter(k => k === i || lanes[k] === c).sort(byPickup(day.jobs));
    const stops = driveRow(day, row);
    const late = stops[row.indexOf(i)].late;
    const others = Math.max(0, ...stops.filter((_, k) => row[k] !== i).map(s => s.late));
    if (!best || Math.max(late, others) < Math.max(best.late, best.others)) best = { lane: c, late, others };
  }
  return best;
}
