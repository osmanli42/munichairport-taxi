'use client';

// SEO kokpiti: rakipler. Kelime × alan adı tablosu, girenler ve çıkanlar; altında haftalık ayrıntı.
import { useState } from 'react';
import { ArrowDownRight, ArrowUpRight, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Competitors } from '../Extras';
import { Box, BTN, Chip, day, FOCUS, Loading, Nothing, Problem, Tag, useApi, useSeo } from './lib';

type Kind = 'own' | 'sister' | 'directory' | 'platform' | 'airport' | 'taxi';
const KIND: Record<Kind, string> = { own: 'Biz', sister: 'Diğer sitemiz', taxi: 'Taksi / transfer', platform: 'Platform', directory: 'Rehber', airport: 'Havalimanı' };
// Tek renk: sıra ne kadar iyiyse o kadar koyu
const cell = (p: number) => (p <= 3 ? 'bg-primary-600 text-white' : p <= 6 ? 'bg-primary-300 text-primary-900' : 'bg-primary-100 text-primary-900');

export default function RivalsTab() {
  const { open, go } = useSeo();
  const { data: d, error, reload } = useApi('/rivals');
  const [kind, setKind] = useState<Kind | null>(null);
  const [more, setMore] = useState(false);
  if (!d) return error ? <Problem text={error} retry={reload} /> : <Loading h={520} />;
  if (!d.available) return <Box title="Rakipler"><Nothing>Haftalık rakip taraması henüz yok. Her pazartesi 09:00'da çalışır. <button type="button" onClick={() => go('connections', 'serper')} className="font-semibold underline">Servis bağlarsan</button> kelimeleri kendin de ölçebilirsin.</Nothing></Box>;
  const rows = d.rows.filter((r: any) => !kind || r.kind === kind);
  const ours = d.rows.some((r: any) => r.kind === 'own');
  const kinds = (Object.keys(KIND) as Kind[]).filter((k) => d.rows.some((r: any) => r.kind === k));
  const news = d.changes.filter((c: any) => c.type === 'in'), gone = d.changes.filter((c: any) => c.type === 'out');
  return (
    <div className="space-y-4">
      {!ours && <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">Bu {d.keywords.length} aramanın hiçbirinde ilk 10'da değiliz. Tablo, orada kimlerin olduğunu gösterir.</p>}
      <Box title="İlk 10'da kim var?" sub={`Google.de, son ölçüm ${day(d.last)}. ${d.weeks} hafta kayıtlı.`}>
        <div className="flex flex-wrap gap-2 px-4 pb-3 sm:px-5"><Chip on={!kind} count={d.rows.length} onClick={() => setKind(null)}>Hepsi</Chip>{kinds.map((k) => <Chip key={k} on={kind === k} count={d.rows.filter((r: any) => r.kind === k).length} onClick={() => setKind(kind === k ? null : k)}>{KIND[k]}</Chip>)}</div>
        <div className="relative overflow-x-auto"><table className="w-full text-sm">
          <thead className="border-y border-gray-200 text-gray-600"><tr><th scope="col" className="sticky left-0 bg-white py-2 pl-4 pr-2 text-left font-semibold sm:pl-5">Alan adı</th>{d.keywords.map((k: any) => <th key={k.keyword} scope="col" className="min-w-[120px] px-2 py-2 text-center align-bottom font-semibold"><button type="button" onClick={() => open({ kind: 'keyword', keyword: k.keyword })} className={cn('rounded leading-tight text-gray-800 hover:underline', FOCUS)}>{k.keyword}</button></th>)}<th scope="col" className="hidden px-3 py-2 text-right font-semibold md:table-cell" title="Kaç haftada ilk 10'da göründü">Hafta</th></tr></thead>
          <tbody className="divide-y divide-gray-100">{(more ? rows : rows.slice(0, 15)).map((r: any) => (
            <tr key={r.domain} className={cn(r.kind === 'own' && 'bg-emerald-50')}>
              <th scope="row" className={cn('sticky left-0 max-w-[150px] py-2 sm:max-w-[240px] pl-4 pr-2 text-left sm:pl-5', r.kind === 'own' ? 'bg-emerald-50' : 'bg-white')}><a href={`https://${r.domain}`} target="_blank" rel="noopener noreferrer" className="block truncate font-semibold text-gray-900 hover:underline">{r.domain}</a><span className="text-xs font-normal text-gray-600">{KIND[r.kind as Kind]}</span></th>
              {r.cells.map((c: any) => <td key={c.keyword} className="px-2 py-2 text-center">{c.now == null ? <span className="text-gray-400">{c.before != null ? <span title={`Önceki ölçümde ${c.before}. sıradaydı`} className="text-xs">çıktı</span> : '–'}</span> : <a href={c.url || undefined} target="_blank" rel="noopener noreferrer" title={c.title || undefined} className={cn('inline-flex min-w-[52px] items-center justify-center gap-0.5 rounded-lg px-2 py-1.5 font-bold tabular-nums', FOCUS, cell(c.now))}>{c.now}{c.before != null && c.before !== c.now && <span className="text-[11px] font-semibold" aria-label={c.before > c.now ? `${c.before - c.now} sıra yükseldi` : `${c.now - c.before} sıra düştü`}>{c.before > c.now ? '▲' : '▼'}{Math.abs(c.before - c.now)}</span>}{c.before == null && <span className="text-[11px] font-semibold">yeni</span>}</a>}</td>)}
              <td className="hidden px-3 py-2 text-right tabular-nums text-gray-700 md:table-cell">{r.weeks_in}/{r.weeks_total}</td>
            </tr>))}</tbody>
        </table></div>
        {rows.length > 15 && <div className="border-t border-gray-100 p-3 text-center"><button type="button" onClick={() => setMore(!more)} className={BTN.plain}>{more ? 'Daha az göster' : `${rows.length - 15} alan adı daha`}</button></div>}
        <p className="border-t border-gray-100 px-4 py-2 text-xs text-gray-600 sm:px-5">Küçük ok, yaklaşık bir ay önceki ölçüme göre değişimi gösterir. Kelime başlığına basınca ayrıntısı açılır.</p>
      </Box>
      {(news.length > 0 || gone.length > 0) && <div className="grid gap-4 md:grid-cols-2">
        {([['İlk 10\'a girenler', news, ArrowUpRight], ['İlk 10\'dan düşenler', gone, ArrowDownRight]] as const).map(([title, list, Icon]) => <Box key={title} title={title} sub="Yaklaşık bir ay öncesine göre">{list.length ? <ul className="divide-y divide-gray-100 pb-2">{list.map((c: any) => <li key={c.domain + c.keyword} className="flex items-center gap-2 px-4 py-2 text-sm sm:px-5"><Icon size={15} className="shrink-0 text-gray-500" aria-hidden /><span className="min-w-0 flex-1"><b className="font-semibold text-gray-900">{c.domain}</b><span className="block truncate text-xs text-gray-600">{c.keyword}</span></span><Tag tone="quiet">{c.position}. sıra</Tag></li>)}</ul> : <Nothing>Değişiklik yok.</Nothing>}</Box>)}
      </div>}
      <details className="group"><summary className={cn(BTN.plain, 'cursor-pointer list-none')}><ChevronDown size={15} className="transition-transform group-open:rotate-180" aria-hidden />Haftalık raporun ayrıntısı ve yeni kelime fikirleri</summary><div className="mt-4"><Competitors /></div></details>
    </div>
  );
}
