'use client';

// Monat auf einen Blick: je Tag Anzahl, Summe und die ersten Fahrten. Tag anklicken = Liste, Fahrt anklicken = Buchung.
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { adminApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { BTN } from '../dispo/parts';
import { addDays, dayLabel, hhmm, plural } from '../dashboard/shared';
import { euro, money, place } from '../dashboard/cockpit/model';
import type { MonthLeg } from './model';
import { FOCUS } from './parts';

const shift = (m: string, by: number) => { const [y, n] = m.split('-').map(Number); return new Date(Date.UTC(y, n - 1 + by, 1)).toISOString().slice(0, 7); };
const HEAT = ['bg-white', 'bg-primary-50/60', 'bg-primary-50', 'bg-primary-100/80', 'bg-primary-200/70'];

export default function MonthView({ today, tick, openId, onDay, onOpen }: { today: string; tick: number; openId: number | null; onDay: (d: string) => void; onOpen: (id: number, leg: 'hin' | 'rueck') => void }) {
  const [month, setMonth] = useState(today.slice(0, 7)), [legs, setLegs] = useState<MonthLeg[] | null>(null), [error, setError] = useState(false);
  useEffect(() => { let live = true; setError(false); adminApi.getBoardMonth(month).then(d => { if (live) setLegs(d.legs); }, () => { if (live) setError(true); }); return () => { live = false; }; }, [month, tick]);

  const first = `${month}-01`, lead = (new Date(`${first}T12:00:00Z`).getUTCDay() + 6) % 7, last = addDays(`${shift(month, 1)}-01`, -1);
  const cells = Array.from({ length: Math.ceil((lead + Number(last.slice(8))) / 7) * 7 }, (_, i) => addDays(first, i - lead));
  const by = new Map<string, MonthLeg[]>(); for (const l of legs || []) by.set(l.time.slice(0, 10), [...(by.get(l.time.slice(0, 10)) || []), l]);
  const sum = (l: MonthLeg[]) => l.reduce((a, x) => a + x.price, 0), counts = Array.from(by.values(), l => l.length), max = Math.max(1, ...counts), best = Array.from(by).sort((a, b) => b[1].length - a[1].length || sum(b[1]) - sum(a[1]))[0];
  const go = (m: string) => { setLegs(null); setMonth(m); };

  return (
    <section aria-label="Monat" className="rounded-2xl bg-white shadow-sm ring-1 ring-gray-200/70">
      <header className="flex flex-wrap items-center gap-2 px-4 py-3">
        <button type="button" onClick={() => go(shift(month, -1))} aria-label="Vorheriger Monat" className={BTN.icon}><ChevronLeft size={16} /></button>
        <h2 className="min-w-[150px] text-center text-lg font-bold text-gray-900">{dayLabel(first, { month: 'long', year: 'numeric' })}</h2>
        <button type="button" onClick={() => go(shift(month, 1))} aria-label="Nächster Monat" className={BTN.icon}><ChevronRight size={16} /></button>
        {month !== today.slice(0, 7) && <button type="button" onClick={() => go(today.slice(0, 7))} className={BTN.plain}>Dieser Monat</button>}
        {legs && <p className="ml-auto text-sm text-gray-600">{plural(legs.length, 'Fahrt', 'Fahrten')} · <b className="font-bold tabular-nums text-gray-900">{money(sum(legs))}</b>{best && best[1].length > 1 && <span className="hidden md:inline"> · stärkster Tag {dayLabel(best[0], { weekday: 'short', day: '2-digit', month: '2-digit' })} mit {best[1].length}</span>}</p>}
      </header>
      {error ? <p className="px-4 pb-6 text-sm text-red-700">Der Monat konnte nicht geladen werden.</p> : (
        <div className={cn('grid grid-cols-7 gap-px rounded-b-2xl bg-gray-200 pt-px', !legs && 'animate-pulse motion-reduce:animate-none')}>
          {['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(d => <div key={d} className="bg-gray-50 py-1.5 text-center text-xs font-semibold text-gray-600">{d}</div>)}
          {cells.map((d, i) => {
            const list = by.get(d) || [], inside = d.slice(0, 7) === month, heat = list.length ? 1 + Math.min(3, Math.floor(((list.length - 1) / max) * 4)) : 0;
            return (
              <div key={d} className={cn('flex min-h-[64px] min-w-0 flex-col p-1 md:min-h-[124px] md:p-1.5', inside ? HEAT[heat] : 'bg-gray-50', i === cells.length - 7 && 'rounded-bl-2xl', i === cells.length - 1 && 'rounded-br-2xl')}>
                {inside && <>
                  <button type="button" onClick={() => onDay(d)} aria-label={`${dayLabel(d, { weekday: 'long', day: '2-digit', month: 'long' })}, ${plural(list.length, 'Fahrt', 'Fahrten')}. Als Liste öffnen`} className={cn('flex w-full flex-col items-start justify-between gap-x-1 rounded-md px-1 py-0.5 text-left hover:bg-white/80 md:flex-row md:items-center', FOCUS)}>
                    <span className={cn('inline-flex h-6 min-w-[24px] items-center justify-center rounded-full text-sm font-bold tabular-nums', d === today ? 'bg-primary-600 text-white' : d < today ? 'text-gray-500' : 'text-gray-900')}>{Number(d.slice(8))}</span>
                    {list.length > 0 && <span className="whitespace-nowrap text-xs tabular-nums text-gray-700"><b className="font-bold text-gray-900">{list.length}</b><span className="hidden lg:inline"> · {euro(sum(list))}</span></span>}
                  </button>
                  <ul className="mt-0.5 hidden space-y-0.5 md:block">
                    {list.slice(0, list.length > 4 ? 3 : 4).map(l => <li key={`${l.id}${l.leg}`}><button type="button" onClick={() => onOpen(l.id, l.leg)} title={`${hhmm(l.time)} ${l.name}\n${place(l.from)} → ${place(l.to)}`}
                      className={cn('block w-full truncate rounded px-1 py-0.5 text-left text-xs hover:bg-white', FOCUS, openId === l.id ? 'bg-primary-600 text-white hover:bg-primary-600' : l.status === 'new' ? 'bg-amber-100 text-amber-950' : l.status === 'completed' ? 'text-gray-500' : 'text-gray-800')}><b className="mr-1 font-semibold tabular-nums">{hhmm(l.time)}</b>{l.name}</button></li>)}
                  </ul>
                  {list.length > 4 && <button type="button" onClick={() => onDay(d)} className={cn('hidden rounded px-1 text-left text-xs font-semibold text-primary-600 hover:underline md:block', FOCUS)}>+{list.length - 3} weitere</button>}
                </>}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
