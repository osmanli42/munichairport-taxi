'use client';

// Tagesarchiv der neuen Ansicht: Tag oder Zeitraum im Monatskalender wählen, sehen was hereinkam und was davon
// bleibt, nach Herkunft/Fahrer/Zahlung aufteilen, einzelne Fahrten nachrechnen. Alle Beträge centgenau.
// Daten und Rechnung: GET /admin/dashboard/day (backend services/netEarnings.ts).
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Download, ExternalLink, Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { addDays, Card, dayLabel, GIVEN_HINT, hhmm, MONTHS, plural, type Agg } from '../shared';
import { CAL, DayBars, dayValue, showValue, WEB, type DayRow, type Metric } from './DayBars';
import { euro, money, place, VEHICLE } from './model';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';
type Mode = 'booked' | 'driven';
type Costs = { km: number | null; driver: number; fuel: number; net: number; counted: number; partner: boolean; no_driver: boolean; fremd: boolean; fremd_names: string[]; drivers: string[] };
type Net = { revenue: number; driver: number; fuel: number; km: number; net: number; rides: number; partner_rides: number; fremd_rides: number; fremd_revenue: number; fixed?: number; after_fixed?: number };
type Data = {
  from: string; to: string; mode: Mode; calendar_enabled: boolean;
  web: Agg & { items: Array<{ id: number; booking_number: string; name: string; from: string | null; to: string | null; pickup: string; trip_type: string | null; price: number; payment_method: string | null; company: string | null; booked_at: string; source: string | null; site: string | null; vehicle: string | null; check: boolean; costs: Costs }> };
  calendar: Agg & { items: Array<{ ride_time: string; entered: string; summary: string; from: string | null; to: string | null; price: number | null; estimated: boolean; check: boolean; costs: Costs }> };
  total: Agg & { net: Net };
  days?: DayRow[]; prev?: { from: string; to: string; until: string | null; total: Agg & { net: number } };
  compare?: { until: string | null; day_before: Agg; week_before: Agg; weekday_avg: Agg };
  cost_settings: { driver_pct: number; l_per_100km: number; eur_per_l: number; partners: string[]; fixed_monthly: Array<{ name: string; amount: number }> };
};
type Row = {
  key: string; id: number | null; no: string | null; name: string; company: string | null; from: string | null; to: string | null;
  booked: string; ride: string; roundtrip: boolean; vehicle: string | null; price: number | null; estimated: boolean; check: boolean;
  source: string; driver: string; pay: string; costs: Costs;
};
type By = 'source' | 'driver' | 'pay';
type Only = 'unpriced' | 'estimated' | 'nodriver' | 'nokm' | 'check' | 'fremd';
type Filter = { by: By; value: string } | { only: Only };
type Sort = 'time' | 'price' | 'net';

const PAY: Record<string, string> = { cash: 'Bar', card: 'Karte', ueberweisung: 'Überweisung', transfer: 'Überweisung', rechnung: 'Rechnung', invoice: 'Rechnung' };
const BY: Array<[By, string]> = [['source', 'Herkunft'], ['driver', 'Fahrer'], ['pay', 'Zahlung']];
const NO_DRIVER = 'Ohne Fahrer';
const ONLY: Array<{ key: Only; test: (r: Row) => boolean; label: (n: number) => string; hint: string; warn?: boolean }> = [
  { key: 'unpriced', warn: true, test: r => r.price === null, label: n => `${n} ohne Preis`, hint: 'Im Termin steht kein Preis. Diese Fahrten fehlen in Umsatz und „Uns bleibt“.' },
  { key: 'check', warn: true, test: r => r.check, label: n => `${n} evtl. nicht gefahren`, hint: 'Im Kalender steht ❌, „iptal“, „yapılmadı“ oder „gelmedi“, die Fahrt zählt hier aber noch mit. Zum Herausnehmen: Buchung stornieren, reine Kalender-Termine mit ❌ markieren.' },
  { key: 'nokm', warn: true, test: r => r.price !== null && !r.costs.km && !r.costs.fremd, label: n => `${n} ohne km`, hint: 'Die Strecke ist nicht bekannt, deshalb fehlt hier der Diesel.' },
  { key: 'nodriver', test: r => r.costs.no_driver, label: n => `${n} ohne Fahrer`, hint: 'Kein Fahrer eingetragen. Gerechnet wird mit dem normalen Fahreranteil.' },
  { key: 'estimated', test: r => r.estimated, label: n => `${n} geschätzt`, hint: 'Kein Preis im Termin, mit dem Website-Tarif geschätzt.' },
  { key: 'fremd', test: r => r.costs.fremd_names.length > 0, label: n => `${n} Fremdfirma`, hint: 'Ganz oder zum Teil von einer Fremdfirma gefahren. Dieser Teil zählt weder im Umsatz noch in „Uns bleibt“.' },
];
const COLOR = { net: '#047857', driver: '#2a66aa', fuel: '#d97706' };
const HEAT = ['', 'bg-primary-50', 'bg-primary-100', 'bg-primary-200', 'bg-primary-400 text-white', 'bg-primary-600 text-white'];
const LIST = 8, GROUPS = 6;

const token = () => ({ Authorization: `Bearer ${localStorage.getItem('admin_token') || ''}` });
const load = async <T,>(q: string, signal: AbortSignal): Promise<T> => {
  const r = await fetch(`${API}/admin/dashboard/day?${q}`, { headers: token(), signal });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
};
const saved = (): { mode?: Mode; by?: By } => { try { return JSON.parse(localStorage.getItem('dash_archive') || '{}'); } catch { return {}; } };
const num = (n: number, digits = 0) => n.toLocaleString('de-DE', { maximumFractionDigits: digits });
const dm = (d: string) => dayLabel(d.slice(0, 10), { day: '2-digit', month: '2-digit' });
/** „Paşa“ und „Pasa“ sind derselbe Fahrer */
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').toLowerCase();
const spanOf = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5) + 1;
const monthEnd = (m: string) => addDays(`${shiftMonth(m, 1)}-01`, -1);
function shiftMonth(m: string, n: number): string { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); }

