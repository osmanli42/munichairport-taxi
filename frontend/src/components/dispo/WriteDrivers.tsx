'use client';

// Dispo-Tab: von Hand geplante Fahrer in den Google Kalender übernehmen. Geschrieben wird erst nach „Takvime yaz“;
// „Kaldır“ verwirft die Änderung im Dispo-Tab, „Takvimden geri al“ stellt den Kalender wieder her.
import { useEffect, useState } from 'react';
import { ArrowRight, CalendarCheck2, Undo2, X } from 'lucide-react';
import type { DispoDay, DispoRide } from '@/lib/api';
import { cn } from '@/lib/utils';
import { clock, driverName, PARTNER, route } from './plan';
import { BTN, Num } from './parts';

export type WriteDriver = (writes: { key: string; name: string | null }[]) => void;
/** Von Hand anders geplant, als es im Kalender steht. */
export const unwritten = (rides: DispoRide[]) => rides.filter(r => r.write != null);
const nowIn = (r: DispoRide) => (r.driver ? driverName(r.driver) : r.unknown ? `„${r.unknown}“` : 'şoför yok');

/** „Takvimde Saban → M.Ali“ mit den beiden Knöpfen. */
export function WriteName({ ride: r, day, busy, name, onName, onWrite, onDrop }: { ride: DispoRide; day: DispoDay; busy: boolean; name: string; onName: (name: string) => void; onWrite: WriteDriver; onDrop: (key: string) => void }) {
  const names = r.lane === PARTNER ? day.names.out : day.names.cars[r.lane] || [];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="inline-flex min-h-[40px] flex-wrap items-center gap-2 text-sm text-gray-700">Takvimde <span className={cn(r.driver && 'font-semibold text-gray-900')}>{nowIn(r)}</span><ArrowRight size={14} className="text-gray-400" aria-hidden />
        {names.length > 1 ? <select value={name} onChange={e => onName(e.target.value)} disabled={busy} aria-label="Takvime yazılacak şoför" className="min-h-[40px] max-w-[160px] rounded-lg border border-gray-300 bg-white px-2 text-sm font-bold text-gray-900">{names.map(n => <option key={n} value={n}>{driverName(n)}</option>)}</select>
          : <b className="text-gray-900">{name ? driverName(name) : day.cars[r.lane]}</b>}</span>
      {name ? <button type="button" disabled={busy} onClick={() => onWrite([{ key: r.key, name }])} className={BTN.main}><CalendarCheck2 size={15} aria-hidden /> Takvime yaz</button>
        : <span className="text-xs text-gray-600">Ayarlarda bu araca şoförün adını yaz.</span>}
      <button type="button" disabled={busy} onClick={() => onDrop(r.key)} title="Dispo’daki değişikliği kaldırır, takvim aynı kalır" className={BTN.plain}><X size={15} aria-hidden /> Kaldır</button>
    </div>
  );
}

/** Dasselbe für eine einzelne Fahrt, auch wenn sie schon eingetragen ist. */
export function RideDriver({ ride: r, day, busy, onWrite, onDrop }: { ride: DispoRide; day: DispoDay; busy: boolean; onWrite: WriteDriver; onDrop: (key: string) => void }) {
  const [name, setName] = useState(r.write || '');
  useEffect(() => setName(r.write || ''), [r.key, r.lane, r.write]);
  if (r.write != null) return <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2"><p className="mb-1 text-sm font-semibold text-amber-900">Bu değişiklik sadece Dispo’da.</p><WriteName ride={r} day={day} busy={busy} name={name} onName={setName} onWrite={onWrite} onDrop={onDrop} /></div>;
  if (r.wrote != null) return <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900"><span className="min-w-0 flex-1">{wroteText(r)}</span><Unwrite ride={r} busy={busy} onWrite={onWrite} /></div>;
  return null;
}
const wroteText = (r: DispoRide) => `Takvime buradan yazıldı: ${r.driver ? driverName(r.driver) : '?'}. Önce ${r.wrote ? `${r.wrote.split(' & ').map(driverName).join(' ve ')} yazıyordu` : 'şoför yoktu'}.`;
const Unwrite = ({ ride, busy, onWrite }: { ride: DispoRide; busy: boolean; onWrite: WriteDriver }) =>
  <button type="button" disabled={busy} onClick={() => onWrite([{ key: ride.key, name: null }])} className={BTN.plain}><Undo2 size={14} aria-hidden /> Takvimden geri al</button>;

