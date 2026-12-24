'use client';

// Replay → Analiz: nerede, neden, kim. Her çubuk bir süzgeçtir; kartlar birbirini süzer (çapraz filtre).
import { ReactNode, useEffect, useMemo, useState } from 'react';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Lightbulb, Play } from 'lucide-react';
import { cn } from '@/lib/utils';
import api from '@/lib/api';
import { Segmented } from '../../bookings/parts';
import { AFTER, BANDS, countBy, Count, euro, Facet, Filters, issuesOf, lostValue, matcher, num, openedForm, pct, Row, sawPrices, share, toggle, valueLabel, WHY, Why } from './model';
import { Bar, BarProps } from './Records';
import { BarRow, CARD, Empty, FOCUS } from './ui';

type Compare = { days: number; current: Record<Key, number>; previous: Record<Key, number> };
type Key = 'visits' | 'prices' | 'forms' | 'booked';
type Props = BarProps & { onWatch: () => void; onIssue: (key: string) => void };

export default function Analysis({ onWatch, onIssue, ...bar }: Props) {
  const { board, rows, filters, setFilters } = bar;
  const by = (f: Facet) => board.rows.filter(matcher(filters, board.today, f));
  const card = { by, filters, setFilters, board }, own = useMemo(() => new Set(board.rows.filter(r => r.own).map(r => r.visitor)).size, [board]);
  return (
    <div className="space-y-4">
      <Bar {...bar} plain />
      {!rows.length ? <div className={CARD}><Empty title="Bu seçimde kayıt yok">Dönemi genişlet veya bir süzgeci kaldır.</Empty></div> : <>
        <Insights rows={rows} issues={board.issues} filters={filters} setFilters={setFilters} onIssue={onIssue} />
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-primary-800 px-5 py-3 text-white shadow-sm">
          <p className="text-sm text-primary-100">Bir çubuğa bas: diğer bütün kartlar ona göre süzülür.</p>
          <button type="button" onClick={onWatch} className="ml-auto inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-gold-400 px-4 text-sm font-bold text-primary-900 hover:bg-gold-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"><Play size={15} fill="currentColor" aria-hidden />Bu {num(rows.length)} kaydı izle</button>
        </div>
        <CompareRow filters={filters} own={own} />
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <div className="min-w-0 space-y-4">
            <FacetCard {...card} facet="spot" title="Tam nerede bıraktı?" hint="Sayfa, adım ve alan olarak. Sağdaki tutar: orada kaçan sipariş değeri." color="#dc2626" top={10} right="lost" />
            <RateCard {...card} facet="band" order={BANDS.map(b => b[0])} title="Hangi fiyatta alıyor?" hint="Fiyatı görenlerden kaçı rezervasyon yaptı" />
            <Heat {...card} />
            <TabCard {...card} title="Nereden geldi?" tabs={[['src', 'Kaynak'], ['campaign', 'Kampanya'], ['keyword', 'Anahtar kelime'], ['landing', 'Giriş sayfası']]} />
          </div>
          <div className="min-w-0 space-y-4">
            <FacetCard {...card} facet="why" title="Neden gitti?" hint="Kaydın sonundaki olaylardan çıkarılan olası sebep" color="#2b6cb0" top={14} right="lost" titleOf={v => WHY[v as Why]?.hint} />
            <FacetCard {...card} facet="after" title="Fiyattan kaç saniye sonra çıktı?" hint="Fiyatı görüp almayanlar" color="#e0a100" order={AFTER.map(b => b[0])} right="share" />
            <FacetCard {...card} facet="route" title="Hangi yollar kaçıyor?" hint="Aranan güzergâh ve kaçan değer" color="#2b6cb0" top={10} right="lost" />
            <TabCard {...card} title="Kim, hangi cihazda?" tabs={[['device', 'Cihaz'], ['browser', 'Tarayıcı'], ['person', 'Ziyaretçi'], ['country', 'Ülke'], ['lang', 'Dil'], ['variant', 'A/B']]} />
          </div>
        </div>
      </>}
    </div>
  );
}

