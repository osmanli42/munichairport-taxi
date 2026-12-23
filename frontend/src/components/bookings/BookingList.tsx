'use client';

// Die Liste: nach Tagen gruppiert, jede Zeile öffnet die Seitenleiste, der Knopf rechts ist der nächste Schritt.
import { useRef } from 'react';
import { ArrowLeftRight, CalendarDays, ExternalLink, Luggage, MapPin, Phone, Plane, SearchX, UserRound, Users } from 'lucide-react';
import { telLink, waLink } from '@/lib/tracking';
import { cn, formatPrice } from '@/lib/utils';
import { BTN } from '../dispo/parts';
import { WhatsAppGlyph } from './WhatsAppGlyph';
import { dayLabel, fmtDuration, hhmm, wall, wallMinutes } from '../dashboard/shared';
import { money, place, VEHICLE } from '../dashboard/cockpit/model';
import { type AutoVia, berlin, Filters, Group, isCard, isPickupSort, Item, nextStep, payLabel, relDay, Row, routeOf, stages, STEP, StepKey } from './model';
import { Badges, FOCUS, Stages, StatusTag } from './parts';

type Props = {
  groups: Group[]; filters: Filters; now: string; narrow: boolean; dense: boolean; activeId: number | null; openId: number | null; isNew: (b: Row) => boolean; drivers: Record<string, string[]>; busyId: number | null;
  picked: Set<number>; onPick: (ids: number[], on: boolean) => void; autoInvoice: (b: Row) => AutoVia;
  onOpen: (b: Row, leg: 'hin' | 'rueck') => void; onStep: (b: Row, step: StepKey) => void; onCustomer: (b: Row) => void;
};

const iconLink = cn('inline-flex h-9 w-9 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 hover:text-gray-900', FOCUS);
const STEP_LOOK: Partial<Record<StepKey, string>> = { charge: 'border-red-300 bg-red-50 text-red-800 hover:bg-red-100', invoice: 'border-red-300 bg-red-50 text-red-800 hover:bg-red-100', mail: 'border-red-300 bg-red-50 text-red-800 hover:bg-red-100', confirm: 'border-primary-600 bg-primary-600 text-white hover:bg-primary-700' };

