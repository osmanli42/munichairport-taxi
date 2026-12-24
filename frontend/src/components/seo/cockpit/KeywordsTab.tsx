'use client';

// SEO kokpiti: kelime tablosu ve kelime ayrıntısı.
import { ReactNode, useMemo, useState } from 'react';
import { ArrowDown, ArrowUpRight, Download, Gauge, KeyRound, PenLine, Search, Star } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SWIPE } from '../../bookings/parts';
import { LineChart, Spark } from './charts';
import { api, Box, BTN, Caps, Change, Chip, day, dayTime, dec, download, Drawer, eur, Fact, FOCUS, googleSearch, Loading, nf, Nothing, Part, Problem, RankTag, rank, Spin, Tag, useApi, useRows, useRun, useSeo } from './lib';

type Row = {
  keyword: string; group: 'main' | 'city' | 'english' | 'other'; tracked: boolean; page: string | null; competing: number; spark: number[]; position: number | null; demand: number; demand_source: string | null; priority: number;
  gsc: { clicks: number; impressions: number; position: number } | null; prev: { clicks: number; impressions: number; position: number } | null; ads: { impressions: number; clicks: number; cost: number; conversions: number } | null;
  metrics: { volume: number | null; difficulty: number | null; cpc: number | null } | null; serp: { position: number | null; depth: number; checked_at: string } | null; worth: { clicks: number; bookings: number; adsCost: number };
};
const GROUP: Record<Row['group'], string> = { main: 'Ana kelime', city: 'Şehir', english: 'İngilizce', other: 'Diğer' };
type FilterId = 'all' | 'tracked' | 'money' | 'close' | 'seen' | 'down' | 'new' | 'split';
const FILTERS: Array<[FilterId, string, string, (r: Row) => boolean]> = [
  ['all', 'Hepsi', '', () => true],
  ['tracked', 'Takip ettiklerim', '', (r) => r.tracked],
  ['money', 'Reklamda sipariş getiren', 'Son reklam raporunda siparişe dönüşen aramalar', (r) => (r.ads?.conversions || 0) >= 1],
  ['close', 'İlk sayfaya yakın', '4. ile 20. sıra arası: en az emekle kazanılacak yer', (r) => r.position != null && r.position > 3 && r.position <= 20],
  ['seen', 'Google\'da göründüğüm', '', (r) => !!r.gsc],
  ['down', 'Düşenler', 'Önceki döneme göre 3 sıradan fazla geriledi', (r) => !!r.gsc && !!r.prev && r.gsc.position - r.prev.position > 3],
  ['new', 'Yeni görünenler', 'Önceki dönemde yoktu', (r) => !!r.gsc && !r.prev],
  ['split', 'Sayfaların yarıştığı', 'Aynı aramada birden fazla sayfan çıkıyor ve birbirini zayıflatıyor', (r) => r.competing > 1],
];
type Sort = 'priority' | 'position' | 'impressions' | 'demand' | 'worth' | 'orders';
const SORT: Record<Sort, (r: Row) => number> = { priority: (r) => r.priority, position: (r) => (r.position == null ? -1e6 : -r.position), impressions: (r) => r.gsc?.impressions || 0, demand: (r) => r.demand, worth: (r) => r.worth.adsCost, orders: (r) => r.ads?.conversions || 0 };

