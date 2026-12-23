// Dispo-Tab: wer fährt welche Fahrt laut Google Kalender? Der Disponent schreibt den Namen ans Ende von „Ort“
// („✅ Bus4 KK ödendi Saban“); seinen Wagen findet das System über die Wagennamen („Saban / Muhammet“). Wer bei mehreren
// Wagen steht, ist Springer. Namen, die bei uns nicht fahren (Fremdfirma, „Taxi gitti“), zählen wie beim Partner.
import { query } from '../db';
import { driverTokens, FREMDTAXI } from '../utils/calendarDriver';
import { RE_CAL_CANCELLED } from './calendarRides';
import { calendarRideKey } from './demandPace';
import { CostSettings, driverKind, nameKey } from './netEarnings';

/** cars = Wagen, bei denen der Name steht (leer = irgendein eigener); out = fährt nicht für uns */
export interface Driver { key: string; name: string; cars: number[]; out: boolean }
/** Mehrere Fahrer = mehrere Wagen für eine Fahrt; unknown = Wort an der Stelle des Fahrers, das niemand kennt */
export interface Crew { drivers: Driver[]; unknown: string | null }
export const NO_CREW: Crew = { drivers: [], unknown: null };

export const keyOf = (name: string) => nameKey(name).replace(/d$/, 't'); // Muhammed = Muhammet
// Notizen, die statt eines Namens am Ende stehen („Kindersitz“ kommt oft genug vor, um wie ein Fahrer auszusehen)
const NOTE = /^(kinder|baby|hund|koffer|gep[äa]ck|ipta|hotel|flughafen|m[üu]nchen|dachau|freising|kar\.|ca\.)/i;
const looksLikeName = (word: string) => /^\p{Lu}\p{L}{2}/u.test(word.replace(/\./g, '')) && !NOTE.test(word);

/** read = wer fährt laut „Ort“; inCar = eigene Fahrer, die in den Wagen gehören; knows = Wort ist ein Fahrer */
export interface CrewReader { read: (locations: string[]) => Crew; inCar: (car: number) => Driver[]; knows: (word: string) => boolean }
export function crewReader(carNames: string[], cost: CostSettings): CrewReader {
  const ours = new Map<string, Driver>();
  for (const name of [...cost.partners, ...cost.ownDrivers]) if (keyOf(name)) ours.set(keyOf(name), { key: keyOf(name), name, cars: [], out: false });
  carNames.forEach((label, c) => {
    const names = label.split(/[/&+,;]|\s(?:und|ve)\s/i).flatMap(part => {
      const known = part.split(/\s+/).filter(w => ours.has(keyOf(w))); // „Kombi Zeki“
      return known.length ? known : driverTokens(part).length ? [part.trim()] : [];
    });
    for (const name of names) {
      const key = keyOf(name);
      const known = ours.get(key);
      if (!known) ours.set(key, { key, name, cars: [c], out: false });
      else if (!known.cars.includes(c)) known.cars.push(c);
    }
  });
  const find = (word: string): Driver[] => {
    const own = ours.get(keyOf(word));
    if (own) return [own];
    return word === FREMDTAXI || (looksLikeName(word) && driverKind(word, cost) === 'fremd') ? [{ key: keyOf(word), name: word, cars: [], out: true }] : [];
  };
  const read = (locations: string[]): Crew => {
    const found = new Map<string, Driver>();
    let unknown: string | null = null;
    for (const location of locations) {
      const end = driverTokens(location.normalize('NFC'));
      let who = end.flatMap(find);
      // Steht hinter dem Namen noch eine Notiz („Saban 173€ alındı“), gilt der letzte eigene Name davor
      if (!who.length) who = location.split(/[\s,;:]+/).flatMap(w => ours.get(keyOf(w)) ?? []).slice(-1);
      if (!who.length) unknown ??= end.find(looksLikeName) ?? null;
      who.forEach(d => found.set(d.key, d));
    }
    return { drivers: [...found.values()], unknown: found.size ? null : unknown };
  };
  // Steht bei einem Wagen kein Name, fährt ihn jemand, der bei keinem anderen steht
  const all = [...ours.values()];
  return { read, knows: word => find(word).length > 0, inCar: car => { const own = all.filter(d => d.cars.includes(car)); return own.length ? own : all.filter(d => !d.cars.length); } };
}

export interface Entry { uid: string; time: string; location: string }
/** Kalendereinträge je Fahrt (alle Kopien) und die Uhrzeit, falls sie nicht zur Buchung passt — danach fahren die Fahrer. */
export async function calendarOf(date: string): Promise<(key: string, pickup: number) => { at: number | null; entries: Entry[] }> {
  const rows = (await query<{ uid: string; kind: string; booking_id: number | null; ride_time: string; summary: string | null; location: string | null }>(
    `SELECT uid, kind, booking_id, ride_time, summary, location FROM calendar_rides WHERE LEFT(ride_time, 10) = ? AND (booking_id IS NOT NULL OR kind = 'ride')`, [date]))
    .filter(r => !RE_CAL_CANCELLED.test(`${r.summary || ''}\n${r.location || ''}`))
    .map(r => ({ key: r.booking_id ? `b${r.booking_id}` : calendarRideKey(r.uid, date), at: Number(r.ride_time.slice(11, 13)) * 60 + Number(r.ride_time.slice(14, 16)), entry: { uid: r.uid, time: r.ride_time, location: r.location || '' } }));
  return (key, pickup) => {
    const own = rows.filter(r => r.key === key || r.key === /^(b\d+):/.exec(key)?.[1]);
    const near = Math.min(...own.map(r => Math.abs(r.at - pickup)));
    const mine = own.filter(r => Math.abs(r.at - pickup) === near);
    return { at: mine.length && near ? mine[0].at : null, entries: mine.map(r => r.entry) };
  };
}
