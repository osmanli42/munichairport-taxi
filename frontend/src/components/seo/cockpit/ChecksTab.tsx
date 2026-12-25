'use client';

// Site sağlığı → Kontroller: taramanın baktığı her şey, geçenler dahil. Her satırda ne yapılacağı ve düzeltme düğmesi.
import { useEffect, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, CircleDashed, Copy, Info, OctagonAlert, Play } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { PartId } from './PageExtras';
import { api, Box, BTN, CARD, Chip, day, dayTime, FOCUS, livePage, Loading, nf, Problem, Spin, useApi, useRun, useSeo } from './lib';

type By = 'meta' | 'section' | 'links' | 'hide' | 'host' | 'code';
type CheckRow = { type: string; label: string; fix: string; by: By; checked: boolean; severity: 'error' | 'warning' | 'notice' | null; count: number; pages: Array<{ path: string; detail: string; since: string }> };
type Board = { last: any; previous: any; fixed_30d: number; running: { done: number; total: number } | null; known_hosts: string[]; groups: Array<{ id: string; label: string; checks: CheckRow[] }> };
const LOOK = { error: [OctagonAlert, 'text-red-700', 'Hata'], warning: [AlertTriangle, 'text-amber-600', 'Uyarı'], notice: [Info, 'text-gray-500', 'Not'] } as const;
export const FIX_LABEL: Record<By, string> = { meta: 'Metni düzelt', section: 'Bölüm ekle', links: 'Link ver', hide: 'Ayarı aç', host: 'Tanıyorum', code: '' };
export const partOf = (by: By): PartId | undefined => (by === 'section' || by === 'links' || by === 'hide' ? by : undefined);