const SHORT = 6;
export default function WriteDrivers({ day, numberOf, busy, onWrite, onDrop, onPick }: { day: DispoDay; numberOf: Map<string, number>; busy: boolean; onWrite: WriteDriver; onDrop: (key: string) => void; onPick: (key: string) => void }) {
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [all, setAll] = useState(false);
  useEffect(() => { setChosen({}); setAll(false); }, [day.date]);
  const open = unwritten(day.rides), done = day.rides.filter(r => r.wrote != null);
  if (!open.length && !done.length) return null;
  const nameOf = (r: DispoRide) => { const names = r.lane === PARTNER ? day.names.out : day.names.cars[r.lane] || [], pick = chosen[r.key]; return pick && names.includes(pick) ? pick : r.write || ''; };
  const ready = open.filter(nameOf);
  const head = (r: DispoRide) => (
    <button type="button" onClick={() => onPick(r.key)} className="flex min-w-0 items-start gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
      <Num n={numberOf.get(r.key)} lane={r.lane} className="mt-0.5" />
      <span className="min-w-0 text-sm"><span className="block font-bold text-gray-900"><span className="tabular-nums">{clock(r.pickup)}</span> {r.name || 'İsim yok'}</span><span className="block text-gray-600">{route(r)}</span></span>
    </button>
  );
  return (
    <section id="dispo-write" tabIndex={-1} aria-label="Takvime yazılacak şoförler" className="scroll-mt-20 overflow-hidden rounded-xl border border-gray-200 bg-white outline-none">
      {open.length > 0 && <>
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-amber-200 bg-amber-50 px-4 py-3">
          <CalendarCheck2 size={18} className="flex-shrink-0 text-amber-800" aria-hidden />
          <div className="min-w-0 flex-1 basis-52"><h3 className="font-bold text-gray-900">{open.length} şoför değişikliği takvimde yok</h3>
            <p className="text-sm text-gray-700">Takvim, sen „Takvime yaz“ deyince değişir. „Kaldır“ dersen fahrt yine takvimdeki gibi planlanır.</p></div>
          {ready.length > 1 && <button type="button" disabled={busy} onClick={() => onWrite(ready.map(r => ({ key: r.key, name: nameOf(r) })))} className={BTN.main}><CalendarCheck2 size={15} aria-hidden /> Hepsini takvime yaz</button>}
        </header>
        <ul className="divide-y divide-gray-100">{(all ? open : open.slice(0, SHORT)).map(r => (
          <li key={r.key} className="grid gap-2 px-4 py-2.5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">{head(r)}<WriteName ride={r} day={day} busy={busy} name={nameOf(r)} onName={n => setChosen(c => ({ ...c, [r.key]: n }))} onWrite={onWrite} onDrop={onDrop} /></li>
        ))}</ul>
        {!all && open.length > SHORT && <div className="border-t border-gray-100 px-4 py-2"><button type="button" onClick={() => setAll(true)} className={BTN.plain}>{open.length - SHORT} tane daha göster</button></div>}
      </>}
      {done.length > 0 && (
        <details className={cn(open.length > 0 && 'border-t border-gray-200')}>
          <summary className="flex min-h-[44px] cursor-pointer items-center gap-2 px-4 py-2 text-sm font-semibold text-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500"><CalendarCheck2 size={16} aria-hidden /> {done.length} şoför takvime buradan yazıldı</summary>
          <ul className="divide-y divide-gray-100 border-t border-gray-100">{done.map(r => (
            <li key={r.key} className="grid gap-2 px-4 py-2.5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">{head(r)}<span className="flex flex-wrap items-center gap-2 text-sm text-gray-700">{wroteText(r)} <Unwrite ride={r} busy={busy} onWrite={onWrite} /></span></li>
          ))}</ul>
        </details>
      )}
    </section>
  );
}
