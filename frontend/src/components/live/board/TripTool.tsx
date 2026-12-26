'use client';

// Canlı destek: Fahrt des Kunden ansehen, ändern, rechnen und ihm als Text oder Karte in den Chat geben.
import { useEffect, useRef, useState } from 'react';
import { ArrowUpDown, CalendarPlus, Calculator, Loader2, MapPin, MessageSquareText, Pencil } from 'lucide-react';
import { cn, formatPrice } from '@/lib/utils';
import AdminAddressField from '../../AdminAddressField';
import { FOCUS, Tag } from '../../bookings/parts';
import { BTN } from '../../dispo/parts';
import type { ChatTool } from '../chat/Conversation';
import { type CarPrice, cardText, formOf, priceText, type Quote, quoteTrip, type TripForm } from '../chat/quote';
import type { Context } from '../chat/replies';
import { discountText, spot, type Trip, VEHICLES, whenText } from './model';

type Props = { trip: Trip | null; ctx: Context | null; today: string; canSend: boolean; booked: boolean; tool: () => ChatTool | null; prices: (o: { pickup: string; dropoff: string; distance_km: number }) => Promise<CarPrice[]>; onBook: (t: Trip) => void };
const same = (a: Trip | null, b: Trip | null) => JSON.stringify(a && formOf(a, '')) === JSON.stringify(b && formOf(b, ''));
const FIELD = 'h-11 w-full rounded-xl border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-primary-600 focus:outline-none focus:ring-1 focus:ring-primary-600';

