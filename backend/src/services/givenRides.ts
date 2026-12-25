// Fahrten je Fahrer: Dashboard-Karte „Abgegebene Fahrten“ und Statistik „Fahrten nach Fahrer“. Nur Lesen.
// Wem eine Fahrt gehört (eigener Fahrer, Partner, Fremdfirma), entscheidet dieselbe Regel wie beim Umsatz
// (services/netEarnings.ts), gezählt wird nach Fahrttag wie im Tagesarchiv: Buchungen (Hin & Rück am Tag der
// Hinfahrt) und Fahrten, die nur im Google Kalender stehen. Fahren zwei, bekommt jeder seinen Teil des Preises.
import { query } from '../db';
import { bookingDrivers, calendarDrivers, DriverKind, driverKind, DRIVER_FIELDS, DRIVER_JOINS, knownDriver, loadCostSettings, nameKey } from './netEarnings';

type RideBase = {
  /** Buchung oder null = steht nur im Kalender */
  id: number | null; time: string; name: string; from: string | null; to: string | null;
  /** Abholzeit der Rückfahrt */
  back: string | null;
  price: number | null; estimated: boolean; roundtrip: boolean;
};
export type GivenRide = RideBase & {
  /** abgegebener Teil des Preises; fährt ein eigener Wagen mit, weniger als price */
  given: number; firms: Array<{ name: string; given: number }>;
};
/**
 * key = Name ohne Akzente und Großschreibung; former = früherer Mitarbeiter. Ohne Fahrer: NO_DRIVER = schon gefahren,
 * aber keiner eingetragen, OPEN = steht noch an. leg = fährt bei Hin & Rück nur die Hinfahrt oder nur die Rückfahrt.
 */
type Share = { key: string; name: string; kind: DriverKind | 'former' | 'none' | 'open'; amount: number; leg: 'out' | 'back' | null };
type DriverRide = RideBase & { given: number; shares: Share[] };

export const NO_DRIVER = '-', OPEN = '--';
const wall = (s: unknown) => String(s || '').replace(' ', 'T').slice(0, 16);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Alle nicht stornierten Fahrten in diesen Tagen mit dem Anteil jedes Fahrers, die neueste zuerst. */
async function driverRides(from: string, to: string, includeCalendar: boolean, now = ''): Promise<DriverRide[]> {
  const settings = await loadCostSettings();
  const [bookings, calendar] = await Promise.all([
    query<any>(`SELECT b.id, b.name, b.pickup_datetime AS at, b.return_datetime AS back, b.pickup_address, b.dropoff_address, b.price, b.calendar_price_estimated AS estimated, b.trip_type, ${DRIVER_FIELDS}
      FROM bookings b ${DRIVER_JOINS} WHERE b.status <> 'cancelled' AND LEFT(b.pickup_datetime, 10) BETWEEN ? AND ?`, [from, to]),
    includeCalendar ? query<any>(`SELECT summary, ride_time AS at, pickup_address, dropoff_address, price, price_estimated AS estimated, location
      FROM calendar_rides WHERE kind = 'ride' AND LEFT(ride_time, 10) BETWEEN ? AND ?`, [from, to]) : [],
  ]);
  // „Paşa“ und „Pasa“ sind einer: gezeigt wird der Name aus den Einstellungen, sonst die häufigste Schreibweise
  const spelling = new Map<string, Map<string, number>>();
  const known = new Map<string, string>();
  const out: DriverRide[] = [];
  const take = (r: any, id: number | null, name: string, parts: string[][]) => {
    const roundtrip = r.trip_type === 'roundtrip', time = wall(r.at), back = roundtrip && r.back ? wall(r.back) : null;
    const part = new Map<string, { kind: Share['kind']; s: number; leg: Share['leg'] }>();
    parts.forEach((drivers, i) => {
      const leg = !roundtrip || parts.length !== 2 ? null : i ? 'back' : 'out';
      const put = (key: string, kind: Share['kind'], s: number) => { const p = part.get(key); part.set(key, { kind, s: (p?.s || 0) + s, leg: !p || p.leg === leg ? leg : null }); };
      if (!drivers.length) { const open = (leg === 'back' && back ? back : time) > now; put(open ? OPEN : NO_DRIVER, open ? 'open' : 'none', 1 / parts.length); }
      for (const d of drivers) {
        const own = knownDriver(d, settings), key = nameKey(own?.name ?? d), names = spelling.get(key) || new Map<string, number>();
        if (own) known.set(key, own.name);
        put(key, own?.former ? 'former' : driverKind(d, settings), 1 / drivers.length / parts.length);
        spelling.set(key, names.set(d, (names.get(d) || 0) + 1));
      }
    });
    const price = r.price == null ? null : Number(r.price) || 0;
    const shares = [...part].map(([key, p]): Share & { s: number } => ({ key, name: key, kind: p.kind, leg: p.leg, s: p.s, amount: p.kind === 'fremd' ? round2((price || 0) * p.s) : 0 }));
    const given = round2(shares.reduce((a, x) => a + x.amount, 0));
    // Der Rest gehört uns; der Letzte bekommt den Rundungscent, damit die Summe genau der Preis ist
    const ours = shares.filter((x) => x.kind !== 'fremd'), all = ours.reduce((a, x) => a + x.s, 0);
    let left = round2((price || 0) - given);
    const total = left;
    ours.forEach((x, i) => { x.amount = i === ours.length - 1 ? left : round2((total * x.s) / all); left = round2(left - x.amount); });
    out.push({
      id, time, back, name: name.slice(0, 80), from: r.pickup_address || null, to: r.dropoff_address || null, price, estimated: price != null && Number(r.estimated) === 1,
      roundtrip, given, shares: shares.map(({ s: _s, ...x }) => x),
    });
  };
  for (const b of bookings) take(b, b.id, String(b.name || ''), bookingDrivers(b, settings));
  for (const r of calendar) take(r, null, String(r.summary || ''), calendarDrivers(r.location, settings));
  for (const r of out) for (const s of r.shares) if (s.kind !== 'none' && s.kind !== 'open') s.name = known.get(s.key) || [...spelling.get(s.key)!].sort((a, b) => b[1] - a[1])[0][0];
  return out.sort((a, b) => b.time.localeCompare(a.time));
}

