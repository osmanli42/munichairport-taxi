// Fahrzeugeinteilung: Welche Fahrt kann derselbe Wagen nach einer anderen noch schaffen — auch direkt vom Zielort aus,
// z. B. Gast am Flughafen absetzen und dort den nächsten abholen, ohne leer nach München zurückzufahren.
// Zeiten in Minuten ab 00:00 des Fahrttags.

export interface Job {
  pickup: number;
  latest: number;   // spätestens am Abholort (Fluggäste kommen erst nach der Landung heraus)
  arrive: number;   // Gast abgesetzt, Wagen am Zielort frei
  approach: number; // Leerfahrt München → Abholort
  ride: number;
  back: number;     // Leerfahrt Ziel → München
  fromAir: boolean;
  toAir: boolean;
  optional?: boolean; // gedachte Fahrt: verdrängt nie eine echte
}

/** Leerfahrt vom Ziel der einen zum Abholort der anderen; über München, wenn die direkte Strecke nicht bekannt ist. */
export function transfer(a: Job, b: Job): number {
  if (a.toAir && b.fromAir) return 0;
  const viaBase = a.back + b.approach;
  if (a.toAir && b.toAir) return Math.min(b.ride, viaBase); // Flughafen → Abholort = Strecke von b rückwärts
  if (a.fromAir && b.fromAir) return Math.min(a.ride, viaBase);
  return viaBase;
}
const follows = (a: Job, b: Job) => a.pickup <= b.pickup && a.arrive + transfer(a, b) <= b.latest;

/** Wie viele Fahrzeuge eingetragene Fahrten binden, solange `job` gefahren wird (job selbst nicht mitgezählt). */
export function carsBusyDuring(job: Job, others: Job[]): number {
  const clash = others.filter(o => !follows(o, job) && !follows(job, o));
  // Fahrten, die ein Wagen nacheinander schafft, zusammenlegen (kleinste Pfadüberdeckung über Matching)
  const prev = new Array<number>(clash.length).fill(-1);
  const next = clash.map((a, i) => clash.flatMap((b, j) => (i !== j && (a.pickup < b.pickup || i < j) && follows(a, b) ? [j] : [])));
  const link = (i: number, seen: Set<number>): boolean => next[i].some(j => {
    if (seen.has(j)) return false;
    seen.add(j);
    if (prev[j] >= 0 && !link(prev[j], seen)) return false;
    prev[j] = i;
    return true;
  });
  return clash.length - clash.filter((_, i) => link(i, new Set())).length;
}

/**
 * Fahrten auf Fahrzeuge verteilen: möglichst viele auf die ersten `cars` Wagen, bei Gleichstand
 * die langen Fahrten zuerst und mit wenig Leerfahrt.
 * Zeilen ab `cars` = es fehlt ein Fahrzeug. Rückgabe: Indizes je Zeile, nach Abholzeit.
 */
export function assignCars(jobs: Job[], cars: number): number[][] {
  const order = jobs.map((_, i) => i).sort((a, b) => jobs[a].pickup - jobs[b].pickup || a - b);
  // Erst die echten Fahrten; gedachte kommen nur dazu, wenn dafür keine echte den Wagen verliert
  let rows = cover(jobs, order.filter(i => !jobs[i].optional), cars);
  for (const x of order.filter(i => jobs[i].optional)) {
    const kept = new Set([...rows.flat(), x]);
    const trial = cover(jobs, order.filter(i => kept.has(i)), cars);
    if (trial.flat().length === kept.size) rows = trial;
  }
  const done = new Set(rows.flat());
  for (let rest = order.filter(i => !done.has(i)); rest.length > 0; rest = rest.filter(i => !done.has(i))) {
    const [row] = cover(jobs, rest, 1);
    row.forEach(i => done.add(i));
    rows.push(row);
  }
  return [...rows.slice(0, cars), ...rows.slice(cars).sort((a, b) => jobs[a[0]].pickup - jobs[b[0]].pickup)];
}

// Kostenminimaler Fluss: je Wagen ein Weg durch die Fahrten, jede Fahrt höchstens einmal
function cover(jobs: Job[], order: number[], cars: number): number[][] {
  const n = order.length, S = 2 * n, T = S + 1;
  type Edge = { to: number; cap: number; cost: number; rev: number };
  const g: Edge[][] = Array.from({ length: T + 1 }, () => []);
  const add = (a: number, b: number, cost: number) => {
    g[a].push({ to: b, cap: 1, cost, rev: g[b].length });
    g[b].push({ to: a, cap: 0, cost: -cost, rev: g[a].length - 1 });
  };
  order.forEach((x, i) => {
    add(S, 2 * i, jobs[x].approach);
    add(2 * i, 2 * i + 1, -1e6 - 3 * jobs[x].ride);
    add(2 * i + 1, T, jobs[x].back);
    for (let k = i + 1; k < n; k++) if (follows(jobs[x], jobs[order[k]])) add(2 * i + 1, 2 * k, transfer(jobs[x], jobs[order[k]]));
  });
  for (let c = 0; c < cars; c++) {
    const dist = new Array<number>(T + 1).fill(Infinity);
    const via: ([number, Edge] | null)[] = new Array(T + 1).fill(null);
    dist[S] = 0;
    for (let changed = true; changed;) {
      changed = false;
      g.forEach((es, a) => es.forEach(e => {
        if (e.cap && dist[a] + e.cost < dist[e.to] - 1e-6) { dist[e.to] = dist[a] + e.cost; via[e.to] = [a, e]; changed = true; }
      }));
    }
    if (!(dist[T] < 0)) break;
    for (let b = T; b !== S;) { const [a, e] = via[b]!; e.cap = 0; g[b][e.rev].cap = 1; b = a; }
  }
  const rows = g[S].filter(e => e.cap === 0).map(first => {
    const row: number[] = [];
    for (let v = first.to; ;) {
      row.push(order[v / 2]);
      const e = g[v + 1].find(x => x.cap === 0 && x.to !== v && g[x.to][x.rev].cap === 1 && (x.to === T || x.to % 2 === 0));
      if (!e || e.to === T) return row;
      v = e.to;
    }
  });
  return [...rows.sort((a, b) => jobs[a[0]].pickup - jobs[b[0]].pickup), ...Array.from({ length: cars - rows.length }, () => [])];
}
