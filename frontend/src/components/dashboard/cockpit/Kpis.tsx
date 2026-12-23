'use client';

// Kennzahlen ganz oben: jede Karte zeigt Anzahl und Umsatz, ein Klick öffnet die Einzelheiten darunter.
// Heute: Vergleich zu gestern, Tagesverlauf und laufende Liste. 7 Tage: jeder Tag neben demselben Wochentag davor.
// Gezählt wie im Tagesarchiv „Nach Buchungsdatum“ (Web + Kalender). An Fremdfirmen abgegebene Fahrten stehen neben dem Umsatz.
import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CalendarDays, ChevronDown, ChevronRight, Repeat } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { BookedItem, DashboardData } from '../../DashboardTab';
import { addDays, dayLabel, Given, GIVEN_HINT, hhmm, plural, wallMinutes, type Agg } from '../shared';
import type { Metric } from './DayBars';
import { euro, money, fare, place } from './model';

export type KpiId = 'rides' | 'today' | 'week' | 'month';
const link = 'inline-flex items-center gap-0.5 rounded text-xs font-semibold text-primary-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';
const buchungen = (n: number) => plural(n, 'Buchung', 'Buchungen');
/** Durchschnittlicher Preis einer Buchung, egal wer fährt */
const perBooking = (a: Agg) => (a.revenue + (a.given || 0)) / a.count;

/** main = die wichtigste Karte: immer dunkelblau und breiter. Die anderen bekommen offen nur einen Rahmen. */
export function KpiCard({ label, count, revenue, given, cur, prev, hint, sub, spark, mark = spark.length - 1, main, className, open, onClick }: {
  label: string; count: number; revenue: number; given: React.ComponentProps<typeof Given>['of']; cur?: number; prev?: number; hint?: string; sub: React.ReactNode; spark: number[]; mark?: number; main?: boolean; className?: string; open: boolean; onClick: () => void;
}) {
  const max = Math.max(1, ...spark), pct = prev && cur !== undefined ? Math.round(((cur - prev) / prev) * 100) : null, up = pct !== null && pct >= 0;
  return (
    <button type="button" onClick={onClick} aria-expanded={open}
      className={cn('group flex h-full flex-col rounded-2xl p-4 text-left shadow-sm transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2',
        main ? 'bg-primary-800' : cn('bg-white', open ? 'ring-2 ring-primary-600' : 'ring-1 ring-gray-200/70'), className)}>
      <span className={cn('flex min-h-[1.5rem] w-full items-center gap-2 text-sm font-medium', main ? 'text-primary-100' : 'text-gray-600')}>
        <span className="min-w-0 flex-1">{label}</span>
        <span className="hidden h-6 shrink-0 items-end gap-[2px] sm:flex" aria-hidden>{spark.map((v, i) => <span key={i} className={cn('w-1 rounded-t-sm', i === mark ? (main ? 'bg-gold-400' : 'bg-primary-600') : main ? (i === mark - 1 ? 'bg-white/70' : 'bg-white/25') : 'bg-primary-200')} style={{ height: `${Math.max(6, (v / max) * 100)}%` }} />)}</span>
        <ChevronDown size={16} className={cn('shrink-0 transition-transform', open && 'rotate-180', !main && (open ? 'text-primary-600' : 'text-gray-400 group-hover:text-primary-600'))} aria-hidden />
      </span>
      <span className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums tracking-tight">
        <span className={cn('font-bold leading-none', main ? 'text-5xl text-gold-400' : 'text-4xl text-primary-700')}>{count}</span>
        <span className={cn('whitespace-nowrap font-bold leading-none', main ? 'text-3xl text-white' : 'text-xl text-gray-900 sm:text-2xl sm:leading-none')}>{money(revenue)}</span>
      </span>
      <Given of={given} className={cn('mt-1.5 text-[13px]', main ? 'text-primary-100' : 'text-gray-500')} />
      <span className={cn('mt-2.5 text-[13px] leading-snug', main ? 'text-primary-100' : 'text-gray-600')}>
        {pct !== null && <span title={hint} className={cn('mr-1.5 inline-flex items-center gap-0.5 whitespace-nowrap font-bold tabular-nums', main ? cn('rounded-full px-2 py-0.5', up ? 'bg-emerald-400/20 text-emerald-200' : 'bg-red-400/25 text-red-100') : up ? 'text-emerald-700' : 'text-red-700')}>{up ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden />}{Math.abs(pct)} %</span>}{sub}
      </span>
    </button>
  );
}