export default function TripTool({ trip, ctx, today, canSend, booked, tool, prices, onBook }: Props) {
  const [edit, setEdit] = useState(false), [f, setF] = useState<TripForm>(() => formOf(trip, today)), [ok, setOk] = useState({ pickup: !!trip, dropoff: !!trip }), [quote, setQuote] = useState<{ for: string; q: Quote } | null>(null), [busy, setBusy] = useState(''), [err, setErr] = useState('');
  const seen = useRef(trip), run = useRef(0), open = edit || !trip, sign = JSON.stringify(f), q = quote?.for === sign ? quote.q : null;

  // Der Kunde sucht weiter: ohne eigene Änderung zieht die Fahrt mit, sonst nur ein Hinweis
  const moved = open && !!trip && !same(trip, seen.current);
  const adopt = () => { seen.current = trip; setF(formOf(trip, today)); setOk({ pickup: !!trip, dropoff: !!trip }); setErr(''); setEdit(false); };
  // Hat er die vorbereitete Fahrt übernommen (Karte angetippt), ist sie jetzt seine Suche
  useEffect(() => { if (trip && !same(trip, seen.current) && (!edit || JSON.stringify(formOf(trip, today)) === sign)) adopt(); }); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<TripForm>) => { setF(o => ({ ...o, ...p })); setErr(''); };

  const work = async (what: string): Promise<Quote | null> => {
    if (q) return q;
    const missing = !ok.pickup ? 'Alış adresini listeden seç.' : !ok.dropoff ? 'Varış adresini listeden seç.' : !f.date || !f.time ? 'Tarih ve saati seç.' : f.roundtrip && (!f.return_date || !f.return_time) ? 'Dönüş tarihini ve saatini seç.' : f.roundtrip && `${f.return_date}${f.return_time}` <= `${f.date}${f.time}` ? 'Dönüş, gidişten sonra olmalı.' : '';
    if (missing) { setErr(missing); if (trip && !edit) setEdit(true); return null; }
    const mine = ++run.current; setBusy(what); setErr('');
    try { const got = await quoteTrip(f, prices); if (mine !== run.current) return null; setQuote({ for: sign, q: got }); return got; } catch (e) { if (mine === run.current) setErr(e instanceof Error ? e.message : 'Fiyat hesaplanamadı'); return null; } finally { if (mine === run.current) setBusy(''); }
  };
  const tell = async () => { const got = await work('tell'); if (got) tool()?.say(priceText(got), 'price_quote'); };
  const card = async () => { const got = await work('card'); if (!got) return; if (got.blocked) { setErr(got.blocked); return; } tool()?.say(cardText(got.card), 'trip_card', got.card); };
  const book = () => {
    const car = q?.cars.find(c => c.fits), chosen = !open ? ctx?.vehicle || trip?.vehicle || null : null;
    onBook({ pickup: f.pickup, dropoff: f.dropoff, via: open ? null : trip?.via || null, date: f.date, time: f.time, roundtrip: f.roundtrip, return_date: f.roundtrip ? f.return_date : null, return_time: f.roundtrip ? f.return_time : null, passengers: f.passengers, km: q?.card.distance_km || null, minutes: q?.card.duration || null, vehicle: chosen || car?.car || null, price: (chosen && (ctx?.full_price || ctx?.prices[chosen])) || car?.price || null });
  };

  const shown = q ? q.cars.map(c => ({ car: c.car, price: c.price, note: c.fits ? '' : `en çok ${c.max} kişi` })) : !open ? Object.entries(ctx?.prices || {}).sort((a, b) => a[1] - b[1]).map(([car, price]) => ({ car, price, note: '' })) : [];
  const spin = (what: string, icon: JSX.Element) => (busy === what ? <Loader2 size={15} className="animate-spin" aria-hidden /> : icon);

  return (
    <section aria-label="Yolculuk" className="border-b border-gray-100 p-4">
      <h3 className="mb-2 flex min-h-[32px] items-center gap-2 text-sm font-bold text-gray-900"><span className="mr-auto">{open ? 'Yolculuk hazırla' : 'Yolculuğu'}</span>
        {!open && <button type="button" onClick={() => setEdit(true)} className={cn('inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-2 font-semibold text-primary-700 hover:bg-gray-100', FOCUS)}><Pencil size={14} aria-hidden />Değiştir</button>}
        {open && trip && <button type="button" onClick={adopt} className={cn('min-h-[32px] rounded-lg px-2 font-semibold text-primary-700 hover:bg-gray-100', FOCUS)}>{moved ? 'Müşterinin yeni araması' : 'Kendi aramasına dön'}</button>}
      </h3>

      {!open && trip && (
        <div className="space-y-0.5 text-sm text-gray-800">
          <p className="font-semibold text-gray-900">{spot(trip.pickup)} → {spot(trip.dropoff)}</p>
          <p>{[whenText(trip.date, trip.time, today), trip.passengers ? `${trip.passengers} kişi` : '', trip.km ? `${Math.round(trip.km)} km` : ''].filter(Boolean).join(', ') || 'Tarih seçmedi'}</p>
          {trip.roundtrip && <p>Dönüş {whenText(trip.return_date, trip.return_time, today) || 'tarihi yok'}</p>}{trip.via && <p>Ara durak: {trip.via}</p>}
        </div>
      )}

      {open && (
        <div className="space-y-2">
          <AdminAddressField placeholder="Alış adresi" value={f.pickup} onChange={v => set({ pickup: v })} onValidSelect={v => setOk(o => ({ ...o, pickup: !!v }))} />
          <div className="flex items-start gap-2"><div className="min-w-0 flex-1"><AdminAddressField placeholder="Varış adresi" value={f.dropoff} onChange={v => set({ dropoff: v })} onValidSelect={v => setOk(o => ({ ...o, dropoff: !!v }))} /></div>
            <button type="button" onClick={() => { set({ pickup: f.dropoff, dropoff: f.pickup }); setOk(o => ({ pickup: o.dropoff, dropoff: o.pickup })); }} aria-label="Alış ve varışı değiştir" title="Alış ve varışı değiştir" className={BTN.icon}><ArrowUpDown size={16} /></button></div>
          <div className="grid grid-cols-[minmax(0,1fr)_120px] gap-2">
            <input type="date" aria-label="Tarih" min={today} value={f.date} onChange={e => set({ date: e.target.value })} className={FIELD} /><input type="time" aria-label="Saat" value={f.time} onChange={e => set({ time: e.target.value })} className={FIELD} />
            {f.roundtrip && <><input type="date" aria-label="Dönüş tarihi" min={f.date || today} value={f.return_date} onChange={e => set({ return_date: e.target.value })} className={FIELD} /><input type="time" aria-label="Dönüş saati" value={f.return_time} onChange={e => set({ return_time: e.target.value })} className={FIELD} /></>}
          </div>
          <div className="flex items-center gap-3">
            <select aria-label="Kişi sayısı" value={f.passengers} onChange={e => set({ passengers: Number(e.target.value) })} className={cn(FIELD, 'w-[120px]')}>{Array.from({ length: 8 }, (_, i) => <option key={i} value={i + 1}>{i + 1} kişi</option>)}</select>
            <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-gray-800"><input type="checkbox" checked={f.roundtrip} onChange={e => set({ roundtrip: e.target.checked })} className="h-4 w-4 accent-primary-600" />Dönüş de var</label>
          </div>
          {!q && <button type="button" disabled={!!busy} onClick={() => void work('calc')} className={cn(BTN.main, 'w-full')}>{spin('calc', <Calculator size={15} aria-hidden />)}Fiyatı hesapla</button>}
        </div>
      )}

      {shown.length > 0 && (
        <div className="mt-3">
          <p className="mb-1 text-sm text-gray-700">{q ? 'Müşterinin göreceği fiyat' : 'Gördüğü fiyatlar'}{canSend ? ', basınca mesaja eklenir' : ''}</p>
          <ul className="space-y-1">{shown.map(s => <li key={s.car}><button type="button" disabled={!canSend} onClick={() => tool()?.add(formatPrice(s.price))} className={cn('flex min-h-[40px] w-full items-center gap-2 rounded-lg bg-gray-50 px-3 text-sm text-gray-800 enabled:hover:bg-primary-50', FOCUS)}>{VEHICLES[s.car] || s.car}{!open && ctx?.vehicle === s.car && <Tag tone="good">Seçti</Tag>}{s.note && <span className="text-amber-800">{s.note}</span>}<b className="ml-auto tabular-nums text-gray-900">{formatPrice(s.price)}</b></button></li>)}</ul>
          {!q && ctx?.discount && ctx.full_price && <p className="mt-1 text-sm text-gray-600">{discountText(ctx.discount)} düşülmüş, normali {formatPrice(ctx.full_price)}</p>}
          {q && <p className="mt-1 text-sm text-gray-600">{Math.round(q.card.distance_km)} km. Sitede otomatik indirim varsa müşteri daha azını görür.</p>}
        </div>
      )}
      {q?.blocked && !err && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{q.blocked}</p>}
      {err && <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">{err}</p>}

      <div className="mt-3 flex flex-wrap gap-2">
        {canSend && (trip || q) && <><button type="button" disabled={!!busy} onClick={() => void card()} title="Müşteri karta basınca bu yolculuğun fiyatlarını görür" className={cn(q || !open ? BTN.main : BTN.plain, 'flex-1 whitespace-nowrap')}>{spin('card', <MapPin size={15} aria-hidden />)}Kart ekle</button><button type="button" disabled={!!busy} onClick={() => void tell()} title="Güzergâh ve fiyatları mesaj olarak yazar" className={cn(BTN.plain, 'flex-1 whitespace-nowrap')}>{spin('tell', <MessageSquareText size={15} aria-hidden />)}Fiyatı yaz</button></>}
        {!booked && (trip || (ok.pickup && ok.dropoff)) && <button type="button" onClick={book} title="Bilgiler dolu olarak rezervasyon formu bu sayfanın üstünde açılır" className={cn(BTN.plain, 'w-full')}><CalendarPlus size={15} aria-hidden />Onun için rezervasyon yap</button>}
      </div>
    </section>
  );
}
