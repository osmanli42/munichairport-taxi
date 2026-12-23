'use client';

// Fahrplan: Tag wählen, filtern, suchen; als Zeitachse je Fahrer oder als Liste.
import { useEffect, useState } from 'react';
import { AlertTriangle, CalendarX, ChevronRight, GanttChartSquare, List, PlaneLanding, PlaneTakeoff, Search, Send, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { WhatsAppLink } from '../../dispo/parts';
import { addDays, dayLabel, Given, hhmm, plural, wallMinutes } from '../shared';
import type { WeekPlan } from '../types';
import Board, { lanesOf } from './Board';
import { CopyText } from './RidePanel';
import { countdown, driverText, euro, fare, FILTERS, FilterKey, flightView, FREMD, matches, Ride, routeText, stateOf, sumRides, TONE } from './model';

const VIEW_KEY = 'dash_schedule_view';
type Mode = 'board' | 'list';

export default function Schedule({ rides, date, now, plan, picked, canMove, filters, onFilters, onDate, onPick, onAssign }: {
  rides: Ride[]; date: string; now: string; plan: WeekPlan | null; picked: string | null; canMove: boolean; filters: Set<FilterKey>;
  onFilters: (f: Set<FilterKey>) => void; onDate: (d: string) => void; onPick: (key: string) => void; onAssign: (r: Ride, from: string, to: string) => void;
}) {
  const [mode, setMode] = useState<Mode>('board');
  const [search, setSearch] = useState('');
  const [send, setSend] = useState(false);
  const [past, setPast] = useState(false); // erledigte Fahrten von heute in der Liste zeigen
  useEffect(() => {
    let v: string | null = null;
    try { v = localStorage.getItem(VIEW_KEY); } catch { /* ignore */ }
    setMode(v === 'list' || v === 'board' ? v : window.innerWidth < 640 ? 'list' : 'board');
  }, []);
  const choose = (m: Mode) => { setMode(m); try { localStorage.setItem(VIEW_KEY, m); } catch { /* ignore */ } };

  const today = now.slice(0, 10), days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const searching = search.trim().length > 0;
  // „Ohne Fahrer“ meint nur Fahrten, die noch bevorstehen
  const test = (r: Ride, text: string) => matches(r, filters, text) && !(filters.has('open') && stateOf(r, now) === 'past');
  // Die Suche geht über alle 7 Tage, die Filter über den gewählten Tag
  const dayRides = rides.filter(r => r.date === date), hits = searching ? rides.filter(r => test(r, search)) : dayRides.filter(r => test(r, ''));
  // Ohne Kalender ist kein Fahrer bekannt: dann nur die Liste, ohne „ohne Fahrer“-Warnungen
  const known = !!plan?.calendar, board = mode === 'board' && !searching && known;
  const lanes = lanesOf(dayRides, plan?.choices || [], canMove);
  const done = searching || filters.size ? [] : hits.filter(r => stateOf(r, now) === 'past'), listed = past || done.length === hits.length ? hits : hits.filter(r => !done.includes(r));
  const drivers = lanes.filter(l => l.name && l.name !== FREMD && l.rides.length);
  const sum = sumRides(dayRides);
  useEffect(() => { setSend(false); }, [date]);

  const row = (r: Ride) => {
    const state = stateOf(r, now), fv = flightView(r.flightRow), Dir = r.fromAir ? PlaneLanding : PlaneTakeoff;
    return (
      <li key={r.key}>
        <button type="button" aria-pressed={picked === r.key} onClick={() => onPick(r.key)}
          className={cn('flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500', picked === r.key && 'bg-primary-50', state === 'past' && 'opacity-60')}>
          <span className="w-16 shrink-0"><span className="block text-base font-bold leading-tight tabular-nums text-gray-900">{hhmm(r.time)}</span>
            <span className={cn('block whitespace-nowrap text-[11px] font-medium', state === 'running' ? 'text-emerald-700' : 'text-gray-500')}>{searching ? dayLabel(r.date, { weekday: 'short', day: '2-digit', month: '2-digit' }) : state === 'past' ? 'vorbei' : state === 'running' ? 'läuft' : r.date === today ? (c => `in ${c.n} ${c.u}`)(countdown(wallMinutes(r.time) - wallMinutes(now))) : ''}</span></span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5"><span className="truncate text-sm font-semibold text-gray-900">{r.name}</span>{r.roundtrip === 'rueck' && <span className="shrink-0 rounded bg-violet-100 px-1.5 text-[11px] font-semibold text-violet-800">Rück</span>}{r.vehicle && r.bus && <span className="shrink-0 rounded bg-gray-100 px-1.5 text-[11px] font-semibold text-gray-700">{r.vehicle}</span>}</span>
            <span className="flex items-center gap-1 text-xs text-gray-600">{(r.fromAir || r.toAir) && <Dir size={12} className="shrink-0 text-primary-500" aria-hidden />}<span className="truncate">{routeText(r)}{r.flight ? ` · ${r.flight}` : ''}</span>{fv && fv.tone !== 'good' && <span className={cn('shrink-0 rounded px-1 text-[11px] font-bold', TONE[fv.tone])}>{fv.short}</span>}</span>
          </span>
          <span className="hidden w-24 shrink-0 text-right sm:block"><span className="block text-sm font-semibold tabular-nums text-gray-900">{fare(r) || '–'}</span><span className={cn('block text-[11px]', r.payFailed ? 'font-semibold text-red-700' : r.payOpen ? 'font-semibold text-amber-800' : 'text-gray-500')}>{r.payFailed ? 'Karte abgelehnt' : r.payOpen ? 'Karte offen' : r.paid ? 'bezahlt' : r.pay || ''}</span></span>
          {known && <span className={cn('flex w-[92px] shrink-0 items-center justify-center gap-1 truncate rounded-full px-2 py-1 text-xs font-semibold sm:w-28', r.conflict ? TONE.bad : r.drivers.length ? 'bg-primary-50 text-primary-700' : state === 'past' ? TONE.quiet : TONE.bad)}>{r.conflict && <AlertTriangle size={12} className="shrink-0" aria-hidden />}{!r.entry && <CalendarX size={12} className="shrink-0" aria-hidden />}<span className="truncate">{r.drivers.join(' & ') || 'ohne Fahrer'}</span></span>}
          <ChevronRight size={15} className="hidden shrink-0 text-gray-400 sm:block" aria-hidden />
        </button>
      </li>
    );
  };

  return (
    <section id="dash-schedule" aria-label="Fahrplan" className="scroll-mt-20 rounded-2xl bg-white shadow-sm ring-1 ring-gray-200/70">
      <div className="flex gap-1 overflow-x-auto border-b border-gray-100 px-3 pt-3" role="tablist" aria-label="Tag">
        {days.map((d, i) => {
          const list_ = rides.filter(r => r.date === d), open = d >= today ? list_.filter(r => !r.drivers.length && stateOf(r, now) !== 'past').length : 0;
          return (
            <button key={d} type="button" role="tab" aria-selected={date === d && !searching} onClick={() => { setSearch(''); onDate(d); }}
              className={cn('relative flex min-w-[88px] flex-1 flex-col items-center rounded-t-lg border-b-2 px-2 pb-2 pt-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500', date === d && !searching ? 'border-primary-600 bg-primary-50/60' : 'border-transparent hover:bg-gray-50')}>
              <span className={cn('whitespace-nowrap text-xs font-semibold', date === d && !searching ? 'text-primary-700' : 'text-gray-600')}>{i === 0 ? 'Heute' : i === 1 ? 'Morgen' : dayLabel(d, { weekday: 'short', day: '2-digit', month: '2-digit' })}</span>
              <span className="text-lg font-bold leading-tight tabular-nums text-gray-900">{list_.length}</span>
              <span className={cn('h-4 whitespace-nowrap text-[11px]', open ? 'font-semibold text-red-700' : 'text-gray-400')}>{known && list_.length ? (open ? `${open} offen` : 'eingeteilt') : ''}</span>
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        {known ? <div role="group" aria-label="Ansicht" className="flex rounded-lg bg-gray-100 p-0.5">
          {([['board', 'Zeitachse', GanttChartSquare], ['list', 'Liste', List]] as const).map(([m, t, Icon]) => <button key={m} type="button" aria-pressed={mode === m} onClick={() => choose(m)} className={cn('inline-flex min-h-[34px] items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', mode === m ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900')}><Icon size={14} aria-hidden />{t}</button>)}
        </div> : <span className="text-xs font-medium text-amber-800">Fahrer nicht bekannt: Google Kalender antwortet nicht.</span>}
        {FILTERS.map(f => {
          const n = dayRides.filter(r => f.test(r) && !(f.key === 'open' && stateOf(r, now) === 'past')).length, on = filters.has(f.key);
          if ((!n && !on) || (f.key === 'open' && !known)) return null;
          return <button key={f.key} type="button" aria-pressed={on} onClick={() => { const next = new Set(filters); if (on) next.delete(f.key); else next.add(f.key); onFilters(next); }}
            className={cn('inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3 text-xs font-semibold ring-1 ring-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', on ? 'bg-primary-600 text-white ring-primary-600' : 'bg-white text-gray-700 ring-gray-200 hover:bg-gray-50')}>{f.label}<span className={cn('tabular-nums', on ? 'text-primary-100' : 'text-gray-500')}>{n}</span></button>;
        })}
        <label className="relative ml-auto w-full sm:w-60"><span className="sr-only">Fahrten suchen</span><Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden />
          <input id="dash-search" type="text" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setSearch(''); if (e.key === 'Enter' && hits[0]) onPick(hits[0].key); }} placeholder="Name, Flug, Straße, Fahrer …" className="h-9 w-full rounded-lg border border-gray-300 bg-white pl-8 pr-8 text-sm text-gray-900 placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500" />
          {search && <button type="button" onClick={() => setSearch('')} aria-label="Suche leeren" className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1.5 text-gray-500 hover:bg-gray-100"><X size={13} /></button>}</label>
      </div>
      {!searching && dayRides.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-gray-100 px-4 py-2 text-sm text-gray-600">
          <span><b className="text-gray-900">{dayLabel(date, { weekday: 'long', day: '2-digit', month: 'long' })}</b>: {plural(dayRides.length, 'Fahrt', 'Fahrten')}, <span className="whitespace-nowrap">{euro(sum.revenue)}</span><Given of={[sum]} className="ml-2 whitespace-nowrap text-gray-500" /></span>
          {drivers.length > 0 && <button type="button" aria-expanded={send} onClick={() => setSend(v => !v)} className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-primary-600 hover:bg-primary-50"><Send size={13} aria-hidden /> Fahrplan an Fahrer senden</button>}
        </div>
      )}
      {send && !searching && (
        <ul className="divide-y divide-gray-100 border-t border-gray-100 bg-gray-50 px-4">
          {drivers.map(l => { const mine = l.rides.filter(r => date !== today || stateOf(r, now) !== 'past'), t = driverText(mine, date, l.name); return <li key={l.name} className="flex flex-wrap items-center gap-2 py-2 text-sm"><b className="w-24 text-gray-900">{l.name}</b><span className="mr-auto text-gray-600">{mine.length ? `${plural(mine.length, 'Fahrt', 'Fahrten')} ab ${hhmm(mine[0].time)} Uhr` : 'alle Fahrten vorbei'}</span>{mine.length > 0 && <><WhatsAppLink text={t}>WhatsApp</WhatsAppLink><CopyText text={t} /></>}</li>; })}
        </ul>
      )}
      <div className="border-t border-gray-100">
        {board ? (dayRides.length ? <Board date={date} rides={dayRides} dim={r => !test(r, '')} lanes={lanes} weather={plan?.weather || []} now={date === today ? now : null} picked={picked} canMove={canMove} onPick={onPick} onAssign={onAssign} />
          : <p className="px-4 py-12 text-center text-sm text-gray-500">An diesem Tag sind noch keine Fahrten geplant.</p>)
          : hits.length ? <>
            {done.length > 0 && done.length < hits.length && <button type="button" aria-expanded={past} onClick={() => setPast(v => !v)} className="w-full border-b border-gray-100 bg-gray-50 px-4 py-2 text-left text-xs font-semibold text-gray-600 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500">{past ? 'Erledigte Fahrten ausblenden' : `${plural(done.length, 'erledigte Fahrt', 'erledigte Fahrten')} anzeigen`}</button>}
            <ul className="divide-y divide-gray-100 sm:max-h-[560px] sm:overflow-y-auto">{listed.map(row)}</ul></>
            : <p className="px-4 py-12 text-center text-sm text-gray-500">{searching ? 'Nichts gefunden in den nächsten 7 Tagen.' : dayRides.length ? 'Keine Fahrt passt zu diesen Filtern.' : 'An diesem Tag sind noch keine Fahrten geplant.'}</p>}
      </div>
    </section>
  );
}
