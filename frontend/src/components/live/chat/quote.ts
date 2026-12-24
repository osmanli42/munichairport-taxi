// Fahrt für den Kunden im Chat rechnen: gleiche Schritte wie Suche (SearchBar) und Ergebnisseite, aber mit dem Standort des Kunden statt dem des Admins.
import { calculateTripToll, formatPrice } from '@/lib/utils';
import { isAirport } from '@/components/dashboard/shared';
import { API, spot, type Trip } from '../board/model';
import type { Lang, TripCard } from './replies';

export type TripForm = { pickup: string; dropoff: string; date: string; time: string; passengers: number; roundtrip: boolean; return_date: string; return_time: string };
export type CarPrice = { car: string; exact: number; roundtrip_discount: number; max_passengers: number | null };
export type Quote = { card: TripCard; cars: Array<{ car: string; price: number; max: number | null; fits: boolean }>; /** warum der Kunde die Fahrt auf der Seite nicht buchen könnte; leer = Karte geht */ blocked: string };

// Dieselbe Liste wie in SearchBar.tsx und ergebnisse/page.tsx: danach richtet sich, ob die Fahrt dort erlaubt ist und ob Anfahrt berechnet wird
const NEAR = ['flughafen münchen', 'munich airport', 'münchen-flughafen', 'munchen-flughafen', '85356', 'oberding', 'hallbergmoos', 'freising'];
const near = (a: string) => NEAR.some(k => a.toLowerCase().includes(k));
const json = async (path: string, body?: unknown) => { const r = await fetch(`${API}${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined); if (!r.ok) throw new Error(String(r.status)); return r.json(); };

/** `prices` fragt die Streckenpreise dieses Besuchers ab (useChats) */
export async function quoteTrip(f: TripForm, prices: (o: { pickup: string; dropoff: string; distance_km: number }) => Promise<CarPrice[]>): Promise<Quote> {
  const airport = near(f.pickup) || near(f.dropoff);
  const [way, s] = await Promise.all([
    json('/maps/distance', { origin: f.pickup, destination: f.dropoff, language: 'de', check_anfahrt: !airport }).catch(() => { throw new Error('Güzergâh bulunamadı. Adresleri kontrol et.'); }),
    json('/settings').catch(() => { throw new Error('Fiyat ayarları yüklenemedi, tekrar dene.'); }),
  ]);
  const km = Number(way.distance_km), plz = s.plz_surcharge_enabled === '1' ? f.pickup.match(/\b(\d{5})\b/)?.[1] : undefined;
  const [cars, zones] = await Promise.all([prices({ pickup: f.pickup, dropoff: f.dropoff, distance_km: km }), plz ? json('/plz-surcharges').catch(() => { throw new Error('Fiyat ayarları yüklenemedi, tekrar dene.'); }) : []]);
  const toll = calculateTripToll(f.pickup, f.dropoff), way2 = Number(way.anfahrt_distance_km) || 0, extra = way2 * (parseFloat(s.anfahrt_price_per_km) || 1.7), zone = Number(zones.find((z: any) => z.plz === plz)?.surcharge) || 0; // Zuschlag je Strecke, wie die Maut
  const hours = parseFloat(s.min_advance_hours) || 1.5, soon = Date.parse(`${f.date}T${f.time}:00`) < Date.now() + hours * 36e5;
  return {
    card: { pickup: f.pickup, dropoff: f.dropoff, date: f.date, time: f.time, passengers: f.passengers, distance_km: km, duration: Number(way.duration_minutes) || 0, roundtrip: f.roundtrip, return_date: f.roundtrip ? f.return_date : null, return_time: f.roundtrip ? f.return_time : null, anfahrt_km: way2 || null },
    cars: cars.map(c => ({ car: c.car, price: Math.ceil(((c.exact + toll + zone) * (f.roundtrip ? 2 * (1 - c.roundtrip_discount / 100) : 1) + extra) * 2 - 1e-9) / 2, max: c.max_passengers, fits: c.max_passengers === null || f.passengers <= c.max_passengers })).sort((a, b) => a.price - b.price),
    blocked: !airport && s.stadtfahrt_enabled !== '1' ? 'Havalimanı olmayan yolculuk sitede kapalı, müşteri bunu kendisi rezerve edemez.' : soon ? `Sitede en erken ${String(hours).replace('.', ',')} saat sonrası seçilebilir, müşteri bunu kendisi rezerve edemez.` : '',
  };
}

// ---- Texte für den Kunden --------------------------------------------------------------------------------

const CARS: Record<Lang, Record<string, string>> = { de: { kombi: 'Kombi', van: 'Van', grossraumtaxi: 'Großraumtaxi' }, en: { kombi: 'Sedan', van: 'Van', grossraumtaxi: 'Large taxi' }, tr: { kombi: 'Kombi', van: 'Van', grossraumtaxi: 'Büyük taksi' } };
const place = (a: string, l: Lang) => (isAirport(a) ? { de: 'Flughafen München', en: 'Munich Airport', tr: 'Münih Havalimanı' }[l] : spot(a));
const day = (d: string) => d.split('-').reverse().join('.');
type Said = Record<Lang, string>;

export function priceText(q: Quote): Said {
  const c = q.card, list = (l: Lang) => q.cars.filter(x => x.fits).map(x => `${CARS[l][x.car] || x.car} ${formatPrice(x.price)}`).join(', '), way = (l: Lang) => `${place(c.pickup, l)} → ${place(c.dropoff, l)}`;
  return {
    de: `${way('de')} am ${day(c.date)} um ${c.time} Uhr${c.roundtrip ? ', Hin- und Rückfahrt' : ''}: ${list('de')}. Festpreis inkl. Maut und Gepäck.`,
    en: `${way('en')} on ${day(c.date)} at ${c.time}${c.roundtrip ? ', return trip included' : ''}: ${list('en')}. Fixed price incl. tolls and luggage.`,
    tr: `${way('tr')}, ${day(c.date)} saat ${c.time}${c.roundtrip ? ', gidiş dönüş' : ''}: ${list('tr')}. Otoyol ve bagaj dahil sabit fiyat.`,
  };
}
export const cardText = (c: TripCard): Said => ({
  de: `Ich habe Ihre Fahrt ${place(c.pickup, 'de')} → ${place(c.dropoff, 'de')} vorbereitet. Ein Tipp auf die Karte zeigt die Preise, dort können Sie direkt buchen.`,
  en: `I have prepared your trip ${place(c.pickup, 'en')} → ${place(c.dropoff, 'en')}. Tap the card to see the prices and book right away.`,
  tr: `${place(c.pickup, 'tr')} → ${place(c.dropoff, 'tr')} yolculuğunuzu hazırladım. Karta dokunun: fiyatlar açılır, oradan hemen rezervasyon yapabilirsiniz.`,
});

/** Kontaktdaten, die der Kunde selbst in den Chat geschrieben hat */
export function contactIn(texts: string[]): { phone: string; email: string } {
  let phone = '', email = '';
  for (const t of texts) {
    email = t.match(/[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i)?.[0] || email;
    for (const n of t.match(/(?:\+|\b0)[\d\s/()-]{7,}\d/g) || []) if (n.replace(/\D/g, '').length >= 8 && n.replace(/\D/g, '').length <= 15) phone = n.trim();
  }
  return { phone, email };
}
export const formOf = (t: Trip | null, day: string): TripForm => ({ pickup: t?.pickup || '', dropoff: t?.dropoff || '', date: t?.date || day, time: t?.time?.slice(0, 5) || '10:00', passengers: t?.passengers || 1, roundtrip: !!t?.roundtrip, return_date: t?.return_date || '', return_time: t?.return_time?.slice(0, 5) || '10:00' });
