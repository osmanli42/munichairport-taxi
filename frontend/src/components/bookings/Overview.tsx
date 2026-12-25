'use client';

// Kopf der Buchungen: Kennzahlen, „Zu erledigen“ und 14-Tage-Leiste. Jede Zahl ist ein Filter und zeigt
// beim Anklicken genau die Buchungen, die sie zählt.
import { ReactNode, useRef } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, ChevronLeft, ChevronRight, ListChecks } from 'lucide-react';
import { cn } from '@/lib/utils';
import { addDays, dayLabel, plural } from '../dashboard/shared';
import { euro, money } from '../dashboard/cockpit/model';
import { dayFilter, Filters, Overview as Data, QUEUE, relDay, sameFilters, Sum } from './model';
import { FOCUS, SWIPE } from './parts';

const WORTH = 'Summe der Buchungspreise, auch von abgegebenen Fahrten, ohne stornierte. Fahrten, die nur im Google Kalender stehen, zählt das Dashboard mit.';

/** „davon abgegeben 197 € (1 Fahrt), dazu 1 storniert“: abgegebene sind mitgezählt, stornierte nicht */
function Included({ sum, className }: { sum: Sum; className: string }) {
  const parts = [sum.given ? `davon abgegeben ${euro(sum.given)} (${plural(sum.given_count || 0, 'Fahrt', 'Fahrten')})` : '', sum.cancelled ? `dazu ${sum.cancelled} storniert` : ''].filter(Boolean);
  return parts.length ? <span title="Abgegebene Fahrten fährt eine Fremdfirma. Sie zählen hier mit, im Dashboard stehen sie neben dem Umsatz. Stornierte zählen nicht." className={className}>{parts.join(', ')}</span> : null;
}

function Tile({ label, sum, sub, main, on, narrow, onClick }: { label: string; sum: Sum; sub: ReactNode; main?: boolean; on: boolean; narrow: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} title={WORTH}
      className={cn('flex h-full w-full flex-col rounded-2xl p-4 text-left shadow-sm transition-shadow hover:shadow-md', FOCUS, main ? 'bg-primary-800' : 'bg-white', on ? 'ring-2 ring-gold-400' : !main && 'ring-1 ring-gray-200/70')}>
      <span className={cn('text-sm font-medium', main ? 'text-primary-100' : 'text-gray-600')}>{label}</span>
      <span className="mt-1.5 flex flex-wrap items-baseline gap-x-2.5 gap-y-1 tabular-nums tracking-tight">
        <span className={cn('font-bold leading-none', main ? 'text-5xl text-gold-400' : 'text-4xl text-primary-700')}>{sum.count}</span>
        <span className={cn('whitespace-nowrap font-bold leading-none', main ? 'text-2xl text-white' : 'text-lg text-gray-900', narrow && !main && 'text-[15px]')}>{narrow && !main ? euro(sum.revenue) : money(sum.revenue)}</span>
      </span>
      <Included sum={sum} className={cn('mt-1.5 text-[13px] leading-snug', main ? 'text-primary-100' : 'text-gray-500')} />
      <span className={cn('mt-2.5 text-[13px] leading-snug', main ? 'text-primary-100' : 'text-gray-600')}>{sub}</span>
    </button>
  );
}