export default function ChecksTab() {
  const { data: d, error, reload } = useApi<Board>('/checks');
  const { open, say } = useSeo();
  const { busy, run } = useRun();
  const [only, setOnly] = useState(true);
  const [row, setRow] = useState<string | null>(null);
  const running = d?.running;
  // Tarama sürerken ilerleme kendini yeniler
  useEffect(() => { if (!running) return; const t = setInterval(reload, 5000); return () => clearInterval(t); }, [!!running, reload]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return error ? <Problem text={error} retry={reload} /> : <div className="space-y-4"><Loading h={96} /><Loading h={460} /></div>;
  const checks = d.groups.flatMap((g) => g.checks), bad = checks.filter((c) => c.count), fresh = checks.filter((c) => !c.checked).length, looked = checks.length - fresh, ok = looked - bad.length;
  const copy = (c: CheckRow) => {
    const text = [`flughafen-muenchen.taxi SEO kontrolü: ${c.label}`, `Yapılacak: ${c.fix}`, `Sayfalar (${c.count}):`, ...c.pages.slice(0, 30).map((p) => `- ${livePage(p.path)}${p.detail ? ` (${p.detail})` : ''}`), 'Bu sorunu sitenin kodunda düzelt, önce localhost\'ta göster.'].join('\n');
    void navigator.clipboard.writeText(text).then(() => say('good', 'Kopyalandı. Claude\'a yapıştırabilirsin.'));
  };
  return (
    <div className="space-y-4">
      <section className={cn(CARD, 'flex flex-wrap items-center gap-x-6 gap-y-3 p-4 sm:p-5')}>
        <div className="mr-auto min-w-[240px] flex-1"><h2 className="text-lg font-bold text-gray-900">{!looked ? 'Henüz tarama yok' : bad.length ? `${looked} kontrolden ${ok} tanesi temiz` : `${looked} kontrolün hepsi temiz`}</h2>
          <p className="text-sm text-gray-600">{running ? `Tarama sürüyor: ${nf(running.done)} / ${nf(running.total)} sayfa` : d.last ? `Son tarama ${dayTime(d.last.at)}, ${nf(d.last.pages)} sayfa, puan ${d.last.score}/100. Son 30 günde ${nf(d.fixed_30d)} sorun kapandı.` : 'İlk taramayı sen başlatabilirsin.'} Her pazar sabahı kendiliğinden tarar.</p>
          {fresh > 0 && !running && <p className="mt-1 text-sm font-medium text-amber-800">{fresh} yeni kontrol eklendi. Bunlara bir sonraki taramada bakılacak.</p>}
          {running && <div className="mt-2 h-1.5 max-w-md overflow-hidden rounded-full bg-gray-200" role="progressbar" aria-label="Tarama" aria-valuemin={0} aria-valuemax={running.total} aria-valuenow={running.done}><div className="h-full rounded-full bg-primary-600 transition-[width]" style={{ width: `${(running.done / Math.max(1, running.total)) * 100}%` }} /></div>}</div>
        <button type="button" disabled={!!running || busy === 'scan'} onClick={() => void run('scan', () => api('/checks/run', 'POST', {}), 'Tarama başladı. Yaklaşık 8–10 dakika sürer, sayfadan ayrılabilirsin.').then(() => setTimeout(reload, 2500))} className={BTN.main}>{running || busy === 'scan' ? <Spin on /> : <Play size={15} aria-hidden />}{running ? 'Taranıyor' : 'Şimdi tara'}</button>
      </section>
      <div className="flex flex-wrap gap-2"><Chip on={only} count={bad.length} onClick={() => setOnly(true)}>Sorun bulunanlar</Chip><Chip on={!only} count={checks.length} onClick={() => setOnly(false)}>Bütün kontroller</Chip></div>
      {only && !bad.length && <Box><p className="flex items-center justify-center gap-2 px-5 py-10 text-sm font-semibold text-emerald-800"><Check size={18} aria-hidden />Son taramada sorun bulunmadı.</p></Box>}
      {d.groups.map((g) => {
        const list = g.checks.filter((c) => !only || c.count).sort((a, b) => Number(!!b.count) - Number(!!a.count));
        return list.length > 0 && (
          <Box key={g.id} title={g.label} right={g.checks.every((c) => c.checked && !c.count) ? <span className="inline-flex items-center gap-1 text-sm font-semibold text-emerald-800"><Check size={15} aria-hidden />Temiz</span> : undefined}>
            <ul className="divide-y divide-gray-100 pb-1">{list.map((c) => {
              const [Icon, tone, word] = c.severity ? LOOK[c.severity] : c.checked ? [Check, 'text-emerald-700', 'Temiz'] : [CircleDashed, 'text-gray-400', 'Henüz bakılmadı'];
              const on = row === c.type;
              return (
                <li key={c.type}>
                  <button type="button" disabled={!c.count} aria-expanded={c.count ? on : undefined} onClick={() => setRow(on ? null : c.type)} className={cn('flex min-h-[48px] w-full items-center gap-3 px-4 py-2 text-left enabled:hover:bg-gray-50 sm:px-5', FOCUS)}>
                    <Icon size={18} className={cn('shrink-0', tone)} aria-hidden /><span className="sr-only">{word}:</span><span className={cn('mr-auto min-w-0 text-[15px]', c.count ? 'font-semibold text-gray-900' : 'text-gray-700')}>{c.label}</span>
                    {!c.checked && <span className="shrink-0 text-sm text-gray-600">Henüz bakılmadı</span>}
                    {c.count > 0 && <><span className="shrink-0 text-sm tabular-nums text-gray-700">{nf(c.count)} sayfa</span><ChevronDown size={16} className={cn('shrink-0 text-gray-500 transition-transform', on && 'rotate-180')} aria-hidden /></>}
                  </button>
                  {on && c.count > 0 && <div className="space-y-3 bg-gray-50 px-4 py-3 sm:px-5">
                    <div className="flex flex-wrap items-center gap-3"><p className="min-w-[220px] flex-1 text-sm text-gray-800">{c.fix}</p>{c.by === 'code' && <button type="button" onClick={() => copy(c)} className={BTN.plain}><Copy size={15} aria-hidden />Claude için kopyala</button>}</div>
                    <PageList c={c} busy={busy} onFix={(p) => (c.by === 'host' ? void run(p.detail, () => api('/checks/host', 'POST', { host: p.detail }), `${p.detail} artık tanınıyor.`) : open({ kind: 'page', path: p.path, part: partOf(c.by) }))} />
                  </div>}
                </li>
              );
            })}</ul>
          </Box>
        );
      })}
    </div>
  );
}

function PageList({ c, onFix, busy }: { c: CheckRow; onFix: (p: { path: string; detail: string }) => void; busy: string | null }) {
  const [all, setAll] = useState(false);
  const { open } = useSeo();
  return (
    <><ul className="divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white">{(all ? c.pages : c.pages.slice(0, 8)).map((p, i) => (
      <li key={p.path + p.detail + i} className="flex items-center gap-3 px-3 py-2"><button type="button" onClick={() => open({ kind: 'page', path: p.path })} className={cn('min-w-0 flex-1 rounded text-left', FOCUS)}><span className="block truncate text-sm font-semibold text-gray-900">{p.path === '/' ? 'Ana sayfa' : p.path}</span><span className="block break-words text-xs text-gray-600">{p.detail && `${p.detail}, `}{day(p.since)} tarihinden beri</span></button>
        {c.by !== 'code' && <button type="button" disabled={busy === p.detail} onClick={() => onFix(p)} className={cn(BTN.plain, 'shrink-0')}>{FIX_LABEL[c.by]}</button>}</li>))}</ul>
      {c.pages.length > 8 && <button type="button" onClick={() => setAll(!all)} className="min-h-[36px] text-sm font-semibold text-primary-600 underline">{all ? 'Daha az göster' : `${c.pages.length - 8} satır daha`}</button>}</>
  );
}
