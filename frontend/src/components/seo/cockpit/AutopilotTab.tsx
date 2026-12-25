'use client';

// SEO kokpiti: otopilot. Kurallar, onay kuyruğu, geçmiş ve etkisi, güvenlik sınırları.
import { useEffect, useState } from 'react';
import { ChevronRight, KeyRound, Play, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Segmented } from '../../bookings/parts';
import { act, StatusTag } from './actions';
import { Action, api, Box, BTN, CARD, dayTime, FOCUS, Loading, nf, Nothing, Problem, Spin, Tag, Toggle, usd, useApi, useRun, useSeo } from './lib';

type Mode = 'off' | 'suggest' | 'auto';
const MODE: Record<Mode, string> = { off: 'Kapalı', suggest: 'Öner', auto: 'Otomatik' };
type Rule = { id: string; name: string; what: string; modes: Mode[]; mode: Mode; ready: boolean; needs?: string; needs_label: string | null; every: string; group: 'pages' | 'google' | 'data' };
const GROUPS: Array<[Rule['group'], string]> = [['pages', 'Sayfalar'], ['google', 'Arama motorları'], ['data', 'Takip ve rapor']];
const PROVIDER_FOR: Record<string, string> = { serp: 'serper', metrics: 'dataforseo', backlinks: 'dataforseo', ai: 'anthropic' };

