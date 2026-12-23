// Dispo-Tab: gemeinsame Rechen- und Textbausteine für Zeitachse, Listen und Fahrtansicht. Zeiten sind Minuten des Tages.
import type { DispoRide } from '@/lib/api';
import { minutesToHHMM } from '@/components/discount/format';

export const OPEN = -1, PARTNER = -2;
export const TIGHT = 10; // weniger Minuten Luft = eng
export const VEHICLE: Record<string, string> = { kombi: 'Kombi', van: 'Van', grossraumtaxi: 'Großraum' };

export const clock = (m: number) => minutesToHHMM(((Math.round(m) % 1440) + 1440) % 1440);
export const euro = (n: number) => `${Math.round(n).toLocaleString('de-DE')} €`;
export const berlinDate = (plus: number) => new Date(Date.now() + plus * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const berlinMinute = () => { const [h, m] = new Date().toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).split(':').map(Number); return h * 60 + m; };
export const dur = (min: number) => { const m = Math.round(min), h = Math.floor(m / 60); return h ? `${h} sa${m % 60 ? ` ${m % 60} dk` : ''}` : `${m} dk`; };
export const dayName = (date: string, opts: Intl.DateTimeFormatOptions, lang = 'tr-TR') => new Date(`${date}T12:00:00Z`).toLocaleDateString(lang, { timeZone: 'UTC', ...opts });

