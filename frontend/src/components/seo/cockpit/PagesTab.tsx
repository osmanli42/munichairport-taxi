'use client';

// SEO kokpiti: sayfa tablosu ve sayfa ayrıntısı (Google durumu, başlık düzenleme, kelimeler, sorunlar).
import { useMemo, useState } from 'react';
import { ArrowUpRight, Download, RefreshCw, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { SWIPE } from '../../bookings/parts';
import { MetaEditor } from './actions';
import { FIX_LABEL, partOf } from './ChecksTab';
import { api, Box, BTN, Caps, Change, Chip, Confirm, day, download, Drawer, Fact, FOCUS, inspectUrl, livePage, Loading, nf, Nothing, Part, Problem, RankTag, Tag, useApi, useRows, useRun, useSeo } from './lib';
import PageExtras, { PartId } from './PageExtras';

type Agg = { clicks: number; impressions: number; position: number };
type Row = {
  path: string; locale: 'de' | 'en' | 'tr'; type: 'home' | 'city' | 'page'; editable: boolean; title: string; meta: string; words: number | null; inlinks: number | null; gsc: Agg | null; prev: Agg | null;
  queries: Array<{ query: string } & Agg>; issues: Array<{ type: string; label: string; fix: string; by: 'meta' | 'section' | 'links' | 'hide' | 'host' | 'code'; severity: 'error' | 'warning' | 'notice'; detail: string }>; organic: { sessions: number; bookings: number; revenue: number } | null;
  index: { state: 'indexed' | 'out' | 'foreign' | 'unknown'; reason: string | null; fix: string | null; foreign: string | null; last_crawl: string | null; stale: boolean } | null; override: { title: string | null; description: string | null; updated_at: string } | null; extras: Array<'hidden' | 'section' | 'links'>;
};
type FilterId = 'all' | 'seen' | 'out' | 'foreign' | 'issues' | 'edited';
const real = (r: Row) => r.issues.filter((i) => i.severity !== 'notice');
const FILTERS: Array<[FilterId, string, (r: Row) => boolean]> = [
  ['all', 'Hepsi', () => true], ['seen', 'Google\'da görünen', (r) => (r.gsc?.impressions || 0) > 0], ['out', 'İndekste değil', (r) => r.index?.state === 'out'],
  ['foreign', 'Yabancı adres', (r) => r.index?.state === 'foreign'], ['issues', 'Sorunlu', (r) => real(r).length > 0], ['edited', 'Değiştirdiklerin', (r) => !!r.override || r.extras.length > 0],
];
type Sort = 'impressions' | 'visits' | 'inlinks' | 'path' | 'crawl';
const SORTS: Array<[Sort, string]> = [['impressions', 'En çok görünen'], ['visits', 'En çok ziyaret'], ['inlinks', 'En az iç link'], ['crawl', 'En eski tarama'], ['path', 'A–Z']];
export function IndexTag({ i }: { i: Row['index'] }) {
  if (!i || i.state === 'unknown') return <Tag tone="quiet">Bakılmadı</Tag>;
  if (i.state === 'indexed') return <Tag tone="good" title={i.last_crawl ? `Son tarama ${day(i.last_crawl)}` : undefined}>İndekste</Tag>;
  return i.state === 'foreign' ? <Tag tone="bad" title={`Google bunun yerine ${i.foreign} adresini kaydetmiş`}>Yabancı adres</Tag> : <Tag tone="warn" title={i.reason || undefined}>İndekste değil</Tag>;
}

export default function PagesTab({ target }: { target?: string }) {
  const { days, panel, open } = useSeo();
  const { data: d, error, reload } = useApi<{ pages: Row[]; counts: any; caps: Caps; overrides_enabled: boolean }>(`/pages?days=${days}`);
  const [filter, setFilter] = useState<FilterId>(FILTERS.some(([f]) => f === target) ? (target as FilterId) : 'all');
  const [lang, setLang] = useState(''), [type, setType] = useState(''), [q, setQ] = useState(''), [sort, setSort] = useState<Sort>('impressions'), [limit, setLimit] = useState(50);
  const base = useMemo(() => (d?.pages || []).filter((r) => (!lang || r.locale === lang) && (!type || r.type === type) && (!q || `${r.path} ${r.title}`.toLowerCase().includes(q.trim().toLowerCase()))), [d, lang, type, q]);
  const rows = useMemo(() => {
    const l = base.filter(FILTERS.find(([id]) => id === filter)![2]);
    const by: Record<Sort, (a: Row, b: Row) => number> = { impressions: (a, b) => (b.gsc?.impressions || 0) - (a.gsc?.impressions || 0), visits: (a, b) => (b.organic?.sessions || 0) - (a.organic?.sessions || 0), inlinks: (a, b) => (a.inlinks ?? 1e9) - (b.inlinks ?? 1e9), crawl: (a, b) => String(a.index?.last_crawl || '').localeCompare(String(b.index?.last_crawl || '')), path: (a, b) => a.path.localeCompare(b.path) };
    return l.sort(by[sort]);
  }, [base, filter, sort]);
  const shown = rows.slice(0, limit);
  const openPath = panel?.kind === 'page' ? panel.path : null;
  const show = (r: Row) => open({ kind: 'page', path: r.path });
  const list = useRows(shown, (r) => r.path, openPath, show);
  if (!d) return error ? <Problem text={error} retry={reload} /> : <Loading h={560} />;
  const select = cn('min-h-[40px] rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-gray-800', FOCUS);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[220px] flex-1 sm:max-w-xs"><span className="sr-only">Sayfa ara</span><Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" aria-hidden /><input ref={list.search} value={q} onChange={(e) => { setQ(e.target.value); setLimit(50); }} placeholder="Adres veya başlık ara" className={cn('min-h-[40px] w-full rounded-lg border border-gray-300 bg-white pl-9 pr-3 text-[15px]', FOCUS)} /></label>
        <select aria-label="Dil" value={lang} onChange={(e) => setLang(e.target.value)} className={select}><option value="">Bütün diller</option><option value="de">Almanca</option><option value="en">İngilizce</option><option value="tr">Türkçe</option></select>
        <select aria-label="Tür" value={type} onChange={(e) => setType(e.target.value)} className={select}><option value="">Bütün türler</option><option value="city">Şehir sayfaları</option><option value="page">Diğer sayfalar</option></select>
        <select aria-label="Sırala" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={select}>{SORTS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button type="button" onClick={() => download('seo-sayfalar.csv', [['Sayfa', 'Başlık', 'Google', 'Son tarama', 'Gösterim', 'Tıklama', 'Sıra', 'Reklamsız ziyaret', 'İç link', 'Kelime sayısı', 'Sorunlar'], ...rows.map((r) => [r.path, r.title, r.index?.state === 'indexed' ? 'İndekste' : r.index?.reason || '', r.index?.last_crawl, r.gsc?.impressions, r.gsc?.clicks, r.gsc?.position, r.organic?.sessions, r.inlinks, r.words, real(r).map((i) => i.label).join(', ')])])} className={cn(BTN.plain, 'ml-auto')}><Download size={15} aria-hidden />CSV</button>
      </div>
      <div className={cn('relative -mx-1 flex gap-2 px-1 py-0.5 sm:flex-wrap', SWIPE)}>{FILTERS.map(([id, label, f]) => <Chip key={id} on={filter === id} count={id === 'all' ? base.length : base.filter(f).length} onClick={() => { setFilter(id); setLimit(50); }}>{label}</Chip>)}</div>
      {!d.overrides_enabled && <p className="rounded-xl bg-amber-50 px-4 py-2.5 text-sm text-amber-900 ring-1 ring-amber-200">Buradan yapılan başlık değişiklikleri kapalı, site kendi metinlerini gösteriyor. Otopilot sekmesinden açabilirsin.</p>}
      <Box>
        {!rows.length ? <Nothing>Bu seçimde sayfa yok.</Nothing> : <div className="relative overflow-x-auto"><table className="w-full text-sm">
          <thead className="border-b border-gray-200 text-left text-gray-600"><tr><th scope="col" className="py-2 pl-4 pr-2 font-semibold">Sayfa</th><th scope="col" className="hidden px-2 py-2 font-semibold sm:table-cell">Google</th><th scope="col" className="px-2 py-2 text-right font-semibold">Gösterim</th><th scope="col" className="hidden px-2 py-2 text-right font-semibold sm:table-cell">Sıra</th><th scope="col" className={cn('hidden px-2 py-2 text-right font-semibold', !panel && 'lg:table-cell')}>Ziyaret</th><th scope="col" className={cn('hidden py-2 pl-2 pr-4 text-right font-semibold', !panel && 'lg:table-cell')} title="Kendi sayfalarından gelen link sayısı">İç link</th></tr></thead>
          <tbody className="divide-y divide-gray-100">{shown.map((r) => (
            <tr key={r.path} data-row={r.path} onClick={() => { list.setActive(r.path); show(r); }} className={cn('cursor-pointer scroll-mt-24 hover:bg-gray-50', list.active === r.path && 'bg-primary-50 hover:bg-primary-50')}>
              <td className="w-full max-w-0 py-2 pl-4 pr-2"><button type="button" onClick={(e) => { e.stopPropagation(); list.setActive(r.path); show(r); }} className={cn('block max-w-full truncate rounded text-left text-[15px] font-semibold text-gray-900', FOCUS)}>{r.override?.title || r.title || r.path}</button><span className="flex items-center gap-1.5 text-xs text-gray-600"><span className="truncate">{r.path}</span><span className="shrink-0 sm:hidden"><IndexTag i={r.index} /></span>{r.override && <Tag tone="info">değiştirildi</Tag>}{real(r).length > 0 && <Tag tone={r.issues.some((i) => i.severity === 'error') ? 'bad' : 'warn'} title={real(r).map((i) => i.label).join(', ')}>{real(r).length} sorun</Tag>}</span></td>
              <td className="hidden whitespace-nowrap px-2 py-2 sm:table-cell"><IndexTag i={r.index} /></td>
              <td className="px-2 py-2 text-right tabular-nums text-gray-800">{r.gsc ? nf(r.gsc.impressions) : '–'}<div><Change now={r.gsc?.impressions} before={r.prev?.impressions} percent /></div></td>
              <td className="hidden px-2 py-2 text-right sm:table-cell"><RankTag p={r.gsc?.impressions ? r.gsc.position : null} /></td>
              <td className={cn('hidden px-2 py-2 text-right tabular-nums text-gray-800', !panel && 'lg:table-cell')}>{r.organic ? nf(r.organic.sessions) : '–'}</td>
              <td className={cn('hidden py-2 pl-2 pr-4 text-right tabular-nums text-gray-800', !panel && 'lg:table-cell')}>{r.inlinks ?? '–'}</td>
            </tr>))}</tbody>
        </table></div>}
        {rows.length > limit && <div className="border-t border-gray-100 p-3 text-center"><button type="button" onClick={() => setLimit(limit + 100)} className={BTN.plain}>Daha fazla göster ({nf(rows.length - limit)})</button></div>}
      </Box>
      {openPath && <PageDrawer path={openPath} focus={panel?.kind === 'page' ? panel.focus : undefined} part={panel?.kind === 'page' ? panel.part : undefined} onNav={shown.length > 1 ? list.move : null} />}
    </div>
  );
}

export function PageDrawer({ path, focus, part, onNav }: { path: string; focus?: string; part?: PartId; onNav?: ((by: number) => void) | null }) {
  const { days, open, say } = useSeo();
  const { data: d, error, reload } = useApi<{ pages: Row[]; caps: Caps; overrides_enabled: boolean }>(`/pages?days=${days}`);
  const { data: log } = useApi<{ log: any[] }>('/autopilot');
  const { busy, run } = useRun();
  const r = d?.pages.find((p) => p.path === path);
  const close = () => open(null);
  const head = <><p className="break-words text-base font-bold leading-snug text-gray-900">{r?.override?.title || r?.title || path}</p><a href={livePage(path)} target="_blank" rel="noopener noreferrer" className="mt-0.5 inline-flex max-w-full items-center gap-1 break-all text-sm text-primary-600 underline">{path}<ArrowUpRight size={13} className="shrink-0" aria-hidden /></a></>;
  if (!d) return <Drawer label={path} head={head} onClose={close} onNav={onNav}>{error ? <Problem text={error} retry={reload} /> : <><Loading h={90} /><Loading h={260} /></>}</Drawer>;
  if (!r) return <Drawer label={path} head={head} onClose={close} onNav={onNav}><Nothing>Bu sayfa için henüz veri yok.</Nothing></Drawer>;
  const last = log?.log.find((a) => a.kind === 'set_meta' && a.target === path && a.status === 'applied');
  const start = r.override ? { title: r.override.title || '', description: r.override.description || '' } : undefined;
  return (
    <Drawer label={path} head={head} onClose={close} onNav={onNav}>
      <dl className="grid grid-cols-3 gap-2"><Fact label="Gösterim" title={`Son ${days} gün`}>{nf(r.gsc?.impressions || 0)}</Fact><Fact label="Tıklama">{nf(r.gsc?.clicks || 0)}</Fact><Fact label="Reklamsız ziyaret">{nf(r.organic?.sessions || 0)}</Fact></dl>

      <Part title="Google bu sayfayı nasıl görüyor?" right={<IndexTag i={r.index} />}>
        <div className={cn('rounded-xl p-3 text-sm', r.index?.state === 'foreign' ? 'bg-red-50 text-red-900' : r.index?.state === 'out' ? 'bg-amber-50 text-amber-900' : 'bg-gray-50 text-gray-700')}>
          {r.index?.state === 'foreign' ? <>Google bu sayfanın yerine <b>{r.index.foreign}</b> adresini kaydetmiş. Büyük ihtimalle Ekim ayındaki saldırıdan kalma. Sayfa bugün temiz, yeniden taranınca düzelmesi beklenir.</> : r.index?.state === 'out' ? <>{r.index.reason}. {r.index.fix}</> : r.index?.state === 'indexed' ? 'Sayfa arama sonuçlarında gösterilebiliyor.' : 'Durum henüz sorgulanmadı.'}
          {r.index?.last_crawl && <span className="block pt-1 text-xs opacity-90">Son tarama {day(r.index.last_crawl)}{r.index.stale && ', yani Google eski hâlini biliyor'}</span>}
        </div>
        <a href={inspectUrl(path)} target="_blank" rel="noopener noreferrer" className={cn(BTN.plain, 'mt-2 w-full')}>{r.index?.state === 'indexed' ? 'Search Console\'da aç' : 'Search Console\'da yeniden taranmasını iste'}<ArrowUpRight size={14} aria-hidden /></a>
      </Part>

      <Part title="Google'daki başlık ve açıklama" right={r.override && <Tag tone="info">Elle değiştirildi</Tag>}>
        {r.editable ? <MetaEditor key={`${path}|${r.override?.updated_at || ''}`} path={path} start={start} focus={focus} caps={d.caps} saving={busy === 'save'} saveLabel="Yayınla" question="Bu metin 1–2 dakika içinde sitede yayına girer. Yayınlansın mı?" onSave={(v) => void run('save', () => api('/page-meta', 'PUT', { path, ...v }), 'Yeni başlık yayınlandı. Kontrol listesi 2 dakika içinde kendiliğinden yenilenir.')}
          extra={last && r.override && <Confirm label="Önceki metne dön" question="Son değişikliği geri alayım mı?" yes="Evet, geri al" className={BTN.plain} busy={busy === 'undo'} onYes={() => void run('undo', () => api(`/actions/${last.id}/revert`, 'POST', {}), 'Önceki metne dönüldü.')} />} />
          : <p className="text-sm text-gray-600">Bu sayfanın başlığı buradan değiştirilemiyor. Google'da da çıkması gerekmeyen veya kodla yönetilen bir sayfa.</p>}
      </Part>

      <PageExtras path={path} part={part} caps={d.caps} />

      <Part title="Hangi aramalarda çıkıyor?">{r.queries.length ? <ul className="space-y-1">{r.queries.map((x) => <li key={x.query}><button type="button" onClick={() => open({ kind: 'keyword', keyword: x.query })} className={cn('flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-gray-50', FOCUS)}><RankTag p={x.position} /><span className="min-w-0 flex-1 truncate font-medium text-gray-900">{x.query}</span><span className="shrink-0 text-xs tabular-nums text-gray-600">{nf(x.impressions)} gösterim</span></button></li>)}</ul> : <p className="text-sm text-gray-600">Son {days} günde Google bu sayfayı göstermedi.</p>}</Part>

      <Part title="Sayfanın durumu" right={<button type="button" disabled={busy === 'check'} onClick={() => void run('check', () => api('/checks/page', 'POST', { path }), (x: any) => say(x.open ? 'info' : 'good', x.open ? `Kontrol edildi, ${x.open} not var.` : 'Kontrol edildi, sorun yok.'))} className="inline-flex min-h-[36px] items-center gap-1.5 text-sm font-semibold text-primary-600 underline disabled:opacity-60"><RefreshCw size={14} className={cn(busy === 'check' && 'animate-spin motion-reduce:animate-none')} aria-hidden />Şimdi kontrol et</button>}><ul className="space-y-1.5 text-sm text-gray-700">
        {r.issues.map((i) => <li key={i.type + i.detail} className="flex items-start gap-2"><Tag tone={i.severity === 'error' ? 'bad' : i.severity === 'warning' ? 'warn' : 'quiet'}>{i.severity === 'error' ? 'Hata' : i.severity === 'warning' ? 'Uyarı' : 'Not'}</Tag><span className="min-w-0 flex-1 break-words"><span className="font-medium text-gray-900">{i.label}</span>{i.detail && <span className="block text-gray-600">{i.detail}</span>}<span className="block text-gray-600">{i.fix}</span>{partOf(i.by) && <button type="button" onClick={() => open({ kind: 'page', path, part: partOf(i.by) })} className="min-h-[32px] font-semibold text-primary-600 underline">{FIX_LABEL[i.by]}</button>}</span></li>)}
        <li>{r.words != null ? `${nf(r.words)} kelime metin` : 'Metin ölçülmedi'}{r.inlinks != null && `, ${r.inlinks} iç link`}{(r.inlinks ?? 99) < 3 && '. İlgili sayfalardan buraya link vermek yardımcı olur.'}</li>
      </ul></Part>
      <button type="button" onClick={() => { void navigator.clipboard.writeText(livePage(path)); say('info', 'Adres kopyalandı.'); }} className={BTN.plain}>Adresi kopyala</button>
    </Drawer>
  );
}
