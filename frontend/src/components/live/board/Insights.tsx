'use client';

// Auswertung: Kennzahlen mit Vorzeitraum, Trichter, Verlauf (Stunde, Tag, Woche) und Tabellen nach Herkunft, Suchwort, Strecke, Seite, Gerät, Land.
import { Fragment, useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { euro } from '../../dashboard/cockpit/model';
import { FOCUS, Segmented, SWIPE } from '../../bookings/parts';
import { CARD, STAGE_FILL } from './bits';
import { countryName, dayOf, flag, pageName, type Range, type Slice, type StageNo, type Stats } from './model';

const BEFORE: Record<Range, string> = { today: 'dün bu saate kadar', '7d': 'önceki 7 gün', '30d': 'önceki 30 gün' };
const DAYS = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];
/** Ein Blau, hell → dunkel (Menge) */
const HEAT = ['#f3f4f6', '#d6e4f5', '#a9c3e6', '#6b9ad6', '#3568b0', '#1a365d'];
const n = (v: number) => v.toLocaleString('de-DE');
const pct = (a: number, b: number, digits = 0) => (b ? `%${((a / b) * 100).toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits })}` : '–');

function Change({ now, was, down }: { now: number; was: number; down?: boolean }) {
  if (!was) return null;
  const c = Math.round(((now - was) / was) * 100);
  if (!c) return <span className="text-gray-600">değişmedi</span>;
  return <span className={cn('font-semibold', (c > 0) !== !!down ? 'text-emerald-700' : 'text-red-700')}>{c > 0 ? '+' : '−'}{n(Math.abs(c))} %</span>;
}