/** Kurzer Ortsname: Ort außerhalb Münchens, sonst Straße oder Hotel. */
export function place(r: DispoRide, end: 'from' | 'to'): string {
  if (end === 'from' ? r.fromAir : r.toAir) return 'Havalimanı';
  const address = r[end];
  if (!address) return '?';
  const town = /\b\d{5}\s+([^,(]+)/.exec(address)?.[1].trim();
  return town && !/^(münchen|munich|münih)/i.test(town) ? town : address.split(',')[0].trim();
}
/** Zeit in der Buchung; der Plan kann sie im Vorschlag oder nach einer Zusage verschoben haben. */
export const bookedAt = (r: DispoRide) => (r.answer?.local ? r.answer.from : r.pickup - r.by);
/** Zusage nur im Dispo-Tab: was in Buchung und Kalender noch steht. */
export const stillBooked = (r: DispoRide) => (r.inCalendar != null ? `Siparişte ${clock(bookedAt(r))}, takvimde ${clock(r.inCalendar)} yazıyor.` : `Siparişte ve takvimde hâlâ ${clock(bookedAt(r))} yazıyor.`);
export const route = (r: DispoRide) => `${place(r, 'from')} → ${place(r, 'to')}`;
/** Woraus die Zeit bis zur Ankunft besteht: „yol 1 sa 20 dk + 5 dk biniş“. */
export function timeParts(r: DispoRide): string {
  const board = Math.round(r.arrive - r.late - r.pickup) - r.exit - r.drive;
  return [`yol ${dur(r.drive)}`, r.exit > 0 && `${r.exit} dk uçuş beklemesi`, board > 0 && `${board} dk biniş`, r.late > 0 && `${r.late} dk gecikme`].filter(Boolean).join(' + ');
}
/** Fahrzeug und Personen in einem Wort: „Van · 4 kişi“. */
export const seats = (r: DispoRide) => [r.vehicle && (VEHICLE[r.vehicle] || r.vehicle), r.passengers && `${r.passengers} kişi`].filter(Boolean).join(' · ');

export type Tone = 'good' | 'tight' | 'bad';
export const TONE: Record<Tone, string> = { good: 'bg-emerald-50 text-emerald-800', tight: 'bg-amber-100 text-amber-900', bad: 'bg-red-100 text-red-800' };

/** Luft vor einer Fahrt, wie sie im Plan steht; null = erste Fahrt des Wagens. */
export function gapOf(r: DispoRide): { tone: Tone; text: string } | null {
  if (r.late > 0) return { tone: 'bad', text: `${r.late} dk geç kalır` };
  if (r.slack == null) return null;
  return r.slack < TIGHT ? { tone: 'tight', text: `sıkışık, ${r.slack} dk pay` } : { tone: 'good', text: r.slack >= 120 ? 'rahat yetişir' : `${r.slack} dk pay` };
}

/** Was passiert, wenn Wagen c diese Fahrt übernimmt und sonst alles bleibt. */
export function fitOf(r: DispoRide, c: number): { tone: Tone; text: string } {
  const f = r.fits[c];
  const waits = [f.late > 0 && `bu müşteri ${f.late}`, f.others > 0 && `başka müşteri ${f.others}`].filter(Boolean);
  if (waits.length) return { tone: 'bad', text: `${waits.join(', ')} dk bekler` };
  if (!f.van) return { tone: 'tight', text: 'Kombi, bu fahrt Van istiyor' };
  if (f.slack == null) return { tone: 'good', text: 'araç boş' };
  return f.slack < TIGHT ? { tone: 'tight', text: `sığar ama sıkışık, ${f.slack} dk pay` } : { tone: 'good', text: f.slack >= 120 ? 'rahat sığar' : `sığar, ${f.slack} dk pay` };
}
/** Offene Fahrt: der Wagen, bei dem am wenigsten gewartet würde. */
export function leastWait(r: DispoRide): number | null {
  const wait = (c: number) => Math.max(r.fits[c].late, r.fits[c].others);
  const able = r.fits.flatMap((f, c) => (f.van ? [c] : []));
  return able.length ? able.reduce((a, b) => (wait(b) < wait(a) ? b : a)) : null;
}

/** Engste Stelle des Tages: so viele Gäste brauchen gleichzeitig einen Wagen (Partner zählt nicht). Fluggäste erst, wenn sie herauskommen. */
export function rush(rides: DispoRide[]): { at: number; count: number } {
  const busy = rides.filter(r => r.lane !== PARTNER).map(r => ({ from: r.pickup + r.exit, to: r.arrive - r.late }));
  return busy.map(r => ({ at: r.from, count: busy.filter(x => x.from <= r.from && x.to > r.from).length })).reduce((a, b) => (b.count > a.count ? b : a), { at: 0, count: 0 });
}

/** Fahrertag eines Wagens: erste Anfahrt bis zurück in München. */
export function span(row: DispoRide[]): { from: number; to: number } | null {
  return row.length ? { from: Math.min(...row.map(r => r.start)), to: Math.max(...row.map(r => r.end)) } : null;
}

/** Was der Wagen laut Plan gerade macht. */
export function doing(row: DispoRide[], now: number): string {
  for (const r of row) {
    if (now < r.start) return `boşta, ${clock(r.start)} çıkar`;
    if (now < r.pickup) return r.direct && now < r.pickup - r.empty ? `bekliyor, ${clock(r.pickup - r.empty)} çıkar` : `yolda, alış ${clock(r.pickup)}`;
    if (now < r.arrive) return `müşteriyle, varış ~${clock(r.arrive)}`;
    if (now < r.end) return `Münih’e dönüyor, ~${clock(r.end)}`;
  }
  return row.length ? 'bugünkü fahrtlar bitti' : 'boşta';
}

/** Name, wie er im Kalender steht. */
export const driverName = (name: string) => (name === 'Fremdtaxi' ? 'Taxi gitti' : name);
/** Zweiter Wagen derselben Fahrt („M.Ali & Saban“). */
export const isSecondCar = (r: DispoRide) => /\+\d+$/.test(r.key);

/** Arbeitszeit eines Fahrers: erste Anfahrt bis zurück, ohne Pausen ab drei Stunden (zwei Schichten am selben Tag). */
export function workTime(row: DispoRide[]): number {
  const s = span(row);
  return s ? row.slice(1).reduce((sum, r, i) => { const rest = r.start - row[i].end; return rest >= 180 ? sum - rest : sum; }, s.to - s.from) : 0;
}
export interface DriverDay { name: string; rides: DispoRide[]; from: number; to: number; work: number; late: boolean }
/** Eigene Fahrer laut Kalender mit ihrem Tag, der längste zuerst. */
export function driverDays(rides: DispoRide[]): DriverDay[] {
  const own = rides.filter(r => r.driver && !r.out && r.lane >= 0);
  return Array.from(new Set(own.map(r => r.driver!))).map(name => {
    const mine = own.filter(r => r.driver === name), s = span(mine)!;
    return { name, rides: mine, ...s, work: workTime(mine), late: mine.some(r => r.late > 0) };
  }).sort((a, b) => b.rides.length - a.rides.length || a.name.localeCompare(b.name));
}
export const LONG_DAY = 600; // Minuten, ab hier ist der Fahrertag zu lang

export const revenue = (rides: DispoRide[]) => rides.reduce((sum, r) => sum + (r.price ?? 0), 0);