export default function KeywordsTab({ target }: { target?: string }) {
  const { days, panel, open, say, bump, go } = useSeo();
  const { data: d, error, reload } = useApi<{ rows: Row[]; ads: any; caps: Caps }>(`/keywords?days=${days}`);
  const { busy, run } = useRun();
  const [filter, setFilter] = useState<FilterId>(FILTERS.some(([f]) => f === target) ? (target as FilterId) : 'all');
  const [group, setGroup] = useState<Row['group'] | null>(null);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('priority');
  const [limit, setLimit] = useState(50);
  const [picked, setPicked] = useState<string[]>([]);
  const [progress, setProgress] = useState('');
  const openKw = panel?.kind === 'keyword' ? panel.keyword : null;
  const base = useMemo(() => (d?.rows || []).filter((r) => (!group || r.group === group) && (!q || r.keyword.includes(q.trim().toLowerCase()))), [d, group, q]);
  const rows = useMemo(() => { const f = FILTERS.find(([id]) => id === filter)![3]; return base.filter(f).sort((a, b) => SORT[sort](b) - SORT[sort](a)); }, [base, filter, sort]);
  const shown = rows.slice(0, limit);
  const show = (r: Row) => open({ kind: 'keyword', keyword: r.keyword });
  const follow = (r: Row) => void run(`t${r.keyword}`, () => api('/keyword/track', 'PUT', { keyword: r.keyword, on: !r.tracked }), () => say('good', r.tracked ? `„${r.keyword}“ takipten çıktı.` : `„${r.keyword}“ takipte.`, { label: 'Geri al', run: () => void api('/keyword/track', 'PUT', { keyword: r.keyword, on: r.tracked }).then(bump) }));
  const list = useRows(shown, (r) => r.keyword, openKw, show, (key, r) => { if (key === 'f') { follow(r); return true; } if (key === 'x') { pick(r.keyword); return true; } return false; });
  const pick = (k: string) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  if (!d) return error ? <Problem text={error} retry={reload} /> : <Loading h={560} />;
  const narrow = !!panel;
  const measure = async () => {
    const todo = picked.slice(0, 50); let ok = 0; let fail = '';
    for (const k of todo) { setProgress(`${ok + 1}/${todo.length} ölçülüyor`); try { await api('/keyword/check', 'POST', { keyword: k }); ok++; } catch (e: any) { fail = e.message; break; } }
    setProgress(''); setPicked([]); bump(); say(fail ? 'bad' : 'good', fail ? `${ok} kelime ölçüldü, sonra durdu: ${fail}` : `${ok} kelimenin sırası ölçüldü.`);
  };
  const Th = ({ id, children, title, className }: { id: Sort; children: ReactNode; title?: string; className?: string }) => <th scope="col" aria-sort={sort === id ? 'descending' : undefined} className={cn('px-2 py-2 text-right font-semibold sm:whitespace-nowrap', className)}><button type="button" title={title} onClick={() => setSort(id)} className={cn('inline-flex items-center gap-1 rounded', FOCUS, sort === id ? 'text-primary-700' : 'hover:text-gray-900')}>{children}{sort === id && <ArrowDown size={13} aria-hidden />}</button></th>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[220px] flex-1 sm:max-w-xs"><span className="sr-only">Kelime ara</span><Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" aria-hidden /><input ref={list.search} value={q} onChange={(e) => { setQ(e.target.value); setLimit(50); }} placeholder="Kelime ara" className={cn('min-h-[40px] w-full rounded-lg border border-gray-300 bg-white pl-9 pr-3 text-[15px]', FOCUS)} /></label>
        <select aria-label="Grup" value={group || ''} onChange={(e) => setGroup((e.target.value || null) as Row['group'] | null)} className={cn('min-h-[40px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-gray-800', FOCUS)}><option value="">Bütün gruplar</option>{Object.entries(GROUP).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button type="button" onClick={() => download('seo-kelimeler.csv', [['Kelime', 'Grup', 'Sıra', 'Gösterim', 'Tıklama', 'Aylık talep', 'İlk 3 değeri € / ay', 'Reklam siparişi', 'Reklam gideri €', 'Zorluk', 'Sayfa'], ...rows.map((r) => [r.keyword, GROUP[r.group], r.position, r.gsc?.impressions, r.gsc?.clicks, r.demand, r.worth.adsCost, r.ads?.conversions, r.ads?.cost, r.metrics?.difficulty, r.page])])} className={cn(BTN.plain, 'ml-auto')}><Download size={15} aria-hidden />CSV</button>
      </div>
      <div className={cn('relative -mx-1 flex gap-2 px-1 py-0.5 sm:flex-wrap', SWIPE)}>{FILTERS.map(([id, label, , f]) => { const n = id === 'all' ? base.length : base.filter(f).length; return <Chip key={id} on={filter === id} count={n} onClick={() => { setFilter(id); setLimit(50); }}>{label}</Chip>; })}</div>
      {FILTERS.find(([id]) => id === filter)![2] && <p className="px-1 text-sm text-gray-600">{FILTERS.find(([id]) => id === filter)![2]}</p>}

      <Box>
        {!rows.length ? <Nothing>Bu seçimde kelime yok.</Nothing> : <div className="relative overflow-x-auto"><table className="w-full text-sm">
          <thead className="border-b border-gray-200 text-gray-600"><tr>
            <th scope="col" className="hidden w-10 py-2 pl-4 sm:table-cell"><input type="checkbox" aria-label="Görünenlerin hepsini seç" checked={shown.every((r) => picked.includes(r.keyword))} onChange={(e) => setPicked(e.target.checked ? shown.map((r) => r.keyword) : [])} className="h-4 w-4 rounded border-gray-300 text-primary-600" /></th>
            <th scope="col" className="px-2 py-2 text-left font-semibold"><button type="button" onClick={() => setSort('priority')} title="Değeri yüksek ve yakın olan en üstte" className={cn('inline-flex items-center gap-1 rounded', FOCUS, sort === 'priority' ? 'text-primary-700' : 'hover:text-gray-900')}>Kelime{sort === 'priority' && <ArrowDown size={13} aria-hidden />}</button></th>
            <Th id="position">Sıra</Th><th scope="col" className={cn('hidden px-2 py-2 text-left font-semibold', !narrow && 'lg:table-cell')}>12 hafta</th>
            <Th id="impressions" title="Google'da kaç kez göründün" className="hidden md:table-cell">Gösterim</Th>
            <Th id="demand" title="Ayda kaç kez aranıyor. Bağlı servis yoksa kendi reklam raporundan veya Search Console'dan." className="hidden sm:table-cell">Aylık talep</Th>
            <Th id="orders" title="Son reklam raporundaki siparişler" className={cn('hidden', !narrow && 'xl:table-cell')}>Reklam siparişi</Th>
            <Th id="worth" title="3. sıraya çıkarsan gelecek tıklamaların reklamdaki karşılığı, ayda" className="pr-4">İlk 3 değeri</Th>
          </tr></thead>
          <tbody className="divide-y divide-gray-100">{shown.map((r) => (
            <tr key={r.keyword} data-row={r.keyword} onClick={() => { list.setActive(r.keyword); show(r); }} className={cn('cursor-pointer scroll-mt-24 hover:bg-gray-50', list.active === r.keyword && 'bg-primary-50 hover:bg-primary-50')}>
              <td className="hidden py-2 pl-4 sm:table-cell" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`${r.keyword} seç`} checked={picked.includes(r.keyword)} onChange={() => pick(r.keyword)} className="h-4 w-4 rounded border-gray-300 text-primary-600" /></td>
              <td className="w-full max-w-0 px-2 py-2"><div className="flex items-center gap-1.5">
                <button type="button" onClick={(e) => { e.stopPropagation(); follow(r); }} aria-pressed={r.tracked} aria-label={r.tracked ? `${r.keyword}: takipten çıkar` : `${r.keyword}: takip et`} title={r.tracked ? 'Takipten çıkar' : 'Takip et'} className={cn('-my-1 shrink-0 rounded p-1.5', FOCUS)}><Star size={16} className={r.tracked ? 'fill-gold-500 text-gold-600' : 'text-gray-400 hover:text-gray-700'} /></button>
                <button type="button" onClick={(e) => { e.stopPropagation(); list.setActive(r.keyword); show(r); }} className={cn('min-w-0 truncate rounded text-left text-[15px] font-semibold text-gray-900', FOCUS)}>{r.keyword}</button>
                {r.competing > 1 && <Tag tone="warn" title="Bu aramada birden fazla sayfan yarışıyor">{r.competing} sayfa</Tag>}</div>
                <div className="truncate pl-8 text-xs text-gray-600">{GROUP[r.group]}{r.page && ` · ${r.page}`}</div></td>
              <td className="px-2 py-2 text-right"><RankTag p={r.position} title={r.serp ? `Canlı ölçüm ${dayTime(r.serp.checked_at)}` : r.gsc ? 'Search Console ortalaması' : 'Google\'da görünmüyorsun'} /><div><Change now={r.gsc?.position} before={r.prev?.position} invert digits={0} /></div></td>
              <td className={cn('hidden px-2 py-2', !narrow && 'lg:table-cell')}><Spark values={r.spark} /></td>
              <td className="hidden px-2 py-2 text-right tabular-nums text-gray-800 md:table-cell">{r.gsc ? nf(r.gsc.impressions) : '–'}</td>
              <td className="hidden px-2 py-2 text-right tabular-nums text-gray-800 sm:table-cell" title={r.demand_source === 'volume' ? 'Arama hacmi' : r.demand_source === 'ads' ? 'Reklam raporundan' : 'Search Console gösterimlerinden'}>{nf(r.demand)}{r.metrics?.difficulty != null && <span className="block text-xs text-gray-600">zorluk {r.metrics.difficulty}</span>}</td>
              <td className={cn('hidden px-2 py-2 text-right tabular-nums text-gray-800', !narrow && 'xl:table-cell')}>{r.ads?.conversions ? <>{dec(r.ads.conversions)}<span className="block text-xs text-gray-600">{eur(r.ads.cost)}</span></> : '–'}</td>
              <td className="py-2 pl-2 pr-4 text-right font-semibold tabular-nums text-gray-900">{r.worth.adsCost >= 1 ? eur(r.worth.adsCost) : '–'}</td>
            </tr>))}</tbody>
        </table></div>}
        {rows.length > limit && <div className="border-t border-gray-100 p-3 text-center"><button type="button" onClick={() => setLimit(limit + 100)} className={BTN.plain}>Daha fazla göster ({nf(rows.length - limit)})</button></div>}
      </Box>
      <p className="px-1 text-xs text-gray-600">Değerler tahmindir. Hesap: aylık talep × o sıranın ortalama tıklama oranı × senin reklamdaki tıklama fiyatın{d.ads.from && ` (rapor ${day(d.ads.from)} – ${day(d.ads.to)})`}.</p>

      {picked.length > 0 && <div className="fixed inset-x-3 bottom-3 z-[42] mx-auto flex max-w-2xl flex-wrap items-center gap-2 rounded-2xl bg-white p-3 shadow-2xl ring-1 ring-gray-300 lg:left-[224px]">
        <b className="mr-auto pl-1 text-sm tabular-nums text-gray-900">{progress || `${picked.length} kelime seçili`}</b>
        <button type="button" disabled={!!busy || !!progress} onClick={() => void run('bulk', async () => { for (const k of picked) await api('/keyword/track', 'PUT', { keyword: k, on: true }); }, () => { say('good', `${picked.length} kelime takibe alındı.`); setPicked([]); })} className={BTN.main}><Spin on={busy === 'bulk'} />Takip et</button>
        <button type="button" disabled={!!busy || !!progress} onClick={() => (d.caps.serp ? void measure() : go('connections', 'serper'))} className={BTN.plain}>{progress ? <Spin on /> : d.caps.serp ? <Gauge size={15} aria-hidden /> : <KeyRound size={15} aria-hidden />}Sırayı ölç</button>
        <button type="button" disabled={!!busy || !!progress} onClick={() => (d.caps.metrics ? void run('metrics', () => api('/keyword/metrics', 'POST', { keywords: picked }), (r: any) => { say('good', `${r.updated} kelimenin hacmi geldi.`); setPicked([]); }) : go('connections', 'dataforseo'))} className={BTN.plain}>{busy === 'metrics' ? <Spin on /> : !d.caps.metrics && <KeyRound size={15} aria-hidden />}Hacmi getir</button>
        <button type="button" disabled={!!progress} onClick={() => setPicked([])} className={BTN.plain}>Vazgeç</button>
      </div>}
      {openKw && <KeywordDrawer keyword={openKw} onNav={shown.length > 1 ? list.move : null} />}
    </div>
  );
}