type CardProps = { by: (f: Facet) => Row[]; filters: Filters; setFilters: (f: Filters) => void; board: BarProps['board'] };
const Panel = ({ title, hint, right, children, className }: { title: string; hint?: string; right?: ReactNode; children: ReactNode; className?: string }) => (
  <section aria-label={title} className={cn(CARD, 'min-w-0 p-4', className)}>
    <div className="mb-2 flex flex-wrap items-start justify-between gap-2"><div className="min-w-0"><h2 className="text-base font-bold text-gray-900">{title}</h2>{hint && <p className="text-sm text-gray-600">{hint}</p>}</div>{right}</div>{children}
  </section>
);

function FacetCard({ by, filters, setFilters, board, facet, title, hint, color, top = 8, right, order, titleOf }: CardProps & { facet: Facet; title: string; hint: string; color: string; top?: number; right: 'lost' | 'share'; order?: string[]; titleOf?: (v: string) => string | undefined }) {
  const [all, setAll] = useState(false), rows = by(facet), counts = countBy(rows, facet), list = order ? order.map(v => counts.find(c => c.value === v) || { value: v, n: 0, booked: 0, lost: 0 }) : counts, total = list.reduce((n, c) => n + c.n, 0), on = filters.pick[facet] || [], max = Math.max(1, ...list.map(c => c.n));
  return (
    <Panel title={title} hint={hint}>
      {!total ? <p className="py-6 text-center text-sm text-gray-600">Bu seçimde veri yok</p> : <div className="space-y-0.5">{(all ? list : list.slice(0, order ? undefined : top)).map(c => <BarRow key={c.value} label={valueLabel(facet, c.value, board)} n={c.n} max={max} color={color} active={on.includes(c.value)} dim={on.length > 0} title={titleOf?.(c.value)} right={right === 'share' ? pct(c.n, total) : c.lost > 0 ? euro(c.lost) : ''} onClick={() => setFilters(toggle(filters, facet, c.value))} />)}</div>}
      {!order && list.length > top && <button type="button" onClick={() => setAll(a => !a)} className={cn('mt-1 min-h-[36px] rounded-lg px-2.5 text-sm font-semibold text-primary-700 hover:bg-primary-50', FOCUS)}>{all ? 'Daha az göster' : `${list.length - top} tane daha`}</button>}
    </Panel>
  );
}

/** Görenlerin yüzde kaçı aldı */
function RateCard({ by, filters, setFilters, facet, order, title, hint }: CardProps & { facet: Facet; order: string[]; title: string; hint: string }) {
  const counts = countBy(by(facet), facet), list = order.map(v => counts.find(c => c.value === v) || { value: v, n: 0, booked: 0, lost: 0 }), on = filters.pick[facet] || [], max = Math.max(1, ...list.map(c => share(c.booked, c.n)));
  return (
    <Panel title={title} hint={hint}>
      <div className="flex h-44 items-end gap-2 pt-1">
        {list.map(c => { const r = share(c.booked, c.n), act = on.includes(c.value); return (
          <button key={c.value} type="button" onClick={() => setFilters(toggle(filters, facet, c.value))} aria-pressed={act} title={`${c.value}: ${c.n} kişi gördü, ${c.booked} kişi aldı, ${euro(c.lost)} kaçtı`} className={cn('group flex h-full min-w-0 flex-1 flex-col justify-end rounded-lg pb-1', FOCUS, act ? 'ring-2 ring-primary-600' : 'hover:bg-gray-50', on.length > 0 && !act && 'opacity-50')}>
            <b className="text-center text-sm tabular-nums text-gray-900">{c.n ? pct(c.booked, c.n) : '–'}</b>
            <span className="mx-auto mt-1 w-full max-w-[56px] rounded-t bg-emerald-600 group-hover:bg-emerald-700" style={{ height: `${Math.max(1.5, (r / max) * 55)}%` }} />
            <span className="mt-1.5 truncate text-center text-xs font-semibold text-gray-800">{c.value}</span><span className="truncate text-center text-xs tabular-nums text-gray-600">{num(c.n)} gördü</span>
          </button>); })}
      </div>
    </Panel>
  );
}

