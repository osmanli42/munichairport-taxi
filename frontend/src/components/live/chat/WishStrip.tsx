'use client';

// Was die KI aus dem Chat verstanden hat, mit dem echten Preis der Website und dem Fahrtenplan. Nur für den Admin sichtbar.
import { CalendarClock, MapPin } from 'lucide-react';
import { cn, formatPrice } from '@/lib/utils';
import { FOCUS } from '../../bookings/parts';
import { spot, VEHICLES, whenText } from '../board/model';
import { type CarPrice, type Quote, quoteTrip } from './quote';
import type { Context, TripCard } from './replies';

export type LegPlan = { date: string; time: string; busy: number; vehicles: number; near: number; state: 'free' | 'tight' | 'full' };
export type ChatFacts = {
  trip: { pickup: string; dropoff: string; date: string; time: string; passengers: number; roundtrip: boolean; return_date: string; return_time: string };
  route: boolean; fresh: boolean; exact: boolean; missing: string[]; notFound: string[]; flightTime: boolean; plan: LegPlan[] | null; calendar: boolean;
};
export type Wish = { facts: ChatFacts; quote: Quote | null; card: TripCard | null; failed: string };
export type Offer = { prices: Record<string, number>; card: boolean; blocked: boolean };

/** Preis und Karte zum Wunsch: dieselbe Rechnung wie „Yolculuk“ neben dem Chat. Eine Suche mit Zwischenstopp bleibt außen vor, den kennt die Karte nicht. */
export async function readWish(facts: ChatFacts, ctx: Context | null, prices: (o: { pickup: string; dropoff: string; distance_km: number }) => Promise<CarPrice[]>): Promise<Wish> {
  const t = facts.trip, known = Object.keys(ctx?.prices || {}).length > 0, none = { facts, quote: null, card: null, failed: '' };
  if (!t.pickup || !t.dropoff || (!facts.fresh && known) || (!facts.route && ctx?.zwischenstopp)) return none;
  try {
    const quote = await quoteTrip({ ...t, passengers: t.passengers || 1 }, prices);
    return { facts, quote, card: facts.fresh && facts.exact && !facts.missing.length && !quote.blocked ? quote.card : null, failed: '' };
  } catch (e) { return { ...none, failed: e instanceof Error ? e.message : 'Fiyat hesaplanamadı' }; }
}
export const offerOf = (w: Wish): Offer | null => (w.quote ? { prices: Object.fromEntries(w.quote.cars.filter(c => c.fits).map(c => [c.car, c.price])), card: !!w.card, blocked: !!w.quote.blocked } : null);

const MISSING: Record<string, string> = { pickup: 'alış adresi', dropoff: 'varış adresi', date: 'tarih', time: 'alış saati', passengers: 'kişi sayısı', return_date: 'dönüş tarihi', return_time: 'dönüş saati' };
const STATE = { free: ['Boş araç var', 'text-emerald-800'], tight: ['Dolabilir', 'text-amber-800'], full: ['Araçlar dolu', 'text-red-700'] } as const;

export default function WishStrip({ wish: w, writing, today, canAdd, onPrice, onCard }: { wish: Wish; /** am Handy macht der Kasten beim Schreiben dem Chat Platz */ writing: boolean; today: string; canAdd: boolean; onPrice: (n: number) => void; onCard: (q: Quote) => void }) {
  const f = w.facts, t = f.trip, cars = w.quote?.cars.filter(c => c.fits) || [];
  const about = f.fresh ? [t.pickup || t.dropoff ? `${t.pickup ? spot(t.pickup) : '?'} → ${t.dropoff ? spot(t.dropoff) : '?'}` : '', whenText(t.date || null, t.time || null, today), t.passengers ? `${t.passengers} kişi` : '', t.roundtrip ? `dönüş ${whenText(t.return_date || null, t.return_time || null, today) || 'var'}` : ''].filter(Boolean).join(', ') : '';
  const gaps = [f.flightTime ? 'Sadece uçuş saati verdi, alış saatini sor.' : '', f.notFound.length ? `Adres bulunamadı: ${f.notFound.join(', ')}` : '', f.fresh && f.missing.length ? `Eksik: ${f.missing.filter(m => MISSING[m] && !(m === 'time' && f.flightTime)).map(m => MISSING[m]).join(', ')}` : '', w.quote?.blocked || '', w.failed].filter(x => x && x !== 'Eksik: ');
  if (!about && !cars.length && !f.plan && !gaps.length) return null;
  return (
    <section aria-label="Sohbetten anlaşılan yolculuk" className={cn('space-y-1.5 border-b border-gray-100 px-4 py-2.5 text-sm text-gray-800', writing && 'max-sm:hidden')}>
      {about && <p className="flex items-start gap-2"><MapPin size={15} aria-hidden className="mt-0.5 shrink-0 text-gray-500" /><span className="min-w-0"><span className="text-gray-600">İstediği:</span> <b className="text-gray-900">{about}</b></span></p>}
      {f.plan?.map((p, i) => <p key={i} className="flex items-start gap-2"><CalendarClock size={15} aria-hidden className="mt-0.5 shrink-0 text-gray-500" /><span className="min-w-0"><b className={p.state === 'free' && !f.calendar ? 'text-amber-800' : STATE[p.state][1]}>{p.state === 'free' && !f.calendar ? 'Kesin değil' : STATE[p.state][0]}</b>{i ? ' (dönüş)' : ''}: {whenText(p.date, p.time, today)} için {p.vehicles} araçtan {p.busy} tanesi yolda, bir saat öncesi ve sonrasında {p.near} yolculuk var.</span></p>)}
      {f.plan && !f.calendar && <p className="text-amber-800">Takvim bu tarih için okunamadı, sadece sitedeki rezervasyonlar sayıldı.</p>}
      {(cars.length > 0 || w.card) && <div className="flex flex-wrap items-center gap-1.5">
        {cars.map(c => <button key={c.car} type="button" disabled={!canAdd} onClick={() => onPrice(c.price)} title="Fiyatı mesaja ekle" className={cn('min-h-[36px] rounded-lg bg-gray-50 px-2.5 enabled:hover:bg-primary-50', FOCUS)}>{VEHICLES[c.car] || c.car} <b className="tabular-nums text-gray-900">{formatPrice(c.price)}</b></button>)}
        {w.card && canAdd && <button type="button" onClick={() => onCard(w.quote!)} title="Müşteri karta basınca bu yolculuğun fiyatlarını görür ve kendisi rezerve eder" className={cn('ml-auto min-h-[36px] rounded-lg px-2.5 font-semibold text-primary-700 hover:bg-primary-50', FOCUS)}>Kart ekle</button>}
      </div>}
      {cars.length > 0 && !f.exact && <p className="text-amber-800">Tam adres yok, fiyat yaklaşık.</p>}
      {gaps.map(g => <p key={g} className="text-amber-800">{g}</p>)}
    </section>
  );
}