/** „3 Buchungen und 250 € mehr“, „2 Buchungen weniger, 40 € mehr“ */
export function difference(a: Agg, b: Agg): string {
  const word = (v: number) => (v > 0 ? 'mehr' : 'weniger'), n = a.count - b.count, r = Math.round(a.revenue) - Math.round(b.revenue);
  const count = buchungen(Math.abs(n)), money = euro(Math.abs(r));
  if (!n && !r) return 'genau gleich viel';
  if (!n || !r) return n ? `${count} ${word(n)}, gleicher Umsatz` : `gleich viele Buchungen, ${money} ${word(r)}`;
  return word(n) === word(r) ? `${count} und ${money} ${word(n)}` : `${count} ${word(n)}, ${money} ${word(r)}`;
}

/** Vergleichswerte, Anzahl und Umsatz untereinander ausgerichtet */
function Facts({ rows }: { rows: Array<[string, string, string, string?] | false> }) {
  return (
    <table className="w-full self-start text-[13px] tabular-nums text-gray-600">
      <thead><tr className="text-xs text-gray-500"><th className="sr-only">Zeitraum</th><th className="pb-1 text-right font-normal">Anzahl</th><th className="pb-1 text-right font-normal">Umsatz</th></tr></thead>
      <tbody className="divide-y divide-gray-100">{rows.map(r => r && <tr key={r[0]} title={r[3]}><th scope="row" className="py-1.5 text-left font-normal">{r[0]}</th><td className="pl-2 text-right font-semibold text-gray-900">{r[1]}</td><td className="whitespace-nowrap pl-3 text-right font-semibold text-gray-900">{r[2]}</td></tr>)}</tbody>
    </table>
  );
}

const sums = (hours: Agg[]) => { const t = { count: 0, revenue: 0 }; return hours.map(h => ({ count: (t.count += h.count), revenue: (t.revenue += h.revenue) })); };

/** Umsatz seit Mitternacht, heute gegen gestern. Punkt i = Stand am Ende der Stunde i. */
function Pace({ today, yesterday, now }: { today: Agg[]; yesterday: Agg[]; now: string }) {
  const [at, setAt] = useState<number | null>(null);
  const hour = +now.slice(11, 13), live = hour + (wallMinutes(now) % 60) / 60, a = sums(today), b = sums(yesterday);
  const top = Math.max(1, a[23].revenue, b[23].revenue), y = (v: number) => 100 - (v / top) * 92, x = (h: number) => (h / 24) * 100;
  const path = (list: Agg[], full: number) => `M0 ${y(0)} ` + list.slice(0, full).map((p, i) => `L${x(i + 1)} ${y(p.revenue)}`).join(' ');
  const move = (e: React.PointerEvent<HTMLDivElement>) => { const r = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.min(23, Math.floor(((e.clientX - r.left) / r.width) * 24)))); };
  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600"><h4 className="mr-auto text-sm font-medium">Umsatz im Tagesverlauf</h4>
        <span className="inline-flex items-center gap-1.5"><i className="h-[3px] w-4 rounded bg-primary-600" aria-hidden />heute</span>
        <span className="inline-flex items-center gap-1.5"><i className="h-[3px] w-4 rounded bg-primary-300" aria-hidden />gestern</span>
      </div>
      <div className="relative mt-3 min-h-[8rem] flex-1 touch-pan-y" onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)} role="img" aria-label={`Umsatz seit Mitternacht: heute ${euro(a[hour].revenue)}, gestern insgesamt ${euro(b[23].revenue)}`}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
          {[50, 100].map(h => <line key={h} x1="0" x2="100" y1={h === 100 ? 100 : 54} y2={h === 100 ? 100 : 54} className={h === 100 ? 'stroke-gray-300' : 'stroke-gray-100'} vectorEffect="non-scaling-stroke" />)}
          {at !== null && <line x1={x(at + 1)} x2={x(at + 1)} y1="0" y2="100" className="stroke-gray-400" vectorEffect="non-scaling-stroke" />}
          <path d={path(b, 24)} fill="none" strokeWidth="2" strokeLinejoin="round" className="stroke-primary-300" vectorEffect="non-scaling-stroke" />
          <path d={`${path(a, hour)} L${x(live)} ${y(a[hour].revenue)}`} fill="none" strokeWidth="2.5" strokeLinejoin="round" className="stroke-primary-600" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary-600 ring-2 ring-white" style={{ left: `${x(live)}%`, top: `${y(a[hour].revenue)}%` }} aria-hidden />
        {at !== null && (
          <div role="tooltip" className="pointer-events-none absolute top-0 z-10 w-44 rounded-xl bg-primary-900 p-3 text-xs text-white shadow-xl" style={{ left: at < 12 ? `calc(${x(at + 1)}% + 10px)` : undefined, right: at < 12 ? undefined : `calc(${100 - x(at + 1)}% + 10px)` }}>
            <p className="font-semibold">Bis {at + 1} Uhr</p>
            <table className="mt-1 w-full tabular-nums"><tbody>{[['heute', at > hour ? null : a[at]], ['gestern', b[at]]].map(([t, v]) => <tr key={t as string}><td className="text-primary-100">{t as string}</td><td className="text-right font-semibold">{v ? (v as Agg).count : '–'}</td><td className="text-right font-semibold">{v ? euro((v as Agg).revenue) : ''}</td></tr>)}</tbody></table>
          </div>
        )}
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] tabular-nums text-gray-500" aria-hidden>{[0, 6, 12, 18, 24].map(h => <span key={h}>{h} Uhr</span>)}</div>
    </div>
  );
}