function TabCard({ by, filters, setFilters, board, title, tabs }: CardProps & { title: string; tabs: Array<[Facet, string]> }) {
  const [facet, setFacet] = useState<Facet>(tabs[0][0]), [all, setAll] = useState(false), list = countBy(by(facet), facet), on = filters.pick[facet] || [], max = Math.max(1, ...list.map(c => c.n));
  return (
    <Panel title={title} hint="Sağdaki yüzde: gelenlerden kaçı rezervasyon yaptı">
      <Segmented value={facet} options={tabs as Array<[string, string]>} onChange={v => { setFacet(v as Facet); setAll(false); }} label={title} />
      <div className="mt-2 space-y-0.5">{(all ? list.slice(0, 60) : list.slice(0, 8)).map(c => <BarRow key={c.value} label={valueLabel(facet, c.value, board)} n={c.n} max={max} color="#2b6cb0" active={on.includes(c.value)} dim={on.length > 0} title={c.lost ? `${euro(c.lost)} kaçtı` : undefined} right={`${pct(c.booked, c.n)} aldı`} onClick={() => setFilters(toggle(filters, facet, c.value))} />)}{!list.length && <p className="py-6 text-center text-sm text-gray-600">Bu seçimde veri yok</p>}</div>
      {list.length > 8 && <button type="button" onClick={() => setAll(a => !a)} className={cn('mt-1 min-h-[36px] rounded-lg px-2.5 text-sm font-semibold text-primary-700 hover:bg-primary-50', FOCUS)}>{all ? 'Daha az göster' : `${Math.min(52, list.length - 8)} tane daha`}</button>}
    </Panel>
  );
}

// ---- Haftanın saatleri ------------------------------------------------------------------------------

const WEEK: Array<[number, string]> = [[1, 'Pzt'], [2, 'Sal'], [3, 'Çar'], [4, 'Per'], [5, 'Cum'], [6, 'Cmt'], [0, 'Paz']];
function Heat({ by, filters, setFilters, board }: CardProps) {
  const [mode, setMode] = useState<'n' | 'lost' | 'booked'>('n'), [hover, setHover] = useState<string | null>(null), m = new Map(countBy(by('slot'), 'slot').map(c => [c.value, c])), on = filters.pick.slot || [];
  const val = (c?: Count) => (!c ? 0 : c[mode]), max = Math.max(1, ...Array.from(m.values(), c => val(c))), shown = hover || on[0], cur = shown ? m.get(shown) : null, rgb = mode === 'n' ? '43,108,176' : mode === 'lost' ? '220,38,38' : '5,150,105';
  return (
    <Panel title="Hangi gün, hangi saat?" hint={shown ? `${valueLabel('slot', shown, board)}: ${cur ? `${cur.n} kayıt, ${cur.booked} rezervasyon${cur.lost ? `, ${euro(cur.lost)} kaçtı` : ''}` : 'kayıt yok'}` : 'Kutunun üstüne gel: ayrıntı. Tıkla: süz.'} right={<Segmented value={mode} options={[['n', 'Kayıt'], ['lost', 'Kaçan €'], ['booked', 'Rezervasyon']]} onChange={setMode} label="Gösterilen değer" />}>
      <div className="grid grid-cols-[32px_repeat(24,minmax(0,1fr))] gap-[2px]" onMouseLeave={() => setHover(null)}>
        <span />{Array.from({ length: 24 }, (_, h) => <span key={h} className="text-center text-[11px] tabular-nums text-gray-600">{h % 3 === 0 ? h : ''}</span>)}
        {WEEK.map(([d, label]) => [<span key={label} className="self-center text-xs font-semibold text-gray-700">{label}</span>, ...Array.from({ length: 24 }, (_, h) => { const k = `${d}-${h}`, c = m.get(k), v = val(c); return (
          <button key={k} type="button" onMouseEnter={() => setHover(k)} onFocus={() => setHover(k)} onBlur={() => setHover(null)} onClick={() => setFilters(toggle(filters, 'slot', k))} aria-pressed={on.includes(k)} aria-label={`${valueLabel('slot', k, board)}: ${c?.n || 0} kayıt, ${c?.booked || 0} rezervasyon`}
            className={cn('h-7 rounded-[3px]', FOCUS, on.includes(k) && 'ring-2 ring-primary-800', on.length > 0 && !on.includes(k) && 'opacity-40')} style={{ background: v ? `rgba(${rgb},${0.12 + 0.88 * (v / max)})` : '#f3f4f6' }} />); })])}
      </div>
    </Panel>
  );
}

