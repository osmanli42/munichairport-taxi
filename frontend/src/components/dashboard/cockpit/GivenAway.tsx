'use client';

// Abgegebene Fahrten: eigene Statistik neben dem Umsatz. Wie viel ging in welchem Monat an welche Firma?
// Gezählt nach Fahrttag wie im Tagesarchiv; welche Fahrt abgegeben ist, liest der Server am Fahrer im Kalender ab.
import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Handshake } from 'lucide-react';
import { adminApi } from '@/lib/api';
import { cn, formatPrice } from '@/lib/utils';
import { Card, dayLabel, hhmm, MONTHS, plural } from '../shared';
import type { GivenRide, GivenRides } from '../types';
import { euro, money, place } from './model';

const SHORT = 6;
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';
export const shiftMonth = (m: string, by: number) => { const [y, n] = m.split('-').map(Number); return new Date(Date.UTC(y, n - 1 + by, 1)).toISOString().slice(0, 7); };
export const monthName = (m: string) => `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
const total = (l: GivenRide[]) => l.reduce((a, r) => a + r.given, 0);
export const rides = (n: number) => plural(n, 'Fahrt', 'Fahrten');
/** „Fremdtaxi“ steht für „Taxi gitti“ im Kalender: abgegeben, aber ohne Namen */
export const firmName = (n: string) => (n === 'Fremdtaxi' ? 'Ohne Namen' : n);

export default function GivenAway({ now, reloadToken, onOpenBooking }: { now: string; reloadToken: number; onOpenBooking: (id: number) => void }) {
  const [data, setData] = useState<GivenRides | null>(null), [error, setError] = useState(false);
  // null = der ganze Zeitraum
  const [month, setMonth] = useState<string | null>(now.slice(0, 7)), [firm, setFirm] = useState<string | null>(null), [all, setAll] = useState(false);
  useEffect(() => { let live = true; adminApi.getGivenRides().then(d => { if (live) { setData(d); setError(false); } }, () => { if (live) setError(true); }); return () => { live = false; }; }, [reloadToken]);

  const months = useMemo(() => {
    if (!data) return [];
    const by = new Map<string, GivenRide[]>(); for (const r of data.rides) by.set(r.time.slice(0, 7), [...(by.get(r.time.slice(0, 7)) || []), r]);
    const end = [now.slice(0, 7), ...Array.from(by.keys())].sort().pop()!, out: Array<{ month: string; rides: GivenRide[]; sum: number }> = [];
    for (let m = data.from.slice(0, 7); m <= end; m = shiftMonth(m, 1)) out.push({ month: m, rides: by.get(m) || [], sum: total(by.get(m) || []) });
    return out;
  }, [data, now]);

  if (!data) return <Card title="Abgegebene Fahrten" icon={Handshake}>{error ? <p role="alert" className="px-5 py-6 text-sm text-red-700">Die abgegebenen Fahrten konnten nicht geladen werden.</p> : <div className="m-5 h-40 animate-pulse rounded-xl bg-gray-50 motion-reduce:animate-none" aria-label="Lädt" />}</Card>;

  const shown = month ? months.find(m => m.month === month)?.rides || [] : data.rides, sum = total(shown), ahead = shown.filter(r => r.time > now).length, unpriced = shown.filter(r => r.price === null).length;
  const before = month ? months.find(m => m.month === shiftMonth(month, -1)) : undefined, max = Math.max(1, ...months.map(m => m.sum));
  const firms = new Map<string, { count: number; given: number }>();
  for (const r of shown) for (const f of r.firms) { const e = firms.get(f.name) || { count: 0, given: 0 }; firms.set(f.name, { count: e.count + 1, given: e.given + f.given }); }
  const split = Array.from(firms, ([name, v]) => ({ name, ...v })).sort((a, b) => b.given - a.given || b.count - a.count), top = Math.max(1, ...split.map(f => f.given));
  const active = firm && firms.has(firm) ? firm : null, list = active ? shown.filter(r => r.firms.some(f => f.name === active)) : shown, short = !all && list.length > SHORT + 2;
  const go = (m: string | null) => { setMonth(m); setAll(false); };
  const arrow = cn('inline-flex h-9 w-9 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 disabled:opacity-30', FOCUS);

  return (
    <Card title="Abgegebene Fahrten" icon={Handshake} right={<span className="text-[13px] text-gray-600">Zählt nicht zu unserem Umsatz</span>}>
      <div className="grid gap-x-8 gap-y-6 p-5 lg:grid-cols-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            {month && <button type="button" onClick={() => go(shiftMonth(month, -1))} disabled={month <= months[0].month} aria-label="Monat davor" className={cn(arrow, '-ml-2')}><ChevronLeft size={18} /></button>}
            <h4 className="text-[17px] font-bold text-gray-900">{month ? monthName(month) : `Seit ${monthName(months[0].month)}`}</h4>
            {month && <button type="button" onClick={() => go(shiftMonth(month, 1))} disabled={month >= months[months.length - 1].month} aria-label="Monat danach" className={arrow}><ChevronRight size={18} /></button>}
            <button type="button" onClick={() => go(month ? null : now.slice(0, 7))} className={cn('ml-auto rounded px-1 py-1.5 text-[13px] font-semibold text-primary-600 hover:underline', FOCUS)}>{month ? 'Alle Monate' : 'Dieser Monat'}</button>
          </div>
          <p className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums tracking-tight"><span className="text-4xl font-bold leading-none text-primary-700">{shown.length}</span><span className="text-2xl font-bold leading-none text-gray-900">{money(sum)}</span></p>
          <p className="mt-2 text-[13px] leading-snug text-gray-600">
            {[ahead > 0 && `${ahead} davon noch nicht gefahren`, unpriced > 0 && `${unpriced} ohne Preis im Kalender`, before && `im ${MONTHS[+before.month.slice(5) - 1]} ${rides(before.rides.length)} für ${euro(before.sum)}`].filter(Boolean).join(', ') || ' '}
          </p>
          <div className="mt-4 flex h-28 items-stretch gap-1">
            {months.map(m => (
              <button key={m.month} type="button" aria-pressed={m.month === month} onClick={() => go(m.month === month ? null : m.month)} title={`${monthName(m.month)}: ${rides(m.rides.length)}, ${money(m.sum)}`} aria-label={`${monthName(m.month)}: ${rides(m.rides.length)}, ${euro(m.sum)}`}
                className={cn('group flex min-w-0 flex-1 flex-col items-center rounded-lg pt-1 hover:bg-gray-50', FOCUS)}>
                <span className="flex w-full flex-1 items-end justify-center border-b border-gray-300"><span className={cn('w-[70%] max-w-[26px] rounded-t', m.month === month || !month ? 'bg-primary-600' : 'bg-primary-200 group-hover:bg-primary-300')} style={{ height: m.sum ? `${Math.max(3, (m.sum / max) * 100)}%` : 0 }} /></span>
                <span className={cn('mt-1 text-[11px] tabular-nums', m.month === month ? 'font-bold text-gray-900' : 'text-gray-500')}>{MONTHS[+m.month.slice(5) - 1].slice(0, 3)}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="min-w-0">
          <h4 className="flex h-9 items-center text-sm font-bold text-gray-900">An wen</h4>
          {split.length ? <ul className="mt-1">{split.map(f => (
            <li key={f.name}><button type="button" aria-pressed={active === f.name} onClick={() => { setFirm(active === f.name ? null : f.name); setAll(false); }} title={f.name === 'Fremdtaxi' ? 'Im Kalender steht nur, dass ein fremdes Taxi fährt' : 'Nur diese Fahrten zeigen'}
              className={cn('grid min-h-[38px] w-full grid-cols-[minmax(0,1fr)_72px_84px] items-center gap-x-3 rounded-lg px-2 text-left text-sm tabular-nums hover:bg-gray-50 sm:grid-cols-[110px_minmax(0,1fr)_72px_84px]', FOCUS, active === f.name && 'bg-primary-50 hover:bg-primary-50', active && active !== f.name && 'opacity-60')}>
              <span className="truncate font-medium text-gray-900">{firmName(f.name)}</span>
              <span className="hidden h-2.5 sm:block" aria-hidden><span className="block h-full rounded-r bg-primary-600" style={{ width: `${(f.given / top) * 100}%` }} /></span>
              <span className="text-right text-gray-700">{rides(f.count)}</span><span className="text-right font-semibold text-gray-900">{money(f.given)}</span>
            </button></li>))}</ul> : <p className="rounded-xl bg-gray-50 px-4 py-6 text-center text-sm text-gray-600">{month ? `Im ${monthName(month)} wurde keine Fahrt abgegeben.` : 'Es wurde keine Fahrt abgegeben.'}</p>}
        </div>
      </div>

      {list.length > 0 && <div className="border-t border-gray-100 px-5 py-4">
        <p className="text-sm text-gray-600"><b className="font-bold text-gray-900">{rides(list.length)}</b>{active && <> an {firmName(active)} <button type="button" onClick={() => setFirm(null)} className={cn('ml-1 rounded font-semibold text-primary-600 hover:underline', FOCUS)}>Alle zeigen</button></>}</p>
        <ul className="mt-1 divide-y divide-gray-100">{(short ? list.slice(0, SHORT) : list).map((r, i) => {
          const row = <>
            <span className="w-[72px] shrink-0 text-[13px] tabular-nums text-gray-600">{dayLabel(r.time.slice(0, 10), { weekday: 'short', day: '2-digit', month: '2-digit' })}<b className="block text-sm font-bold text-gray-900">{hhmm(r.time)}</b></span>
            <span className="min-w-0 flex-1"><span className="flex items-center gap-2"><span className="truncate text-sm font-semibold text-gray-900">{r.name || 'Kalender-Fahrt'}</span>{r.time > now && <span className="hidden shrink-0 rounded-full bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-800 sm:inline">steht noch an</span>}{r.id === null && <span className="hidden shrink-0 rounded-full bg-teal-50 px-2 py-0.5 text-xs font-semibold text-teal-900 sm:inline">nur im Kalender</span>}</span>
              <span className="block text-[13px] text-gray-600 sm:truncate">{r.firms.map(f => firmName(f.name)).join(' & ')}{(r.from || r.to) && <> · {place(r.from)} → {place(r.to)}{r.roundtrip && ', Hin & Rück'}</>}</span></span>
            <span className="shrink-0 text-right text-sm font-bold tabular-nums text-gray-900">{r.price === null ? <span className="text-xs font-normal text-gray-500">kein Preis</span> : <>{r.estimated && '~'}{money(r.given)}{r.price - r.given > 0.01 && <span className="block text-xs font-normal text-gray-500">von {formatPrice(r.price)}</span>}</>}</span>
          </>, look = 'flex w-full items-center gap-3 px-1 py-2 text-left';
          return <li key={`${r.id}|${r.time}|${i}`}>{r.id !== null ? <button type="button" onClick={() => onOpenBooking(r.id!)} className={cn(look, 'rounded-lg hover:bg-gray-50', FOCUS)}>{row}</button> : <div className={look}>{row}</div>}</li>;
        })}</ul>
        {(short || (all && list.length > SHORT + 2)) && <button type="button" onClick={() => setAll(v => !v)} className={cn('mt-2 h-10 w-full rounded-lg bg-gray-50 text-[13px] font-semibold text-primary-700 hover:bg-gray-100', FOCUS)}>{all ? 'Weniger anzeigen' : `Alle ${list.length} Fahrten anzeigen`}</button>}
      </div>}
      {error && <p role="alert" className="px-5 pb-4 text-xs text-red-700">Aktualisierung fehlgeschlagen, gezeigt wird der letzte Stand.</p>}
    </Card>
  );
}
