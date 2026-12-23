'use client';

// Zeitachse eines Tages: eine Zeile je Fahrer, oben die Fahrten ohne Fahrer. Mit der Maus in eine andere Zeile
// ziehen trägt den Fahrer in den Google Kalender ein; antippen öffnet die Fahrt (dort geht es auch am Handy).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, CalendarX, CreditCard, PlaneLanding, PlaneTakeoff, Snowflake, UserX, ZoomIn, ZoomOut } from 'lucide-react';
import { cn } from '@/lib/utils';
import { fmtDuration, hhmm, plural, wallMinutes } from '../shared';
import type { DriverChoice, WeatherHour } from '../types';
import { driverFit, fare, flightView, FREMD, place, Ride, routeText, stateOf, TONE } from './model';

const AXIS = 42, CARD = 44, PAD = 6, GAP = 4;
export const NOBODY = '';

export type Lane = { name: string; kind: DriverChoice['kind'] | null; rides: Ride[] };

/** Zeilen des Tages: ohne Fahrer, alle eingeteilten Fahrer, dann freie eigene Fahrer und Partner als Ziel. */
export function lanesOf(rides: Ride[], choices: DriverChoice[], assignable: boolean): Lane[] {
  const same = (a: string, b: string) => a.toLocaleLowerCase('tr') === b.toLocaleLowerCase('tr') || a.toLowerCase() === b.toLowerCase();
  const busy = new Map<string, Ride[]>();
  for (const r of rides) for (const d of r.drivers) { const k = Array.from(busy.keys()).find(x => same(x, d)) ?? d; busy.set(k, [...(busy.get(k) || []), r]); }
  const kind = (n: string) => choices.find(c => same(c.name, n))?.kind ?? 'unknown';
  const open = rides.filter(r => !r.drivers.length);
  return [
    ...(open.length ? [{ name: NOBODY, kind: null, rides: open }] : []),
    ...Array.from(busy, ([name, list]) => ({ name, kind: kind(name), rides: list })),
    ...(assignable ? choices.filter(c => (c.kind === 'own' || c.kind === 'partner') && !Array.from(busy.keys()).some(b => same(b, c.name))).map(c => ({ name: c.name, kind: c.kind, rides: [] as Ride[] })) : []),
  ];
}

