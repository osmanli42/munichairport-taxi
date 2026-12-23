'use client';

// Ein Balken je Tag (Buchungen und Kalender gestapelt), antippen öffnet den Tag. Für Verlauf und Tagesarchiv.
import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { dayLabel, Given, type Agg } from '../shared';
import { euro } from './model';

export type DayRow = { date: string; web: Agg; calendar: Agg; net?: number };
export type Metric = 'revenue' | 'count' | 'net';
export const WEB = '#2a66aa', CAL = '#0d9488', NET = '#1a365d';

const pretty = (max: number) => { const p = 10 ** Math.floor(Math.log10(Math.max(1, max))), f = max / p; return ([1, 2, 3, 4, 6, 8].find(x => f <= x) ?? 10) * p; };
const partsOf = (d: DayRow, metric: Metric) => (metric === 'net' ? [d.net ?? 0, 0] : metric === 'count' ? [d.web.count, d.calendar.count] : [d.web.revenue, d.calendar.revenue]);
export const dayValue = (d: DayRow, metric: Metric) => partsOf(d, metric)[0] + partsOf(d, metric)[1];
export const showValue = (n: number, metric: Metric) => (metric === 'count' ? String(Math.round(n)) : euro(n));

export function DayBars({ days, metric, day, onDay, className }: { days: DayRow[]; metric: Metric; day: string | null; onDay: (d: string | null) => void; className?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => { setHover(null); }, [days]);
  const parts = (d: DayRow) => partsOf(d, metric), sum = (d: DayRow) => dayValue(d, metric);
  const top = pretty(Math.max(metric === 'count' ? 4 : 100, ...days.map(sum))), every = days.length <= 14 ? 1 : days.length <= 31 ? 3 : Math.ceil(days.length / 7);
  const h = hover !== null ? days[hover] : null;
  return (
    <div className={cn('flex gap-2', className)}>
      <div className="relative h-52 w-12 shrink-0 text-right text-[11px] tabular-nums text-gray-500" aria-hidden>{[1, 0.5, 0].map(f => <span key={f} className="absolute right-0 -translate-y-1/2" style={{ top: `${(1 - f) * 100}%` }}>{showValue(top * f, metric)}</span>)}</div>
      <div className="min-w-0 flex-1">
        <div className="relative h-52" onPointerLeave={() => setHover(null)}>
          {[1, 0.5, 0].map(f => <div key={f} aria-hidden className={cn('absolute inset-x-0 border-t', f === 0 ? 'border-gray-300' : 'border-gray-100')} style={{ top: `${(1 - f) * 100}%` }} />)}
          <div className="absolute inset-0 flex">
            {days.map((d, i) => {
              const [a, b] = parts(d).map(v => (Math.max(0, v) / top) * 100);
              return (
                <button key={d.date} type="button" aria-pressed={day === d.date} aria-label={`${dayLabel(d.date, { weekday: 'long', day: '2-digit', month: 'long' })}: ${showValue(sum(d), metric)}`}
                  onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => onDay(day === d.date ? null : d.date)}
                  className={cn('group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-[2px] rounded-t focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500', hover === i || day === d.date ? 'bg-gray-100' : '')}>
                  {b > 0 && <span className="w-[70%] max-w-[26px] rounded-t" style={{ height: `${b}%`, background: CAL }} />}
                  {a > 0 && <span className={cn('w-[70%] max-w-[26px]', !b && 'rounded-t')} style={{ height: `${a}%`, background: metric === 'net' ? NET : WEB }} />}
                </button>
              );
            })}
          </div>
          {h && hover !== null && (
            <div role="tooltip" className="pointer-events-none absolute z-10 w-44 rounded-xl bg-primary-900 p-3 text-xs text-white shadow-xl" style={{ bottom: `${Math.min(70, (Math.max(0, sum(h)) / top) * 100)}%`, marginBottom: 8, left: `clamp(0px, calc(${((hover + 0.5) / days.length) * 100}% - 88px), calc(100% - 176px))` }}>
              <p className="font-semibold">{dayLabel(h.date, { weekday: 'long', day: '2-digit', month: '2-digit' })}</p>
              <p className="mt-0.5 text-lg font-bold tabular-nums">{showValue(sum(h), metric)}</p>
              <p className="tabular-nums text-primary-100">Buchungen {metric === 'count' ? h.web.count : euro(h.web.revenue)}<br />Kalender {metric === 'count' ? h.calendar.count : euro(h.calendar.revenue)}{metric !== 'net' && h.net !== undefined && <><br />Uns bleibt {euro(h.net)}</>}<Given of={[h.web, h.calendar]} className="block" /></p>
            </div>
          )}
        </div>
        <div className="mt-1 flex text-[11px] tabular-nums text-gray-500" aria-hidden>{days.map((d, i) => <span key={d.date} className={cn('min-w-0 flex-1 whitespace-nowrap text-center', i % (every * 2) !== 0 && 'max-sm:invisible')}>{i % every === 0 ? (days.length <= 14 ? dayLabel(d.date, { weekday: 'short', day: '2-digit' }) : `${d.date.slice(8)}.${d.date.slice(5, 7)}.`) : ''}</span>)}</div>
      </div>
    </div>
  );
}
