'use client';

// Tagesziel und ob der morgige Tag vorbereitet ist.
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, ChevronRight, Pencil, Snowflake } from 'lucide-react';
import { cn } from '@/lib/utils';
import { dayLabel, Given, hhmm, plural } from '../shared';
import type { WeatherHour } from '../types';
import { euro, Ride, stateOf, sumRides } from './model';

const card = 'rounded-2xl p-5 shadow-sm';
export function DayGoal({ rides, now, goal, onGoal, onOpen }: {
  rides: Ride[]; now: string; goal: number; onGoal: (n: number) => Promise<void>; onOpen: () => void;
}) {
  const [edit, setEdit] = useState<string | null>(null);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const editing = edit !== null;
  useEffect(() => { if (editing) input.current?.select(); }, [editing]);
  const today = rides.filter(r => r.date === now.slice(0, 10)), all = sumRides(today);
  const sum = all.revenue, done = sumRides(today.filter(r => stateOf(r, now) === 'past')).revenue;
  const share = goal > 0 ? sum / goal : 0, R = 42, len = 2 * Math.PI * R;
  const arc = (v: number, cls: string) => <circle cx="50" cy="50" r={R} fill="none" strokeWidth="9" strokeLinecap="round" className={cn('transition-[stroke-dasharray] duration-500 motion-reduce:transition-none', cls)} strokeDasharray={`${Math.min(1, v) * len} ${len}`} transform="rotate(-90 50 50)" />;
  const save = () => {
    const n = Number(String(edit).replace(/[.\s€]/g, ''));
    if (!Number.isInteger(n) || n < 0 || n > 100_000) { setError('Bitte eine ganze Zahl eingeben'); return; }
    onGoal(n).then(() => { setEdit(null); setError(''); }, () => setError('Konnte nicht gespeichert werden'));
  };
  return (
    <section aria-label="Tagesziel" className={cn(card, 'flex flex-wrap items-center gap-x-6 gap-y-3 bg-white ring-1 ring-gray-200/70')}>
      <div className="flex min-w-0 grow basis-full items-center gap-5 sm:basis-0">
        <button type="button" onClick={onOpen} title="Umsatz ansehen" className="relative h-28 w-28 shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
          <svg viewBox="0 0 100 100" aria-hidden><circle cx="50" cy="50" r={R} fill="none" strokeWidth="9" className="stroke-gray-100" />{goal > 0 && <>{sum > 0 && arc(share, share >= 1 ? 'stroke-emerald-200' : 'stroke-primary-200')}{done > 0 && arc(done / goal, share >= 1 ? 'stroke-emerald-600' : 'stroke-primary-600')}</>}</svg>
          <span className="absolute inset-0 flex flex-col items-center justify-center"><b className="text-2xl leading-none tabular-nums text-gray-900">{goal > 0 ? `${Math.round(share * 100)} %` : '–'}</b><span className="mt-0.5 text-[11px] text-gray-500">vom Ziel</span></span>
        </button>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-gray-600">Heute gefahren und geplant</p>
          <p className="text-3xl font-bold tabular-nums tracking-tight text-gray-900">{euro(sum)}</p>
          {editing ? (
            <form className="mt-1 flex items-center gap-1.5" onSubmit={e => { e.preventDefault(); save(); }}>
              <input ref={input} aria-label="Tagesziel in Euro" inputMode="numeric" value={edit} onChange={e => setEdit(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { setEdit(null); setError(''); } }} className="h-9 w-24 rounded-lg border border-gray-300 px-2 text-sm font-semibold tabular-nums focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500" />
              <button type="submit" className="h-9 rounded-lg bg-primary-600 px-3 text-sm font-semibold text-white hover:bg-primary-700">Speichern</button>
            </form>
          ) : <button type="button" onClick={() => setEdit(String(goal))} className="inline-flex items-center gap-1 rounded text-sm text-gray-600 hover:text-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
            {goal > 0 ? (sum >= goal ? `Ziel ${euro(goal)} erreicht` : `noch ${euro(goal - Math.round(sum))} bis ${euro(goal)}`) : 'Tagesziel festlegen'} <Pencil size={12} aria-hidden /></button>}
          {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
          <Given of={[all]} className="block text-xs text-gray-500" />
        </div>
      </div>
      <dl className="flex gap-6 text-sm sm:flex-col sm:gap-3">
        <div><dt className="text-xs text-gray-500">Schon gefahren</dt><dd className="font-semibold tabular-nums text-gray-900">{euro(done)}</dd></div>
        <div><dt className="text-xs text-gray-500">Kommt noch</dt><dd className="font-semibold tabular-nums text-gray-900">{euro(sum - done)}</dd></div>
      </dl>
    </section>
  );
}

export function TomorrowCheck({ rides, date, weather, plan, chargesOpen, onDay, onCharges }: {
  rides: Ride[]; date: string; weather: WeatherHour[]; plan: boolean; chargesOpen: { count: number; total: number }; onDay: (filter?: 'open') => void; onCharges: () => void;
}) {
  const open = rides.filter(r => !r.drivers.length).length, missing = rides.filter(r => r.booking && !r.entry).length, clash = rides.filter(r => r.conflict).length;
  const slick = weather.filter(w => w.t.startsWith(date) && w.slick).map(w => +w.t.slice(11, 13));
  const line = (ok: boolean, good: string, bad: string, act?: () => void) => {
    const body = <><span className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-full', ok ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800')}>{ok ? <Check size={13} aria-hidden /> : <AlertTriangle size={12} aria-hidden />}</span><span className={cn('min-w-0 flex-1 truncate text-left', ok ? 'text-gray-600' : 'font-semibold text-gray-900')}>{ok ? good : bad}</span></>;
    return <li key={good}>{!ok && act ? <button type="button" onClick={act} className="-mx-1.5 flex w-[calc(100%+12px)] items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">{body}<ChevronRight size={14} className="shrink-0 text-gray-400" aria-hidden /></button> : <span className="flex items-center gap-2 py-1">{body}</span>}</li>;
  };
  return (
    <section aria-label="Morgen" className={cn(card, 'flex flex-col bg-white ring-1 ring-gray-200/70')}>
      <button type="button" onClick={() => onDay()} className="group flex w-full items-baseline gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
        <span className="text-sm font-medium text-gray-600">Morgen, {dayLabel(date, { weekday: 'short', day: '2-digit', month: '2-digit' })}</span><ChevronRight size={14} className="ml-auto self-center text-gray-400 group-hover:text-primary-600" aria-hidden />
      </button>
      <p className="text-xl font-bold text-gray-900">{plural(rides.length, 'Fahrt', 'Fahrten')}{rides[0] && <span className="ml-1.5 text-sm font-medium text-gray-500">ab {hhmm(rides[0].time)} Uhr</span>}</p>
      {rides.length > 0 && <ul className="mt-2 text-sm">
        {plan && line(open === 0, 'Alle Fahrer eingeteilt', `${open} ohne Fahrer`, () => onDay('open'))}
        {plan && line(missing === 0, 'Alle Fahrten im Kalender', `${missing} nicht im Kalender`, () => onDay())}
        {line(chargesOpen.count === 0, 'Alle Karten abgebucht', `${chargesOpen.count} ${chargesOpen.count === 1 ? 'Karte' : 'Karten'} offen, ${euro(chargesOpen.total)}`, onCharges)}
        {clash > 0 && line(false, 'Keine Zeitkonflikte', plural(clash, 'Zeitkonflikt', 'Zeitkonflikte'), () => onDay())}
      </ul>}
      {slick.length > 0 && <p className="mt-auto flex items-center gap-1.5 pt-2 text-xs font-semibold text-sky-800"><Snowflake size={14} className="shrink-0" aria-hidden />Glätte möglich {slick.length > 1 ? `zwischen ${slick[0]} und ${slick[slick.length - 1] + 1} Uhr` : `gegen ${slick[0]} Uhr`}</p>}
    </section>
  );
}
