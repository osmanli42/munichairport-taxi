'use client';

// Besucherliste (Zeilen) und dieselben Besucher als Stufen-Tafel: Geziyor → Fiyat gördü → Formda → Rezervasyon.
import { Eye, MessageCircle } from 'lucide-react';
import { cn, formatPrice } from '@/lib/utils';
import { FOCUS, SWIPE } from '../../bookings/parts';
import { Chance, Device, Marks, Presence, Source, STAGE_FILL, StageBar, Town } from './bits';
import { canChat, clock, doing, dur, hesitating, pageName, type Row, spot, STAGES, stuckFor, whenText } from './model';

export type RowActions = { today: string; openId: string | null; activeId: string | null; unread: (id: string) => number; chatOn: boolean; onOpen: (r: Row) => void; onChat: (r: Row) => void; onWatch: (r: Row) => void };

export function Where({ r, today, card }: { r: Row; today: string; card?: boolean }) {
  if (!r.trip) return <span className="block truncate text-sm text-gray-600">{pageName(r.last_path)}{r.pages > 1 ? ` · ${r.pages} sayfa` : ''}</span>;
  const when = whenText(r.trip.date, r.trip.time, today), price = r.booking?.price || r.price;
  if (card) return <span className="block text-sm text-gray-700"><span className="block truncate">{spot(r.trip.pickup)}</span><span className="block truncate">→ {spot(r.trip.dropoff)}{r.trip.roundtrip ? ' ⇄' : ''}</span><span className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2"><span className="text-gray-600">{when}</span>{price ? <b className="shrink-0 tabular-nums text-gray-900">{formatPrice(price)}</b> : null}</span></span>;
  return (
    <span className="flex min-w-0 items-baseline gap-2 text-sm text-gray-700">
      <span className="min-w-0 truncate">{spot(r.trip.pickup)} → {spot(r.trip.dropoff)}{r.trip.roundtrip ? ' ⇄' : ''}{when ? <span className="text-gray-600"> · {when}</span> : null}</span>
      {price ? <b className="shrink-0 tabular-nums text-gray-900">{formatPrice(price)}</b> : null}
    </span>
  );
}

export function VisitorRow({ r, a, dense }: { r: Row; a: RowActions; dense: boolean }) {
  const unread = a.unread(r.session_id), on = a.openId === r.session_id, wait = hesitating(r);
  return (
    <li data-visit={r.session_id} className={cn('group relative border-t border-gray-100 first:border-t-0', on ? 'bg-primary-50' : 'hover:bg-gray-50', a.activeId === r.session_id && !on && 'shadow-[inset_3px_0_0_#f6c644]', on && 'shadow-[inset_3px_0_0_#1a365d]')}>
      <button type="button" onClick={() => a.onOpen(r)} aria-pressed={on} className={cn('grid w-full grid-cols-[46px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-4 py-3 text-left sm:grid-cols-[46px_minmax(0,1fr)_176px]', !dense && r.live && !r.bot && 'sm:pr-[104px]', FOCUS, 'focus-visible:ring-inset focus-visible:ring-offset-0')}>
        <Chance row={r} />
        <span className="min-w-0 space-y-1">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"><Town row={r} className="max-w-[180px]" /><Presence row={r} /><Marks row={r} unread={unread} short={dense} /><Source row={r} /></span>
          <Where r={r} today={a.today} />
          {wait && <span className="block text-xs font-semibold text-amber-800">Kararsız görünüyor, {dur(r.idle)} hareketsiz</span>}
        </span>
        <span className="col-start-2 flex items-center gap-3 sm:col-start-auto sm:block">
          <StageBar row={r} className="min-w-[112px]" />
          <span className="flex items-center gap-1 text-xs tabular-nums text-gray-600 sm:mt-1"><Device kind={r.device} size={12} />{clock(r.started)} · {dur(r.seconds)}</span>
        </span>
      </button>
      {!dense && r.live && !r.bot && (
        <span className="absolute right-3 top-1/2 hidden -translate-y-1/2 gap-1.5 sm:flex">
          {a.chatOn && canChat(r) && <button type="button" onClick={() => a.onChat(r)} aria-label={`${r.city || 'Ziyaretçi'}: chat`} title="Chat aç" className={cn('grid h-10 w-10 place-items-center rounded-lg text-white', unread ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-700 hover:bg-emerald-800', FOCUS)}><MessageCircle size={16} aria-hidden /></button>}
          <button type="button" onClick={() => a.onWatch(r)} aria-label={`${r.city || 'Ziyaretçi'}: ekranını canlı izle`} title="Ekranını canlı izle" className={cn('grid h-10 w-10 place-items-center rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50', FOCUS)}><Eye size={16} aria-hidden /></button>
        </span>
      )}
    </li>
  );
}

export function StageBoard({ rows, a }: { rows: Row[]; a: RowActions }) {
  return (
    <div className={cn('grid auto-cols-[78%] grid-flow-col gap-3 p-3 sm:auto-cols-[44%] lg:auto-cols-fr', SWIPE)}>
      {STAGES.map(stage => {
        const list = rows.filter(r => r.stage === stage.no), sum = list.reduce((n, r) => n + (r.booking?.price ?? r.price ?? 0), 0);
        return (
          <section key={stage.no} aria-label={stage.label} className="flex min-w-0 flex-col rounded-xl bg-gray-50">
            <header className="px-3 pb-2 pt-3">
              <span aria-hidden className={cn('mb-2 block h-1 rounded-full', STAGE_FILL[stage.no])} />
              <h3 className="flex items-baseline gap-2 text-sm font-bold text-gray-900">{stage.label}<span className="tabular-nums text-gray-600">{list.length}</span>{stage.no > 1 && sum > 0 && <span className="ml-auto text-xs font-semibold tabular-nums text-gray-600">{formatPrice(sum)}</span>}</h3>
            </header>
            <ul className="max-h-[520px] flex-1 space-y-2 overflow-y-auto px-2 pb-2 pt-1">
              {list.length === 0 && <li className="px-2 py-6 text-center text-sm text-gray-600">Kimse yok</li>}
              {list.map(r => (
                <li key={r.session_id} data-visit={r.session_id}>
                  <button type="button" onClick={() => a.onOpen(r)} aria-pressed={a.openId === r.session_id} className={cn('block w-full rounded-lg bg-white p-2.5 text-left shadow-sm ring-1 ring-gray-200 transition-shadow hover:shadow-md', a.openId === r.session_id && 'ring-2 ring-primary-600', a.activeId === r.session_id && a.openId !== r.session_id && 'ring-2 ring-gold-400', FOCUS)}>
                    <span className="flex items-center gap-2"><Chance row={r} size={38} /><span className="min-w-0 flex-1"><Town row={r} className="block text-sm" /><Presence row={r} /></span></span>
                    {r.stage < 4 && <span className="mt-1.5 block truncate text-xs font-semibold text-gray-800">{doing(r)}{stuckFor(r) && <span className="font-normal text-gray-600"> · {stuckFor(r)}</span>}</span>}
                    <span className="mt-1 block"><Where r={r} today={a.today} card /></span>
                    <span className="mt-1.5 flex flex-wrap items-center gap-1"><Marks row={r} unread={a.unread(r.session_id)} short /><Source row={r} /></span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