/** Alle abgegebenen Fahrten ab diesem Tag, auch schon vergebene in der Zukunft; die neueste zuerst. */
export async function givenRides(from: string, includeCalendar: boolean): Promise<GivenRide[]> {
  return (await driverRides(from, '9999-12-31', includeCalendar)).flatMap(({ shares, ...r }) => {
    const firms = shares.filter((s) => s.kind === 'fremd').map((s) => ({ name: s.name, given: s.amount }));
    return firms.length ? [{ ...r, firms }] : [];
  });
}

type Sum = { count: number; sum: number; ahead: number; unpriced: number };
export type DriverSum = Sum & { key: string; name: string; kind: Share['kind'] };
/** period: '' = alles, „2026“ oder „2026-12“ */
const span = (period: string): [string, string] => (period.length === 7 ? [`${period}-01`, `${period}-31`] : period ? [`${period}-01-01`, `${period}-12-31`] : ['2000-01-01', '9999-12-31']);

/** Je Fahrer Anzahl und Summe; own = was wir selbst gefahren sind (auch ohne eingetragenen Fahrer), given = abgegeben. */
export async function driverSums(period: string, includeCalendar: boolean, now: string): Promise<{ own: Sum; given: Sum; drivers: DriverSum[] }> {
  const zero = (): Sum => ({ count: 0, sum: 0, ahead: 0, unpriced: 0 }), own = zero(), given = zero(), by = new Map<string, DriverSum>();
  for (const r of await driverRides(...span(period), includeCalendar, now)) {
    const count = (s: Sum, amount: number, at = r.time) => { s.count++; s.sum = round2(s.sum + amount); if (at > now) s.ahead++; if (r.price === null) s.unpriced++; };
    for (const s of r.shares) {
      if (!by.has(s.key)) by.set(s.key, { key: s.key, name: s.name, kind: s.kind, ...zero() });
      count(by.get(s.key)!, s.amount, s.leg === 'back' && r.back ? r.back : r.time);
    }
    if (r.shares.some((s) => s.kind === 'fremd')) count(given, r.given);
    if (r.shares.some((s) => s.kind !== 'fremd')) count(own, (r.price || 0) - r.given);
  }
  return { own, given, drivers: [...by.values()].sort((a, b) => b.sum - a.sum || b.count - a.count) };
}

/** Die Fahrten eines Fahrers mit seinem Anteil am Preis, die neueste zuerst. */
export async function ridesOfDriver(key: string, period: string, includeCalendar: boolean, now: string): Promise<Array<RideBase & { amount: number; leg: Share['leg'] }>> {
  return (await driverRides(...span(period), includeCalendar, now)).flatMap(({ shares, given: _given, ...r }) => {
    const mine = shares.find((s) => s.key === key);
    return mine ? [{ ...r, amount: mine.amount, leg: mine.leg }] : [];
  });
}

/** Monat der ersten Fahrt, für die Auswahl des Zeitraums */
export async function firstRideMonth(includeCalendar: boolean): Promise<string | null> {
  const [r] = await query<{ m: string | null }>(`SELECT MIN(m) AS m FROM (SELECT MIN(LEFT(pickup_datetime, 7)) AS m FROM bookings WHERE status <> 'cancelled' AND pickup_datetime >= '2000'
    ${includeCalendar ? "UNION ALL SELECT MIN(LEFT(ride_time, 7)) FROM calendar_rides WHERE kind = 'ride'" : ''}) x`);
  return r?.m || null;
}