function Bars({ data }: { data: Array<{ label: string; long: string; sessions: number; booked: number }> }) {
  const [over, setOver] = useState<number | null>(null), max = Math.max(4, ...data.map(d => d.sessions)), H = 130, step = Math.ceil(data.length / 12), d = over === null ? null : data[over];
  return (
    <div>
      <p className="min-h-[20px] text-sm text-gray-600" aria-live="polite">{d ? <><b className="text-gray-900">{d.long}</b>: {n(d.sessions)} ziyaret, {n(d.booked)} rezervasyon</> : `En yoğunu: ${data.reduce((a, b) => (b.sessions > a.sessions ? b : a)).long}, ${n(Math.max(...data.map(x => x.sessions)))} ziyaret`}</p>
      <div className="mt-2 grid" style={{ gridTemplateColumns: `repeat(${data.length}, minmax(0, 1fr))` }} onMouseLeave={() => setOver(null)}>
        {data.map((x, i) => (
          <button type="button" key={i} aria-label={`${x.long}: ${x.sessions} ziyaret, ${x.booked} rezervasyon`} onMouseEnter={() => setOver(i)} onFocus={() => setOver(i)} onClick={() => setOver(i)} className={cn('rounded-md pt-1 hover:bg-gray-100', over === i && 'bg-gray-100', FOCUS)}>
            <span className="relative mx-auto block w-full max-w-[26px]" style={{ height: H + 16 }}>
              {x.booked > 0 && <span className="absolute left-1/2 grid h-4 min-w-[16px] -translate-x-1/2 place-items-center rounded-full bg-emerald-600 px-1 text-[10px] font-bold leading-none text-white" style={{ bottom: Math.round((x.sessions / max) * H) + 2 }}>{x.booked}</span>}
              <span className="absolute inset-x-px bottom-0 rounded-t-[4px] bg-[#3568b0]" style={{ height: x.sessions ? Math.max(3, Math.round((x.sessions / max) * H)) : 0 }} />
            </span>
            <span className={cn('block whitespace-nowrap border-t border-gray-200 pt-1 text-center text-[11px] tabular-nums text-gray-600', i % step !== 0 && 'invisible')}>{x.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Week({ data }: { data: number[][] }) {
  const [at, setAt] = useState<[number, number] | null>(null), max = Math.max(1, ...data.flat()), level = (v: number) => (v === 0 ? 0 : Math.min(5, 1 + Math.floor((v / max) * 4.99)));
  let top: [number, number] = [0, 0]; data.forEach((row, d) => row.forEach((v, h) => { if (v > data[top[0]][top[1]]) top = [d, h]; }));
  const [d, h] = at || top;
  return (
    <div>
      <p className="min-h-[20px] text-sm text-gray-600" aria-live="polite">{at ? '' : 'En yoğunu: '}<b className="text-gray-900">{DAYS[d]} {String(h).padStart(2, '0')}:00</b>, {n(data[d][h])} ziyaret</p>
      <div className={SWIPE}><div className="mt-2 grid min-w-[560px] grid-cols-[34px_repeat(24,minmax(0,1fr))] gap-[2px]" onMouseLeave={() => setAt(null)}>
        {data.map((row, i) => <Fragment key={i}><span className="self-center text-xs text-gray-600">{DAYS[i]}</span>{row.map((v, j) => <button type="button" key={j} tabIndex={-1} aria-label={`${DAYS[i]} ${j}:00, ${v} ziyaret`} onMouseEnter={() => setAt([i, j])} onClick={() => setAt([i, j])} className="h-6 rounded-[4px] hover:ring-2 hover:ring-gold-400" style={{ background: HEAT[level(v)] }} />)}</Fragment>)}
        <span />{Array.from({ length: 24 }, (_, j) => <span key={j} className={cn('text-center text-[11px] tabular-nums text-gray-600', j % 3 && 'invisible')}>{j}</span>)}
      </div></div>
      <p className="mt-2 flex items-center gap-1 text-xs text-gray-600">Az{HEAT.map(c => <span key={c} className="h-3 w-5 rounded-[3px]" style={{ background: c }} aria-hidden />)}Çok</p>
    </div>
  );
}

type Tab = 'sources' | 'keywords' | 'routes' | 'pages' | 'devices' | 'countries';
const TABS: Array<[Tab, string]> = [['sources', 'Kaynak'], ['keywords', 'Arama kelimesi'], ['routes', 'Güzergâh'], ['pages', 'Sayfa'], ['devices', 'Cihaz'], ['countries', 'Ülke']];
type Line = { key: string; label: string; count: number; prices?: number; booked?: number; revenue?: number; before?: number };
function lines(s: Stats, tab: Tab): Line[] {
  const of = (list: Slice[], label: (k: string) => string): Line[] => list.map(x => ({ key: x.key, label: label(x.key), count: x.sessions, prices: x.prices, booked: x.booked, revenue: x.revenue, before: x.before }));
  if (tab === 'routes') return s.routes.map(r => ({ key: `${r.from}|${r.to}`, label: `${r.from} → ${r.to}`, count: r.sessions, booked: r.booked }));
  if (tab === 'pages') return s.pages.map(p => ({ key: p.path, label: pageName(p.path), count: p.views }));
  if (tab === 'devices') return of(s.devices, k => ({ mobile: 'Telefon', desktop: 'Bilgisayar', tablet: 'Tablet' } as Record<string, string>)[k] || k);
  if (tab === 'countries') return of(s.countries, k => `${flag(k)} ${countryName(k)}`);
  return of(s[tab], k => k);
}
function Table({ s, tab }: { s: Stats; tab: Tab }) {
  const [all, setAll] = useState(false), list = lines(s, tab), max = Math.max(1, ...list.map(l => l.count)), total = list.reduce((a, l) => a + l.count, 0), has = (k: keyof Line) => list.some(l => l[k] !== undefined);
  if (!list.length) return <p className="py-8 text-center text-sm text-gray-600">{tab === 'keywords' ? 'Bu dönemde arama kelimesi gelmedi. Kelimeler Google Ads bağlantısındaki ekten okunur.' : 'Bu dönemde veri yok.'}</p>;
  return (
    <>
      <div className="overflow-x-auto"><table className="w-full min-w-[520px] text-sm">
        <thead><tr className="text-left text-xs font-semibold text-gray-600"><th className="pb-2 pr-3 font-semibold">{TABS.find(t => t[0] === tab)![1]}</th><th className="pb-2 pr-3 text-right font-semibold">{tab === 'pages' ? 'Görüntüleme' : 'Ziyaret'}</th>{has('before') && s.range !== 'today' && <th className="pb-2 pr-3 text-right font-semibold">Değişim</th>}{has('prices') && <th className="pb-2 pr-3 text-right font-semibold">Fiyat gördü</th>}{has('booked') && <><th className="pb-2 pr-3 text-right font-semibold">Rezervasyon</th><th className="pb-2 pr-3 text-right font-semibold">Dönüşüm</th></>}{has('revenue') && <th className="pb-2 text-right font-semibold">Ciro</th>}</tr></thead>
        <tbody>{(all ? list : list.slice(0, 8)).map(l => (
          <tr key={l.key} className="border-t border-gray-100">
            <td className="w-[40%] max-w-[280px] py-2 pr-3"><span className="block truncate text-gray-900" title={l.key}>{l.label}</span><span className="mt-1 block h-1.5 rounded-full bg-gray-100"><span className="block h-full rounded-full bg-[#3568b0]" style={{ width: `${(l.count / max) * 100}%` }} /></span></td>
            <td className="py-2 pr-3 text-right tabular-nums text-gray-900"><b>{n(l.count)}</b> <span className="text-gray-600">{pct(l.count, total)}</span></td>
            {has('before') && s.range !== 'today' && <td className="py-2 pr-3 text-right tabular-nums">{l.before ? <Change now={l.count} was={l.before} /> : <span className="text-gray-600">yeni</span>}</td>}
            {has('prices') && <td className="py-2 pr-3 text-right tabular-nums text-gray-700">{pct(l.prices || 0, l.count)}</td>}
            {has('booked') && <><td className={cn('py-2 pr-3 text-right tabular-nums', l.booked ? 'font-bold text-emerald-700' : 'text-gray-600')}>{n(l.booked || 0)}</td><td className="py-2 pr-3 text-right tabular-nums text-gray-700">{pct(l.booked || 0, l.count, 1)}</td></>}
            {has('revenue') && <td className="py-2 text-right tabular-nums text-gray-900">{l.revenue ? euro(l.revenue) : '–'}</td>}
          </tr>
        ))}</tbody>
      </table></div>
      {list.length > 8 && <button type="button" onClick={() => setAll(v => !v)} className={cn('mt-1 min-h-[40px] rounded-lg px-2 text-sm font-semibold text-primary-700 hover:bg-gray-50', FOCUS)}>{all ? 'Daha az göster' : `Hepsini göster (${list.length})`}</button>}
    </>
  );
}

export default function Insights({ load }: { load: (r: Range) => Promise<Stats> }) {
  const [range, setRange] = useState<Range>('7d'), [s, setS] = useState<Stats | null>(null), [error, setError] = useState(false), [chart, setChart] = useState<'day' | 'hour' | 'week'>('day'), [tab, setTab] = useState<Tab>('sources'), [again, setAgain] = useState(0);
  useEffect(() => { let on = true; setError(false); void load(range).then(d => { if (on) setS(d); }, () => { if (on) setError(true); }); return () => { on = false; }; }, [load, range, again]);
  useEffect(() => { if (range !== 'today') return; const t = setInterval(() => setAgain(a => a + 1), 120_000); return () => clearInterval(t); }, [range]);
  const t = s?.totals, b = s?.before, view = s?.range === 'today' && chart === 'day' ? 'hour' : chart, busy = !!s && s.range !== range;
  const funnel: Array<[StageNo, string, number, number]> = t && b ? [[1, 'Ziyaret', t.sessions, b.sessions], [2, 'Fiyat gördü', t.prices, b.prices], [3, 'Formu açtı', t.form, b.form], [4, 'Rezervasyon', t.bookings, b.bookings]] : [];
  return (
    <section aria-label="İstatistik" className={cn(CARD, 'overflow-hidden')}>
      <header className="flex flex-wrap items-center gap-3 px-4 py-3"><h2 className="text-base font-bold text-gray-900">İstatistik</h2><span className="mr-auto text-sm text-gray-600">Karşılaştırma: {BEFORE[range]}</span><Segmented label="Dönem" value={range} onChange={setRange} options={[['today', 'Bugün'], ['7d', '7 gün'], ['30d', '30 gün']]} /></header>
      {error && <p className="border-t border-gray-100 px-4 py-4 text-sm text-red-700">İstatistik yüklenemedi. <button type="button" onClick={() => setAgain(a => a + 1)} className="font-semibold underline">Tekrar dene</button></p>}
      {!s && !error && <div className="grid gap-3 border-t border-gray-100 p-4 sm:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <span key={i} className="h-16 animate-pulse rounded-xl bg-gray-100 motion-reduce:animate-none" />)}</div>}
      {s && t && b && (
        <div className={cn('border-t border-gray-100 transition-opacity', busy && 'opacity-50')}>
          <dl className="grid grid-cols-2 gap-px bg-gray-100 sm:grid-cols-3 xl:grid-cols-6">
            {([
              ['Ziyaret', n(t.sessions), <Change key="a" now={t.sessions} was={b.sessions} />], ['Tekil ziyaretçi', n(t.visitors), <Change key="b" now={t.visitors} was={b.visitors} />], ['Sayfa görüntüleme', n(t.pages), <Change key="c" now={t.pages} was={b.pages} />],
              ['Hemen çıkan', pct(t.bounces, t.sessions), <span key="d" className="text-gray-600">önce {pct(b.bounces, b.sessions)}</span>], ['Dönüşüm', pct(t.bookings, t.sessions, 1), <span key="e" className="text-gray-600">önce {pct(b.bookings, b.sessions, 1)}</span>], ['Site cirosu', euro(t.revenue), <Change key="f" now={t.revenue} was={b.revenue} />],
            ] as const).map(([label, value, sub]) => <div key={label} className="bg-white px-4 py-3"><dt className="text-sm text-gray-600">{label}</dt><dd className="mt-0.5 text-2xl font-bold tracking-tight text-gray-900">{value}</dd><dd className="text-sm">{sub}</dd></div>)}
          </dl>
          <div className="grid gap-6 border-t border-gray-100 p-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-gray-900">Nerede kayboluyorlar?</h3>
              <ol className="mt-3 space-y-3">{funnel.map(([no, label, v, was], i) => { const up = funnel[i - 1]; return (
                <li key={no}><p className="flex items-baseline gap-2 text-sm"><span className="font-semibold text-gray-900">{label}</span><span className="text-gray-600">{up ? `${pct(v, up[2])} devam etti, önce ${pct(was, up[3])}` : ''}</span><b className="ml-auto tabular-nums text-gray-900">{n(v)}</b></p><span className="mt-1 block h-3 rounded-[4px] bg-gray-100"><span className={cn('block h-full rounded-[4px]', STAGE_FILL[no])} style={{ width: `${t.sessions ? Math.max(v ? 1 : 0, Math.min(100, (v / t.sessions) * 100)) : 0}%` }} /></span></li>); })}</ol>
              {s.all_bookings !== t.bookings && <p className="mt-3 text-sm text-gray-600">Burada yalnızca siteden gelenler sayılır. Telefon, firma ve takvim dahil toplam {n(s.all_bookings)} rezervasyon.</p>}
            </div>
            <div className="min-w-0">
              <div className="mb-1 flex flex-wrap items-center gap-2"><h3 className="mr-auto text-sm font-bold text-gray-900">Ne zaman geliyorlar?</h3><Segmented label="Görünüm" value={view} onChange={setChart} options={s.range === 'today' ? [['hour', 'Saat']] : [['day', 'Gün'], ['hour', 'Saat'], ['week', 'Hafta']]} /></div>
              {view === 'week' ? <Week data={s.week} /> : <Bars key={view} data={view === 'hour' ? s.hours.map((h, i) => ({ label: String(i), long: `${String(i).padStart(2, '0')}:00–${String((i + 1) % 24).padStart(2, '0')}:00`, ...h })) : s.days.map(x => ({ label: dayOf(x.date, { day: 'numeric', month: 'numeric' }), long: dayOf(x.date, { weekday: 'long', day: 'numeric', month: 'long' }), sessions: x.sessions, booked: x.booked }))} />}
              <p className="mt-2 flex flex-wrap gap-x-4 text-xs text-gray-600">{view !== 'week' && <><span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#3568b0]" aria-hidden />ziyaret</span><span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-emerald-600" aria-hidden />rezervasyon yapan ziyaret</span></>}</p>
            </div>
          </div>
          <div className="border-t border-gray-100 p-4"><div className="mb-3"><Segmented label="Dağılım" value={tab} onChange={setTab} options={TABS} /></div><Table key={tab} s={s} tab={tab} /></div>
        </div>
      )}
    </section>
  );
}
