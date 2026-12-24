'use client';

// SEO kokpiti, ilk ekran: gerçek sayılar, gidişat ve bugün yapılacaklar.
import { ReactNode, useMemo, useState } from 'react';
import { Bot, Check, ChevronRight, EyeOff, FileText, Globe, KeyRound, Link2, MoreHorizontal, Search, ShieldAlert, Table2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { LineChart, Parts, Point } from './charts';
import { act } from './actions';
import { api, Box, BTN, Change, day, eur, FOCUS, Loading, nf, Nothing, Problem, rank, Spin, Tag, useApi, useRun, useSeo } from './lib';

type Metric = 'impressions' | 'clicks' | 'visits' | 'position' | 'indexed';
const METRICS: Record<Metric, { label: string; hint: string }> = {
  impressions: { label: 'Gösterim', hint: 'Sitenin Google sonuçlarında kaç kez çıktığı' },
  clicks: { label: 'Tıklama', hint: 'Google sonuçlarından gelen tıklamalar' },
  visits: { label: 'Reklamsız ziyaret', hint: 'Google, Bing, DuckDuckGo gibi arama motorlarından, daha önce reklama tıklamamış ziyaretçiler' },
  position: { label: 'Ortalama sıra', hint: 'Göründüğün aramalardaki ortalama yer. Yukarı çıkması iyi.' },
  indexed: { label: 'İndeksteki sayfa', hint: 'Google\'ın arama sonuçlarında gösterebildiği sayfa sayısı' },
};
const ICON: Record<string, typeof Search> = { autopilot: Bot, pages: FileText, keywords: Search, health: ShieldAlert, connections: KeyRound, backlinks: Link2, rivals: Globe };
// Tek renk, koyudan açığa: ilk 3 en koyu
const RANKS = ['#1a365d', '#2a66aa', '#6f9bcd', '#a9c3e0', '#d3dce6'];

export default function TodayTab() {
  const { days, go } = useSeo();
  const { data: d, error, reload } = useApi(`/?days=${days}`);
  const [metric, setMetric] = useState<Metric>('impressions');
  const [table, setTable] = useState(false);
  const points = useMemo<Point[]>(() => {
    if (!d) return [];
    if (metric === 'visits') return d.organic.daily.map((x: any) => ({ date: x.date, value: x.sessions }));
    if (metric === 'indexed') return (d.index?.series || []).slice(-days).map((x: any) => ({ date: x.date, value: x.indexed }));
    return d.totals.series.filter((x: any) => x.date >= d.totals.period.start && x.date <= d.totals.period.end).map((x: any) => ({ date: x.date, value: metric === 'position' ? (x.impressions ? x.position : null) : x[metric] }));
  }, [d, metric, days]);
  if (!d) return error ? <Problem text={error} retry={reload} /> : <div className="space-y-4"><Loading h={96} /><Loading h={270} /><Loading h={380} /></div>;
  const t = d.totals, o = d.organic.current, p = d.organic.previous;
  const all = o.organic.sessions + o.ad.sessions + o.deep.sessions + o.mail.sessions;
  const orders = (x: any) => (x.bookings ? `${x.bookings} sipariş, ${eur(x.revenue)}` : 'sipariş yok');
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat on={metric === 'impressions'} onClick={() => setMetric('impressions')} label="Google gösterimi" value={nf(t.current.impressions)} change={<Change now={t.current.impressions} before={t.previous.impressions} percent />} />
        <Stat on={metric === 'clicks'} onClick={() => setMetric('clicks')} label="Google tıklaması" value={nf(t.current.clicks)} change={<Change now={t.current.clicks} before={t.previous.clicks} />} />
        <Stat on={metric === 'position'} onClick={() => setMetric('position')} label="Ortalama sıra" value={rank(t.current.position)} change={<Change now={t.current.position} before={t.previous.position} invert digits={1} />} />
        <Stat on={metric === 'visits'} onClick={() => setMetric('visits')} label="Reklamsız ziyaret" value={nf(o.organic.sessions)} change={<Change now={o.organic.sessions} before={p.organic.sessions} percent />} sub={orders(o.organic)} />
        <Stat on={metric === 'indexed'} onClick={() => setMetric('indexed')} label="İndeksteki sayfa" value={d.index ? <>{nf(d.index.indexed)}<span className="text-base font-semibold text-gray-500"> / {nf(d.index.total)}</span></> : '–'} change={d.index?.previous != null ? <Change now={d.index.indexed} before={d.index.previous} /> : null} className="col-span-2 lg:col-span-1" />
      </div>

      <Box title={METRICS[metric].label} sub={METRICS[metric].hint} right={<button type="button" aria-pressed={table} onClick={() => setTable(!table)} className={BTN.plain}><Table2 size={15} aria-hidden />{table ? 'Grafik' : 'Tablo'}</button>}>
        <div className="px-4 pb-4 sm:px-5"><LineChart data={points} label={METRICS[metric].label} invert={metric === 'position'} format={(v) => (metric === 'position' ? nf(v, 1) : nf(v))} markers={d.changes} table={table} />
          {d.changes.some((c: any) => points.some((x) => x.date === c.date)) && !table && <p className="mt-1 flex items-center gap-1.5 text-xs text-gray-600"><span className="h-2 w-2 rounded-full bg-gold-600" aria-hidden />SEO değişikliği yaptığın günler</p>}
        </div>
      </Box>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Todos list={d.todos} />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-1">
          <Box title="Otopilot" right={<Tag tone={d.autopilot.enabled ? 'good' : 'quiet'}>{d.autopilot.enabled ? 'Açık' : 'Kapalı'}</Tag>}>
            <div className="px-4 pb-4 sm:px-5"><p className="text-sm text-gray-700">{d.autopilot.enabled ? `${d.autopilot.active_rules} kural her sabah 07:10'da çalışıyor.` : 'Şu an hiçbir şey kendiliğinden çalışmıyor. Sekmesinden açabilir veya elle taratabilirsin.'}{d.autopilot.proposed > 0 && <b className="font-semibold text-gray-900"> {d.autopilot.proposed} öneri onayını bekliyor.</b>}</p>
              <button type="button" onClick={() => go('autopilot')} className={cn(BTN.plain, 'mt-3')}>Otopilotu aç<ChevronRight size={15} aria-hidden /></button></div>
          </Box>
          <Box title="Arama motorlarından gelenler" sub={`Son ${days} gün, ${nf(all)} ziyaret`}>
            <div className="px-4 pb-4 sm:px-5"><Parts items={[
              { key: 'organic', label: 'Gerçekten reklamsız', value: o.organic.sessions, color: '#2a66aa', note: orders(o.organic) },
              { key: 'ad', label: 'Önce reklama tıklamış', value: o.ad.sessions, color: '#ca8a04', note: orders(o.ad), hint: 'Aynı ziyaretçi son 30 günde bir reklama tıklamıştı. Kazancı reklama aittir.' },
              { key: 'other', label: 'Aramadan gelmemiş', value: o.deep.sessions + o.mail.sessions, color: '#94a3b8', note: orders({ bookings: o.deep.bookings + o.mail.bookings, revenue: o.deep.revenue + o.mail.revenue }), hint: 'Kayıtlı link, açık kalmış sekme veya e-postadaki link. Sonuç ve rezervasyon sayfaları Google\'da çıkmaz.' },
            ]} />
              {d.organic.engines.length > 0 && <p className="mt-2 border-t border-gray-100 pt-2 text-xs text-gray-600">Reklamsız: {d.organic.engines.map((e: any) => `${e.engine} ${e.sessions}`).join(' · ')}</p>}
            </div>
          </Box>
          <Box title="Kaçıncı sıralardasın?" sub="Google'da göründüğün aramalar">
            <div className="px-4 pb-4 sm:px-5"><Parts onPick={() => go('keywords', 'seen')} items={d.positions.buckets.map((b: any, i: number) => ({ key: b.key, label: ['İlk 3', '4–10', '11–20', '21–50', '51 ve sonrası'][i], value: d.positions.current[b.key], color: RANKS[i], note: `önceki dönem ${d.positions.previous[b.key]}` }))} />
              <p className="mt-2 border-t border-gray-100 pt-2 text-sm text-gray-700">Takip ettiğin {d.tracked.total} kelimeden <b>{d.tracked.top10}</b> tanesi ilk sayfada.</p></div>
          </Box>
        </div>
      </div>
      <p className="px-1 text-xs text-gray-600">Google verisi {day(t.period.end)} tarihine kadar. Google son günleri 2–3 gün gecikmeli verir.</p>
    </div>
  );
}

