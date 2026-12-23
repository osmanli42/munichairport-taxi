'use client';

// Dispo-Tab: Fahrten ohne Wagen (an Partner geben), Partner-Fahrten und der Fahrplan jedes Wagens als Liste.
import { ReactNode } from 'react';
import { AlertTriangle, Lock, Plane, Undo2 } from 'lucide-react';
import type { DispoDay, DispoMove, DispoRide } from '@/lib/api';
import { cn } from '@/lib/utils';
import { driverText, partnerText } from './messages';
import { bookedAt, clock, dur, euro, gapOf, isSecondCar, leastWait, LONG_DAY, OPEN, PARTNER, revenue, route, rush, seats, span, stillBooked, workTime } from './plan';
import { BTN, CopyButton, Num, Pill, WhatsAppLink } from './parts';

export default function DispoLists({ day, rides, numberOf, busy, picked, hot, onPick, onHot, onMove }: {
  day: DispoDay; rides: DispoRide[]; numberOf: Map<string, number>; busy: boolean; picked: string | null; hot: string | null;
  onPick: (key: string) => void; onHot: (key: string | null) => void; onMove: (moves: DispoMove[], text: string) => void;
}) {
  const inLane = (lane: number) => rides.filter(r => r.lane === lane);
  const open = inLane(OPEN), partner = inLane(PARTNER), peak = rush(rides);
  const name = (r: DispoRide) => `${numberOf.get(r.key)} numara`;
  const named = rides.some(r => r.driver);
  // Solange Gäste noch gefragt werden, darf kein Fahrplan raus, der nur mit ihrer Zusage aufgeht
  const sure = (list: DispoRide[]) => list.every(r => !r.by && day.rides.some(a => a.key === r.key && a.lane === r.lane));

  const row = (r: DispoRide, extra?: ReactNode, action?: ReactNode) => (
    <li key={r.key} className="flex items-start gap-2">
      <button type="button" onClick={() => onPick(r.key)} onPointerEnter={e => e.pointerType === 'mouse' && onHot(r.key)} onPointerLeave={() => onHot(null)} aria-pressed={picked === r.key}
        className={cn('flex min-w-0 flex-1 items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', (picked === r.key || hot === r.key) && 'bg-primary-50')}>
        <Num n={numberOf.get(r.key)} lane={r.lane} className="mt-0.5" />
        <span className="min-w-0 flex-1 text-sm">
          <span className="flex flex-wrap items-center gap-x-2 font-bold text-gray-900"><span className="tabular-nums">{clock(r.pickup)}</span><span className="min-w-0 break-words font-semibold">{route(r)}</span>
            {r.by !== 0 && <span className="rounded bg-gold-400 px-1 text-xs font-bold text-primary-900">{Math.abs(r.by)} dk {r.by < 0 ? 'önce' : 'sonra'}</span>}
            {r.fixed && r.lane >= 0 && <Lock size={12} className="text-gray-500" aria-label="kilitli" />}</span>
          <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-gray-600">{[r.name, seats(r), r.childSeat, r.price && euro(r.price)].filter(Boolean).join(' · ')}{r.flight && <span className="inline-flex items-center gap-1"><Plane size={11} aria-hidden />{r.flight}</span>}</span>
          {named && r.driver !== day.cars[r.lane] && <span className="block text-xs font-semibold text-gray-900">{r.driver ? `Takvimde ${r.driver}${isSecondCar(r) ? ', ikinci araç' : ''}` : r.unknown ? null : <span className="font-medium text-gray-500">Takvimde şoför yok</span>}</span>}
          {r.away && <span className="block text-xs font-semibold text-amber-800">{r.driver} kendi aracını alamaz, o saatte dolu. {day.cars[r.lane]} aracı boş.</span>}
          {r.clash && <span className="block text-xs font-semibold text-red-700">Takvimde hâlâ {r.driver} yazıyor. Takvimi de değiştir.</span>}
          {r.unknown && <span className="block text-xs font-semibold text-amber-800">Takvimde „{r.unknown}“ yazıyor, bu ismi tanımıyorum. Dışarıdaki bir şoförse fahrtı partnere ver.</span>}
          {r.wrongCar && <span className="block text-xs font-semibold text-amber-800">Bu fahrt Van istiyor, {day.cars[r.lane]} Kombi.</span>}
          {r.inCalendar != null && !r.answer?.local && <span className="block text-xs font-semibold text-red-700">Takvimde {clock(r.inCalendar)}, siparişte {clock(bookedAt(r))} yazıyor.</span>}
          {r.answer?.local && <span className="block text-xs font-semibold text-amber-800">{clock(r.pickup)} sadece Dispo’da. {stillBooked(r)}</span>}
          {extra}
        </span>
      </button>
      {action}
    </li>
  );

  const carCard = (c: number) => {
    const own = inLane(c), s = span(own), hours = s ? s.to - s.from : 0;
    // Steht im Kalender, wer fährt, bekommt jeder Fahrer seine eigene Liste, auch mit seinen Fahrten in anderen Wagen
    const people = Array.from(new Set(own.flatMap(r => (r.driver ? [r.driver] : [])))).map(who => ({ who, list: rides.filter(r => r.driver === who && r.lane >= 0) }));
    const rest = own.filter(r => !r.driver), whole = own.length === day.rides.filter(r => r.lane === c).length && sure(own);
    const long = workTime(own) > LONG_DAY && people.length + (rest.length ? 1 : 0) < 2; // mehrere Fahrer teilen sich den Tag
    return (
      <section key={c} aria-label={day.cars[c]} className="flex flex-col rounded-xl border border-gray-200 bg-white p-3">
        <header className="mb-2 px-2">
          <div className="flex items-baseline justify-between gap-2"><h3 className="min-w-0 truncate font-bold text-gray-900">{day.cars[c]} <span className="text-xs font-semibold text-gray-500">{day.vans[c] ? 'Van' : 'Kombi'}</span></h3>
            <span className="flex-shrink-0 text-sm font-semibold text-gray-900">{own.length} fahrt{own.length > 0 && ` · ${euro(revenue(own))}`}</span></div>
          {s && <>
            <p className={cn('mt-0.5 text-xs', long ? 'font-semibold text-amber-800' : 'text-gray-600')}>{clock(s.from)}–{clock(s.to)}, {dur(hours)}{long && ': bir şoför için uzun gün'}</p>
            <div aria-hidden className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-primary-100"><div className={cn('h-full rounded-full', long ? 'bg-amber-600' : 'bg-primary-500')} style={{ width: `${Math.min(100, (hours / LONG_DAY) * 100)}%` }} /></div>
          </>}
        </header>
        {own.length ? <ol className="flex-1 space-y-0.5">{own.map(r => { const gap = gapOf(r); return row(r, gap && <Pill tone={gap.tone} className="mt-1">{gap.text}{r.direct ? ', doğrudan geçer' : ''}</Pill>); })}</ol>
          : <p className="flex-1 px-2 py-2 text-sm text-gray-600">{open.length ? 'Fahrt yok: açıktaki fahrtlar Van istiyor.' : 'Fahrt yok: diğer araçlar yetiyor.'}</p>}
        {own.length > 0 && <footer className="mt-3 flex flex-wrap gap-2 border-t border-gray-100 px-2 pt-3">{people.length > 0 ? <>
          <p className="w-full text-xs font-semibold text-gray-600">Günün listesini şoföre gönder</p>
          {people.map(({ who, list }) => sure(list) ? <WhatsAppLink key={who} text={driverText(list, day.date, who)}>{who}: {list.length} fahrt</WhatsAppLink>
            : <p key={who} className="py-2 text-xs text-gray-600">{who} listesi müşteriler kabul ederse geçerli.</p>)}
          {rest.length > 0 && <p className="w-full text-xs text-gray-600">Takvimde şoförü yazmayan {rest.length} fahrt bu listelerde yok.</p>}
        </> : whole
          ? <><WhatsAppLink text={driverText(own, day.date, day.cars[c])}>Şoföre gönder</WhatsAppLink><CopyButton text={driverText(own, day.date, day.cars[c])} /></>
          : <p className="py-2 text-xs text-gray-600">Bu liste müşteriler kabul ederse geçerli. Cevapları kaydedince şoföre gönderebilirsin.</p>}</footer>}
      </section>
    );
  };

  return (
    <div className="space-y-4">
      {open.length > 0 && (
        <section aria-labelledby="dispo-open" className="rounded-xl border border-red-300 bg-white p-3">
          <header className="px-2">
            <h3 id="dispo-open" className="flex items-center gap-2 font-bold text-red-800"><AlertTriangle size={17} aria-hidden /> {open.length} fahrt dışarı gidecek · {euro(revenue(open))}</h3>
            <p className="mt-0.5 text-sm text-gray-700">{peak.count > day.cars.length ? `Saat ${clock(peak.at)}: ${peak.count} müşteri aynı anda yolda, ${day.cars.length} araç var. En az ${peak.count - day.cars.length} fahrt dışarı gitmek zorunda. ` : ''}Bizde en çok kazanç kalsın diye {open.length > 1 ? 'bunlar' : 'bu fahrt'} seçildi.</p>
          </header>
          <ul className="my-2 grid gap-x-4 gap-y-0.5 xl:grid-cols-2">{open.map(r => {
            const c = leastWait(r), f = c === null ? null : r.fits[c];
            return row(r, f && c !== null && <span className="block text-xs text-red-800">{day.cars[c]} alırsa {f.others > f.late ? `başka müşteri ${f.others}` : `bu müşteri ${f.late}`} dk bekler.</span>,
              <button type="button" disabled={busy} onClick={() => onMove([{ key: r.key, lane: PARTNER }], `${name(r)} partnere verildi.`)} className={cn(BTN.plain, 'mt-1')}>Verildi</button>);
          })}</ul>
          <footer className="flex flex-wrap items-center gap-2 border-t border-gray-100 px-2 pt-3">
            <WhatsAppLink text={partnerText(open, day.date)}>Partnere sor</WhatsAppLink><CopyButton text={partnerText(open, day.date)} />
            {open.length > 1 && <button type="button" disabled={busy} onClick={() => onMove(open.map(r => ({ key: r.key, lane: PARTNER })), `${open.length} fahrt partnere verildi.`)} className={BTN.plain}>Hepsi verildi</button>}
            <span className="text-xs text-gray-600">Metinde isim, telefon, sokak ve fiyat yok.</span>
          </footer>
        </section>
      )}
      <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        {day.cars.map((_, c) => carCard(c))}
        {partner.length > 0 && (
          <section aria-label="Partner" className="flex flex-col rounded-xl border border-violet-300 bg-white p-3">
            <header className="mb-2 flex items-baseline justify-between gap-2 px-2"><h3 className="font-bold text-violet-800">Partner</h3><span className="text-sm font-semibold text-gray-900">{partner.length} fahrt · {euro(revenue(partner))}</span></header>
            <ul className="flex-1 space-y-0.5">{partner.map(r => row(r, null, r.fixed && <button type="button" disabled={busy} onClick={() => onMove([{ key: r.key, lane: null }], `${name(r)} yeniden planlandı.`)} className={cn(BTN.plain, 'mt-1')}><Undo2 size={14} aria-hidden /> Geri al</button>))}</ul>
            <footer className="mt-3 flex flex-wrap gap-2 border-t border-gray-100 px-2 pt-3"><WhatsAppLink text={driverText(partner, day.date)}>Bilgileri gönder</WhatsAppLink><CopyButton text={driverText(partner, day.date)} /></footer>
          </section>
        )}
      </div>
    </div>
  );
}