function rowsOf(d: Data): Row[] {
  const driver = (c: Costs) => (c.drivers.length ? c.drivers.join(' & ') : NO_DRIVER);
  return [
    ...d.web.items.map((b): Row => ({
      key: `b${b.id}`, id: b.id, no: b.booking_number, name: b.name, company: b.company, from: b.from, to: b.to, booked: b.booked_at, ride: b.pickup, roundtrip: b.trip_type === 'roundtrip',
      vehicle: b.vehicle, price: b.price, estimated: false, check: b.check, driver: driver(b.costs), pay: PAY[b.payment_method || 'cash'] || b.payment_method || 'Bar', costs: b.costs,
      source: b.source === 'portal' ? 'Firmenportal' : b.source === 'admin' ? 'Im Büro angelegt' : b.source === 'calendar' ? 'Kalender' : b.site === 'fmt' ? 'flughafen-muenchen-taxi.de' : b.site === 'tf' ? 'taxifreising.de' : 'Website',
    })),
    ...d.calendar.items.map((c, i): Row => ({
      key: `c${i}|${c.ride_time}`, id: null, no: null, name: c.summary || 'Kalender-Fahrt', company: null, from: c.from, to: c.to, booked: c.entered, ride: c.ride_time, roundtrip: false,
      vehicle: null, price: c.price, estimated: c.estimated, check: c.check, driver: driver(c.costs), pay: 'Nicht erfasst', costs: c.costs, source: 'Kalender',
    })),
  ];
}
/** Teil vom Preis, der an eine Fremdfirma ging */
const givenOf = (r: { price: number | null; costs: Costs }) => (r.price || 0) - r.costs.counted;
const sum = (rows: Row[]) => rows.reduce((a, r) => ({ count: a.count + 1, revenue: a.revenue + r.costs.counted, given: a.given + givenOf(r), driver: a.driver + r.costs.driver, net: a.net + r.costs.net }), { count: 0, revenue: 0, given: 0, driver: 0, net: 0 });

