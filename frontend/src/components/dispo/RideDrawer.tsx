'use client';

// Dispo-Tab: alles zu einer Fahrt und wer sie fährt. Rechts neben der Zeitachse, auf dem Handy von unten.
import { useEffect, useRef } from 'react';
import { AlertTriangle, Baby, CalendarCheck2, CheckCircle, ChevronLeft, ChevronRight, CreditCard, ExternalLink, Luggage, MapPin, Phone, Plane, Signpost, StickyNote, UserRound, X } from 'lucide-react';
import type { DispoDay, DispoRide } from '@/lib/api';
import { telLink } from '@/lib/tracking';
import { cn } from '@/lib/utils';
import { acceptText, Answer, AskTime } from './AskCustomers';
import { driverText } from './messages';
import { bookedAt, clock, dur, euro, fitOf, gapOf, isSecondCar, OPEN, PARTNER, stillBooked, timeParts, TONE, VEHICLE } from './plan';
import { BTN, CopyButton, Num, Pill, WhatsAppLink } from './parts';
import { RideDriver, WriteDriver } from './WriteDrivers';

const PAY: Record<string, string> = { cash: 'Nakit', card: 'Kart', invoice: 'Fatura', ueberweisung: 'Havale' };

export default function RideDrawer({ ride: r, number, day, busy, canAsk, onClose, onStep, onLane, onAnswer, onWrite, onDriver, onOpenBooking }: {
  ride: DispoRide; number: number; day: DispoDay; busy: boolean; canAsk: boolean; onClose: () => void; onStep: (by: number) => void;
  onLane: (lane: number | null) => void; onAnswer: Answer; onWrite: (ride: DispoRide) => void; onDriver: WriteDriver; onOpenBooking: (id: number) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const booking = Number(/^b(\d+):/.exec(r.key)?.[1]) || null;
  const gap = r.lane >= 0 ? gapOf(r) : null;
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, [r.key]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const facts = ([
    [UserRound, [r.name, r.passengers && `${r.passengers} kişi`, r.vehicle && (VEHICLE[r.vehicle] || r.vehicle)]],
    [Luggage, [r.luggage && `${r.luggage} bagaj`]],
    [Baby, [r.childSeat]],
    [Signpost, [r.fromAir && r.sign && `Tabela: ${r.sign}`]],
    [CreditCard, [r.price && euro(r.price), r.payment && (PAY[r.payment] || r.payment), r.total && `gidiş dönüş toplam ${euro(r.total)}`]],
    [StickyNote, [r.notes]],
  ] as const).map(([Icon, parts]) => ({ Icon, text: parts.filter(Boolean).join(' · ') })).filter(f => f.text);

  const option = (lane: number | null, title: string, hint: string, tone?: keyof typeof TONE) => {
    const on = lane === null ? !r.fixed : r.fixed && r.lane === lane;
    return (
      <button key={String(lane)} type="button" role="radio" aria-checked={on} disabled={busy} onClick={() => { if (!on) onLane(lane); }}
        className={cn('flex min-h-[48px] w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 disabled:opacity-60', on ? 'border-primary-600 bg-primary-50' : 'border-gray-200 bg-white hover:bg-gray-50')}>
        <span aria-hidden className={cn('h-4 w-4 flex-shrink-0 rounded-full border-2', on ? 'border-[5px] border-primary-600' : 'border-gray-400')} />
        <span className="min-w-0 flex-1 text-sm font-semibold text-gray-900">{title}</span>
        <span className={cn('max-w-[60%] rounded-md px-1.5 py-0.5 text-right text-xs font-medium', tone ? TONE[tone] : 'text-gray-600')}>{hint}</span>
      </button>
    );
  };

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/40 sm:hidden" onClick={onClose} aria-hidden />
      <div ref={panel} tabIndex={-1} role="dialog" aria-label={`${number} numaralı fahrt`}
        className="fixed inset-x-0 bottom-0 z-40 flex max-h-[85vh] animate-slide-up flex-col rounded-t-2xl bg-white shadow-2xl outline-none motion-reduce:animate-none sm:inset-x-auto sm:bottom-0 sm:right-0 sm:top-16 sm:max-h-none sm:w-[400px] sm:rounded-none sm:border-l sm:border-gray-200">
        <header className="flex items-center gap-2 border-b border-gray-100 px-4 py-3">
          <Num n={number} lane={r.lane} className="h-7 min-w-[28px] text-sm" />
          <p className="min-w-0 flex-1 text-lg font-bold leading-tight tabular-nums text-gray-900">{clock(r.pickup)}{bookedAt(r) !== r.pickup && <s className="ml-1.5 text-sm font-medium text-gray-500">{clock(bookedAt(r))}</s>}<span className="block text-xs font-medium text-gray-500">varış ~{clock(r.arrive)}</span></p>
          <button type="button" onClick={() => onStep(-1)} aria-label="Önceki fahrt" className={BTN.icon}><ChevronLeft size={16} /></button>
          <button type="button" onClick={() => onStep(1)} aria-label="Sonraki fahrt" className={BTN.icon}><ChevronRight size={16} /></button>
          <button type="button" onClick={onClose} aria-label="Kapat" className={BTN.icon}><X size={16} /></button>
        </header>
        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          <div className="space-y-2 text-sm">
            {[r.from, r.stop, r.to].map((address, i) => (i !== 1 || address) && (
              <p key={i} className="flex gap-2.5"><MapPin size={16} className={cn('mt-0.5 flex-shrink-0', i === 2 ? 'text-primary-600' : 'text-gray-400')} aria-hidden />
                <span className="text-gray-900"><span className="mr-1 text-gray-500">{i === 0 ? 'Alış' : i === 1 ? 'Ara durak' : 'Varış'}</span>{address || 'adres yok'}</span></p>
            ))}
            {r.flight && <p className="flex items-center gap-2.5"><Plane size={16} className="flex-shrink-0 text-gray-400" aria-hidden /><a href={`https://www.google.com/search?q=${encodeURIComponent(`flight ${r.flight}`)}`} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary-600 underline underline-offset-2">{r.flight}</a></p>}
            {r.fromAir && r.flight && (r.landing
              ? <div className={cn('ml-[26px] flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs', r.landing.odd ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-green-200 bg-green-50 text-green-800')}>
                {r.landing.odd ? <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" aria-hidden /> : <CheckCircle size={13} className="mt-0.5 flex-shrink-0" aria-hidden />}
                <span>{r.landing.odd ? 'Uçuş bu saate uymuyor, müşteriye sor' : 'Uçuş onaylandı'}: {[r.landing.label && `${r.landing.label} → MUC`, `iniş ${clock(r.landing.at)}`, !r.landing.schengen && 'pasaport kontrolü var'].filter(Boolean).join(' · ')}</span></div>
              : <p className="pl-[26px] text-xs text-gray-600">Bu uçuşun iniş saati bilinmiyor, alış saati geçerli.</p>)}
            <p className="pl-[26px] text-xs text-gray-500">{[r.km && `${Math.round(r.km)} km`, timeParts(r), r.empty > 0 && `öncesinde ${dur(r.empty)} boş yol`, !r.real && 'süre tahmini'].filter(Boolean).join(' · ')}</p>
            {gap && <p className="pl-[26px]"><Pill tone={gap.tone}>{gap.text}{r.direct ? ', doğrudan geçer' : ''}</Pill></p>}
            {r.inCalendar != null && !r.answer?.local && <p className="flex gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-800"><AlertTriangle size={16} className="mt-0.5 flex-shrink-0" aria-hidden />Takvimde {clock(r.inCalendar)}, siparişte {clock(bookedAt(r))} yazıyor. Hangisi doğruysa diğerini düzelt.</p>}
            {r.answer?.local && <div className="space-y-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900"><p>Müşteri {clock(r.answer.to)} için kabul etti, ama bu sadece Dispo’da. {stillBooked(r)}</p><button type="button" disabled={busy} onClick={() => onWrite(r)} className={BTN.main}><CalendarCheck2 size={15} aria-hidden /> Takvime yaz</button></div>}
          </div>

          {facts.length > 0 && <ul className="space-y-2 border-t border-gray-100 pt-4 text-sm text-gray-800">{facts.map(({ Icon, text }) => <li key={text} className="flex gap-2.5"><Icon size={16} className="mt-0.5 flex-shrink-0 text-gray-400" aria-hidden /><span className="min-w-0 whitespace-pre-line break-words">{text}</span></li>)}</ul>}
          <div className="flex flex-wrap gap-2">
            {r.phone && <a href={telLink(r.phone)} className={BTN.plain}><Phone size={15} aria-hidden /> Ara</a>}
            {booking && <button type="button" onClick={() => onOpenBooking(booking)} className={BTN.plain}><ExternalLink size={15} aria-hidden /> {r.ref || 'Siparişi aç'}</button>}
          </div>

          <div className="border-t border-gray-100 pt-4">
            <h4 id="dispo-who" className="text-sm font-bold text-gray-900">Kim yapacak?</h4>
            {r.write == null && <p className={cn('mb-2 mt-0.5 text-xs', r.unknown || r.away ? 'font-semibold text-amber-800' : 'text-gray-600')}>{
              r.away ? `Takvimde ${r.driver} yazıyor. Kendi aracını alamaz, o saatte dolu. ${day.cars[r.lane]} aracı boş.`
              : r.driver ? `Takvimde ${r.driver} yazıyor${isSecondCar(r) ? ', bu ikinci araç' : ''}.${r.out ? ' Bizim şoförümüz değil, o yüzden partnerde.' : ''}`
              : r.unknown ? `Takvimde „${r.unknown}“ yazıyor, bu ismi tanımıyorum.` : r.entry === false && day.byCalendar ? 'Bu fahrtı takvimde bulamadım.' : day.byCalendar ? 'Takvimde şoför yazmıyor, aracı plan seçti.' : 'Takvimdeki şoförler ayarlarda kapalı.'}</p>}
            <div className={cn(r.write != null && 'mt-2')}><RideDriver ride={r} day={day} busy={busy} onWrite={onDriver} onDrop={() => onLane(null)} /></div>
            <div role="radiogroup" aria-labelledby="dispo-who" className="space-y-1.5">
              {option(null, r.driver ? `Takvimdeki gibi: ${r.driver}` : 'Otomatik', r.lane === OPEN ? 'araç yok' : r.fixed ? (r.driver ? 'kilidi aç' : 'kilidi aç, plan seçsin') : `plan: ${r.lane === PARTNER ? 'Partner' : day.cars[r.lane]}`)}
              {day.cars.map((c, i) => { const f = fitOf(r, i); return option(i, c, f.text, f.tone); })}
              {option(PARTNER, 'Partner', 'dışarı ver')}
            </div>
          </div>

          {canAsk && (
            <div className="border-t border-gray-100 pt-4">
              <h4 className="mb-1 text-sm font-bold text-gray-900">Müşteriden başka saat iste</h4>
              <p className="mb-2 text-xs text-gray-600">Mesajı sen gönderirsin. {acceptText(day.connected)}</p>
              <AskTime ride={r} date={day.date} busy={busy} onAnswer={onAnswer} />
            </div>
          )}

          <div className="border-t border-gray-100 pt-4">
            <h4 className="mb-1 text-sm font-bold text-gray-900">{r.lane === PARTNER ? 'Partnere' : 'Şoföre'} bilgileri gönder</h4>
            <p className="mb-2 text-xs text-gray-600">Almanca metin: isim, telefon, adres, ödeme. Kime gideceğini WhatsApp’ta seçersin.</p>
            <div className="flex flex-wrap gap-2"><WhatsAppLink text={driverText([r], day.date)}>WhatsApp</WhatsAppLink><CopyButton text={driverText([r], day.date)} /></div>
          </div>
        </div>
      </div>
    </>
  );
}