export default function AutopilotTab() {
  const { open, go, say } = useSeo();
  const { data: d, error, reload } = useApi('/autopilot');
  const { busy, run } = useRun();
  const [cfg, setCfg] = useState<any>(null);
  const [log, setLog] = useState(10);
  useEffect(() => { if (d) setCfg(d.config); }, [d]);
  if (!d || !cfg) return error ? <Problem text={error} retry={reload} /> : <div className="space-y-4"><Loading h={120} /><Loading h={420} /></div>;
  const save = (p: any, text = 'Kaydedildi.') => { setCfg({ ...cfg, ...p, modes: { ...cfg.modes, ...(p.modes || {}) } }); void run('cfg', () => api('/autopilot', 'PUT', p), text); };
  const scan = () => void run('scan', () => api('/autopilot/run', 'POST', {}), (r: any) => {
    const bad = r.rules.filter((x: any) => x.error);
    say(bad.length ? 'bad' : 'good', `${r.proposed ? `${r.proposed} yeni öneri var.` : 'Yeni öneri çıkmadı.'}${r.applied ? ` ${r.applied} değişiklik uygulandı.` : ''}${bad.length ? ` ${bad.length} kural hata verdi: ${bad[0].error}` : ''}`);
  });
  const errorOf = (id: string) => d.last_run?.rules.find((r: any) => r.rule === id)?.error;
  return (
    <div className="space-y-4">
      <section className={cn(CARD, 'flex flex-wrap items-center gap-4 p-4 sm:p-5', cfg.enabled && 'ring-emerald-300')}>
        <Toggle on={cfg.enabled} disabled={busy === 'cfg'} label="Otopilot" onChange={(v) => save({ enabled: v }, v ? 'Otopilot açık. Yarın sabah 07:10\'da ilk kez çalışır.' : 'Otopilot kapandı.')} />
        <div className="mr-auto min-w-[240px] flex-1"><h2 className="text-lg font-bold text-gray-900">Otopilot {cfg.enabled ? 'açık' : 'kapalı'}</h2><p className="text-sm text-gray-600">{cfg.enabled ? 'Her sabah 07:10\'da kuralları çalıştırır. „Otomatik“ seçtiklerini kendi yapar, diğerlerini onayına sunar.' : 'Kapalıyken hiçbir şey kendiliğinden değişmez. „Şimdi tara“ sadece öneri çıkarır.'}</p>{d.last_run && <p className="mt-1 text-xs text-gray-600">Son tarama {dayTime(d.last_run.at)}: {d.last_run.proposed} öneri, {d.last_run.applied} değişiklik</p>}</div>
        <button type="button" disabled={busy === 'scan' || d.running} onClick={scan} className={BTN.main}>{busy === 'scan' || d.running ? <Spin on /> : <Play size={15} aria-hidden />}{busy === 'scan' ? 'Taranıyor' : 'Şimdi tara'}</button>
      </section>

      <Box title={`Onayını bekleyenler${d.queue.length ? ` (${d.queue.length})` : ''}`} right={d.queue.length > 1 ? <button type="button" onClick={() => open({ kind: 'action', action: d.queue[0], queue: d.queue })} className={BTN.plain}>Sırayla incele<ChevronRight size={15} aria-hidden /></button> : undefined}>
        {!d.queue.length ? <Nothing>Bekleyen öneri yok.</Nothing> : <ul className="divide-y divide-gray-100">{d.queue.map((a: Action) => (
          <li key={a.id} className="flex items-center gap-3 px-4 py-3 hover:bg-gray-50 sm:px-5">
            <button type="button" onClick={() => open({ kind: 'action', action: a })} className={cn('min-w-0 flex-1 rounded text-left', FOCUS)}><span className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-gray-900">{['set_meta', 'add_links', 'redirect'].includes(a.kind) ? a.target : a.title}{a.status === 'failed' && <StatusTag a={a} />}</span><span className="line-clamp-2 break-words text-sm text-gray-600">{a.error || (['set_meta', 'add_links', 'redirect'].includes(a.kind) ? `${a.title}. ${(a.reason || '').replace(/^./, (c) => c.toLocaleUpperCase('tr'))}` : a.reason?.replace(/\n/g, ' · '))}</span></button>
            <button type="button" onClick={() => void run(`r${a.id}`, () => act(a.id, 'reject'), 'Öneri reddedildi.')} aria-label={`Reddet: ${a.title}`} title="Reddet" className={cn(BTN.icon, 'hidden sm:inline-flex')}>{busy === `r${a.id}` ? <Spin on /> : <X size={16} />}</button>
            <button type="button" onClick={() => open({ kind: 'action', action: a, queue: d.queue })} className={BTN.plain}>İncele<ChevronRight size={15} aria-hidden /></button>
          </li>))}</ul>}
      </Box>

      <Box title="Kurallar" sub="Öner: sana sorar. Otomatik: kendisi yapar, buradan geri alabilirsin.">
        <div className="pb-2">{GROUPS.map(([g, label]) => <div key={g}><h3 className="bg-gray-50 px-4 py-2 text-sm font-semibold text-gray-700 sm:px-5">{label}</h3><ul className="divide-y divide-gray-100">{d.rules.filter((r: Rule) => r.group === g).map((r: Rule) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
            <div className="min-w-[240px] flex-1"><p className="text-[15px] font-semibold text-gray-900">{r.name}</p><p className="text-sm text-gray-600">{r.what} <span className="whitespace-nowrap text-gray-500">{r.every}.</span></p>{errorOf(r.id) && <p className="mt-1 text-sm text-red-700">Son hata: {errorOf(r.id)}</p>}{r.id === 'rank_check' && r.ready && cfg.modes.rank_check !== 'off' && <RankPlan cfg={cfg} save={save} />}</div>
            {r.ready ? <Segmented<Mode> label={r.name} value={cfg.modes[r.id]} options={r.modes.map((m) => [m, r.modes.length === 2 && m === 'auto' ? 'Açık' : MODE[m]])} onChange={(m) => save({ modes: { [r.id]: m } })} />
              : <button type="button" onClick={() => go('connections', PROVIDER_FOR[r.needs || ''])} className={BTN.plain}><KeyRound size={15} aria-hidden />Servis bağla</button>}
          </li>))}</ul></div>)}</div>
      </Box>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Box title="Yapılanlar" sub="Başlık değişikliklerinin etkisi 28 gün önce ve sonra karşılaştırılır.">
          {!d.log.length ? <Nothing>Henüz bir değişiklik yok.</Nothing> : <><ul className="divide-y divide-gray-100">{d.log.slice(0, log).map((a: Action) => (
            <li key={a.id} className="flex items-start gap-3 px-4 py-3 sm:px-5"><button type="button" onClick={() => open({ kind: 'action', action: a })} className={cn('min-w-0 flex-1 rounded text-left', FOCUS)}><span className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-gray-900">{a.title}<StatusTag a={a} />{a.payload?.auto && <Tag tone="info">otomatik</Tag>}</span><span className="block break-words text-sm text-gray-600">{a.kind === 'set_meta' ? a.target : a.target.slice(0, 120)}, {dayTime(a.decided_at)}</span><Effect a={a} /></button>
              {a.status === 'applied' && ['set_meta', 'add_links', 'add_section', 'hide_page', 'redirect', 'track_keyword', 'index_request'].includes(a.kind) && <button type="button" title="Geri al" aria-label={`Geri al: ${a.title}`} disabled={!!busy} onClick={() => void run(`u${a.id}`, () => act(a.id, 'revert'), 'Geri alındı.')} className={BTN.icon}>{busy === `u${a.id}` ? <Spin on /> : <RotateCcw size={16} />}</button>}</li>))}</ul>
            {d.log.length > log && <div className="border-t border-gray-100 p-3 text-center"><button type="button" onClick={() => setLog(log + 20)} className={BTN.plain}>Daha fazla göster</button></div>}</>}
        </Box>
        <Box title={<span className="inline-flex items-center gap-2"><ShieldCheck size={18} className="text-emerald-700" aria-hidden />Sınırlar</span>}>
          <div className="space-y-4 px-4 pb-4 text-sm sm:px-5">
            <label className="flex items-center justify-between gap-3"><span className="text-gray-800">Günde en fazla otomatik değişiklik</span><select value={cfg.maxPerDay} onChange={(e) => save({ maxPerDay: Number(e.target.value) })} className={cn('min-h-[40px] rounded-lg border border-gray-300 bg-white px-3 font-semibold', FOCUS)}>{[1, 2, 3, 5, 10].map((n) => <option key={n}>{n}</option>)}</select></label>
            <Protected paths={cfg.protectedPaths} save={(protectedPaths) => save({ protectedPaths })} />
            <div className="flex items-start justify-between gap-3 border-t border-gray-100 pt-4"><span><b className="font-semibold text-gray-900">Başlık değişiklikleri sitede geçerli</b><span className="block text-gray-600">Kapatırsan bütün sayfalar hemen kendi eski metnine döner.</span></span><Toggle on={d.overrides_enabled} label="Başlık değişiklikleri sitede geçerli" onChange={(on) => void run('ov', () => api('/overrides-enabled', 'PUT', { on }), on ? 'Değişiklikler yeniden geçerli.' : 'Site kendi metinlerini gösteriyor.')} /></div>
            <Switch on={d.switches.extras} label="Sayfa ekleri sitede geçerli" text="Eklediğin linkler ve bölümler ile Google'dan gizlenen sayfalar. Kapatırsan site eski hâline döner." onChange={(extras) => void run('sw', () => api('/switches', 'PUT', { extras }), extras ? 'Sayfa ekleri açık.' : 'Sayfa ekleri kapalı.')} />
            <Switch on={d.switches.redirects} label="Yönlendirmeler geçerli" text="Kapatırsan eski adresler yeniden hata sayfası gösterir." onChange={(redirects) => void run('sw', () => api('/switches', 'PUT', { redirects }), redirects ? 'Yönlendirmeler açık.' : 'Yönlendirmeler kapalı.')} />
            <p className="border-t border-gray-100 pt-4 text-gray-600">Otopilot fiyatlara, yazılı metinlere, reklamlara ve başka sitelere dokunmaz.</p>
          </div>
        </Box>
      </div>
    </div>
  );
}

