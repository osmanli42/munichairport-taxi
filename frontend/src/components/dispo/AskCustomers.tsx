'use client';

// Dispo-Tab: Gäste um eine andere Abholzeit bitten. Der Text geht erst raus, wenn der Admin ihn in WhatsApp abschickt;
// „Kabul etti“ ändert den Plan und, wenn der Dispo-Tab mit dem Kalender verbunden ist, auch Buchung und Kalender.
import { useEffect, useState } from 'react';
import { ArrowRight, CalendarCheck2, Check, Clock3, Phone, Undo2, X } from 'lucide-react';
import type { DispoDay, DispoRide } from '@/lib/api';
import { telLink } from '@/lib/tracking';
import { cn } from '@/lib/utils';
import { askText } from './messages';
import { clock, OPEN, route, seats, stillBooked } from './plan';
import { BTN, CopyButton, Num, WhatsAppLink } from './parts';

/** Was „Kabul etti“ gerade auslöst. */
export const acceptText = (connected: boolean) => (connected ? '„Kabul etti“ dersen siparişte ve takvimde de saat değişir.' : '„Kabul etti“ dersen saat sadece Dispo’da değişir. Sipariş ve takvim aynı kalır.');
export type Answer = (ride: DispoRide, to: number | null) => void;

/** Neue Zeit wählen, Gast fragen, Antwort eintragen. */
export function AskTime({ ride, date, busy, onAnswer }: { ride: DispoRide; date: string; busy: boolean; onAnswer: Answer }) {
  const booked = ride.pickup - ride.by;
  const [to, setTo] = useState(ride.by ? ride.pickup : booked - 15);
  useEffect(() => setTo(ride.by ? ride.pickup : booked - 15), [ride.key, ride.pickup, ride.by, booked]);
  const times = Array.from({ length: 13 }, (_, i) => booked + (i - 6) * 5).filter(m => m !== booked && m >= 0 && m < 1440);
  const text = askText(ride, date, to);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex min-h-[40px] items-center gap-2 text-sm font-semibold text-gray-900"><span className="tabular-nums text-gray-500 line-through">{clock(booked)}</span><ArrowRight size={14} className="text-gray-400" aria-hidden />
          <select value={to} onChange={e => setTo(Number(e.target.value))} aria-label="Yeni alış saati" className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-2 text-sm font-bold tabular-nums">
            {times.map(m => <option key={m} value={m}>{clock(m)} ({Math.abs(m - booked)} dk {m < booked ? 'önce' : 'sonra'})</option>)}
          </select></label>
        {ride.phone ? <>
          <WhatsAppLink text={text} phone={ride.phone}>WhatsApp’ta sor</WhatsAppLink>
          <a href={telLink(ride.phone)} className={BTN.plain}><Phone size={15} aria-hidden /> Ara</a>
        </> : <CopyButton text={text} label="Soruyu kopyala" />}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy} onClick={() => onAnswer(ride, to)} className={BTN.yes}><Check size={15} aria-hidden /> Kabul etti, {clock(to)} yap</button>
        <button type="button" disabled={busy} onClick={() => onAnswer(ride, booked)} className={BTN.plain}><X size={15} aria-hidden /> Kabul etmedi</button>
      </div>
    </div>
  );
}