const ago = (at: string, now: string) => { const m = wallMinutes(now) - wallMinutes(at); return m < 1 ? 'gerade eben' : m < 60 ? `vor ${m} Min` : `${hhmm(at)} Uhr`; };
const keyOf = (i: BookedItem) => (i.id ? `b${i.id}` : `c${i.at}${i.ride}${i.name}`);
const panel = 'rounded-2xl bg-white p-5 shadow-sm ring-1 ring-gray-200/70';

/** Heute neben gestern: bis zur gleichen Uhrzeit und der ganze Tag */
function Versus({ data, now }: { data: DashboardData; now: string }) {
  const { today: t, yesterdaySameTime: same, yesterday: y } = data.intake, rest = data.booked?.rest, cal = data.intakeCalendar;
  const each = (a: Agg) => (a.count ? euro(perBooking(a)) : '–');
  const line = (label: string, a: string, b: string, win?: number) => (
    <tr><th scope="row" className="py-1 text-left font-normal text-gray-600">{label}</th>
      <td className={cn('whitespace-nowrap pl-2 text-right font-bold', win ? (win > 0 ? 'text-emerald-700' : 'text-red-700') : 'text-gray-900')}>{a}</td><td className="whitespace-nowrap pl-3 text-right font-medium text-gray-600">{b}</td></tr>
  );
  const head = (label: string, title?: string) => <tr title={title}><th scope="colgroup" colSpan={3} className="border-t border-gray-100 pb-0.5 pt-2 text-left text-xs font-semibold text-gray-900">{label}</th></tr>;
  return (
    <table className="w-full self-start text-[13px] tabular-nums">
      <thead><tr className="text-xs"><th className="sr-only">Vergleich</th><th className="pb-1 text-right font-semibold text-gray-900">Heute</th><th className="pb-1 text-right font-normal text-gray-500">Gestern</th></tr></thead>
      <tbody>
        {head(`Bis ${hhmm(now)} Uhr`)}
        {line('Buchungen', String(t.count), String(same.count), t.count - same.count)}
        {line('Umsatz', euro(t.revenue), euro(same.revenue), Math.round(t.revenue) - Math.round(same.revenue))}
        {!!(t.given || same.given) && line('Abgegeben', euro(t.given || 0), euro(same.given || 0))}
        {line('Ø je Buchung', each(t), each(same))}
        {rest && head('Ganzer Tag, heute geschätzt', 'Stand jetzt plus das, was in den letzten 7 Tagen nach dieser Uhrzeit im Schnitt noch kam')}
        {rest && line('Buchungen', `ca. ${Math.round(t.count + rest.count)}`, String(y.count))}
        {rest && line('Umsatz', `ca. ${euro(Math.round((t.revenue + rest.revenue) / 10) * 10)}`, euro(y.revenue))}
        {!!cal && cal.today.count + cal.yesterday.count > 0 && line('Aus dem Kalender', String(cal.today.count), String(cal.yesterday.count))}
      </tbody>
    </table>
  );
}