export function KeywordDrawer({ keyword, onNav }: { keyword: string; onNav?: ((by: number) => void) | null }) {
  const { open, go, say } = useSeo();
  const { data: k, error, reload } = useApi(`/keyword?q=${encodeURIComponent(keyword)}`);
  const { busy, run } = useRun();
  const [target, setTarget] = useState(3);
  const close = () => open(null);
  if (!k) return <Drawer label={keyword} head={<p className="text-lg font-bold text-gray-900">{keyword}</p>} onClose={close} onNav={onNav}>{error ? <Problem text={error} retry={reload} /> : <><Loading h={90} /><Loading h={180} /><Loading h={200} /></>}</Drawer>;
  const last = k.history.slice(-28); const imp = last.reduce((a: number, h: any) => a + h.impressions, 0);
  const pos = k.serp?.our_position ?? (imp ? last.reduce((a: number, h: any) => a + h.position * h.impressions, 0) / imp : null);
  const sim = k.simulator.find((s: any) => s.rank === target);
  const measured = k.serp_history.filter((h: any) => h.position);
  return (
    <Drawer label={k.keyword} onClose={close} onNav={onNav}
      head={<><p className="break-words text-lg font-bold leading-snug text-gray-900">{k.keyword}</p><p className="mt-0.5 text-sm text-gray-600">{GROUP[k.group as Row['group']]}{k.spellings.length > 1 && `, ${k.spellings.length} yazım birlikte`}</p></>}
      foot={<><button type="button" disabled={busy === 'track'} aria-pressed={k.tracked} onClick={() => void run('track', () => api('/keyword/track', 'PUT', { keyword: k.keyword, on: !k.tracked }), k.tracked ? 'Takipten çıktı.' : 'Takibe alındı.')} className={k.tracked ? BTN.plain : BTN.main}><Star size={15} className={k.tracked ? 'fill-gold-500 text-gold-600' : ''} aria-hidden />{k.tracked ? 'Takipte' : 'Takip et'}</button>
        <a href={googleSearch(k.keyword)} target="_blank" rel="noopener noreferrer" className={BTN.plain}>Google'da aç<ArrowUpRight size={14} aria-hidden /></a></>}>
      <dl className="grid grid-cols-3 gap-2">
        <Fact label="Sıran" title={k.serp?.our_position ? 'Canlı ölçüm' : 'Search Console ortalaması, 28 gün'}>{rank(pos)}</Fact>
        <Fact label="Aylık talep" title={k.demand_source === 'volume' ? 'Arama hacmi' : k.demand_source === 'ads' ? 'Reklam raporundan tahmin' : 'Search Console gösterimi'}>{nf(k.demand)}</Fact>
        <Fact label="Zorluk" title="0 kolay, 100 çok zor">{k.metrics?.difficulty ?? '–'}</Fact>
      </dl>

      <Part title="Yukarı çıkarsan ne kazanırsın?">
        <div className="rounded-xl bg-primary-50 p-3">
          <div role="group" aria-label="Hedef sıra" className="flex flex-wrap gap-1">{k.simulator.map((s: any) => <button key={s.rank} type="button" aria-pressed={target === s.rank} onClick={() => setTarget(s.rank)} className={cn('min-h-[36px] min-w-[38px] rounded-lg px-2 text-sm font-bold tabular-nums', FOCUS, target === s.rank ? 'bg-primary-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-100')}>{s.rank}.</button>)}</div>
          <p className="mt-3 text-sm text-gray-800">{target}. sırada ayda yaklaşık <b className="tabular-nums">{nf(sim.clicks)} tıklama</b> ve <b className="tabular-nums">{dec(sim.bookings)} sipariş</b>. Aynı tıklamalar reklamda <b className="tabular-nums">{eur(sim.adsCost)}</b> tutar.</p>
          <p className="mt-1 text-xs text-gray-600">{k.ads ? `Kendi reklam oranınla hesaplandı: ${nf(k.ads.clicks)} tıklama, ${dec(k.ads.conversions)} sipariş, ${eur(k.ads.cost)}.` : 'Bu kelimede reklam verisi yok, bütün kelimelerin ortalaması kullanıldı.'}</p>
        </div>
      </Part>

      <Part title={measured.length > 1 ? 'Ölçülen sıra' : 'Sıra geçmişi'}><LineChart height={150} invert label="Sıra" format={(v) => nf(v, 1)} data={measured.length > 1 ? measured.map((h: any) => ({ date: h.date.slice(0, 10), value: h.position })) : k.history.map((h: any) => ({ date: h.date, value: h.position }))} /></Part>

      <Part title="Google'da ilk 10" right={k.caps.serp ? <button type="button" disabled={busy === 'serp'} onClick={() => void run('serp', () => api('/keyword/check', 'POST', { keyword: k.keyword }), (r: any) => say('good', r.position ? `Şu an ${r.position}. sıradasın.` : 'İlk 30 sonuçta yoksun.'))} className={BTN.plain}>{busy === 'serp' ? <Spin on /> : <Gauge size={15} aria-hidden />}Şimdi ölç</button> : undefined}>
        {k.serp ? <>
          <p className="mb-1 text-xs text-gray-600">{dayTime(k.serp.checked_at)}, Münih, telefon görünümü{k.serp.features.ads > 0 && `, üstte ${k.serp.features.ads} reklam`}</p>
          <ol className="divide-y divide-gray-100">{k.serp.results.filter((r: any) => r.position <= 10 || r.own).map((r: any) => <li key={`${r.position}${r.url}`} className={cn('flex items-center gap-2 px-1 py-1.5 text-sm', r.own && 'rounded-lg bg-emerald-50')}><span className="w-6 text-right font-bold tabular-nums text-gray-600">{r.position}</span><a href={r.url} target="_blank" rel="noopener noreferrer" title={r.title} className="min-w-0 truncate text-gray-900 hover:underline">{r.domain}</a>{r.own && <Tag tone="good">Biz</Tag>}{r.sister && <Tag tone="info">Diğer sitemiz</Tag>}</li>)}</ol>
          {k.serp.features.questions?.length > 0 && <div className="mt-3"><p className="text-sm font-semibold text-gray-900">İnsanlar bunları da soruyor</p><ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-gray-700">{k.serp.features.questions.slice(0, 6).map((x: string) => <li key={x}>{x}</li>)}</ul></div>}
        </> : k.caps.serp ? <p className="text-sm text-gray-600">Henüz ölçülmedi.</p> : <button type="button" onClick={() => go('connections', 'serper')} className={cn(BTN.plain, 'w-full')}><KeyRound size={15} aria-hidden />Gerçek sırayı görmek için servis bağla</button>}
      </Part>

      <Part title="Bu aramada çıkan sayfaların">{k.pages.length ? <><ul className="space-y-1">{k.pages.slice(0, 5).map((p: any) => <li key={p.page}><button type="button" onClick={() => open({ kind: 'page', path: p.page, focus: k.keyword })} className={cn('flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-gray-50', FOCUS)}><RankTag p={p.position} /><span className="min-w-0 flex-1 truncate font-medium text-gray-900">{p.page}</span><span className="shrink-0 text-xs tabular-nums text-gray-600">{nf(p.impressions)} gösterim</span></button></li>)}</ul>
        <button type="button" onClick={() => open({ kind: 'page', path: k.pages[0].page, focus: k.keyword })} className={cn(BTN.plain, 'mt-2 w-full')}><PenLine size={15} aria-hidden />Bu kelime için başlığı düzenle</button></> : <p className="text-sm text-gray-600">Google bu aramada hiçbir sayfanı göstermiyor.</p>}</Part>

      {k.related.length > 0 && <Part title="Reklamda benzer aramalar"><ul className="space-y-1">{k.related.map((r: any) => <li key={r.keyword}><button type="button" onClick={() => open({ kind: 'keyword', keyword: r.keyword })} className={cn('flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-gray-50', FOCUS)}><span className="min-w-0 flex-1 truncate text-gray-900">{r.keyword}</span><span className="shrink-0 text-xs tabular-nums text-gray-600">{r.conversions ? `${dec(r.conversions)} sipariş` : `${nf(r.clicks)} tıklama`}</span></button></li>)}</ul></Part>}
    </Drawer>
  );
}