/** Excel-Datei (CSV, deutsch) aus den gezeigten Fahrten */
function exportCsv(rows: Row[], name: string) {
  const n = (v: number | null) => (v === null ? '' : v.toFixed(2).replace('.', ','));
  // Führendes = + - @ würde Excel als Formel ausführen
  const cell = (v: string | null) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
  const lines = [['Eingang', 'Fahrt', 'Buchung', 'Name', 'Firma', 'Von', 'Nach', 'Herkunft', 'Zahlung', 'Fahrer', 'km gefahren', 'Umsatz', 'Abgegeben', 'Fahreranteil', 'Diesel', 'Uns bleibt', 'Hinweis'].join(';')];
  for (const r of rows) lines.push([
    ...[r.booked.replace('T', ' '), r.ride.replace('T', ' '), r.no, r.name, r.company, r.from, r.to, r.source, r.pay, r.driver].map(cell),
    r.costs.km === null ? '' : num(r.costs.km, 1).replace(/\./g, ''), n(r.price === null ? null : r.costs.counted), n(r.price === null ? null : givenOf(r)), n(r.costs.driver), n(r.costs.fuel), n(r.costs.net),
    cell(ONLY.filter(o => o.test(r)).map(o => o.label(1).slice(2)).join(', ')),
  ].join(';'));
  const url = URL.createObjectURL(new Blob([`\ufeff${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `${name}.csv` });
  a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export default function Archive({ today, reloadToken, onOpenBooking }: { today: string; reloadToken: number; onOpenBooking: (id: number) => void }) {
  const [range, setRange] = useState({ from: addDays(today, -1), to: addDays(today, -1) });
  const [mode, setMode] = useState<Mode>('booked');
  const [by, setBy] = useState<By>('source');
  const [metric, setMetric] = useState<Metric>('revenue');
  const [month, setMonth] = useState(today.slice(0, 7));
  const [monthDays, setMonthDays] = useState<Record<string, Agg>>({});
  const [pick, setPick] = useState<string | 'start' | null>(null); // Zeitraum antippen: 'start' = ersten Tag wählen, sonst der erste Tag
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [back, setBack] = useState<{ from: string; to: string } | null>(null); // Zeitraum, aus dem ein Tag geöffnet wurde
  const [filter, setFilter] = useState<Filter | null>(null);
  const [text, setText] = useState('');
  const [sort, setSort] = useState<Sort>('time');
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [seen, setSeen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => { const s = saved(); if (s.mode) setMode(s.mode); if (s.by) setBy(s.by); }, []);
  const remember = (next: { mode?: Mode; by?: By }) => { try { localStorage.setItem('dash_archive', JSON.stringify({ mode, by, ...next })); } catch { /* ignore */ } };
  // Steht weit unten: erst laden, wenn der Bereich in die Nähe kommt
  useEffect(() => {
    const el = box.current;
    if (!el || seen) return;
    const io = new IntersectionObserver(e => { if (e.some(x => x.isIntersecting)) setSeen(true); }, { rootMargin: '500px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);

  const { from, to } = range, single = from === to, span = spanOf(from, to);
  const live = to >= today ? reloadToken : 0, liveMonth = month >= today.slice(0, 7) ? reloadToken : 0;
  useEffect(() => {
    if (!seen) return;
    const stop = new AbortController();
    setBusy(true); setError('');
    load<Data>(`from=${from}&to=${to}&mode=${mode}`, stop.signal).then(d => { setData(d); setBusy(false); })
      .catch(e => { if (e.name !== 'AbortError') { setError(e.message === '401' ? 'Sitzung abgelaufen, bitte neu anmelden' : 'Konnte nicht geladen werden'); setBusy(false); } });
    return () => stop.abort();
  }, [seen, from, to, mode, live]);
  useEffect(() => {
    if (!seen) return;
    const stop = new AbortController();
    load<{ days: Array<{ date: string } & Agg> }>(`from=${month}-01&to=${monthEnd(month)}&mode=${mode}&lite=1`, stop.signal)
      .then(d => setMonthDays(Object.fromEntries(d.days.map(x => [x.date, x])))).catch(() => { /* Kalender bleibt ohne Beträge */ });
    return () => stop.abort();
  }, [seen, month, mode, liveMonth]);

  const last = mode === 'booked' ? today : addDays(today, 60); // gebucht wird nur bis heute, geplante Fahrten reichen weiter
  const go = (a: string, b = a, from_: { from: string; to: string } | null = null) => {
    setRange({ from: a, to: b }); setBack(from_); setPick(null); setFilter(null); setText(''); setOpen(null); setAll(false);
    if (b.slice(0, 7) !== month && a.slice(0, 7) !== month) setMonth(b.slice(0, 7));
  };
  const tap = (d: string, shift: boolean) => {
    if (pick === 'start') { setPick(d); return; }
    const start = pick || (shift ? from : null);
    if (start) go(start < d ? start : d, start < d ? d : start); else go(d);
  };
  const wholeMonth = from.endsWith('-01') && from.slice(0, 7) === to.slice(0, 7) && (to === monthEnd(to.slice(0, 7)) || to === last);
  const step = (n: 1 | -1) => {
    if (wholeMonth && !single) { const m = shiftMonth(from.slice(0, 7), n), end = monthEnd(m); go(`${m}-01`, end > last ? last : end); return; }
    go(addDays(from, n * span), addDays(to, n * span) > last ? last : addDays(to, n * span));
  };

  const rows = useMemo(() => (data ? rowsOf(data) : []), [data]);
  const match = (r: Row, f: Filter) => ('only' in f ? ONLY.find(o => o.key === f.only)!.test(r) : plain(r[f.by]) === plain(f.value));
  const words = text.trim().toLowerCase();
  const list = useMemo(() => {
    const at = (r: Row) => (mode === 'booked' ? r.booked : r.ride);
    return rows.filter(r => (!filter || match(r, filter)) && (!words || [r.name, r.company, r.no, r.from, r.to, r.driver].join(' ').toLowerCase().includes(words)))
      .sort((a, b) => (sort === 'price' ? (b.price ?? -1) - (a.price ?? -1) : sort === 'net' ? b.costs.net - a.costs.net : single ? at(a).localeCompare(at(b)) : at(b).localeCompare(at(a))));
  }, [rows, filter, words, sort, mode, single]);
  const groups = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of rows) m.set(plain(r[by]), [...(m.get(plain(r[by])) || []), r]);
    return Array.from(m.values()).map(rs => ({
      value: rs[0][by], ...sum(rs),
      noShare: rs.every(r => r.costs.fremd) ? 'abgegeben' : rs.every(r => r.costs.partner || r.costs.fremd || r.price === null) ? 'ohne Anteil' : null,
    })).sort((a, b) => b.revenue - a.revenue || b.given - a.given || b.count - a.count);
  }, [rows, by]);

  const seg = <T extends string>(options: Array<[T, string]>, on: T, set: (v: T) => void, label: string) => (
    <div role="group" aria-label={label} className="flex rounded-lg bg-gray-100 p-0.5">
      {options.map(([k, t]) => <button key={k} type="button" aria-pressed={on === k} onClick={() => set(k)} className={cn('min-h-[34px] whitespace-nowrap rounded-md px-2.5 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', on === k ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900')}>{t}</button>)}
    </div>
  );
  const pill = (label: string, a: string, b = a) => {
    const on = from === a && to === b && !pick;
    return <button key={label} type="button" aria-pressed={on} onClick={() => go(a, b)} className={cn('h-9 whitespace-nowrap rounded-lg px-3 text-[13px] font-semibold ring-1 ring-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', on ? 'bg-primary-700 text-white ring-primary-700' : 'bg-white text-gray-700 ring-gray-200 hover:bg-gray-50')}>{label}</button>;
  };
  const arrow = 'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-gray-600 hover:bg-gray-100 disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';
  const title = single ? dayLabel(from, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : `${dayLabel(from, { day: 'numeric', month: 'long', ...(from.slice(0, 4) !== to.slice(0, 4) && { year: 'numeric' }) })} bis ${dayLabel(to, { day: 'numeric', month: 'long', year: 'numeric' })}`;
  const short = !all && list.length > LIST + 2, shown = short ? list.slice(0, LIST) : list, listSum = sum(list), narrowed = !!filter || !!words;

  return (
    <Card title="Tagesarchiv" icon={CalendarDays} className="overflow-clip" right={seg([['booked', 'Nach Buchungsdatum'], ['driven', 'Nach Fahrtdatum']], mode, m => { setMode(m); remember({ mode: m }); setFilter(null); if (m === 'booked' && to > today) go(from > today ? today : from, today); }, 'Zählen nach')}>
      <div ref={box} className="grid lg:grid-cols-[300px_minmax(0,1fr)]">
        <div className="border-b border-gray-100 p-4 lg:border-b-0 lg:border-r"><div className="lg:sticky lg:top-20">
          <Month month={month} days={monthDays} from={from} to={to} today={today} last={last} pick={pick} onMonth={setMonth} onDay={tap} arrow={arrow} />
          <div className="mt-4 flex flex-wrap gap-1.5">
            {pill('Heute', today)}{pill('Gestern', addDays(today, -1))}{pill('7 Tage', addDays(today, -6), today)}{pill('14 Tage', addDays(today, -13), today)}{pill('30 Tage', addDays(today, -29), today)}
            {pill(MONTHS[+month.slice(5) - 1], `${month}-01`, monthEnd(month) > last ? last : monthEnd(month))}
            <button type="button" aria-pressed={!!pick} onClick={() => setPick(pick ? null : 'start')} className={cn('h-9 whitespace-nowrap rounded-lg px-3 text-[13px] font-semibold ring-1 ring-inset', pick ? 'bg-gold-400 text-primary-900 ring-gold-400' : 'bg-white text-gray-700 ring-gray-200 hover:bg-gray-50')}>Zeitraum</button>
          </div>
          {pick && <p className="mt-2 text-xs font-medium text-gray-700" role="status">{pick === 'start' ? 'Ersten Tag antippen' : `Ab ${dm(pick)}: jetzt den letzten Tag antippen`}</p>}
          {(pick || !single) && (
            <div className="mt-2 flex items-center gap-1.5 text-sm text-gray-500">
              {(['from', 'to'] as const).map((k, i) => <span key={k} className="contents">{i > 0 && 'bis'}<input type="date" value={range[k]} max={last} aria-label={k === 'from' ? 'Von' : 'Bis'} onChange={e => { const v = e.target.value; if (/^20\d\d-/.test(v) && v <= last) { const a = k === 'from' ? v : v < from ? v : from, b = k === 'to' ? v : v > to ? v : to; if (spanOf(a, b) <= 400) go(a, b); } }} className="h-9 min-w-0 flex-1 rounded-lg px-1.5 text-[13px] font-medium text-gray-900 ring-1 ring-inset ring-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-500" /></span>)}
            </div>
          )}
        </div></div>

        <div className="min-w-0 p-4 sm:p-5">
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => step(-1)} className={arrow} aria-label={single ? 'Tag davor' : 'Zeitraum davor'}><ChevronLeft size={18} /></button>
            <h4 className="text-[17px] font-bold leading-tight text-gray-900">{title}</h4>
            <button type="button" onClick={() => step(1)} disabled={to >= last} className={arrow} aria-label={single ? 'Tag danach' : 'Zeitraum danach'}><ChevronRight size={18} /></button>
            {back && <button type="button" onClick={() => go(back.from, back.to)} className="ml-auto text-[13px] font-semibold text-primary-600 hover:underline">Zurück zu {dm(back.from)}–{dm(back.to)}</button>}
          </div>
          {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
          {!data ? !error && <div className="mt-4 h-72 animate-pulse rounded-xl bg-gray-50" aria-label="Lädt" /> : (
            <div className={cn('transition-opacity', busy && 'opacity-60')} aria-busy={busy}>
              <div className="mt-4 grid gap-x-8 gap-y-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,320px)]">
                <Money data={data} />
                <Compare data={data} onDay={d => go(d)} onRange={(a, b) => go(a, b)} />
              </div>

              {data.days && data.days.length > 1 && (
                <div className="mt-6 border-t border-gray-100 pt-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {seg([['revenue', 'Umsatz'], ['count', 'Fahrten'], ['net', 'Uns bleibt']], metric, setMetric, 'Kennzahl')}
                    {metric !== 'net' && data.calendar.count > 0 && <p className="flex gap-3 text-xs text-gray-600">{([['Buchungen', WEB], ['Kalender', CAL]] as const).map(([t, c]) => <span key={t} className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: c }} aria-hidden />{t}</span>)}</p>}
                    <p className="text-[13px] text-gray-600">{(() => { const v = data.days.map(d => dayValue(d, metric)), best = data.days[v.indexOf(Math.max(...v))], avg = v.reduce((a, b) => a + b, 0) / v.length; return <>Ø {metric === 'count' ? num(avg, 1) : euro(avg)} am Tag, bester Tag {dayLabel(best.date, { weekday: 'short', day: '2-digit', month: '2-digit' })} mit {showValue(Math.max(...v), metric)}</>; })()}</p>
                  </div>
                  <DayBars className="mt-4" days={data.days} metric={metric} day={null} onDay={d => d && go(d, d, { from, to })} />
                </div>
              )}

              {rows.length > 0 && (
                <div className="mt-6 border-t border-gray-100 pt-5">
                  <div className="flex flex-wrap items-center gap-2">
                    {seg(BY, by, v => { setBy(v); remember({ by: v }); if (filter && 'by' in filter) setFilter(null); }, 'Aufteilen nach')}
                    {ONLY.map(o => { const n = rows.filter(o.test).length, on = !!filter && 'only' in filter && filter.only === o.key; return n > 0 && (
                      <button key={o.key} type="button" title={o.hint} aria-pressed={on} onClick={() => { setFilter(on ? null : { only: o.key }); setAll(false); }} className={cn('inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold ring-1 ring-inset', on ? 'bg-primary-700 text-white ring-primary-700' : o.warn ? 'bg-amber-50 text-amber-900 ring-amber-200 hover:bg-amber-100' : 'bg-white text-gray-600 ring-gray-200 hover:bg-gray-50')}>
                        {o.warn && <AlertTriangle size={13} aria-hidden />}{o.label(n)}</button>); })}
                  </div>
                  {filter && 'only' in filter && <p className="mt-2 text-[13px] text-gray-600">{ONLY.find(o => o.key === filter.only)!.hint}</p>}
                  <Split key={by} groups={groups} by={by} active={filter && 'by' in filter ? filter.value : null} total={data.total.revenue} onPick={v => { setFilter(filter && 'by' in filter && filter.value === v ? null : { by, value: v }); setAll(false); }} />
                </div>
              )}

              {rows.length > 0 ? (
                <div className="mt-6 border-t border-gray-100 pt-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="mr-auto text-sm text-gray-600"><b className="text-[15px] text-gray-900">{plural(list.length, 'Fahrt', 'Fahrten')}</b>{narrowed && <>, {money(listSum.revenue)}{listSum.given > 0.004 && <span title={GIVEN_HINT}> (abgegeben {money(listSum.given)})</span>}, uns bleibt {money(listSum.net)}
                      <button type="button" onClick={() => { setFilter(null); setText(''); }} className="ml-2 inline-flex items-center gap-1 rounded-md bg-gray-100 px-2 py-1 text-xs font-semibold text-gray-700 hover:bg-gray-200">{filter ? ('only' in filter ? ONLY.find(o => o.key === filter.only)!.label(listSum.count).replace(/^\d+ /, '') : filter.value) : 'Suche'}<X size={12} aria-label="Filter entfernen" /></button></>}</p>
                    <label className="relative"><span className="sr-only">Fahrten durchsuchen</span><Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden />
                      <input value={text} onChange={e => { setText(e.target.value); setAll(false); }} placeholder="Name, Straße, Nummer" className="h-9 w-40 rounded-lg pl-8 pr-2 text-[13px] ring-1 ring-inset ring-gray-200 placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-primary-500" /></label>
                    <label><span className="sr-only">Sortieren</span><select value={sort} onChange={e => setSort(e.target.value as Sort)} className="h-9 w-32 rounded-lg bg-white px-2 text-[13px] font-medium text-gray-700 ring-1 ring-inset ring-gray-200 focus:outline-none focus:ring-2 focus:ring-primary-500">
                      <option value="time">Nach Uhrzeit</option><option value="price">Nach Preis</option><option value="net">Nach „Uns bleibt“</option></select></label>
                    <button type="button" onClick={() => exportCsv(list, `Tagesarchiv_${from}${single ? '' : `_${to}`}`)} title="Gezeigte Fahrten als Excel-Tabelle (CSV) speichern" className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-3 text-[13px] font-semibold text-gray-700 ring-1 ring-inset ring-gray-200 hover:bg-gray-50"><Download size={14} aria-hidden /> Excel</button>
                  </div>
                  {list.length ? <ul className="mt-2 divide-y divide-gray-100">{shown.map(r => <RideRow key={r.key} r={r} mode={mode} single={single} cs={data.cost_settings} open={open === r.key} onToggle={() => setOpen(open === r.key ? null : r.key)} onOpenBooking={onOpenBooking} />)}</ul>
                    : <p className="py-6 text-center text-sm text-gray-500">Keine Fahrt passt dazu.</p>}
                  {(short || (all && list.length > LIST + 2)) && <button type="button" onClick={() => setAll(v => !v)} className="mt-2 h-10 w-full rounded-lg bg-gray-50 text-[13px] font-semibold text-primary-700 hover:bg-gray-100">{all ? 'Weniger anzeigen' : `Alle ${list.length} Fahrten anzeigen`}</button>}
                </div>
              ) : <p className="mt-6 rounded-xl bg-gray-50 py-8 text-center text-sm text-gray-600">{mode === 'booked' ? 'In dieser Zeit kam keine Buchung herein.' : 'In dieser Zeit gibt es keine Fahrt.'}</p>}
              {!data.calendar_enabled && <p className="mt-4 text-xs text-amber-800">Kalender-Fahrten sind in der Statistik ausgeschaltet und hier nicht enthalten.</p>}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

/** Monat mit Umsatz je Tag, je dunkler desto mehr */
function Month({ month, days, from, to, today, last, pick, onMonth, onDay, arrow }: {
  month: string; days: Record<string, Agg>; from: string; to: string; today: string; last: string; pick: string | null; onMonth: (m: string) => void; onDay: (d: string, shift: boolean) => void; arrow: string;
}) {
  const first = `${month}-01`, count = +monthEnd(month).slice(8), lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const list = Array.from({ length: count }, (_, i) => addDays(first, i)), max = Math.max(1, ...list.map(d => days[d]?.revenue || 0));
  const total = list.reduce((a, d) => ({ count: a.count + (days[d]?.count || 0), revenue: a.revenue + (days[d]?.revenue || 0) }), { count: 0, revenue: 0 });
  return (
    <div>
      <div className="flex items-center justify-between">
        <button type="button" onClick={() => onMonth(shiftMonth(month, -1))} className={arrow} aria-label="Monat davor"><ChevronLeft size={18} /></button>
        <p className="text-center text-sm font-bold text-gray-900">{MONTHS[+month.slice(5) - 1]} {month.slice(0, 4)}<span className="block text-xs font-normal tabular-nums text-gray-600">{plural(total.count, 'Fahrt', 'Fahrten')}, {euro(total.revenue)}</span></p>
        <button type="button" onClick={() => onMonth(shiftMonth(month, 1))} disabled={monthEnd(month) >= last} className={arrow} aria-label="Monat danach"><ChevronRight size={18} /></button>
      </div>
      <div className="mt-2 grid grid-cols-7 gap-1 text-center text-[11px] text-gray-500" aria-hidden>{['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(d => <span key={d}>{d}</span>)}</div>
      <div className="mt-1 grid grid-cols-7 gap-1">
        {Array.from({ length: lead }, (_, i) => <span key={`l${i}`} />)}
        {list.map(d => {
          const a = days[d], level = a?.revenue ? Math.max(1, Math.ceil((a.revenue / max) * 5)) : 0, on = pick && pick !== 'start' ? d === pick : !pick && d >= from && d <= to;
          return (
            <button key={d} type="button" disabled={d > last} onClick={e => onDay(d, e.shiftKey)} aria-pressed={on} aria-current={d === today ? 'date' : undefined}
              title={a?.count ? `${plural(a.count, 'Fahrt', 'Fahrten')}, ${money(a.revenue)}` : undefined}
              aria-label={`${dayLabel(d, { weekday: 'long', day: 'numeric', month: 'long' })}${a?.count ? `: ${plural(a.count, 'Fahrt', 'Fahrten')}, ${euro(a.revenue)}` : ''}`}
              className={cn('flex h-11 flex-col items-center justify-center rounded-lg text-gray-900 tabular-nums transition-shadow disabled:text-gray-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', HEAT[level], on ? (d === from || d === to || pick ? 'ring-2 ring-gold-400 ring-offset-1' : 'ring-1 ring-gold-400') : 'enabled:hover:ring-2 enabled:hover:ring-primary-300')}>
              <span className={cn('text-[13px] leading-none', d === today ? 'font-extrabold underline underline-offset-2' : 'font-semibold')}>{+d.slice(8)}</span>
              {!!a?.revenue && <span className="mt-1 text-[10px] leading-none">{num(Math.round(a.revenue))}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Vom Umsatz bis zu dem, was bleibt: Balken und Rechnung Zeile für Zeile */
function Money({ data }: { data: Data }) {
  const [hot, setHot] = useState<string | null>(null);
  const n = data.total.net, cs = data.cost_settings, revenue = data.total.revenue, share = (v: number) => (revenue > 0 ? Math.round((v / revenue) * 100) : 0);
  const { given = 0, given_count = 0 } = data.total;
  const parts = [
    { key: 'driver', label: 'Fahreranteil', value: n.driver, note: `${num(cs.driver_pct, 1)} % vom Preis${n.partner_rides ? `, ${cs.partners[0] || 'Partner'} ohne Anteil (${plural(n.partner_rides, 'Fahrt', 'Fahrten')})` : ''}` },
    { key: 'fuel', label: 'Diesel', value: n.fuel, note: `${num(n.km)} km mit Leerfahrt, ${num(cs.l_per_100km, 2)}\u00a0L/100\u00a0km, ${num(cs.eur_per_l, 3)}\u00a0€/L` },
  ];
  const line = (key: string, label: string, value: string, note: React.ReactNode, strong?: boolean) => (
    <tr key={key} onPointerEnter={() => setHot(key)} onPointerLeave={() => setHot(null)} className={cn('align-baseline', hot === key && 'bg-gray-50')}>
      <th scope="row" className={cn('whitespace-nowrap py-1.5 pr-3 text-left', strong ? 'font-bold text-gray-900' : 'font-medium text-gray-700')}><span className="mr-2 inline-block h-2.5 w-2.5 rounded-sm" style={{ background: COLOR[key as keyof typeof COLOR] || 'transparent' }} aria-hidden />{label}{note && <span className="ml-[18px] block whitespace-normal text-xs font-normal text-gray-600 sm:hidden">{note}</span>}</th>
      <td className="hidden py-1.5 pr-3 text-[13px] text-gray-600 sm:table-cell">{note}</td>
      <td className={cn('whitespace-nowrap py-1.5 text-right tabular-nums', strong ? 'font-bold text-gray-900' : 'font-medium text-gray-900')}>{value}</td>
    </tr>
  );
  const bar = [{ key: 'net', label: 'Uns bleibt', value: Math.max(0, n.net) }, ...parts];
  return (
    <div className="min-w-0">
      <dl className="flex flex-wrap items-end gap-x-6 gap-y-3 sm:gap-x-8">
        <div><dt className="text-[13px] text-gray-600">Umsatz</dt><dd className="text-2xl font-bold tabular-nums tracking-tight sm:text-3xl text-gray-900">{money(revenue)}</dd></div>
        <div><dt className="text-[13px] text-gray-600">Uns bleibt</dt><dd className={cn('text-2xl font-bold tabular-nums tracking-tight sm:text-3xl', n.net < 0 ? 'text-red-700' : 'text-emerald-700')}>{money(n.net)}</dd></div>
        {given > 0 && <div title={GIVEN_HINT}><dt className="text-[13px] text-gray-600">Abgegeben</dt><dd className="text-2xl font-bold tabular-nums tracking-tight text-gray-500 sm:text-3xl">{money(given)}</dd></div>}
        <div className="text-[13px] leading-snug text-gray-600">{plural(data.total.count, 'Fahrt', 'Fahrten')}{given_count > 0 && `, ${given_count} davon abgegeben`}{n.rides > 0 && <><br />je Fahrt bleiben {money(n.net / n.rides)}</>}</div>
      </dl>
      {revenue > 0 && (
        <div className="mt-4 flex h-9 gap-[2px] overflow-hidden rounded-lg" role="img" aria-label={bar.map(p => `${p.label} ${share(p.value)} %`).join(', ')}>
          {bar.filter(p => p.value > 0).map(p => <span key={p.key} onPointerEnter={() => setHot(p.key)} onPointerLeave={() => setHot(null)} title={`${p.label}: ${money(p.value)}`} className={cn('flex min-w-[3px] items-center justify-center overflow-hidden text-xs font-bold tabular-nums transition-opacity', p.key === 'fuel' ? 'text-gray-950' : 'text-white', hot && hot !== p.key && 'opacity-40')} style={{ flex: `${p.value} 1 0`, background: COLOR[p.key as keyof typeof COLOR] }}>{share(p.value) >= 8 && `${share(p.value)} %`}</span>)}
        </div>
      )}
      <table className="mt-3 w-full text-sm">
        <tbody>
          {line('revenue', 'Umsatz', money(revenue), data.calendar.count ? <>Buchungen {data.web.count} für {money(data.web.revenue)}, Kalender {data.calendar.count} für {money(data.calendar.revenue)}</> : 'nur Buchungen, keine Kalender-Fahrten')}
          {parts.map(p => line(p.key, p.label, `− ${money(p.value)}`, p.note))}
        </tbody>
        <tbody className="border-t border-gray-200">
          {line('net', 'Uns bleibt', money(n.net), 'ohne Abzug der MwSt', true)}
          {!!n.fixed && line('fixed', 'Fixkosten', `− ${money(n.fixed)}`, `anteilig: ${cs.fixed_monthly.map(f => f.name).filter(Boolean).join(', ') || 'monatlich'}`)}
          {!!n.fixed && line('after', 'Nach Fixkosten', money(n.after_fixed ?? 0), '', true)}
        </tbody>
      </table>
    </div>
  );
}

function Compare({ data, onDay, onRange }: { data: Data; onDay: (d: string) => void; onRange: (a: string, b: string) => void }) {
  const { compare: c, prev, total } = data, until = c?.until ?? prev?.until;
  const weekday = dayLabel(data.from, { weekday: 'long' });
  const rows: Array<{ label: string; sub?: string; was: number; now: number; count: number; show: (n: number) => string; go?: () => void }> = c ? [
    { label: 'Tag davor', sub: dayLabel(addDays(data.from, -1), { weekday: 'short', day: '2-digit', month: '2-digit' }), was: c.day_before.revenue, now: total.revenue, count: c.day_before.count, show: euro, go: () => onDay(addDays(data.from, -1)) },
    { label: `${weekday} davor`, sub: dayLabel(addDays(data.from, -7), { day: '2-digit', month: '2-digit' }), was: c.week_before.revenue, now: total.revenue, count: c.week_before.count, show: euro, go: () => onDay(addDays(data.from, -7)) },
    { label: 'Schnitt', sub: `letzte 4 ${weekday}e`, was: c.weekday_avg.revenue, now: total.revenue, count: c.weekday_avg.count, show: euro },
  ] : prev ? [
    { label: 'Umsatz', was: prev.total.revenue, now: total.revenue, count: prev.total.count, show: euro },
    { label: 'Uns bleibt', was: prev.total.net, now: total.net.net, count: 0, show: euro },
    { label: 'Je Fahrt', sub: 'Preis', was: prev.total.count ? (prev.total.revenue + (prev.total.given || 0)) / prev.total.count : 0, now: total.count ? (total.revenue + (total.given || 0)) / total.count : 0, count: 0, show: euro },
  ] : [];
  if (!rows.length) return null;
  return (
    <div className="min-w-0 xl:border-l xl:border-gray-100 xl:pl-6">
      <p className="text-[13px] font-semibold text-gray-900">Vergleich{prev && !c && <> mit <button type="button" onClick={() => onRange(prev.from, prev.to)} className="text-primary-600 hover:underline">{dm(prev.from)} bis {dm(prev.to)}</button></>}</p>
      {until && <p className="text-xs text-gray-600">Heute läuft noch, darum jeweils nur bis {until} Uhr.</p>}
      <ul className="mt-1.5 divide-y divide-gray-100">
        {rows.map(r => {
          const pct = r.was > 0 ? Math.round(((r.now - r.was) / r.was) * 100) : null;
          const body = <>
            <span className="min-w-0 flex-1 text-left"><span className="block text-sm font-medium text-gray-900">{r.label}</span>{r.sub && <span className="block text-xs text-gray-600">{r.sub}</span>}</span>
            <span className="text-right tabular-nums"><span className="block text-sm font-semibold text-gray-900">{r.show(r.was)}</span>{r.count > 0 && <span className="block text-xs text-gray-600">{num(r.count, 1)} {r.count === 1 ? 'Fahrt' : 'Fahrten'}</span>}</span>
            <span className={cn('w-16 shrink-0 text-right text-sm font-bold tabular-nums', pct === null || pct === 0 ? 'text-gray-500' : pct > 0 ? 'text-emerald-700' : 'text-red-700')}>{pct === null ? '–' : `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${num(Math.abs(pct))} %`}</span>
          </>;
          return <li key={r.label}>{r.go ? <button type="button" onClick={r.go} title="Diesen Tag öffnen" className="flex w-full items-center gap-3 rounded-lg py-2 hover:bg-gray-50">{body}</button> : <div className="flex items-center gap-3 py-2">{body}</div>}</li>;
        })}
      </ul>
    </div>
  );
}

/** Aufteilung nach Herkunft, Fahrer oder Zahlung; antippen filtert die Fahrten darunter */
function Split({ groups, by, active, total, onPick }: { groups: Array<{ value: string; count: number; revenue: number; given: number; driver: number; net: number; noShare: string | null }>; by: By; active: string | null; total: number; onPick: (v: string) => void }) {
  const [all, setAll] = useState(false);
  const short = !all && groups.length > GROUPS + 1;
  const max = Math.max(1, ...groups.map(g => g.revenue)), cols = 'grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 sm:grid-cols-[minmax(0,180px)_minmax(0,1fr)_64px_96px_110px]';
  return (
    <div className="mt-3">
      <div className={cn(cols, 'px-2 text-xs text-gray-600')} aria-hidden><span>{BY.find(b => b[0] === by)![1]}</span><span className="hidden sm:block" /><span className="hidden text-right sm:block">Fahrten</span><span className="text-right">Umsatz</span><span className="w-20 text-right sm:w-auto">{by === 'driver' ? 'Fahreranteil' : 'Uns bleibt'}</span></div>
      <ul className="mt-1">
        {(short ? groups.filter((g, i) => i < GROUPS || g.value === active) : groups).map(g => (
          <li key={g.value}><button type="button" aria-pressed={active === g.value} onClick={() => onPick(g.value)} title="Nur diese Fahrten zeigen"
            className={cn(cols, 'min-h-[38px] w-full rounded-lg px-2 text-left text-sm tabular-nums hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', active === g.value && 'bg-primary-50 hover:bg-primary-50', active && active !== g.value && 'opacity-60')}>
            <span className="truncate font-medium text-gray-900">{g.value}<span className="ml-1.5 text-xs font-normal text-gray-600 sm:hidden">{g.count}</span></span>
            <span className="hidden h-2.5 sm:block" aria-hidden>{groups.length > 1 && <span className="block h-full rounded-r" style={{ width: `${(g.revenue / max) * 100}%`, background: COLOR.driver }} />}</span>
            <span className="hidden text-right text-gray-700 sm:block">{g.count}</span>
            <span className="text-right font-semibold text-gray-900" title={total > 0 ? `${Math.round((g.revenue / total) * 100)} % vom Umsatz` : undefined}>{g.revenue || !g.given ? money(g.revenue) : <span title={GIVEN_HINT} className="font-normal text-gray-500">{money(g.given)}</span>}</span>
            <span className="w-20 text-right text-gray-700 sm:w-auto">{by === 'driver' ? (g.driver > 0 ? money(g.driver) : <span className="text-[13px] text-gray-600">{g.noShare || '–'}</span>) : money(g.net)}</span>
          </button></li>
        ))}
      </ul>
      {groups.length > GROUPS + 1 && <button type="button" onClick={() => setAll(v => !v)} className="mt-1 h-9 rounded-lg px-2 text-[13px] font-semibold text-primary-600 hover:underline">{all ? 'Weniger anzeigen' : `${groups.length - GROUPS} weitere anzeigen`}</button>}
    </div>
  );
}

function RideRow({ r, mode, single, cs, open, onToggle, onOpenBooking }: { r: Row; mode: Mode; single: boolean; cs: Data['cost_settings']; open: boolean; onToggle: () => void; onOpenBooking: (id: number) => void }) {
  const at = mode === 'booked' ? r.booked : r.ride, c = r.costs;
  const calc: Array<[string, string]> = r.price === null ? [] : [
    ['Preis', `${r.estimated ? '~' : ''}${money(r.price)}`],
    ...(r.price - c.counted > 0.004 ? [[`Fremdfirma ${c.fremd_names.join(', ')}`, `− ${money(r.price - c.counted)}`] as [string, string]] : []),
    ...(c.fremd ? [] : [
      [c.driver > 0 ? `Fahreranteil ${num((c.driver / r.price) * 100)} %${c.no_driver ? ', kein Fahrer eingetragen' : ''}` : `Kein Fahreranteil${c.partner ? `, ${cs.partners[0] || 'Partner'} fuhr selbst` : ''}`, `− ${money(c.driver)}`] as [string, string],
      [c.km ? `Diesel für ${num(c.km, 1)} km${r.roundtrip ? ', Hin und Rück' : ''} mit Leerfahrt` : 'Diesel fehlt, Strecke nicht bekannt', `− ${money(c.fuel)}`] as [string, string],
    ]),
  ];
  return (
    <li>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-3 rounded-lg px-1 py-2.5 text-left hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
        <span className="w-12 shrink-0 text-sm font-bold tabular-nums text-gray-900">{hhmm(at)}{!single && <span className="block text-xs font-normal text-gray-600">{dm(at)}</span>}</span>
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-sm font-semibold text-gray-900 sm:line-clamp-1">{r.name}{r.company && <span className="font-normal text-gray-600">, {r.company}</span>}</span>
          <span className="line-clamp-2 text-[13px] text-gray-600 sm:line-clamp-1">{place(r.from)} → {place(r.to)}{r.roundtrip && ', Hin und Rück'}</span>
        </span>
        <span className="hidden w-36 shrink-0 text-[13px] text-gray-600 md:block"><span className="block truncate">{r.driver}</span><span className="block truncate">{r.source === 'Kalender' ? 'Kalender' : r.pay}</span></span>
        <span className="w-24 shrink-0 text-right tabular-nums">
          <span className="block text-sm font-bold text-gray-900">{r.price === null ? <span className="text-amber-800">ohne Preis</span> : `${r.estimated ? '~' : ''}${money(r.price)}`}</span>
          {r.price !== null && <span className={cn('block text-[13px]', c.fremd ? 'text-gray-600' : 'text-emerald-700')}>{c.fremd ? 'abgegeben' : `uns ${money(c.net)}`}</span>}
        </span>
        <ChevronDown size={16} className={cn('shrink-0 text-gray-400 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div className="mb-3 grid gap-4 rounded-xl bg-gray-50 p-4 text-[13px] sm:ml-14 sm:grid-cols-2">
          <dl className="space-y-1 text-gray-700">
            <div><dt className="sr-only">Von</dt><dd>{r.from || 'Abholort nicht bekannt'}</dd></div>
            <div><dt className="sr-only">Nach</dt><dd>nach {r.to || 'Ziel nicht bekannt'}</dd></div>
            <div className="pt-1"><dt className="inline">Fahrt </dt><dd className="inline font-medium text-gray-900">{dayLabel(r.ride.slice(0, 10), { weekday: 'short', day: '2-digit', month: '2-digit' })} {hhmm(r.ride)}</dd>{r.vehicle && <dd className="inline">, {VEHICLE[r.vehicle] || r.vehicle}</dd>}</div>
            <div><dt className="inline">{r.id ? 'Gebucht ' : 'Eingetragen '}</dt><dd className="inline font-medium text-gray-900">{dm(r.booked)} {hhmm(r.booked)}</dd><dd className="inline">, {r.source}{r.no && `, ${r.no}`}</dd></div>
            <div><dt className="inline">Fahrer </dt><dd className="inline font-medium text-gray-900">{r.driver}</dd></div>
          </dl>
          <div>
            {calc.length ? <table className="w-full tabular-nums"><tbody>{calc.map(([label, value]) => <tr key={label}><td className="py-0.5 pr-2 text-gray-700">{label}</td><td className="whitespace-nowrap text-right text-gray-900">{value}</td></tr>)}
              <tr className="border-t border-gray-200 font-bold"><td className="pt-1.5 text-gray-900">{c.fremd ? 'Abgegeben, zählt nicht im Umsatz' : 'Uns bleibt'}</td><td className="whitespace-nowrap pt-1.5 text-right text-gray-900">{money(c.net)}</td></tr></tbody></table>
              : <p className="text-gray-700">Im Termin steht kein Preis, deshalb zählt die Fahrt weder im Umsatz noch in „Uns bleibt“.</p>}
            {r.id && <button type="button" onClick={() => onOpenBooking(r.id!)} className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-3 font-semibold text-primary-700 ring-1 ring-inset ring-gray-200 hover:bg-gray-100"><ExternalLink size={14} aria-hidden /> Buchung öffnen</button>}
          </div>
        </div>
      )}
    </li>
  );
}