function Stat({ label, value, change, sub, on, onClick, className }: { label: string; value: ReactNode; change?: ReactNode; sub?: string; on: boolean; onClick: () => void; className?: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn('flex flex-col items-start rounded-2xl bg-white px-4 py-3 text-left shadow-sm ring-1 transition-shadow hover:shadow-md', FOCUS, on ? 'ring-2 ring-primary-500' : 'ring-gray-200/70', className)}>
      <span className="block text-sm text-gray-600">{label}</span>
      <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2"><span className="text-2xl font-bold tabular-nums text-gray-900">{value}</span>{change}</span>
      {sub && <span className="block text-xs text-gray-600">{sub}</span>}
    </button>
  );
}

// ---- Yapılacaklar --------------------------------------------------------------------------------

function Todos({ list: raw }: { list: any[] }) {
  const { go, open, say, bump } = useSeo();
  const { busy, run } = useRun();
  const [all, setAll] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  // Aynı türden öneriler tek satırda: sırayla gezilir
  const list = useMemo(() => {
    const metas = raw.filter((t) => t.source === 'action' && t.action.kind === 'set_meta');
    if (metas.length < 3) return raw;
    const queue = metas.map((t) => t.action);
    const group = { ...metas[0], id: 'metas', title: `${metas.length} sayfanın Google metni için öneri var`, detail: `${queue.slice(0, 4).map((a) => a.target).join(', ')}${metas.length > 4 ? ` ve ${metas.length - 4} sayfa daha` : ''}. Sırayla bak, onayla veya düzelt.`, queue };
    return raw.map((t) => (t === metas[0] ? group : t)).filter((t) => t === group || !metas.includes(t));
  }, [raw]);
  const shown = all ? list : list.slice(0, 8);
  const close = (t: any, status: 'done' | 'ignored') => {
    setMenu(null);
    if (t.source === 'action') return void run(t.id, () => act(t.action.id, 'reject'), () => say('info', 'Öneri reddedildi. 90 gün boyunca tekrar gelmez.', { label: 'Geri al', run: () => void act(t.action.id, 'reopen').then(bump) }));
    const put = (s: string) => api(`/todo/${t.task_key}`, 'PUT', { status: s, title: t.title });
    void run(t.id, () => put(status), () => say('good', status === 'done' ? 'Yapıldı olarak işaretlendi.' : 'Listeden çıkarıldı.', { label: 'Geri al', run: () => void put('open').then(bump) }));
  };
  const show = (t: any) => {
    if (t.source === 'action') return open({ kind: 'action', action: t.action, queue: t.queue });
    if (t.tab === 'keywords' && t.target) return open({ kind: 'keyword', keyword: t.target });
    if (t.tab === 'pages' && t.target?.startsWith('/')) return open({ kind: 'page', path: t.target });
    go(t.tab, t.target);
  };
  return (
    <Box title="Bugün yapılacaklar" sub={list.length ? 'En çok işe yarayan en üstte' : undefined}>
      {!list.length ? <Nothing>Açık iş yok. Otopilot sekmesinden yeni bir tarama başlatabilirsin.</Nothing> : (
        <ul className="divide-y divide-gray-100">{shown.map((t) => {
          const Icon = ICON[t.tab] || Search;
          return (
            <li key={t.id} className="relative flex items-start gap-3 px-4 py-3 hover:bg-gray-50 sm:px-5">
              <span className={cn('mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', t.impact >= 90 ? 'bg-red-100 text-red-800' : t.source === 'action' ? 'bg-primary-50 text-primary-600' : 'bg-gray-100 text-gray-600')}><Icon size={16} aria-hidden /></span>
              <button type="button" onClick={() => show(t)} className={cn('min-w-0 flex-1 rounded text-left', FOCUS)}><span className="block text-[15px] font-semibold text-gray-900">{t.title}</span><span className="mt-0.5 line-clamp-2 whitespace-pre-line break-words text-sm text-gray-600">{t.detail}</span></button>
              <div className="flex shrink-0 items-center gap-1">
                <button type="button" onClick={() => show(t)} className={cn(BTN.plain, 'hidden sm:inline-flex')}><Spin on={busy === t.id} />{t.queue ? 'Sırayla incele' : t.source === 'action' ? 'İncele' : 'Aç'}</button>
                {!t.queue && <button type="button" aria-expanded={menu === t.id} aria-label={`„${t.title}“ için seçenekler`} onClick={() => setMenu(menu === t.id ? null : t.id)} className={cn('inline-flex h-10 w-10 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 hover:text-gray-900', FOCUS)}><MoreHorizontal size={18} /></button>}
              </div>
              {menu === t.id && <><div className="fixed inset-0 z-10" onClick={() => setMenu(null)} aria-hidden /><div className="absolute right-4 top-12 z-20 w-48 rounded-xl bg-white p-1 shadow-xl ring-1 ring-gray-200">
                {t.source !== 'action' && <button type="button" onClick={() => close(t, 'done')} className={cn('flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-gray-800 hover:bg-gray-100', FOCUS)}><Check size={15} aria-hidden />Yaptım</button>}
                <button type="button" onClick={() => close(t, 'ignored')} className={cn('flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-gray-800 hover:bg-gray-100', FOCUS)}><EyeOff size={15} aria-hidden />{t.source === 'action' ? 'Reddet' : 'Gösterme'}</button>
              </div></>}
            </li>
          );
        })}</ul>
      )}
      {list.length > 8 && <div className="border-t border-gray-100 px-4 py-3 text-center"><button type="button" onClick={() => setAll(!all)} className={BTN.plain}>{all ? 'Daha az göster' : `${list.length - 8} iş daha göster`}</button></div>}
    </Box>
  );
}