// ---- Önceki dönemle kıyas (sitedeki bütün ziyaretler) -----------------------------------------------------

const compareCache = new Map<string, Compare>();
function CompareRow({ filters, own }: { filters: Filters; own: number }) {
  const days = /^\d+$/.test(filters.period) ? Number(filters.period) : 0, key = `${days}:${own}`, [data, setData] = useState<Compare | null>(compareCache.get(key) || null);
  useEffect(() => {
    let gone = false;
    setData(compareCache.get(key) || null);
    if (days && !compareCache.has(key)) api.get('/admin/replay/compare', { params: { days }, timeout: 60_000 }).then(r => { compareCache.set(key, r.data); if (!gone) setData(r.data); }).catch(() => undefined);
    return () => { gone = true; };
  }, [days, key]);
  if (!days) return null;
  const c = data?.current, p = data?.previous, cells: Array<[string, Key, Key | null]> = [['Ziyaret', 'visits', null], ['Fiyat gördü', 'prices', 'visits'], ['Formu açtı', 'forms', 'prices'], ['Rezervasyon', 'booked', 'forms']];
  return (
    <Panel title={`Önceki ${days} güne göre`} hint="flughafen-muenchen.taxi ziyaretçi takibinden sayılır, bu yüzden kayıt sayısından biraz farklıdır. Süzgeçlerden etkilenmez.">
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-4">
        {cells.map(([label, k, base]) => { const d = c && p && p[k] ? Math.round((c[k] / p[k] - 1) * 100) : null, rate = c && base ? pct(c[k], c[base]) : null, was = p && base ? pct(p[k], p[base]) : null; return (
          <div key={k} className="min-w-0"><p className="text-sm text-gray-600">{label}</p><p className="flex items-baseline gap-2"><b className="text-2xl font-bold tabular-nums text-gray-900">{c ? num(c[k]) : '…'}</b>{d !== null && <span className={cn('inline-flex items-center text-sm font-semibold tabular-nums', d > 0 ? 'text-emerald-700' : d < 0 ? 'text-red-700' : 'text-gray-600')}>{d > 0 ? <ArrowUpRight size={15} aria-hidden /> : d < 0 ? <ArrowDownRight size={15} aria-hidden /> : null}{d > 0 ? '+' : ''}{d} %</span>}</p>
            <p className="text-xs text-gray-600">{p ? `önce ${num(p[k])}` : ' '}{rate ? `, geçiş ${rate} (önce ${was})` : ''}</p></div>); })}
      </div>
    </Panel>
  );
}

// ---- Öne çıkanlar: verinin kendisinin söylediği -------------------------------------------------------------