export function TodayDetail({ data, now, onOpen, onHistory }: { data: DashboardData; now: string; onOpen: (id: number) => void; onHistory: () => void }) {
  const b = data.booked;
  // Was seit dem letzten Laden dazukam, bleibt eine Minute markiert
  const seen = useRef<Set<string> | null>(null), [fresh, setFresh] = useState<Set<string>>(new Set()), keys = (b?.items || []).map(keyOf).join('\n');
  useEffect(() => {
    const all = keys ? keys.split('\n') : [], old = seen.current, added = old ? all.filter(k => !old.has(k)) : [];
    seen.current = new Set(all);
    if (!added.length) return;
    setFresh(new Set(added));
    const timer = setTimeout(() => setFresh(new Set()), 60_000);
    return () => clearTimeout(timer);
  }, [keys]);
  const row = (i: BookedItem) => {
    const cls = cn('block w-full rounded-lg px-2 py-1.5 text-left text-sm transition-colors duration-700', fresh.has(keyOf(i)) && 'bg-gold-400/25');
    const body = <>
      <span className="flex items-center gap-1.5"><span className="truncate font-semibold text-gray-900">{i.company || i.name || 'Kalender-Fahrt'}</span>{i.roundtrip && <Repeat size={12} className="shrink-0 text-gray-500" aria-label="Hin und Rück" />}{!i.id && <CalendarDays size={12} className="shrink-0 text-gray-500" aria-label="Aus dem Kalender" />}<span className="ml-auto shrink-0 pl-2 font-bold tabular-nums text-gray-900">{(i.own ?? 1) < 1 && <span title={GIVEN_HINT} className="mr-1.5 text-xs font-normal text-gray-600">abgegeben</span>}{fare(i) || '–'}</span></span>
      <span className="flex gap-2 text-xs text-gray-600"><span className="truncate">{i.ride.slice(0, 10) === now.slice(0, 10) ? 'heute' : dayLabel(i.ride.slice(0, 10), { weekday: 'short', day: '2-digit', month: '2-digit' })} {hhmm(i.ride)}, {place(i.from)} → {place(i.to)}</span><span className="ml-auto shrink-0 tabular-nums">{ago(i.at, now)}</span></span>
    </>;
    return <li key={keyOf(i)}>{i.id ? <button type="button" onClick={() => onOpen(i.id!)} className={cn(cls, 'hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500')}>{body}</button> : <span className={cls}>{body}</span>}</li>;
  };
  return (
    <section aria-label="Neue Buchungen heute" className={cn(panel, 'grid gap-x-8 gap-y-5 lg:grid-cols-2 xl:grid-cols-[260px_minmax(0,1fr)_340px]')}>
      <Versus data={data} now={now} />
      {b && <Pace today={b.hours.today} yesterday={b.hours.yesterday} now={now} />}
      <div className="flex min-w-0 flex-col lg:max-xl:col-span-2 xl:min-h-[15rem]">
        <div className="flex items-center justify-between px-2"><h4 className="text-sm font-medium text-gray-600">Zuletzt gebucht</h4><button type="button" onClick={onHistory} className={link}>14 Tage <ChevronRight size={13} aria-hidden /></button></div>
        <div className="relative mt-1 min-h-0 flex-1">
          {b?.items.length ? <ul className="max-h-60 overflow-y-auto xl:absolute xl:inset-0 xl:max-h-none">{b.items.map(row)}</ul> : <p className="px-2 py-6 text-sm text-gray-500">{b ? 'Heute ist noch keine Buchung eingegangen.' : 'Liste ist gerade nicht verfügbar.'}</p>}
        </div>
      </div>
    </section>
  );
}

