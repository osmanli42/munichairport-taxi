// Statistik „Abgegebene Fahrten“ (Dashboard): was wir an Fremdfirmen weitergegeben haben, je Fahrt und Firma.
// Nur Lesen. Welche Fahrt abgegeben ist, entscheidet dieselbe Regel wie beim Umsatz (services/netEarnings.ts), gezählt
// wird nach Fahrttag wie im Tagesarchiv: Buchungen (Hin & Rück am Tag der Hinfahrt) und Fahrten nur im Google Kalender.
import { query } from '../db';
import { bookingDrivers, calendarDrivers, driverKind, DRIVER_FIELDS, DRIVER_JOINS, loadCostSettings, nameKey } from './netEarnings';

export type GivenRide = {
  /** Buchung oder null = steht nur im Kalender */
  id: number | null; time: string; name: string; from: string | null; to: string | null;
  price: number | null; estimated: boolean; roundtrip: boolean;
  /** abgegebener Teil des Preises; fährt ein eigener Wagen mit, weniger als price */
  given: number; firms: Array<{ name: string; given: number }>;
};

const wall = (s: unknown) => String(s || '').replace(' ', 'T').slice(0, 16);

/** Alle abgegebenen Fahrten ab diesem Tag, auch schon vergebene in der Zukunft; die neueste zuerst. */
export async function givenRides(from: string, includeCalendar: boolean): Promise<GivenRide[]> {
  const settings = await loadCostSettings();
  const [bookings, calendar] = await Promise.all([
    query<any>(`SELECT b.id, b.name, b.pickup_datetime AS at, b.pickup_address, b.dropoff_address, b.price, b.calendar_price_estimated AS estimated, b.trip_type, ${DRIVER_FIELDS}
      FROM bookings b ${DRIVER_JOINS} WHERE b.status <> 'cancelled' AND LEFT(b.pickup_datetime, 10) >= ?`, [from]),
    includeCalendar ? query<any>(`SELECT summary, ride_time AS at, pickup_address, dropoff_address, price, price_estimated AS estimated, location
      FROM calendar_rides WHERE kind = 'ride' AND LEFT(ride_time, 10) >= ?`, [from]) : [],
  ]);
  // „Paşa“ und „Pasa“ sind eine Firma: gezeigt wird die häufigste Schreibweise
  const spelling = new Map<string, Map<string, number>>();
  const out: GivenRide[] = [];
  const take = (r: any, id: number | null, name: string, parts: string[][]) => {
    const share = new Map<string, number>();
    for (const drivers of parts) for (const d of drivers) {
      if (driverKind(d, settings) !== 'fremd') continue;
      const key = nameKey(d), names = spelling.get(key) || new Map<string, number>();
      share.set(key, (share.get(key) || 0) + 1 / drivers.length / parts.length);
      spelling.set(key, names.set(d, (names.get(d) || 0) + 1));
    }
    if (!share.size) return;
    const price = r.price == null ? null : Number(r.price) || 0, firms = [...share].map(([key, s]) => ({ name: key, given: Math.round((price || 0) * s * 100) / 100 }));
    out.push({
      id, time: wall(r.at), name: name.slice(0, 80), from: r.pickup_address || null, to: r.dropoff_address || null, price, estimated: price != null && Number(r.estimated) === 1,
      roundtrip: r.trip_type === 'roundtrip', given: Math.round(firms.reduce((a, f) => a + f.given, 0) * 100) / 100, firms,
    });
  };
  for (const b of bookings) take(b, b.id, String(b.name || ''), bookingDrivers(b, settings));
  for (const r of calendar) take(r, null, String(r.summary || ''), calendarDrivers(r.location, settings));
  for (const r of out) for (const f of r.firms) f.name = [...spelling.get(f.name)!].sort((a, b) => b[1] - a[1])[0][0];
  return out.sort((a, b) => b.time.localeCompare(a.time));
}
