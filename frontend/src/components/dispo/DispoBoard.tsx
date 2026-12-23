'use client';

// Dispo-Tab: Zeitachse des Tages. Eine Zeile je Wagen, darunter Fahrten ohne Wagen und Partner. Mit der Maus ziehen wechselt den
// Wagen; dabei steht in jeder Zeile, ob die Fahrt dort passt. Auf dem Handy: antippen und in der Fahrtansicht wählen.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, Lock, ZoomIn, ZoomOut } from 'lucide-react';
import type { DispoDay, DispoRide } from '@/lib/api';
import { cn } from '@/lib/utils';
import { clock, doing, driverDays, dur, euro, fitOf, gapOf, isSecondCar, LONG_DAY, OPEN, PARTNER, revenue, route, seats, span, timeParts } from './plan';
import { BTN, Num, Pill } from './parts';

const AXIS = 24, CARD = 56, CHIP = 28, PAD = 6, GAP = 6;
const WIDE = 74; // ab dieser Kartenbreite passt die Uhrzeit neben die Nummer
const IDLE = 45; // ab so vielen freien Minuten steht „boş“ in der Zeile

export default function DispoBoard({ day, rides, numberOf, now, picked, hot, onPick, onHot, onMove, tools }: {
  day: DispoDay; rides: DispoRide[]; numberOf: Map<string, number>; now: number | null; picked: string | null; hot: string | null;
  onPick: (key: string) => void; onHot: (key: string | null) => void; onMove: (key: string, lane: number) => void; tools: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [drag, setDrag] = useState<{ key: string; dy: number; lane: number | null } | null>(null);
  const [tip, setTip] = useState<{ key: string; at: DOMRect } | null>(null);
  const dragged = useRef(false);
  const [who, setWho] = useState<string | null>(null); // nur diesen Fahrer hervorheben; '' = Fahrten ohne Fahrer

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  // Beide Pläne teilen sich dieselbe Achse, damit beim Umschalten nur die Fahrten wandern
  const all = [...day.rides, ...(day.offer || [])];
  const from = Math.floor(Math.min(...all.map(r => r.start)) / 60) * 60;
  const to = Math.max(from + 360, Math.ceil(Math.max(...all.map(r => r.end)) / 60) * 60);
  const narrow = width < 640, head = narrow ? 88 : 168, chip = narrow ? 150 : 250;
  const ppm = Math.max((width - head - 1) / (to - from), narrow ? 1.2 : 0.8) * zoom; // Pixel je Minute
  const x = (m: number) => head + (m - from) * ppm, right = x(to);
  const hour = ppm * 60 >= 44 ? 60 : 120;
  const ticks = Array.from({ length: Math.ceil((to - from) / hour) }, (_, i) => from + i * hour);

  // Lage jeder Zeile und jeder Fahrt; Fahrten ohne eigenen Wagen überschneiden sich → untereinander
  const place = new Map<string, { x: number; y: number; w: number }>();
  let top = AXIS;
  const lanes = [...day.cars.map((_, c) => c), ...(rides.some(r => r.lane === OPEN) ? [OPEN] : []), PARTNER].map(lane => {
    const row = rides.filter(r => r.lane === lane), at = top;
    let height = CARD + 2 * PAD;
    if (lane >= 0) row.forEach(r => place.set(r.key, { x: x(r.start) + 1, y: at + PAD, w: Math.max(26, (r.end - r.start) * ppm - 2) }));
    else {
      const ends: number[] = [];
      row.forEach(r => {
        const left = Math.min(x(r.pickup), right - chip);
        const free = ends.findIndex(e => e <= left), line = free < 0 ? ends.length : free;
        ends[line] = left + chip + 6;
        place.set(r.key, { x: left, y: at + PAD + line * (CHIP + 4), w: chip });
      });
      height = Math.max(44, ends.length * (CHIP + 4) - 4 + 2 * PAD);
    }
    top += height + GAP;
    return { lane, row, top: at, height };
  });

  const rows = useRef(lanes); // aktuelle Zeilen, auch wenn während des Ziehens ein neuer Plan ankommt
  rows.current = lanes;
  const isToday = now !== null;
  useEffect(() => {
    if (width && isToday) box.current!.scrollLeft = Math.max(0, (now - 60 - from) * ppm);
    // Nur beim Öffnen eines Tages, nicht jede Minute
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day.date, width > 0, zoom]);

  const startDrag = (ride: DispoRide, e: React.PointerEvent) => {
    dragged.current = false;
    if (e.button !== 0 || e.pointerType === 'touch') return;
    const y0 = e.clientY, id = e.pointerId;
    const laneAt = (y: number) => { const at = y - inner.current!.getBoundingClientRect().top; return rows.current.find(l => at >= l.top && at < l.top + l.height)?.lane ?? null; };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (Math.abs(ev.clientY - y0) > 5) dragged.current = true;
      if (dragged.current) { setTip(null); setDrag({ key: ride.key, dy: ev.clientY - y0, lane: laneAt(ev.clientY) }); }
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('keydown', esc);
      setDrag(null);
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      stop();
      const lane = laneAt(ev.clientY);
      if (ev.type === 'pointerup' && dragged.current && lane !== null && lane !== OPEN && lane !== ride.lane) onMove(ride.key, lane);
    };
    const esc = (ev: KeyboardEvent) => { if (ev.key === 'Escape') stop(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('keydown', esc);
  };

  const lifted = drag && rides.find(r => r.key === drag.key);
  const drivers = driverDays(rides), nobody = rides.filter(r => !r.driver && r.lane !== PARTNER), named = rides.some(r => r.driver);
  const chosen = who !== null && (who ? drivers.some(d => d.name === who) : named && nobody.length > 0) ? who : null;
  /** Name nur, wo er etwas sagt: nicht im Wagen, der schon so heißt. */
  const nameOn = (r: DispoRide) => r.driver && r.driver !== day.cars[r.lane] ? r.driver : null;
  const shown = tip && !drag ? rides.find(r => r.key === tip.key) : null;

  const laneHead = (lane: number, row: DispoRide[]) => {
    const day_ = span(row);
    const fit = lifted && lane !== lifted.lane ? (lane >= 0 ? fitOf(lifted, lane) : lane === PARTNER ? { tone: 'good' as const, text: 'partnere ver' } : null) : null;
    return (
      <div className={cn('sticky left-0 z-20 flex h-full flex-col justify-center border-r px-2 sm:px-3', lane === OPEN ? 'border-red-200 bg-red-50' : lane === PARTNER ? 'border-violet-200 bg-violet-50' : 'border-gray-200 bg-white')} style={{ width: head }}>
        <p className="flex items-center gap-1.5 text-sm font-bold text-gray-900"><span className="truncate">{lane === OPEN ? 'Açıkta' : lane === PARTNER ? 'Partner' : day.cars[lane]}</span>
          {lane >= 0 && <span className="hidden rounded bg-gray-100 px-1.5 text-[11px] font-semibold text-gray-600 sm:inline">{day.vans[lane] ? 'Van' : 'Kombi'}</span>}</p>
        {fit ? <p className={cn('line-clamp-2 text-xs font-semibold', fit.tone === 'good' ? 'text-emerald-700' : fit.tone === 'tight' ? 'text-amber-800' : 'text-red-700')}>{fit.text}</p> : <>
          <p className="truncate text-xs text-gray-600">{row.length ? `${row.length} fahrt${narrow ? '' : ` · ${euro(revenue(row))}`}` : lane === PARTNER && !narrow ? 'buraya sürükle' : 'fahrt yok'}</p>
          {lane >= 0 && !narrow && <p className="truncate text-xs text-gray-500" title={isToday ? 'Plana göre' : undefined}>{isToday ? doing(row, now) : day_ && `${clock(day_.from)}–${clock(day_.to)}, ${dur(day_.to - day_.from)}`}</p>}
        </>}
      </div>
    );
  };

  /** Freie Zeit eines Wagens vor, zwischen und nach seinen Fahrten. */
  const idle = (lane: number, row: DispoRide[]) => {
    if (lane < 0) return null;
    const gaps = !row.length ? [{ a: from, b: to, text: 'bütün gün boş' }] : [
      { a: from, b: row[0].start, text: `${clock(row[0].start)} öncesi boş`, min: 90 },
      ...row.slice(1).map((r, i) => ({ a: row[i].end, b: r.start, text: `${dur(r.start - row[i].end)} boş` })),
      { a: row[row.length - 1].end, b: to, text: `${clock(row[row.length - 1].end)} sonrası boş`, min: 90 },
    ];
    return gaps.filter(g => g.b - g.a >= ((g as { min?: number }).min ?? IDLE) && (g.b - g.a) * ppm >= 72).map(g => (
      <p key={g.a} aria-hidden className="absolute top-1/2 -translate-y-1/2 truncate text-center text-xs text-gray-500" style={{ left: x(g.a) + 4, width: (g.b - g.a) * ppm - 8 }}>{g.text}</p>
    ));
  };

  const card = (r: DispoRide) => {
    const p = place.get(r.key)!, own = r.lane >= 0, up = drag?.key === r.key, gap = gapOf(r), warn = own && gap && gap.tone !== 'good';
    const name = nameOn(r), quiet = chosen !== null && (r.driver ?? '') !== chosen && !(chosen === '' && !r.driver);
    const badge = p.w >= 104; // schmaler: die verschobene Uhrzeit selbst ist gelb
    const time = <b className={cn('tabular-nums', !badge && r.by !== 0 && 'rounded bg-gold-400 px-0.5 text-primary-900')}>{clock(r.pickup)}</b>;
    const seg = own ? [[r.start, r.pickup - r.empty, 'bg-gray-200'], [r.pickup - r.empty, r.pickup, 'bg-primary-200'], [r.pickup, r.pickup + r.exit, 'bg-gray-200'], [r.pickup + r.exit, r.arrive, 'bg-primary-500'], [r.arrive, r.end, 'bg-primary-200']] as const : [];
    return (
      <button type="button" key={r.key} id={`ride-${r.key}`} aria-pressed={picked === r.key}
        aria-label={`${numberOf.get(r.key)} numara, ${clock(r.pickup)}, ${route(r)}, ${own ? day.cars[r.lane] : r.lane === PARTNER ? 'partnerde' : 'araç yok'}${r.driver ? `, takvimde ${r.driver}` : named ? ', takvimde şoför yok' : ''}${own && gap ? `, ${gap.text}` : ''}`}
        onPointerDown={e => startDrag(r, e)} onClick={e => { if (e.detail === 0 || !dragged.current) { setTip(null); onPick(r.key); } }}
        onPointerEnter={e => { if (e.pointerType === 'mouse' && !drag) { onHot(r.key); setTip({ key: r.key, at: e.currentTarget.getBoundingClientRect() }); } }} onPointerLeave={() => { onHot(null); setTip(null); }}
        onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setTip({ key: r.key, at: e.currentTarget.getBoundingClientRect() }); }} onBlur={() => setTip(null)}
        style={{ width: p.w, height: own ? CARD : CHIP, transform: `translate(${p.x}px, ${p.y + (up ? drag.dy : 0)}px)` }}
        className={cn('absolute left-0 top-0 z-10 cursor-grab select-none overflow-hidden rounded-lg border bg-white text-left text-xs text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500',
          up ? 'z-30 cursor-grabbing shadow-xl ring-2 ring-primary-500' : 'shadow-sm transition-[transform,width,box-shadow] duration-300 ease-out hover:shadow-md motion-reduce:transition-none',
          own ? (gap?.tone === 'bad' ? 'border-red-500' : warn ? 'border-amber-500' : 'border-gray-300') : r.lane === OPEN ? 'border-l-4 border-red-500' : 'border-l-4 border-violet-500',
          own && named && !r.driver && 'border-dashed', r.clash && 'border-amber-500',
          (picked === r.key || hot === r.key) && !up && 'ring-2 ring-primary-500', quiet ? 'opacity-25' : isToday && r.end < now && 'opacity-60')}>
        <span className={cn('flex px-1', own ? 'h-[46px] flex-col justify-center' : 'h-full items-center gap-1')}>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <Num n={numberOf.get(r.key)} lane={r.lane} />
            {p.w >= WIDE && time}
            {r.by !== 0 && badge && <span className="rounded bg-gold-400 px-1 text-[11px] font-bold leading-4 text-primary-900">{r.by > 0 ? '+' : '−'}{Math.abs(r.by)}</span>}
            {warn && <AlertTriangle size={13} className={cn('flex-shrink-0', gap.tone === 'bad' ? 'text-red-600' : 'text-amber-600')} aria-hidden />}
            {r.fixed && own && p.w >= 84 && <Lock size={11} className="flex-shrink-0 text-gray-500" aria-hidden />}
          </span>
          {own && p.w < WIDE ? p.w >= 42 && <span className="leading-4">{time}</span> : <span className={cn('min-w-0 truncate text-gray-600', own && 'leading-4')}>{name && <b className="font-semibold text-gray-900">{name} · </b>}{route(r)}{!own && !narrow && ` · ${seats(r)}`}</span>}
        </span>
        {seg.map(([a, b, color], i) => b > a && <span key={i} aria-hidden className={cn('absolute bottom-0 h-2', color)} style={{ left: (a - r.start) * ppm, width: Math.max(0, (b - a) * ppm - 1) }} />)}
      </button>
    );
  };

  return (
    <section aria-label="Günün planı" className="rounded-xl border border-gray-200 bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 p-3">
        {tools}
        <button type="button" onClick={() => setZoom(z => (z === 1 ? 2 : 1))} aria-pressed={zoom > 1} aria-label={zoom > 1 ? 'Bütün günü sığdır' : 'Yakınlaştır'} title={zoom > 1 ? 'Bütün günü sığdır' : 'Yakınlaştır'} className={cn(BTN.icon, 'ml-auto')}>{zoom > 1 ? <ZoomOut size={16} /> : <ZoomIn size={16} />}</button>
      </div>
      {named && (
        <div role="group" aria-label="Takvimdeki şoförler" className="flex items-center gap-1.5 overflow-x-auto border-b border-gray-100 px-3 py-2 [scrollbar-width:none]">
          <span className="flex-shrink-0 pr-1 text-xs font-semibold text-gray-600">Takvimde</span>
          {[...drivers.map(d => ({ id: d.name, name: d.name, info: `${d.rides.length} fahrt, ${clock(d.from)}–${clock(d.to)}`, long: d.work > LONG_DAY, late: d.late, title: `${d.name}: ${dur(d.work)} iş${d.work > LONG_DAY ? ', bir şoför için uzun gün' : ''}${d.late ? ', bir müşteriye geç kalır' : ''}` })),
            ...(nobody.length ? [{ id: '', name: 'Şoförü yok', info: `${nobody.length} fahrt`, long: false, late: false, title: 'Takvimde şoför yazmayan fahrtlar' }] : [])].map(d => (
            <button key={d.id} type="button" aria-pressed={chosen === d.id} title={d.title} onClick={() => setWho(w => (w === d.id ? null : d.id))}
              className={cn('inline-flex min-h-[36px] flex-shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', chosen === d.id ? 'border-primary-600 bg-primary-600 text-white' : cn('bg-white text-gray-600 hover:bg-gray-50', d.id ? 'border-gray-300' : 'border-dashed border-gray-400'))}>
              <b className={cn('text-sm', chosen === d.id ? 'text-white' : 'text-gray-900')}>{d.name}</b><span className="tabular-nums">{d.info}</span>
              {(d.late || d.long) && <AlertTriangle size={13} aria-hidden className={cn('flex-shrink-0', chosen === d.id ? 'text-white' : d.late ? 'text-red-600' : 'text-amber-600')} />}
            </button>
          ))}
        </div>
      )}
      <div ref={box} className="relative overflow-x-auto overscroll-x-contain" onScroll={() => setTip(null)}>
        <div ref={inner} className="relative" style={{ width: width ? right : '100%', height: top }}>
          {width > 0 && <>
            <div aria-hidden className="sticky left-0 z-[16] bg-white" style={{ width: head, height: top }} />
            {ticks.map(t => <div key={t} aria-hidden className="absolute bottom-0 top-0 border-l border-gray-100" style={{ left: x(t) }}><span className="absolute left-1 top-1 text-[11px] tabular-nums text-gray-500">{clock(t)}</span></div>)}
            {lanes.map(l => (
              <div key={l.lane} className={cn('absolute left-0 right-0', l.lane === OPEN ? 'bg-red-50/60' : l.lane === PARTNER ? 'bg-violet-50/60' : 'bg-gray-100/60', drag?.lane === l.lane && l.lane !== OPEN && l.lane !== lifted?.lane && 'bg-blue-100/70')} style={{ top: l.top, height: l.height }}>
                {laneHead(l.lane, l.row)}{idle(l.lane, l.row)}
              </div>
            ))}
            {rides.map(card)}
            {isToday && now >= from && now <= to && <div aria-hidden className="pointer-events-none absolute bottom-0 top-0 z-[15] w-0.5 bg-primary-500" style={{ left: x(now) }}><span className="absolute left-0 top-0 -translate-x-1/2 rounded bg-primary-500 px-1 text-[11px] font-bold tabular-nums text-white">{clock(now)}</span></div>}
          </>}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-gray-100 px-3 py-2 text-xs text-gray-600">
        {([['bg-primary-500', 'müşteriyle'], ['bg-primary-200', 'boş yol'], ['bg-gray-200', 'bekleme']] as const).map(([c, t]) => <span key={t} className="inline-flex items-center gap-1.5"><i className={cn('h-2.5 w-4 rounded-sm', c)} aria-hidden />{t}</span>)}
        {named && nobody.length > 0 && <span className="inline-flex items-center gap-1.5"><i className="h-3 w-4 rounded-sm border border-dashed border-gray-500" aria-hidden />takvimde şoför yok</span>}
        <span>{narrow ? 'Fahrta dokun, aracı seç.' : 'Fahrtı başka araca sürükle: o araca kilitlenir, kalanı yeniden planlanır.'}</span>
      </div>
      {shown && tip && (
        <div role="tooltip" className="pointer-events-none fixed z-40 w-72 rounded-xl bg-primary-900 p-3 text-xs text-white shadow-xl"
          style={{ left: Math.max(8, Math.min(tip.at.left, window.innerWidth - 296)), ...(tip.at.bottom + 150 > window.innerHeight ? { bottom: window.innerHeight - tip.at.top + 8 } : { top: tip.at.bottom + 8 }) }}>
          <p className="text-sm font-bold tabular-nums">{clock(shown.pickup)} → ~{clock(shown.arrive)}{shown.by !== 0 && <span className="ml-2 font-semibold text-gold-400">{Math.abs(shown.by)} dk {shown.by < 0 ? 'önce' : 'sonra'} alınırsa</span>}</p>
          <p className="mt-0.5 font-semibold">{route(shown)}</p>
          <p className="tabular-nums text-primary-100">{timeParts(shown)}</p>
          {(shown.driver || shown.unknown || named) && <p className="text-gold-400">{shown.driver ? `Takvimde ${shown.driver}${isSecondCar(shown) ? ', ikinci araç' : ''}${shown.away ? `, ${day.cars[shown.lane]} aracıyla` : ''}` : shown.unknown ? `Takvimde „${shown.unknown}“ yazıyor` : 'Takvimde şoför yok'}</p>}
          <p className="text-primary-100">{[shown.name, seats(shown), shown.price && euro(shown.price)].filter(Boolean).join(' · ')}</p>
          {shown.lane >= 0 && gapOf(shown) && <Pill tone={gapOf(shown)!.tone} className="mt-1.5">{gapOf(shown)!.text}</Pill>}
        </div>
      )}
    </section>
  );
}