/** İki grubun rezervasyon oranı farkı rastlantı olamayacak kadar büyük mü (%95 güven) */
const sure = (a: Row[], b: Row[]) => {
  const x = a.filter(r => r.stage === 'booked').length, y = b.filter(r => r.stage === 'booked').length, p = (x + y) / (a.length + b.length), se = Math.sqrt(p * (1 - p) * (1 / a.length + 1 / b.length));
  return se > 0 && Math.abs(x / a.length - y / b.length) / se >= 1.96;
};
type Insight = { title: string; text: string; tone: 'bad' | 'info'; go: () => void; act: string };
function Insights({ rows, issues, filters, setFilters, onIssue }: { rows: Row[]; issues: BarProps['board']['issues']; filters: Filters; setFilters: (f: Filters) => void; onIssue: (key: string) => void }) {
  const list = useMemo(() => {
    const out: Insight[] = [], set = (f: Facet, v: string) => () => setFilters(toggle(filters, f, v, true)), seen = rows.filter(sawPrices), conv = (l: Row[]) => share(l.filter(r => r.stage === 'booked').length, l.length);
    const spot = countBy(rows.filter(r => r.stage !== 'landing'), 'spot').sort((a, b) => b.lost - a.lost)[0];
    if (spot?.lost && !filters.pick.spot) out.push({ tone: 'bad', title: `${euro(spot.lost)} aynı yerde kaçıyor`, text: `${spot.value} (${spot.n} kişi)`, act: 'Göster', go: set('spot', spot.value) });
    const quick = seen.filter(r => r.left?.afterPrice !== null && r.left?.afterPrice !== undefined && r.left.afterPrice < 30 && r.stage === 'prices');
    if (seen.length >= 30 && share(quick.length, seen.length) >= 15) out.push({ tone: 'bad', title: `${pct(quick.length, seen.length)} fiyattan sonra 30 saniyede çıkıyor`, text: `Fiyat gören ${num(seen.length)} kişiden ${num(quick.length)} kişi${lostValue(quick) ? `, ${euro(lostValue(quick))}` : ''}`, act: 'Göster', go: () => setFilters({ ...filters, pick: { ...filters.pick, after: AFTER.slice(0, 2).map(a => a[0]), stage: ['prices'] } }) });
    const f = rows.filter(openedForm), ph = f.filter(r => r.device === 'mobile'), pc = f.filter(r => r.device === 'desktop');
    if (ph.length >= 20 && pc.length >= 20 && Math.abs(conv(ph) - conv(pc)) >= 8 && sure(ph, pc)) { const low = conv(ph) < conv(pc); out.push({ tone: 'bad', title: `Form ${low ? 'telefonda' : 'bilgisayarda'} daha çok yarım kalıyor`, text: `Tamamlayan: telefonda ${pct(ph.filter(r => r.stage === 'booked').length, ph.length)}, bilgisayarda ${pct(pc.filter(r => r.stage === 'booked').length, pc.length)}`, act: 'Göster', go: () => setFilters({ ...filters, pick: { ...filters.pick, stage: ['form'], device: [low ? 'mobile' : 'desktop'] } }) }); }
    const bug = issuesOf(rows, issues).filter(i => i.t !== 'rule' && (i.state === 'open' || i.state === 'back'))[0];
    if (bug && bug.rows.length > 2) out.push({ tone: 'bad', title: `En sık sorun: ${bug.rows.length} kişi`, text: bug.label, act: 'Sorunu aç', go: () => onIssue(bug.key) });
    const back = seen.filter(r => r.visits > 1), first = seen.filter(r => r.visits === 1);
    if (back.length >= 30 && first.length >= 30 && conv(back) > conv(first) * 1.3 && sure(back, first) && !filters.pick.person) out.push({ tone: 'info', title: `Tekrar gelen ${(conv(back) / Math.max(0.1, conv(first))).toFixed(1).replace('.', ',')} kat daha çok alıyor`, text: `İlk ziyarette ${pct(first.filter(r => r.stage === 'booked').length, first.length)}, tekrar gelende ${pct(back.filter(r => r.stage === 'booked').length, back.length)}`, act: 'Göster', go: set('person', 'back') });
    return out.slice(0, 4);
  }, [rows, issues, filters, setFilters, onIssue]);
  if (!list.length) return null;
  return (
    <section aria-label="Öne çıkanlar" className={cn('grid gap-3 sm:grid-cols-2', list.length > 3 ? 'xl:grid-cols-4' : list.length === 3 && 'xl:grid-cols-3')}>
      {list.map(i => <button key={i.title} type="button" onClick={i.go} className={cn(CARD, 'group flex flex-col p-4 text-left transition-shadow hover:shadow-md', FOCUS)}><span className="flex items-start gap-2 font-bold leading-snug text-gray-900"><Lightbulb size={17} className={cn('mt-0.5 shrink-0', i.tone === 'bad' ? 'text-red-600' : 'text-sky-700')} aria-hidden />{i.title}</span><span className="mt-1 text-sm text-gray-700">{i.text}</span><span className="mt-auto inline-flex items-center gap-1 pt-2 text-sm font-semibold text-primary-700">{i.act}<ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" aria-hidden /></span></button>)}
    </section>
  );
}
