// Dispo-Tab: beste Tageseinteilung rund um die vom Admin festgelegten Fahrten.
// Reihenfolge der Ziele: niemand wartet > möglichst wenige Fahrten ohne Wagen > lange Fahrten behalten > wenig Leerfahrt.
import { Job, transfer } from './fleetPlan';

export const OPEN = -1;
export const PARTNER = -2;

export interface Stop { slack: number | null; late: number; free: number; direct: boolean }

/** Fahrten eines Wagens (nach Abholzeit): slack = Minuten Luft bis zur Abholung, late = Gast wartet, Verspätung läuft weiter. */
export function driveRow(jobs: Job[]): Stop[] {
  let prev: Job | null = null, free = 0;
  return jobs.map(j => {
    const slack = prev ? j.latest - (free + transfer(prev, j)) : null;
    const direct = !!prev && free + prev.back > j.pickup - j.approach; // keine Zeit für den Umweg über München
    const late = Math.max(0, -(slack ?? 0));
    prev = j;
    free = j.arrive + late;
    return { slack, late, free, direct };
  });
}

const maxStates = (cars: number) => (cars <= 4 ? 3000 : 600);
const LATE = 1e6, LATE_MIN = 1e4, NO_CAR = 1e5;

/** Zeile je Fahrt: 0…cars−1, OPEN oder PARTNER. `fixed` bleibt, wo es ist — auch wenn es dadurch eng wird. */
export function planDay(jobs: Job[], cars: number, fixed: Map<number, number>): number[] {
  const order = jobs.map((_, i) => i).filter(i => fixed.get(i) !== PARTNER).sort((a, b) => jobs[a].pickup - jobs[b].pickup || a - b);
  const alike = ![...fixed.values()].some(l => l >= 0); // ohne feste Fahrten sind alle Wagen gleich
  type State = { last: number[]; free: number[]; cost: number; lanes: number[] };
  let states: State[] = [{ last: new Array(cars).fill(-1), free: new Array(cars).fill(0), cost: 0, lanes: [] }];
  for (const i of order) {
    const j = jobs[i];
    const best = new Map<string, State>();
    const keep = (s: State) => {
      const slots = s.last.map((l, c) => `${l}@${Math.round(s.free[c])}`);
      const key = (alike ? slots.sort() : slots).join();
      const old = best.get(key);
      if (!old || s.cost < old.cost) best.set(key, s);
    };
    const want = fixed.get(i);
    for (const s of states) {
      if (want === undefined) keep({ ...s, cost: s.cost + NO_CAR + 3 * j.ride, lanes: [...s.lanes, OPEN] });
      for (let c = 0; c < cars; c++) {
        if (want !== undefined && want !== c) continue;
        const prev = s.last[c] < 0 ? null : jobs[s.last[c]];
        const empty = prev ? transfer(prev, j) : j.approach;
        const late = prev ? Math.max(0, s.free[c] + empty - j.latest) : 0;
        if (late > 0 && want === undefined) continue;
        const last = [...s.last], free = [...s.free];
        last[c] = i;
        free[c] = j.arrive + late;
        keep({ last, free, cost: s.cost + empty + (late > 0 ? LATE + late * LATE_MIN : 0), lanes: [...s.lanes, c] });
      }
    }
    states = [...best.values()].sort((a, b) => a.cost - b.cost).slice(0, maxStates(cars));
  }
  const out = jobs.map((_, i) => fixed.get(i) ?? OPEN);
  order.forEach((i, k) => { out[i] = states[0].lanes[k]; });
  return out;
}

/** Für eine Fahrt ohne Wagen: welcher Wagen könnte sie mit der geringsten Verspätung doch noch fahren? */
export function leastLate(jobs: Job[], lanes: number[], cars: number, i: number): { lane: number; late: number; others: number } | null {
  let best: { lane: number; late: number; others: number } | null = null;
  for (let c = 0; c < cars; c++) {
    const row = jobs.map((_, k) => k).filter(k => k === i || lanes[k] === c).sort((a, b) => jobs[a].pickup - jobs[b].pickup || a - b);
    const stops = driveRow(row.map(k => jobs[k]));
    const late = stops[row.indexOf(i)].late;
    const others = Math.max(0, ...stops.filter((_, k) => row[k] !== i).map(s => s.late));
    if (!best || Math.max(late, others) < Math.max(best.late, best.others)) best = { lane: c, late, others };
  }
  return best;
}