const Switch = ({ on, label, text, onChange }: { on: boolean; label: string; text: string; onChange: (v: boolean) => void }) => (
  <div className="flex items-start justify-between gap-3 border-t border-gray-100 pt-4"><span><b className="font-semibold text-gray-900">{label}</b><span className="block text-gray-600">{text}</span></span><Toggle on={on} label={label} onChange={onChange} /></div>
);

function Effect({ a }: { a: Action }) {
  const e = a.effect, i = a.index_effect;
  if (i) return <span className="mt-1 block text-sm text-gray-700">{i.total} sayfadan {i.crawled} tanesi yeniden tarandı, {i.indexed} tanesi indekste.</span>;
  if (!e) return null;
  if (e.days < 7) return <span className="mt-1 block text-sm text-gray-600">Etki en erken 7 gün veri birikince görünür.</span>;
  const line = `${nf(e.before.clicks)} → ${nf(e.after.clicks)} tıklama, ${nf(e.before.impressions)} → ${nf(e.after.impressions)} gösterim (${e.days} gün)`;
  const tag = !e.enough ? <Tag tone="quiet">Karar için veri az</Tag> : e.verdict === 'better' ? <Tag tone="good">Daha çok tıklanıyor</Tag> : e.verdict === 'worse' ? <Tag tone="bad">Daha az tıklanıyor</Tag> : <Tag tone="quiet">Belirgin fark yok</Tag>;
  return <span className="mt-1 flex flex-wrap items-center gap-2 text-sm text-gray-700">{tag}{line}</span>;
}

