// Dispo-Tab: fertige Texte für Gast, Partner und Fahrer. Verschickt wird nichts — der Admin schickt sie selbst über WhatsApp.
import type { DispoRide } from '@/lib/api';
import { clock, dayName, VEHICLE } from './plan';

const BRAND = 'Flughafen München Taxi';
const PAY: Record<string, string> = { cash: 'Bar', card: 'Karte', invoice: 'Rechnung', ueberweisung: 'Überweisung' };
const longDate = (date: string, lang: 'de' | 'en') => dayName(date, { weekday: 'long', day: 'numeric', month: lang === 'en' ? 'long' : '2-digit', year: 'numeric' }, lang === 'en' ? 'en-GB' : 'de-DE');

/** Bitte an den Gast um eine andere Abholzeit, in der Sprache der Buchung. */
export function askText(r: DispoRide, date: string, to: number): string {
  const from = r.pickup - r.by, minutes = Math.abs(to - from), early = to < from;
  if (r.lang === 'en') {
    return [`Hello${r.name ? ` ${r.name}` : ''},`,
      `this is about your ride on ${longDate(date, 'en')}${r.ref ? ` (booking ${r.ref})` : ''}. May we pick you up ${minutes} minutes ${early ? 'earlier' : 'later'}, at ${clock(to)} instead of ${clock(from)}?${!early && r.toAir ? ' Please check that this still leaves you enough time for your flight.' : ''}`,
      `Please reply with yes or no. If it does not suit you, we will keep ${clock(from)}.`, `Thank you and kind regards\n${BRAND}`].join('\n\n');
  }
  return [`Guten Tag${r.name ? ` ${r.name}` : ''},`,
    `es geht um Ihre Fahrt am ${longDate(date, 'de')}${r.ref ? ` (Buchung ${r.ref})` : ''}. Dürfen wir Sie ${minutes} Minuten ${early ? 'früher' : 'später'} abholen, um ${clock(to)} Uhr statt ${clock(from)} Uhr?${!early && r.toAir ? ' Bitte prüfen Sie, ob Ihnen das für Ihren Flug reicht.' : ''}`,
    `Bitte antworten Sie kurz mit Ja oder Nein. Passt es Ihnen nicht, bleibt es bei ${clock(from)} Uhr.`, `Vielen Dank und freundliche Grüße\n${BRAND}`].join('\n\n');
}

const people = (r: DispoRide) => [r.vehicle && (VEHICLE[r.vehicle] || r.vehicle), r.passengers && `${r.passengers} ${r.passengers === 1 ? 'Person' : 'Personen'}`,
  r.luggage && `${r.luggage} Gepäck`, r.childSeat].filter(Boolean).join(' · ');
/** Nur PLZ und Ort: der Partner braucht für die Zusage weder Straße noch Namen. */
const area = (address: string | null, airport: boolean) => {
  const terminal = /\b(?:T|Terminal)\s?([12])\b/i.exec(address || '')?.[1];
  if (airport) return `Flughafen München${terminal ? ` T${terminal}` : ''}`;
  return /\b\d{5}\s+[^,(]+/.exec(address || '')?.[0].trim() || address || '?';
};

/** Anfrage an Partner: ohne Name, Telefon, Straße und Preis. */
export const partnerText = (rides: DispoRide[], date: string) => [
  `Hallo, ${rides.length === 1 ? 'könnt ihr diese Fahrt' : `könnt ihr diese ${rides.length} Fahrten`} am ${longDate(date, 'de')} übernehmen?`,
  ...rides.map((r, i) => [`${rides.length > 1 ? `${i + 1}) ` : ''}${clock(r.pickup - r.by)} Uhr`, `${area(r.from, r.fromAir)} → ${area(r.to, r.toAir)}`, people(r)].filter(Boolean).join('\n')),
  'Bitte kurz Bescheid geben. Danke!'].join('\n\n');

const money = (r: DispoRide) => {
  const pay = r.payment && (PAY[r.payment] || r.payment);
  if (!pay) return null;
  return r.total ? `Zahlung: ${pay}, Hin- und Rückfahrt zusammen ${r.total.toFixed(2).replace('.', ',')} €` : `Zahlung: ${pay}${r.price ? `, ${r.price.toFixed(2).replace('.', ',')} €` : ''}`;
};

/** Tagesplan für einen Fahrer (oder Partner, der zugesagt hat) mit allen Angaben. */
export const driverText = (rides: DispoRide[], date: string, car?: string) => [
  `Fahrplan ${longDate(date, 'de')}${car ? `, ${car.replace(/^Araç (\d+)$/, 'Wagen $1')}` : ''}`,
  ...rides.map((r, i) => [
    `${rides.length > 1 ? `${i + 1}) ` : ''}${clock(r.pickup - r.by)} Uhr${r.name ? ` · ${r.name}` : ''}${r.phone ? ` · ${r.phone}` : ''}`,
    `Von: ${r.from || '?'}`, r.stop && `Zwischenstopp: ${r.stop}`, `Nach: ${r.to || '?'}`,
    [r.flight && `Flug ${r.flight}`, r.fromAir && r.sign && `Abholschild: ${r.sign}`, people(r)].filter(Boolean).join(' · '),
    money(r), r.notes && `Hinweis: ${r.notes.replace(/^\[[^\]]*\]\s*/, '')}`,
  ].filter(Boolean).join('\n'))].join('\n\n');