export default function Overview({ data, narrow, filters, onFilter, onStrip }: { data: Data; narrow: boolean; filters: Filters; onFilter: (f: Filters) => void; onStrip: (from: string) => void }) {
  const { today, booked, rides, strip } = data, tomorrow = addDays(today, 1);
  const bookedToday: Filters = { booked_from: today, booked_to: today, live: '1' }, week = dayFilter(today, addDays(today, 6));
  const before = booked.yesterday_by_now, diff = booked.today.count - before.count, up = diff >= 0;
  const toggle = (f: Filters) => onFilter(sameFilters(filters, f) ? {} : f);
  const todo = data.queues.filter(q => q.count), urgent = todo.filter(q => QUEUE[q.key].tone !== 'info');

  // Umschalt-Klick zieht den Zeitraum vom zuletzt gewählten Tag auf
  const anchor = useRef<string | null>(null), max = Math.max(1, ...strip.map(d => d.count));
  const pickDay = (d: string, range: boolean) => {
    const start = range ? anchor.current || filters.date_from || d : d;
    if (!range) anchor.current = d;
    const f = dayFilter(start < d ? start : d, start < d ? d : start);
    return range ? onFilter(f) : toggle(f);
  };
  const first = strip[0].date, shifted = first !== addDays(today, -1);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-[1.35fr_1fr_1fr_1fr]">
        <div className="col-span-2 lg:col-span-1">
          <Tile narrow={narrow} main label="Heute neu gebucht" sum={booked.today} on={sameFilters(filters, bookedToday)} onClick={() => toggle(bookedToday)} sub={<>
            {(booked.today.count > 0 || before.count > 0) && <span className={cn('mr-1.5 inline-flex items-center gap-0.5 whitespace-nowrap rounded-full px-2 py-0.5 font-bold tabular-nums', up ? 'bg-emerald-400/20 text-emerald-200' : 'bg-red-400/25 text-red-100')}>{up ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden />}{Math.abs(diff)}</span>}
            gestern um diese Zeit {before.count} für {euro(before.revenue)}</>} />
        </div>
        <Tile narrow={narrow} label="Heute" sum={rides.today} on={sameFilters(filters, dayFilter(today))} onClick={() => toggle(dayFilter(today))}
          sub={!rides.today.legs ? 'keine Fahrten' : rides.today.left ? <><b className="font-semibold text-gray-900">noch {rides.today.left}</b>, nächste {rides.today.next}</> : 'alle gefahren'} />
        <Tile narrow={narrow} label="Morgen" sum={rides.tomorrow} on={sameFilters(filters, dayFilter(tomorrow))} onClick={() => toggle(dayFilter(tomorrow))}
          sub={rides.tomorrow.next ? <>erste um <b className="font-semibold text-gray-900">{rides.tomorrow.next}</b></> : 'noch keine Fahrten'} />
        <div className="col-span-2 lg:col-span-1">
          <Tile narrow={narrow} label="Nächste 7 Tage" sum={rides.week} on={sameFilters(filters, week)} onClick={() => toggle(week)} sub={`${(rides.week.count / 7).toLocaleString('de-DE', { maximumFractionDigits: 1 })} am Tag im Schnitt`} />
        </div>
      </div>

      <section aria-label="Zu erledigen" className="flex flex-col gap-2 rounded-2xl bg-white px-4 py-3 shadow-sm ring-1 ring-gray-200/70 lg:flex-row lg:items-start">
        <h2 className="flex shrink-0 items-center gap-2 text-sm font-bold text-gray-900 lg:pt-2.5"><ListChecks size={18} className="text-primary-600" aria-hidden />Zu erledigen</h2>
        {!todo.length ? <p className="flex items-center gap-1.5 text-sm text-emerald-800 lg:pt-2.5"><CheckCircle2 size={16} aria-hidden />Alles erledigt.</p> : (
          <ul className="flex flex-wrap gap-2">
            {[...urgent, ...todo.filter(q => !urgent.includes(q))].map(q => {
              const info = QUEUE[q.key], f: Filters = { queue: q.key, sort: 'pickup_asc' }, on = filters.queue === q.key;
              return (
                <li key={q.key}>
                  <button type="button" aria-pressed={on} title={info.hint} onClick={() => onFilter(on ? {} : f)}
                    className={cn('inline-flex min-h-[40px] items-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors', FOCUS, on ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-200 text-gray-800 hover:bg-gray-50')}>
                    <span className={cn('inline-flex h-6 min-w-[24px] items-center justify-center rounded-md px-1.5 text-xs font-bold tabular-nums', on ? 'bg-white text-primary-700' : info.tone === 'bad' ? 'bg-red-600 text-white' : info.tone === 'warn' ? 'bg-amber-200 text-amber-950' : 'bg-gray-200 text-gray-800')}>{q.count}</span>
                    {info.label}
                    {(info.step === 'charge' || info.step === 'transfer') && <span className={cn('font-medium tabular-nums', on ? 'text-primary-100' : 'text-gray-500')}>{euro(q.revenue)}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Fahrten je Tag" className="rounded-2xl bg-white p-2 shadow-sm ring-1 ring-gray-200/70">
        <div className="flex items-stretch gap-1">
          <button type="button" onClick={() => onStrip(addDays(first, -7))} aria-label="Eine Woche zurück" className={cn('flex w-8 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100', FOCUS)}><ChevronLeft size={18} /></button>
          <div className={cn('flex min-w-0 flex-1 gap-0.5', SWIPE)}>
            {strip.map(d => {
              const on = !!filters.date_from && !!filters.date_to && d.date >= filters.date_from && d.date <= filters.date_to, past = d.date < today;
              return (
                <button key={d.date} type="button" aria-pressed={on} onClick={e => pickDay(d.date, e.shiftKey)} title={`${dayLabel(d.date, { weekday: 'long', day: '2-digit', month: 'long' })}: ${plural(d.count, 'Buchung', 'Buchungen')}, ${money(d.revenue)}\nUmschalt-Klick wählt einen Zeitraum`}
                  className={cn('flex min-w-[46px] flex-1 flex-col items-center rounded-xl pb-1.5 pt-1.5 transition-colors', FOCUS, on ? 'bg-primary-600 text-white' : d.date === today ? 'bg-primary-50 text-gray-900 hover:bg-primary-100' : 'text-gray-900 hover:bg-gray-100')}>
                  <span className={cn('text-xs font-medium', on ? 'text-primary-100' : d.date === today ? 'font-bold text-primary-700' : 'text-gray-500')}>{d.date === today ? 'Heute' : d.date === tomorrow ? 'Morgen' : dayLabel(d.date, { weekday: 'short' })}</span>
                  <span className="text-xs font-semibold tabular-nums">{dayLabel(d.date, { day: '2-digit', month: '2-digit' })}</span>
                  <span className="mt-1 flex h-7 w-full items-end justify-center" aria-hidden><span className={cn('w-5 rounded-t', on ? 'bg-gold-400' : past ? 'bg-gray-300' : 'bg-primary-400')} style={{ height: d.count ? `${Math.max(12, (d.count / max) * 100)}%` : '2px' }} /></span>
                  <span className={cn('mt-1 text-sm font-bold leading-none tabular-nums', !d.count && !on && 'text-gray-400')}>{d.count}</span>
                </button>
              );
            })}
          </div>
          <button type="button" onClick={() => onStrip(addDays(first, 7))} aria-label="Eine Woche weiter" className={cn('flex w-8 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100', FOCUS)}><ChevronRight size={18} /></button>
        </div>
        {shifted && <button type="button" onClick={() => onStrip('')} className={cn('mx-auto mt-1 block rounded px-2 py-1 text-xs font-semibold text-primary-600 hover:underline', FOCUS)}>Zurück zu {relDay(today, today)?.toLowerCase()}</button>}
      </section>
    </div>
  );
}