/** Sıra ölçümü ne sıklıkta ve kaça mal olur? Kaba tahmin; gerçek tutar Bağlantılar sekmesinde görünür. */
function RankPlan({ cfg, save }: { cfg: any; save: (p: any) => void }) {
  const { data } = useApi('/connections');
  const { data: kw } = useApi('/keywords?days=28');
  const n = kw?.tracked?.length || 0, runs = cfg.rankEvery === 'daily' ? 30 : 4.3, pages = cfg.rankDepth / 10, id = data?.caps?.serp;
  const per = id === 'dataforseo' ? 0.004 + (pages - 1) * 0.002 : id === 'serper' ? 0.001 * pages : 0;
  const select = cn('min-h-[36px] rounded-lg border border-gray-300 bg-white px-2 text-sm font-semibold', FOCUS);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-gray-700">
      <select aria-label="Sıklık" value={cfg.rankEvery} onChange={(e) => save({ rankEvery: e.target.value })} className={select}><option value="weekly">Haftada bir</option><option value="daily">Her gün</option></select>
      <select aria-label="Derinlik" value={cfg.rankDepth} onChange={(e) => save({ rankDepth: Number(e.target.value) })} className={select}>{[10, 30, 50].map((x) => <option key={x} value={x}>ilk {x} sonuç</option>)}</select>
      <span className="tabular-nums">{n} kelime, {id === 'serpapi' ? `ayda en çok ${nf(n * runs * pages)} sorgu` : `ayda yaklaşık ${usd(n * runs * per)}`}</span>
    </div>
  );
}

function Protected({ paths, save }: { paths: string[]; save: (p: string[]) => void }) {
  const [v, setV] = useState('');
  const add = () => { const p = v.trim().replace(/^https?:\/\/[^/]+/, ''); if (p.startsWith('/') && !paths.includes(p)) save([...paths, p]); setV(''); };
  return (
    <div><p className="font-semibold text-gray-900">Korunan sayfalar</p><p className="text-gray-600">Otopilot bunların başlığına öneri bile yazmaz.</p>
      <ul className="mt-2 flex flex-wrap gap-1.5">{paths.map((p) => <li key={p}><button type="button" onClick={() => save(paths.filter((x) => x !== p))} aria-label={`${p} korumasını kaldır`} title="Korumayı kaldır" className={cn('inline-flex min-h-[32px] items-center gap-1 rounded-full bg-gray-100 px-2.5 text-sm font-medium text-gray-800 hover:bg-gray-200', FOCUS)}>{p === '/' ? 'Ana sayfa' : p}<X size={13} aria-hidden /></button></li>)}</ul>
      <form onSubmit={(e) => { e.preventDefault(); add(); }} className="mt-2 flex gap-2"><input value={v} onChange={(e) => setV(e.target.value)} placeholder="/leistungen" aria-label="Sayfa adresi" className={cn('min-h-[40px] w-full min-w-0 rounded-lg border border-gray-300 px-3', FOCUS)} /><button type="submit" disabled={!v.trim()} className={BTN.plain}>Koru</button></form>
    </div>
  );
}