export default function Board({ date, rides, dim, lanes, weather, now, picked, canMove, onPick, onAssign }: {
  date: string; rides: Ride[]; dim: (r: Ride) => boolean; lanes: Lane[]; weather: WeatherHour[]; now: string | null; picked: string | null;
  canMove: boolean; onPick: (key: string) => void; onAssign: (r: Ride, from: string, to: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [drag, setDrag] = useState<{ key: string; from: string; dy: number; to: string | null } | null>(null);
  const [cover, setCover] = useState(0); // so viel verdeckt das Fahrt-Fenster rechts
  const [tip, setTip] = useState<{ key: string; at: DOMRect } | null>(null);
  const dragged = useRef(false);

  useLayoutEffect(() => {
    const el = box.current!, measure = () => setWidth(el.clientWidth);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  const zero = wallMinutes(`${date}T00:00`), min = (t: string) => wallMinutes(t) - zero;
  const from = Math.max(0, Math.floor(Math.min(...rides.map(r => min(r.time)), ...(now ? [min(now)] : [])) / 60) * 60);
  const to = Math.max(from + 480, Math.ceil((Math.max(...rides.map(r => min(r.end)), ...(now ? [min(now) + 30] : [])) + 30) / 60) * 60);
  const narrow = width < 640, head = narrow ? 96 : 148, chip = 112;
  const ppm = Math.max((width - head - 12) / (to - from), narrow ? 1.3 : 0.85) * zoom;
  const x = (m: number) => head + (m - from) * ppm, right = Math.max(x(to) + 12, width);
  const step = ppm * 60 >= 46 ? 60 : 120;
  const ticks = Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
  const sky = new Map(weather.filter(w => w.t.startsWith(date)).map(w => [min(w.t), w]));

  // Karten haben eine Mindestbreite; was sich dadurch überdeckt, rutscht eine Reihe tiefer
  const spots: Array<{ r: Ride; lane: string; x: number; y: number; w: number }> = [];
  let top = AXIS;
  const rows = lanes.map(l => {
    const at = top, ends: number[] = [];
    for (const r of l.rides) {
      const w = Math.max(chip, (min(r.end) - min(r.time)) * ppm), left = Math.min(x(min(r.time)), right - w - 4);
      const free = ends.findIndex(e => e <= left), line = free < 0 ? ends.length : free;
      ends[line] = left + w + 3;
      spots.push({ r, lane: l.name, x: left, y: at + PAD + line * (CARD + 4), w });
    }
    const height = l.rides.length ? ends.length * (CARD + 4) - 4 + 2 * PAD : 34;
    top += height + GAP;
    return { ...l, top: at, height };
  });
  const live = useRef(rows);
  live.current = rows;

  useEffect(() => {
    if (width && now) box.current!.scrollLeft = Math.max(0, (min(now) - 60 - from) * ppm);
    // nur beim Öffnen eines Tages oder Zoomen, nicht jede Minute
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, width > 0, zoom]);

  useLayoutEffect(() => {
    setCover(picked && window.innerWidth >= 640 ? Math.max(0, box.current!.getBoundingClientRect().right - (window.innerWidth - 400)) : 0);
  }, [picked, width]);
  useEffect(() => {
    // Gewählte Fahrt neben dem Fenster sichtbar halten
    const s = spots.find(p => p.r.key === picked), el = box.current!;
    if (!s) return;
    const seen = el.clientWidth - cover;
    if (s.x < el.scrollLeft + head || s.x + s.w > el.scrollLeft + seen) el.scrollTo({ left: Math.max(0, s.x - head - Math.max(8, (seen - head - s.w) / 2)), behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked, cover]);

  const start = (r: Ride, lane: string, e: React.PointerEvent) => {
    dragged.current = false;
    if (!canMove || e.button !== 0 || e.pointerType === 'touch') return;
    const y0 = e.clientY, id = e.pointerId;
    const laneAt = (y: number) => { const at = y - inner.current!.getBoundingClientRect().top; return live.current.find(l => at >= l.top && at < l.top + l.height)?.name ?? null; };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (Math.abs(ev.clientY - y0) > 6) dragged.current = true;
      if (dragged.current) { setTip(null); setDrag({ key: r.key, from: lane, dy: ev.clientY - y0, to: laneAt(ev.clientY) }); }
    };
    const stop = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end); window.removeEventListener('keydown', esc);
      setDrag(null);
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      stop();
      const target = laneAt(ev.clientY);
      if (ev.type === 'pointerup' && dragged.current && target !== null && target !== lane) onAssign(r, lane, target);
    };
    const esc = (ev: KeyboardEvent) => { if (ev.key === 'Escape') stop(); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end); window.addEventListener('keydown', esc);
  };

  const lifted = drag ? rides.find(r => r.key === drag.key) : null;
  const shown = tip && !drag ? rides.find(r => r.key === tip.key) : null;
  /** Passt die gezogene Fahrt zeitlich in diese Zeile? */
  const fit = (l: Lane) => {
    if (!lifted || l.name === drag!.from || l.name === FREMD) return null;
    return l.name === NOBODY ? { warn: false, text: 'Fahrer entfernen' } : driverFit(l.rides, lifted);
  };

  return (
    <div>
      <div ref={box} className="relative overflow-x-auto overscroll-x-contain" onScroll={() => setTip(null)}>
        <div ref={inner} className="relative" style={{ width: width ? right + cover : '100%', height: top }}>
          {width > 0 && <>
            <div aria-hidden className="sticky left-0 z-[16] bg-white" style={{ width: head, height: top }} />
            {ticks.map(t => {
              const w = sky.get(t);
              return (
                <div key={t} aria-hidden className="absolute bottom-0 top-0 border-l border-gray-100" style={{ left: x(t) }}>
                  {t < to && <span className="absolute left-1 top-1 whitespace-nowrap text-[11px] tabular-nums text-gray-500">{String(Math.floor(t / 60) % 24).padStart(2, '0')}:00</span>}
                  {w && t < to && <span className={cn('absolute left-1 top-[19px] inline-flex items-center gap-0.5 whitespace-nowrap text-[11px] tabular-nums', w.slick ? 'font-bold text-sky-700' : 'text-gray-400')}>{w.slick && <Snowflake size={11} />}{w.temp}°</span>}
                </div>
              );
            })}
            {rows.map(l => {
              const f = lifted ? fit(l) : null, open = l.name === NOBODY;
              return (
                <div key={l.name || '-'} className={cn('absolute left-0 right-0', open ? 'bg-red-50/60' : 'bg-gray-50', drag && drag.to === l.name && drag.from !== l.name && (f?.warn ? 'bg-amber-100' : 'bg-blue-100/80'))} style={{ top: l.top, height: l.height }}>
                  <div className={cn('sticky left-0 z-20 flex h-full flex-col justify-center border-r px-2.5', open ? 'border-red-200 bg-red-50' : 'border-gray-200 bg-white')} style={{ width: head }}>
                    <p className={cn('flex items-center gap-1.5 truncate text-sm font-bold', open ? 'text-red-800' : l.rides.length ? 'text-gray-900' : 'text-gray-500')}>
                      {open && <UserX size={14} className="shrink-0" aria-hidden />}<span className="truncate">{open ? (narrow ? 'Offen' : 'Ohne Fahrer') : l.name}</span>
                      {l.kind === 'partner' && !narrow && <span className="rounded bg-violet-100 px-1 text-[10px] font-semibold text-violet-800">Partner</span>}
                      {!l.rides.length && !f && !narrow && <span className="ml-auto text-xs font-normal text-gray-400">frei</span>}
                    </p>
                    {f ? <p className={cn('truncate text-xs font-semibold', f.warn ? 'text-amber-800' : 'text-emerald-700')}>{f.text}</p>
                      : l.rides.length > 0 && <p className="truncate text-xs text-gray-500">{plural(l.rides.length, 'Fahrt', 'Fahrten')}</p>}
                  </div>
                </div>
              );
            })}
            {spots.map(({ r, lane, x: left, y, w }) => {
              const up = drag?.key === r.key && drag.from === lane, state = now ? stateOf(r, now) : 'upcoming', fv = flightView(r.flightRow), Dir = r.fromAir ? PlaneLanding : PlaneTakeoff;
              return (
                <button key={`${lane}|${r.key}`} type="button" aria-pressed={picked === r.key}
                  aria-label={`${hhmm(r.time)} Uhr, ${r.name}, ${routeText(r)}, ${lane || 'ohne Fahrer'}${fv ? `, ${fv.text}` : ''}${r.conflict ? ', Zeitkonflikt' : ''}`}
                  onPointerDown={e => start(r, lane, e)} onClick={e => { if (e.detail === 0 || !dragged.current) { setTip(null); onPick(r.key); } }}
                  onPointerEnter={e => { if (e.pointerType === 'mouse' && !drag) setTip({ key: r.key, at: e.currentTarget.getBoundingClientRect() }); }} onPointerLeave={() => setTip(null)}
                  style={{ width: w, height: CARD, transform: `translate(${left}px, ${y + (up ? drag!.dy : 0)}px)` }}
                  className={cn('absolute left-0 top-0 z-10 select-none overflow-hidden rounded-lg border bg-white px-1.5 pb-1.5 pt-1 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500',
                    canMove ? 'cursor-grab' : 'cursor-pointer', up ? 'z-30 cursor-grabbing shadow-xl ring-2 ring-primary-500' : 'shadow-sm transition-shadow hover:shadow-md',
                    r.conflict ? 'border-red-500' : lane === NOBODY && state !== 'past' ? 'border-red-300' : 'border-gray-300',
                    picked === r.key && !up && 'ring-2 ring-primary-500', state === 'past' && !up && 'opacity-55', !up && dim(r) && 'opacity-25')}>
                  <span className="flex items-center gap-1 whitespace-nowrap">
                    <b className="tabular-nums text-gray-900">{hhmm(r.time)}</b>
                    {(r.fromAir || r.toAir) && <Dir size={12} className="shrink-0 text-primary-500" aria-hidden />}
                    {fv && fv.tone !== 'good' && <span className={cn('rounded px-1 text-[10px] font-bold leading-4', TONE[fv.tone])}>{fv.short}</span>}
                    <span className="ml-auto flex shrink-0 items-center gap-0.5">
                      {r.conflict && <AlertTriangle size={12} className="text-red-600" aria-hidden />}
                      {r.payOpen && state !== 'past' && <CreditCard size={12} className="text-amber-600" aria-hidden />}
                      {!r.entry && canMove && <CalendarX size={12} className="text-red-600" aria-hidden />}
                    </span>
                  </span>
                  <span className="block truncate leading-4 text-gray-600">{r.fromAir ? place(r.to) : r.toAir ? place(r.from) : routeText(r)}</span>
                  <span aria-hidden className={cn('absolute bottom-0 left-0 h-1', state === 'running' ? 'bg-emerald-500' : lane === NOBODY ? 'bg-red-300' : 'bg-primary-300')} style={{ width: Math.min(w, (min(r.end) - min(r.time)) * ppm) }} />
                </button>
              );
            })}
            {now && min(now) >= from && min(now) <= to && (
              <div aria-hidden className="pointer-events-none absolute bottom-0 top-0 z-[15] w-0.5 bg-primary-500" style={{ left: x(min(now)) }}>
                <span className="absolute left-0 top-0 -translate-x-1/2 rounded bg-primary-500 px-1 text-[11px] font-bold tabular-nums text-white">{hhmm(now)}</span>
              </div>
            )}
          </>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-gray-100 px-4 py-2 text-xs text-gray-600">
        <span>{canMove ? (narrow ? 'Fahrt antippen und Fahrer wählen.' : 'Fahrt in eine andere Zeile ziehen: der Fahrer wird im Google Kalender eingetragen.') : 'Fahrt antippen für alle Angaben.'}</span>
        <span className="inline-flex items-center gap-1"><CreditCard size={12} className="text-amber-600" aria-hidden /> Karte offen</span>
        {canMove && <span className="inline-flex items-center gap-1"><CalendarX size={12} className="text-red-600" aria-hidden /> nicht im Kalender</span>}
        {weather.some(w => w.slick && w.t.startsWith(date)) && <span className="inline-flex items-center gap-1"><Snowflake size={12} className="text-sky-700" aria-hidden /> Glätte möglich</span>}
        <button type="button" onClick={() => setZoom(z => (z === 1 ? 2 : 1))} aria-pressed={zoom > 1} className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 font-semibold text-gray-700 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
          {zoom > 1 ? <><ZoomOut size={14} aria-hidden /> Ganzer Tag</> : <><ZoomIn size={14} aria-hidden /> Vergrößern</>}
        </button>
      </div>
      {shown && tip && (
        <div role="tooltip" className="pointer-events-none fixed z-40 w-72 rounded-xl bg-primary-900 p-3 text-xs text-white shadow-xl"
          style={{ left: Math.max(8, Math.min(tip.at.left, window.innerWidth - 296)), ...(tip.at.bottom + 170 > window.innerHeight ? { bottom: window.innerHeight - tip.at.top + 8 } : { top: tip.at.bottom + 8 }) }}>
          <p className="text-sm font-bold tabular-nums">{hhmm(shown.time)} – {hhmm(shown.end)}{now && shown.time > now && <span className="ml-2 font-semibold text-gold-400">in {fmtDuration(wallMinutes(shown.time) - wallMinutes(now))}</span>}</p>
          <p className="mt-0.5 font-semibold">{shown.name}</p>
          <p className="text-primary-100">{routeText(shown)}</p>
          <p className="text-primary-100">{[shown.vehicle, shown.passengers && plural(shown.passengers, 'Person', 'Personen'), fare(shown), shown.pay].filter(Boolean).join(' · ')}</p>
          {shown.flight && <p className="text-primary-100">Flug {shown.flight}{flightView(shown.flightRow) ? ` · ${flightView(shown.flightRow)!.text}` : ''}</p>}
          {shown.conflict && <p className="mt-1 font-semibold text-amber-300">{shown.conflict}</p>}
        </div>
      )}
    </div>
  );
}