export default function AskCustomers({ day, numberOf, busy, onAnswer, onWrite, onPick }: { day: DispoDay; numberOf: Map<string, number>; busy: boolean; onAnswer: Answer; onWrite: (ride: DispoRide) => void; onPick: (key: string) => void }) {
  const ask = (day.offer || []).filter(r => r.by !== 0), answered = day.rides.filter(r => r.answer);
  if (!ask.length && !answered.length) return null;
  const outside = (rides: DispoRide[]) => rides.filter(r => r.lane === OPEN).length;
  const now = outside(day.rides), then = day.offer ? outside(day.offer) : now;
  const waits = (rides: DispoRide[]) => rides.filter(r => r.late > 0).length, spared = day.offer ? waits(day.rides) - waits(day.offer) : 0;
  const gains = [then < now && (then ? `${now} yerine ${then} fahrt açıkta kalır` : 'açıkta fahrt kalmaz'), spared > 0 && `${spared} müşteri daha az bekler`].filter(Boolean).join(', ');
  const pair = ask.filter(r => !r.alone).map(r => numberOf.get(r.key)); // helfen nur zusammen
  return (
    <section aria-labelledby="dispo-ask" className="overflow-hidden rounded-xl border border-gold-400 bg-white">
      <header className="flex flex-wrap items-start gap-x-3 gap-y-1 bg-gold-50 px-4 py-3">
        <Clock3 size={18} className="mt-0.5 flex-shrink-0 text-gold-800" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 id="dispo-ask" className="font-bold text-gray-900">{ask.length ? `${ask.length} müşteriye saat sor` : 'Müşteri cevapları'}</h3>
          {ask.length > 0 && <p className="text-sm text-gray-700">{ask.length > 1 ? 'Hepsi kabul ederse' : 'Kabul ederse'} {gains || 'sıkışık geçiş azalır'}.{ask.length > 1 && pair.length > 0 && ` ${pair.length === ask.length ? 'Bu saatler' : `${pair.join(' ve ')} numara`} sadece birlikte işe yarar: ${pair.length === 2 ? 'ikisi de' : 'hepsi'} evet demeden kaydetme.`}</p>}
          {ask.length > 0 && <p className="text-sm text-gray-700">{acceptText(day.connected)}</p>}
        </div>
      </header>
      <ul className="divide-y divide-gray-100">
        {ask.map(r => (
          <li key={r.key} className="grid gap-3 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
            <button type="button" onClick={() => onPick(r.key)} className="flex min-w-0 items-start gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
              <Num n={numberOf.get(r.key)} lane={r.lane} className="mt-0.5" />
              <span className="min-w-0"><span className="block text-sm font-bold text-gray-900">{r.name || 'İsim yok'} <span className="font-semibold text-gold-800">{Math.abs(r.by)} dk {r.by < 0 ? 'önce' : 'sonra'}</span></span>
                <span className="block text-sm text-gray-600">{[route(r), seats(r), r.flight, r.ref].filter(Boolean).join(' · ')}</span></span>
            </button>
            <AskTime ride={r} date={day.date} busy={busy} onAnswer={onAnswer} />
          </li>
        ))}
        {answered.map(r => {
          const yes = r.answer!.to !== r.answer!.from;
          return (
            <li key={r.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
              <Num n={numberOf.get(r.key)} lane={r.lane} />
              <span className="font-semibold text-gray-900">{r.name || 'İsim yok'}</span>
              <span className={cn('inline-flex items-center gap-1', yes ? 'text-emerald-800' : 'text-gray-600')}>{yes ? <Check size={14} aria-hidden /> : <X size={14} aria-hidden />}{yes ? `kabul etti: ${clock(r.answer!.from)} → ${clock(r.answer!.to)}` : `kabul etmedi, ${clock(r.pickup)} kalıyor`}</span>
              {r.answer!.local && <span className="font-semibold text-amber-800">Sadece Dispo’da. {stillBooked(r)}</span>}
              {r.inCalendar != null && !r.answer!.local && <span className="font-semibold text-red-700">Takvimde {clock(r.inCalendar)} yazıyor, elle düzelt.</span>}
              <span className="ml-auto flex flex-wrap gap-2">
                {r.answer!.local && <button type="button" disabled={busy} onClick={() => onWrite(r)} title={`Siparişte ve Google takviminde saati ${clock(r.answer!.to)} yapar`} className={BTN.main}><CalendarCheck2 size={14} aria-hidden /> Takvime yaz</button>}
                <button type="button" disabled={busy} onClick={() => onAnswer(r, null)} className={BTN.plain}><Undo2 size={14} aria-hidden /> Geri al</button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
