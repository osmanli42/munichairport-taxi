'use client';

// Der Verlauf je Tag unter den Kennzahlen: Umsatz, Fahrten oder „Uns bleibt“, nach Buchungs- oder
// Fahrtdatum. Ein Balken öffnet den Tag. Daten: GET /admin/dashboard/day (wie das Tagesarchiv).
import { useEffect, useState } from 'react';
import { Table2, X } from 'lucide-react';
import { formatPrice, cn } from '@/lib/utils';
import { addDays, dayLabel, Given, GIVEN_HINT, hhmm, plural, type Agg } from '../shared';
import { CAL, DayBars, dayValue, showValue, WEB, type DayRow, type Metric } from './DayBars';
import { euro, place } from './model';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';
/** ours = unser Teil vom Preis, der Rest ging an eine Fremdfirma */
type Item = { key: string; id: number | null; name: string; from: string | null; to: string | null; at: string; price: number | null; ours: number; estimated?: boolean };
type Data = {
  days: DayRow[]; total: Agg & { net?: { net: number } }; prev?: { from: string; to: string; until?: string | null; total: Agg & { net?: number } }; calendar_enabled: boolean;
  web: { items: Array<{ id: number; name: string; from: string | null; to: string | null; pickup: string; price: number; costs: { counted: number } }> };
  calendar: { items: Array<{ ride_time: string; summary: string; from: string | null; to: string | null; price: number | null; estimated?: boolean; costs: { counted: number } }> };
};
export type Range = 7 | 14 | 30 | 90 | 'month';
export type View = { metric: Metric; mode: 'booked' | 'driven'; range: Range; day?: string };

const METRICS: Array<[Metric, string]> = [['revenue', 'Umsatz'], ['count', 'Fahrten'], ['net', 'Uns bleibt']];
const RANGES: Array<[Range, string]> = [[7, '7 Tage'], [14, '14 Tage'], [30, '30 Tage'], ['month', 'Monat'], [90, '90 Tage']];