function Line({ b, leg, time, p, onCheck }: { b: Row; leg: 'hin' | 'rueck'; time: string; p: Props; onCheck: (id: number, on: boolean, shift: boolean) => void }) {
  const { now, narrow, dense, filters } = p, today = now.slice(0, 10), pickup = isPickupSort(filters), r = routeOf(b, leg), step = nextStep(b, now, filters.queue);
  const mins = wallMinutes(time) - wallMinutes(now), soon = b.status !== 'cancelled' && b.status !== 'completed' && mins > 0 && mins <= 24 * 60, off = b.status === 'cancelled', fresh = p.isNew(b);
  const flight = leg === 'rueck' ? b.return_flight_number : b.flight_number, who = p.drivers[b.id] || [], picked = p.picked.has(b.id), open = p.openId === b.id;
  const failed = isCard(b) && b.charge_status === 'failed';
  return (
    <li data-row={b.id} onClick={() => p.onOpen(b, leg)}
      className={cn('relative flex scroll-mb-28 scroll-mt-32 cursor-pointer items-center gap-3 border-t border-gray-100 px-3 transition-colors last:rounded-b-2xl sm:px-4', dense ? 'py-1.5' : 'py-2.5', open ? 'bg-primary-50' : picked ? 'bg-gold-50' : 'hover:bg-gray-50', p.activeId === b.id && 'shadow-[inset_3px_0_0_#1a365d]')}>
      <label onClick={e => e.stopPropagation()} className="-m-2 hidden cursor-pointer p-2 sm:block"><span className="sr-only">{b.name} auswählen</span>
        <input type="checkbox" checked={picked} onChange={() => undefined} onClick={e => onCheck(b.id, !picked, e.shiftKey)} className={cn('h-4 w-4 cursor-pointer rounded border-gray-300 accent-primary-600', FOCUS)} /></label>

      <div className={cn('w-[66px] shrink-0 self-start tabular-nums sm:w-[84px] sm:self-auto', off && 'opacity-60')}>
        {!pickup && <span className="block text-xs font-medium text-gray-600">{relDay(time.slice(0, 10), today) || dayLabel(time.slice(0, 10), { weekday: 'short', day: '2-digit', month: '2-digit' })}</span>}
        <span className={cn('block font-bold leading-tight text-gray-900', dense ? 'text-sm' : 'text-lg')}>{hhmm(time)}</span>
        {!dense && (soon ? <span className="block text-xs font-semibold text-primary-600">in {fmtDuration(mins)}</span> : !pickup && fresh ? null : pickup && leg === 'rueck' ? <span className="block text-xs text-gray-500">Rückfahrt</span> : null)}
      </div>

      <div className={cn('min-w-0 flex-1', off && 'opacity-60')}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <button type="button" onClick={e => { e.stopPropagation(); p.onOpen(b, leg); }} className={cn('max-w-[calc(100%-100px)] truncate rounded text-left text-[15px] sm:max-w-full font-semibold text-gray-900 hover:underline', FOCUS)}>{b.name}</button>
          <span className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 pr-20 sm:contents">
            {fresh && <span title="Seit Ihrem letzten Besuch dazugekommen, noch nicht geöffnet" className="rounded-full bg-gold-400 p-1.5 text-xs font-bold text-primary-900 sm:px-2 sm:py-0.5"><span className="sr-only sm:not-sr-only">ungesehen</span></span>}
            <StatusTag status={b.status} />
            <Badges b={b} onCustomer={() => p.onCustomer(b)} />
          </span>
        </div>
        <p className={cn('mt-0.5 flex items-center gap-x-3 gap-y-0.5 text-sm text-gray-600', dense ? 'overflow-hidden whitespace-nowrap' : 'flex-wrap', !narrow && 'xl:flex-nowrap xl:overflow-hidden')}>
          <span className="min-w-0 max-w-full text-gray-800 sm:truncate" title={`${r.from} → ${r.via ? `${r.via} → ` : ''}${r.to}`}>{place(r.from)} <span aria-hidden>→</span><span className="sr-only">nach</span> {r.via && <>{place(r.via)} → </>}{place(r.to)}</span>
          {b.trip_type === 'roundtrip' && leg === 'hin' && b.return_datetime && <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs"><ArrowLeftRight size={13} aria-hidden />zurück {dayLabel(wall(b.return_datetime).slice(0, 10), { day: '2-digit', month: '2-digit' })} {hhmm(b.return_datetime)}</span>}
          {flight && <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs"><Plane size={13} aria-hidden />{flight}</span>}
          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs"><Users size={13} aria-hidden />{b.passengers}{b.vehicle_type !== 'kombi' && ` · ${VEHICLE[b.vehicle_type] || b.vehicle_type}`}<span className="sr-only"> Personen</span></span>
          {b.luggage_count > 0 && !narrow && <span className="hidden shrink-0 items-center gap-1 whitespace-nowrap text-xs md:inline-flex"><Luggage size={13} aria-hidden />{b.luggage_count}<span className="sr-only"> Gepäckstücke</span></span>}
          {who.length > 0 && <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-semibold text-primary-700"><UserRound size={13} aria-hidden /><span className="sr-only">Fahrer: </span>{who.join(' & ')}</span>}
          {!pickup && !dense && !narrow && <span className="hidden shrink-0 whitespace-nowrap text-xs text-gray-500 xl:inline">gebucht {hhmm(berlin(b.created_at))}</span>}
        </p>
        {step && <div className="mt-2 max-w-[200px] sm:hidden"><StepButton b={b} step={step} p={p} /></div>}
      </div>

      {!narrow && <span className="hidden shrink-0 xl:block">{!off && <Stages list={stages(b, now, !!p.autoInvoice(b))} />}</span>}

      <div className={cn('absolute right-3 top-2.5 w-[92px] shrink-0 text-right sm:static', off && 'opacity-60')}>
        <span className={cn('block whitespace-nowrap text-[15px] font-bold tabular-nums text-gray-900', off && 'line-through')} title={b.calendar_price_estimated ? 'Geschätzt, im Kalender stand kein Preis' : undefined}>{b.calendar_price_estimated ? '~' : ''}{formatPrice(b.price)}</span>
        <span className={cn('block text-xs', failed ? 'font-semibold text-red-700' : 'text-gray-500')}>{failed ? 'abgelehnt' : payLabel(b)}</span>
      </div>

      <div className={cn('hidden shrink-0 justify-end sm:flex', narrow ? 'w-[118px]' : 'w-[128px]')}>{step && <StepButton b={b} step={step} p={p} />}</div>
      {!narrow && <div className="hidden shrink-0 gap-0.5 lg:flex">
        {b.phone ? <><a href={telLink(b.phone)} onClick={e => e.stopPropagation()} aria-label={`${b.name} anrufen`} title={b.phone} className={iconLink}><Phone size={16} /></a>
          <a href={waLink(b.phone_e164 || b.phone)} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} aria-label={`WhatsApp an ${b.name}`} title="WhatsApp öffnen" className={iconLink}><WhatsAppGlyph /></a></> : <span className="w-[74px]" />}
      </div>}
    </li>
  );
}

const StepButton = ({ b, step, p }: { b: Row; step: StepKey; p: Props }) => (
  <button type="button" disabled={p.busyId === b.id} onClick={e => { e.stopPropagation(); p.onStep(b, step); }}
    className={cn('inline-flex min-h-[36px] w-full items-center justify-center whitespace-nowrap rounded-lg border px-2.5 text-[13px] font-semibold transition-colors disabled:opacity-50', FOCUS, (step === 'charge' && b.charge_status !== 'failed' ? undefined : STEP_LOOK[step]) || 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50')}>
    {step === 'charge' && b.charge_status === 'failed' ? 'Karte prüfen' : STEP[step].button}
  </button>
);

function CalLine({ item, dense }: { item: Item & { kind: 'cal' }; dense: boolean }) {
  const l = item.cal;
  return (
    <li className={cn('flex items-center gap-3 border-t border-gray-100 bg-teal-50/40 px-3 last:rounded-b-2xl sm:px-4', dense ? 'py-1.5' : 'py-2.5')}>
      <CalendarDays size={16} className="hidden shrink-0 text-teal-700 sm:block" aria-hidden />
      <span className={cn('w-[76px] shrink-0 font-bold tabular-nums text-gray-900 sm:w-[84px]', dense ? 'text-sm' : 'text-lg')}>{hhmm(l.leg_time)}</span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2"><span className="truncate text-[15px] font-semibold text-gray-900">{l.guest || l.summary || 'Kalender-Fahrt'}</span><span className="rounded-full bg-teal-100 px-2 py-0.5 text-xs font-semibold text-teal-900">nur im Kalender</span></p>
        <p className="mt-0.5 truncate text-sm text-gray-600">{l.from || l.to ? `${place(l.from)} → ${place(l.to)}` : l.summary}{l.location && <span className="ml-3 inline-flex items-center gap-1 text-xs"><MapPin size={12} aria-hidden />{l.location}</span>}</p>
      </div>
      <span className="w-[92px] shrink-0 text-right text-[15px] font-bold tabular-nums text-gray-900">{l.price != null ? `${l.price_estimated ? '~' : ''}${formatPrice(l.price)}` : <span className="text-xs font-normal text-gray-500">kein Preis</span>}</span>
      {l.html_link && <a href={l.html_link} target="_blank" rel="noopener noreferrer" className={cn(BTN.plain, 'hidden min-h-[36px] text-[13px] sm:inline-flex')}>Termin <ExternalLink size={13} aria-hidden /></a>}
    </li>
  );
}

export default function BookingList(p: Props) {
  const last = useRef<number | null>(null), order = p.groups.flatMap(g => g.items.flatMap(i => (i.kind === 'booking' ? [i.b.id] : [])));
  const onCheck = (id: number, on: boolean, shift: boolean) => {
    const a = last.current === null ? -1 : order.indexOf(last.current), z = order.indexOf(id);
    p.onPick(shift && a >= 0 ? order.slice(Math.min(a, z), Math.max(a, z) + 1) : [id], on);
    last.current = id;
  };
  return (
    <div className="space-y-3">
      {p.groups.map(g => {
        const ids = g.items.flatMap(i => (i.kind === 'booking' ? [i.b.id] : [])), all = ids.length > 0 && ids.every(id => p.picked.has(id));
        return (
          <section key={g.key} aria-label={g.title} className="rounded-2xl bg-white shadow-sm ring-1 ring-gray-200/70">
            <header className="sticky top-16 z-10 flex items-center gap-3 rounded-t-2xl bg-white/95 px-3 py-2.5 backdrop-blur sm:px-4">
              {ids.length > 0 && <label className="-m-2 hidden cursor-pointer p-2 sm:block"><span className="sr-only">Alle von {g.title} auswählen</span><input type="checkbox" checked={all} onChange={() => p.onPick(ids, !all)} className={cn('h-4 w-4 cursor-pointer rounded border-gray-300 accent-primary-600', FOCUS)} /></label>}
              <h3 className="min-w-0 flex-1 truncate text-sm font-bold text-gray-900">{g.title}{g.sub && <span className="ml-2 font-medium text-gray-500">{g.sub}</span>}</h3>
              {g.complete && g.key !== 'cal' && <p className="shrink-0 text-sm tabular-nums text-gray-600">{ids.length}<span className="sr-only sm:not-sr-only"> {ids.length === 1 ? 'Buchung' : 'Buchungen'}</span>{g.sum > 0 && <> · <b className="font-bold text-gray-900">{money(g.sum)}</b></>}</p>}
            </header>
            <ul>{g.items.map(i => (i.kind === 'cal' ? <CalLine key={i.key} item={i} dense={p.dense} /> : <Line key={i.key} b={i.b} leg={i.leg} time={i.time} p={p} onCheck={onCheck} />))}</ul>
          </section>
        );
      })}
    </div>
  );
}

export function ListSkeleton() {
  return (
    <div className="rounded-2xl bg-white shadow-sm ring-1 ring-gray-200/70" aria-busy="true" aria-label="Buchungen werden geladen">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="flex animate-pulse items-center gap-4 border-t border-gray-100 px-4 py-4 first:border-0 motion-reduce:animate-none">
          <div className="h-8 w-16 rounded bg-gray-200" /><div className="flex-1 space-y-2"><div className="h-4 w-1/3 rounded bg-gray-200" /><div className="h-3 w-2/3 rounded bg-gray-100" /></div><div className="h-6 w-20 rounded bg-gray-200" />
        </div>
      ))}
    </div>
  );
}

export function EmptyList({ filters, onAll, onReset }: { filters: Filters; onAll: () => void; onReset: () => void }) {
  const only = !!filters.q && Object.keys(filters).some(k => k !== 'q' && filters[k as keyof Filters]);
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl bg-white px-6 py-14 text-center shadow-sm ring-1 ring-gray-200/70">
      <SearchX size={32} className="text-gray-400" aria-hidden />
      <p className="text-base font-semibold text-gray-900">{filters.queue ? 'Hier ist alles erledigt.' : filters.q ? `Nichts gefunden für „${filters.q}“` : 'Keine Buchungen für diese Auswahl.'}</p>
      {only ? <button type="button" onClick={onAll} className={BTN.main}>In allen Buchungen suchen</button> : <button type="button" onClick={onReset} className={BTN.plain}>Alle Buchungen zeigen</button>}
    </div>
  );
}