export function WeekDetail({ data, today, onDay, onHistory }: { data: DashboardData; today: string; onDay: (day: string, metric: Metric) => void; onHistory: (metric: Metric) => void }) {
  const [by, setBy] = useState<'revenue' | 'count'>('revenue');
  useEffect(() => { try { if (localStorage.getItem('dash_week_by') === 'count') setBy('count'); } catch { /* ignore */ } }, []);
  const { week, prevWeek } = data.intake, cal = data.intakeCalendar?.week;
  const of = (d: string) => data.chart.find(c => c.date === d) || { count: 0, revenue: 0 };
  const days = Array.from({ length: 7 }, (_, i) => { const d = addDays(today, i - 6); return { d, now: of(d), before: of(addDays(d, -7)) }; });
  const max = Math.max(1, ...days.flatMap(x => [x.now[by], x.before[by]])), best = days.reduce((a, b) => (b.now.revenue > a.now.revenue ? b : a));
  const pick = (k: 'revenue' | 'count') => { setBy(k); try { localStorage.setItem('dash_week_by', k); } catch { /* ignore */ } };
  return (
    <section aria-label="Neue Buchungen, letzte 7 Tage" className={cn(panel, 'grid gap-x-8 gap-y-5 lg:grid-cols-[260px_minmax(0,1fr)]')}>
      <Facts rows={[
        [`Die 7 Tage davor, bis ${hhmm(data.now)}`, String(prevWeek.count), euro(prevWeek.revenue)],
        ['Ø am Tag', (week.count / 7).toFixed(1).replace('.', ','), euro(week.revenue / 7)],
        best.now.count > 0 && [`Bester Tag, ${best.d === today ? 'heute' : dayLabel(best.d, { weekday: 'long' })}`, String(best.now.count), euro(best.now.revenue)],
        !!cal?.count && ['Aus dem Kalender', String(cal.count), euro(cal.revenue)],
        !!week.given && ['Abgegeben', String(week.given_count), euro(week.given), GIVEN_HINT],
        week.count > 0 && ['Ø je Buchung', '', euro(perBooking(week))],
      ]} />
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-gray-600">
          <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-primary-600" aria-hidden />diese 7 Tage</span>
          <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-primary-200" aria-hidden />eine Woche davor</span>
          <div role="group" aria-label="Balken zeigen" className="ml-auto flex rounded-lg bg-gray-100 p-0.5">{([['revenue', 'Umsatz'], ['count', 'Anzahl']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={by === k} onClick={() => pick(k)} className={cn('min-h-[32px] rounded-md px-2.5 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', by === k ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900')}>{l}</button>)}</div>
          <button type="button" onClick={() => onHistory(by)} className={link}>30 Tage <ChevronRight size={13} aria-hidden /></button>
        </div>
        <div className="mt-3 flex gap-1">
          {days.map(x => (
            <button key={x.d} type="button" onClick={() => onDay(x.d, by)}
              title={`${dayLabel(x.d, { weekday: 'long', day: '2-digit', month: '2-digit' })}: ${buchungen(x.now.count)} für ${euro(x.now.revenue)}\nEine Woche davor: ${buchungen(x.before.count)} für ${euro(x.before.revenue)}`}
              aria-label={`${dayLabel(x.d, { weekday: 'long', day: '2-digit', month: 'long' })}: ${buchungen(x.now.count)} für ${euro(x.now.revenue)}, eine Woche davor ${buchungen(x.before.count)} für ${euro(x.before.revenue)}`}
              className="min-w-0 flex-1 rounded-lg pb-1.5 pt-1 text-center tabular-nums transition-colors hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
              <span className="flex h-32 items-end justify-center gap-[2px]" aria-hidden>
                <span className="w-[22%] max-w-[18px] rounded-t bg-primary-200" style={{ height: `${(x.before[by] / max) * 100}%` }} />
                <span className="w-[34%] max-w-[28px] rounded-t bg-primary-600" style={{ height: `${(x.now[by] / max) * 100}%` }} />
              </span>
              <span className="block border-t border-gray-300 pt-1.5" aria-hidden>
                <span className={cn('block truncate text-[11px] sm:text-xs', x.d === today ? 'font-bold text-gray-900' : 'text-gray-600')}>{x.d === today ? 'heute' : <><span className="sm:hidden">{dayLabel(x.d, { weekday: 'short' })}</span><span className="hidden sm:inline">{dayLabel(x.d, { weekday: 'short', day: '2-digit' })}</span></>}</span>
                <span className="block whitespace-nowrap text-[11px] font-bold text-gray-900 sm:text-sm">{Math.round(x.now.revenue).toLocaleString('de-DE')}<span className="hidden sm:inline"> €</span></span>
                <span className="block whitespace-nowrap text-[11px] text-gray-600 sm:text-xs">{x.now.count}<span className="hidden sm:inline"> {x.now.count === 1 ? 'Buchung' : 'Buchungen'}</span></span>
              </span>
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-gray-500">Tag antippen für die einzelnen Buchungen.</p>
      </div>
    </section>
  );
}