export default function Explorer({ view, today, reloadToken, onView, onClose, onOpenBooking }: {
  view: View; today: string; reloadToken: number; onView: (v: View) => void; onClose: () => void; onOpenBooking: (id: number) => void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const day = view.day ?? null, setDay = (d: string | null) => onView({ ...view, day: d ?? undefined });
  const [items, setItems] = useState<Item[] | null>(null);
  const [table, setTable] = useState(false);
  const from = view.range === 'month' ? `${today.slice(0, 7)}-01` : addDays(today, -(view.range - 1));
  const get = async (q: string, signal: AbortSignal): Promise<Data> => {
    const r = await fetch(`${API}/admin/dashboard/day?${q}&mode=${view.mode}`, { headers: { Authorization: `Bearer ${localStorage.getItem('admin_token') || ''}` }, signal });
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  };

  useEffect(() => {
    const stop = new AbortController();
    setLoading(true); setError('');
    // Am 1. des Monats wäre von = bis ein einzelner Tag ohne Tageswerte
    get(`from=${from === today ? addDays(today, -1) : from}&to=${today}`, stop.signal).then(d => { setData(d); setLoading(false); })
      .catch(e => { if (e.name !== 'AbortError') { setError('Verlauf konnte nicht geladen werden'); setLoading(false); } });
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, today, view.mode, reloadToken]);
  useEffect(() => {
    if (!day) { setItems(null); return; }
    const stop = new AbortController();
    setItems(null);
    get(`date=${day}`, stop.signal).then(d => setItems([
      ...d.web.items.map(b => ({ key: `b${b.id}`, id: b.id, name: b.name, from: b.from, to: b.to, at: b.pickup, price: b.price, ours: b.costs.counted })),
      ...d.calendar.items.map((c, i) => ({ key: `c${i}`, id: null, name: c.summary || 'Kalender-Fahrt', from: c.from, to: c.to, at: c.ride_time, price: c.price, ours: c.costs.counted, estimated: c.estimated })),
    ].sort((a, b) => a.at.localeCompare(b.at)))).catch(e => { if (e.name !== 'AbortError') setError('Tag konnte nicht geladen werden'); });
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, view.mode]);

  const { metric } = view, days = data?.days || [];
  const sum = (d: DayRow) => dayValue(d, metric), show = (n: number) => showValue(n, metric);
  const low = metric === 'net' ? Math.min(0, ...days.map(sum)) : 0;
  const total = data ? (metric === 'net' ? data.total.net?.net ?? 0 : metric === 'count' ? data.total.count : data.total.revenue) : 0;
  const before = data?.prev ? (metric === 'net' ? data.prev.total.net ?? 0 : metric === 'count' ? data.prev.total.count : data.prev.total.revenue) : 0;
  const pct = before > 0 ? Math.round(((total - before) / before) * 100) : null;
  const best = days.length ? days.reduce((a, b) => (sum(b) > sum(a) ? b : a)) : null;
  const seg = <T extends string | number>(list: Array<[T, string]>, on: T, set: (v: T) => void, label: string) => (
    <div role="group" aria-label={label} className="flex flex-wrap rounded-lg bg-gray-100 p-0.5">
      {list.map(([k, t]) => <button key={k} type="button" aria-pressed={on === k} onClick={() => set(k)} className={cn('min-h-[34px] rounded-md px-2.5 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', on === k ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900')}>{t}</button>)}
    </div>
  );
  return (
    <section aria-label="Verlauf" className="rounded-2xl bg-white shadow-sm ring-1 ring-gray-200/70">
      <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-4 py-3">
        {seg(METRICS, metric, m => onView({ ...view, metric: m }), 'Kennzahl')}
        {seg(RANGES, view.range, r => onView({ ...view, range: r, day: undefined }), 'Zeitraum')}
        {seg([['booked', 'Buchungsdatum'], ['driven', 'Fahrtdatum']], view.mode, m => onView({ ...view, mode: m, day: undefined }), 'Zählen nach')}
        <span className="ml-auto flex gap-1">
          <button type="button" onClick={() => setTable(v => !v)} aria-pressed={table} title="Als Tabelle" aria-label="Als Tabelle" className={cn('flex h-9 w-9 items-center justify-center rounded-lg hover:bg-gray-100', table ? 'bg-gray-100 text-primary-700' : 'text-gray-500')}><Table2 size={16} /></button>
          <button type="button" onClick={onClose} title="Schließen" aria-label="Verlauf schließen" className="flex h-9 w-9 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"><X size={16} /></button>
        </span>
      </div>
      {error && <p role="alert" className="px-5 pt-3 text-sm text-red-700">{error}</p>}
      {!data ? <div className="h-64 animate-pulse rounded-b-2xl bg-gray-50" /> : (
        <div className={cn('grid gap-5 p-5 transition-opacity', day && 'lg:grid-cols-[minmax(0,1fr)_320px]', loading && 'opacity-60')}>
          <div className="min-w-0">
            <div className="flex flex-wrap items-end gap-x-6 gap-y-1">
              <p><span className="text-3xl font-bold tabular-nums tracking-tight text-gray-900">{show(total)}</span>
                {pct !== null && data.prev && <span className="ml-2 text-sm text-gray-500"><b className={pct >= 0 ? 'text-emerald-700' : 'text-red-700'}>{pct >= 0 ? '+' : '−'}{Math.abs(pct)} %</b> zu {show(before)} vom {dayLabel(data.prev.from, { day: '2-digit', month: '2-digit' })} bis {dayLabel(data.prev.to, { day: '2-digit', month: '2-digit' })}{data.prev.until && `, ${data.prev.until} Uhr`}</span>}</p>
              <p className="text-sm text-gray-500">Ø {metric === 'count' ? (total / days.length).toFixed(1).replace('.', ',') : euro(total / days.length)} am Tag{best && sum(best) > 0 && <>, bester Tag {dayLabel(best.date, { weekday: 'short', day: '2-digit', month: '2-digit' })} mit {show(sum(best))}</>}<Given of={[data.total]} className="block" /></p>
              {metric !== 'net' && data.calendar_enabled && <p className="ml-auto flex gap-3 text-xs text-gray-600">{([['Buchungen', WEB], ['Kalender', CAL]] as const).map(([t, c]) => <span key={t} className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: c }} aria-hidden />{t}</span>)}</p>}
            </div>
            {table ? (
              <div className="mt-4 max-h-72 overflow-y-auto"><table className="w-full text-sm tabular-nums"><thead className="sticky top-0 bg-white text-left text-xs text-gray-500"><tr><th className="py-1.5 font-medium">Tag</th><th className="text-right font-medium">Fahrten</th><th className="text-right font-medium">Buchungen</th><th className="text-right font-medium">Kalender</th><th className="text-right font-medium">Uns bleibt</th></tr></thead>
                <tbody className="divide-y divide-gray-100">{days.slice().reverse().map(d => <tr key={d.date}><td className="py-1.5"><button type="button" onClick={() => setDay(d.date)} className="font-medium text-primary-700 hover:underline">{dayLabel(d.date, { weekday: 'short', day: '2-digit', month: '2-digit' })}</button></td><td className="text-right">{d.web.count + d.calendar.count}</td><td className="text-right">{euro(d.web.revenue)}</td><td className="text-right">{euro(d.calendar.revenue)}</td><td className="text-right">{euro(d.net ?? 0)}</td></tr>)}</tbody></table></div>
            ) : (
              <DayBars className="mt-5" days={days} metric={metric} day={day} onDay={setDay} />
            )}
            <p className="mt-3 text-xs text-gray-500">{table ? 'Tag antippen' : 'Balken antippen'} für die einzelnen Fahrten.{low < 0 && ' Tage mit Minus stehen in der Tabelle.'}{metric === 'net' && ' „Uns bleibt“: Umsatz minus Fahreranteil und Diesel, ohne MwSt.'}</p>
          </div>
          {day && (
            <div className="min-w-0 border-t border-gray-100 pt-4 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
              <div className="flex items-center justify-between"><h4 className="text-sm font-bold text-gray-900">{dayLabel(day, { weekday: 'long', day: '2-digit', month: 'long' })}</h4><button type="button" onClick={() => setDay(null)} aria-label="Tag schließen" className="rounded-md p-1.5 text-gray-500 hover:bg-gray-100"><X size={15} /></button></div>
              {!items ? <p className="py-6 text-center text-sm text-gray-500">Lädt…</p> : !items.length ? <p className="py-6 text-center text-sm text-gray-500">Keine Fahrten</p> : <>
                <p className="text-xs text-gray-500">{plural(items.length, 'Fahrt', 'Fahrten')}, {euro(items.reduce((s, i) => s + i.ours, 0))}</p>
                <ul className="mt-2 max-h-64 divide-y divide-gray-100 overflow-y-auto text-sm">{items.map(i => {
                  const body = <><span className="min-w-0 flex-1"><span className="block truncate font-medium text-gray-900">{i.name}</span><span className="block truncate text-xs text-gray-500">{view.mode === 'booked' ? `${dayLabel(i.at.slice(0, 10), { day: '2-digit', month: '2-digit' })} ` : ''}{hhmm(i.at)} · {place(i.from)} → {place(i.to)}</span></span><span className="shrink-0 font-semibold tabular-nums text-gray-900">{(i.price || 0) - i.ours > 0.004 && <span title={GIVEN_HINT} className="mr-1.5 text-xs font-normal text-gray-500">abgegeben</span>}{i.price == null ? '–' : `${i.estimated ? '~' : ''}${formatPrice(i.price)}`}</span></>;
                  return <li key={i.key}>{i.id ? <button type="button" onClick={() => onOpenBooking(i.id!)} className="flex w-full items-center gap-2 rounded py-2 text-left hover:bg-gray-50">{body}</button> : <span className="flex items-center gap-2 py-2">{body}</span>}</li>;
                })}</ul></>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
