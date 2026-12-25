'use client';

// SEO kokpiti: öneri çekmecesi ve başlık düzenleyici. Sayfalar ve Otopilot sekmeleri ortak kullanır.
import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Check, Copy, KeyRound, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import { LinkForm } from './PageExtras';
import { Action, api, BTN, Caps, Confirm, day, dayTime, Drawer, FOCUS, inspectUrl, livePage, nf, Part, Spin, Tag, useApi, useRun, useSeo } from './lib';

type Edit = { title?: string; description?: string; label?: string; from?: string[]; to?: string };
export const act = (id: number, what: 'apply' | 'reject' | 'reopen' | 'revert', edit?: Edit) => api<Action>(`/actions/${id}/${what}`, 'POST', edit ? { edit } : {});

type Var = { name: string; label: string; sample: string };
type Meta = { path: string; editable: boolean; live: { title: string; description: string }; template: { title: string; description: string }; vars: Var[] };
const fill = (s: string, vars: Var[]) => vars.reduce((t, v) => t.split(`{${v.name}}`).join(v.sample), s);

/** Google sonucunun nasıl görüneceği */
export function Snippet({ path, title, description, old }: { path: string; title: string; description: string; old?: boolean }) {
  const crumbs = path.split('/').filter(Boolean).join(' › ');
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')} …` : s);
  return (
    <div className={cn('rounded-xl border p-3', old ? 'border-dashed border-gray-300 bg-gray-50' : 'border-gray-200 bg-white')} lang={path.startsWith('/en') ? 'en' : path.startsWith('/tr') ? 'tr' : 'de'}>
      <div className="flex items-center gap-2"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary-600 text-[10px] font-bold text-white" aria-hidden>MT</span><span className="min-w-0 text-xs leading-tight text-gray-700"><span className="block">flughafen-muenchen.taxi</span><span className="block truncate text-gray-500">{crumbs ? `› ${crumbs}` : 'https://flughafen-muenchen.taxi'}</span></span></div>
      <p className={cn('mt-1.5 text-[18px] leading-snug', old ? 'text-gray-700' : 'text-[#1a0dab]')}>{cut(title, 62) || <span className="text-gray-400">Başlık yok</span>}</p>
      <p className="mt-1 text-sm leading-snug text-gray-600">{cut(description, 160) || <span className="text-gray-400">Açıklama yok</span>}</p>
    </div>
  );
}

const Count = ({ n, max }: { n: number; max: number }) => (
  <span className="flex items-center gap-2 text-xs tabular-nums text-gray-600"><span className="h-1.5 w-16 overflow-hidden rounded-full bg-gray-200" aria-hidden><span className={cn('block h-full rounded-full', n > max ? 'bg-red-600' : n > max * 0.55 ? 'bg-emerald-600' : 'bg-amber-500')} style={{ width: `${Math.min(100, (n / max) * 100)}%` }} /></span>{n}/{max}</span>
);

export function MetaEditor({ path, start, focus, caps, onSave, saving, saveLabel, question, extra }: {
  path: string; start?: { title: string; description: string }; focus?: string; caps?: Caps | null; onSave: (v: { title: string; description: string }) => void; saving: boolean; saveLabel: string; question: string; extra?: React.ReactNode;
}) {
  const { go } = useSeo();
  const { data: m } = useApi<Meta>(`/page-meta?path=${encodeURIComponent(path)}`);
  const [text, setText] = useState<{ title: string; description: string } | null>(start || null);
  const [last, setLast] = useState<'title' | 'description'>('title');
  const [check, setCheck] = useState<{ errors: string[]; warnings: string[] }>({ errors: [], warnings: [] });
  const [ideas, setIdeas] = useState<Array<{ title: string; description: string; why: string }> | null>(null);
  const { busy, run } = useRun();
  const v = text || m?.template || { title: '', description: '' };
  const changed = !!m && (v.title !== m.template.title || v.description !== m.template.description);
  useEffect(() => {
    if (!v.title && !v.description) return;
    let live = true;
    const t = setTimeout(() => void api('/page-meta/check', 'POST', { path, ...v }).then((c) => { if (live) setCheck(c); }, () => undefined), 350);
    return () => { live = false; clearTimeout(t); };
  }, [path, v.title, v.description]); // eslint-disable-line react-hooks/exhaustive-deps
  const vars = useMemo(() => m?.vars || [], [m]);
  if (!m) return <div className="h-64 animate-pulse rounded-xl bg-gray-100" />;
  if (!m.editable) return <p className="rounded-xl bg-gray-50 px-3 py-3 text-sm text-gray-700">Bu sayfanın başlığı buradan değiştirilemiyor.</p>;
  const set = (k: 'title' | 'description', s: string) => setText({ ...v, [k]: s });
  const input = cn('w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-[15px] text-gray-900', FOCUS);
  return (
    <div className="space-y-4">
      <Snippet path={path} title={fill(v.title, vars)} description={fill(v.description, vars)} />
      <div className="space-y-3">
        <label className="block"><span className="mb-1 flex items-center justify-between text-sm font-semibold text-gray-800">Başlık<Count n={fill(v.title, vars).length} max={60} /></span><input value={v.title} onFocus={() => setLast('title')} onChange={(e) => set('title', e.target.value)} className={input} /></label>
        <label className="block"><span className="mb-1 flex items-center justify-between text-sm font-semibold text-gray-800">Açıklama<Count n={fill(v.description, vars).length} max={160} /></span><textarea rows={4} value={v.description} onFocus={() => setLast('description')} onChange={(e) => set('description', e.target.value)} className={input} /></label>
        {vars.length > 0 && <div className="flex flex-wrap items-center gap-1.5 text-sm text-gray-600">Ekle:{vars.map((x) => <button key={x.name} type="button" onClick={() => set(last, `${v[last].trimEnd()} {${x.name}}`)} title={`Sitede canlı değerle dolar, örnek: ${x.sample}`} className={cn('rounded-lg border border-gray-300 bg-white px-2 py-1 font-medium text-gray-800 hover:bg-gray-50', FOCUS)}>{x.label}</button>)}</div>}
      </div>
      {(check.errors.length > 0 || check.warnings.length > 0) && <ul className="space-y-1 text-sm" aria-live="polite">{check.errors.map((e) => <li key={e} className="font-medium text-red-700">{e}</li>)}{check.warnings.map((e) => <li key={e} className="text-amber-800">{e}</li>)}</ul>}
      {caps && (caps.ai
        ? <button type="button" disabled={busy === 'ai'} onClick={() => void run('ai', () => api('/page-meta/suggest', 'POST', { path, focus }), (r: any) => setIdeas(r.ideas))} className={cn(BTN.plain, 'w-full')}>{busy === 'ai' ? <Spin on /> : <Sparkles size={15} aria-hidden />}{busy === 'ai' ? 'Claude yazıyor, 10–20 saniye sürebilir' : 'Claude\'dan 3 öneri al'}</button>
        : <button type="button" onClick={() => go('connections', 'anthropic')} className={cn(BTN.plain, 'w-full')}><KeyRound size={15} aria-hidden />Yapay zekâ önerisi için Claude anahtarı ekle</button>)}
      {ideas && <ul className="space-y-2">{ideas.map((i) => <li key={i.title} className="rounded-xl bg-primary-50 p-3"><p className="text-sm font-semibold text-gray-900">{fill(i.title, vars)}</p><p className="mt-0.5 text-sm text-gray-700">{fill(i.description, vars)}</p><p className="mt-1 text-xs text-gray-600">{i.why}</p><button type="button" onClick={() => setText({ title: i.title, description: i.description })} className={cn(BTN.plain, 'mt-2')}>Bunu kullan</button></li>)}</ul>}
      <div className="flex flex-wrap gap-2">
        <Confirm label={saveLabel} question={question} yes="Evet, yayınla" busy={saving} disabled={check.errors.length > 0 || (!start && !changed)} onYes={() => onSave(v)} />
        {text && !start && changed && <button type="button" onClick={() => setText(null)} className={BTN.plain}>Yazdıklarımı sil</button>}
        {extra}
      </div>
    </div>
  );
}

const STATUS: Record<Action['status'], [string, 'good' | 'warn' | 'bad' | 'info' | 'quiet']> = { proposed: ['Onay bekliyor', 'warn'], applied: ['Yapıldı', 'good'], rejected: ['Reddedildi', 'quiet'], reverted: ['Geri alındı', 'info'], failed: ['Olmadı', 'bad'] };
export const StatusTag = ({ a }: { a: Pick<Action, 'status' | 'kind'> }) => <Tag tone={STATUS[a.status][1]}>{STATUS[a.status][0]}</Tag>;

export function ActionDrawer({ action, queue, onClose }: { action: Action; queue?: Action[]; onClose: () => void }) {
  const { say, bump, go, open: show } = useSeo();
  const { busy, run } = useRun();
  const [a, setA] = useState(action);
  useEffect(() => setA(action), [action]);
  const p = a.payload || {};
  const open = a.status === 'proposed' || a.status === 'failed';
  // Sırayla inceleme: karar verince bir sonraki açılır
  const at = queue ? queue.findIndex((x) => x.id === a.id) : -1;
  const step = (by: number, left = queue) => { const n = left?.[Math.max(0, Math.min((left?.length || 1) - 1, at + by))]; if (n) show({ kind: 'action', action: n, queue: left }); };
  const next = () => { const left = queue?.filter((x) => x.id !== a.id); if (!left?.length) return onClose(); show({ kind: 'action', action: left[Math.min(Math.max(at, 0), left.length - 1)], queue: left }); };
  const undo = () => void act(a.id, 'revert').then(() => { say('info', 'Geri alındı.'); bump(); }, (e) => say('bad', e.message));
  const apply = (text: string, edit?: Edit) => void run('apply', () => act(a.id, 'apply', edit), () => { say('good', text, ['set_meta', 'add_links', 'redirect', 'track_keyword', 'index_request'].includes(a.kind) ? { label: 'Geri al', run: undo } : undefined); next(); });
  const reject = () => void run('reject', () => act(a.id, 'reject'), () => { say('info', 'Öneri reddedildi. 90 gün boyunca tekrar gelmez.', { label: 'Geri al', run: () => void act(a.id, 'reopen').then(bump) }); next(); });
  const no = open ? <button type="button" disabled={!!busy} onClick={reject} className={BTN.plain}><Spin on={busy === 'reject'} />Reddet</button> : null;
  return (
    <Drawer label={`${a.title} ${a.id}`} onClose={onClose} onNav={queue && queue.length > 1 ? step : null} head={<><p className="text-base font-bold leading-snug text-gray-900">{a.title}</p><p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-gray-600"><StatusTag a={a} />{queue && at >= 0 ? `${at + 1} / ${queue.length}` : a.created_at && dayTime(a.created_at)}</p></>}
      foot={!open && a.status === 'applied' && a.kind !== 'indexnow' && a.kind !== 'notice' && a.kind !== 'revert_meta' ? <Confirm label="Geri al" question="Bu değişikliği geri alayım mı?" yes="Evet, geri al" className={BTN.plain} busy={busy === 'revert'} onYes={() => void run('revert', () => act(a.id, 'revert'), () => { say('good', 'Geri alındı.'); onClose(); })} /> : undefined}>
      {a.error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm font-medium text-red-800">{a.error}</p>}
      {a.reason && <p className="whitespace-pre-line text-sm text-gray-700">{a.reason}</p>}

      {a.kind === 'set_meta' && <>
        <p className="text-sm"><a href={livePage(a.target)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-primary-600 underline">{a.target}<ArrowUpRight size={14} aria-hidden /></a></p>
        {p.old && <Part title="Şu an"><Snippet old path={a.target} title={p.old.title} description={p.old.description} /></Part>}
        <Part title={open ? 'Yeni' : 'Yayınlanan'}>{open
          ? <MetaEditor key={a.id} path={a.target} start={{ title: p.title, description: p.description }} saving={busy === 'apply'} saveLabel="Onayla ve yayınla" question="Bu metin 1–2 dakika içinde sitede yayına girer. Yayınlansın mı?" onSave={(v) => apply('Yeni başlık yayınlandı.', v)} extra={no} />
          : <Snippet path={a.target} title={p.title} description={p.description} />}</Part>
      </>}

      {a.kind === 'add_links' && <><PageLink path={a.target} />{open ? <LinksAction key={a.id} a={a} busy={busy === 'apply'} onSave={(label, from) => apply('Linkler yayınlandı.', { label, from })} no={no} /> : <Part title={`„${p.label}“ linki şu sayfalarda`}><ul className="space-y-1 text-sm text-gray-800">{(p.from || []).map((x: string) => <li key={x} className="break-all">{x}</li>)}</ul></Part>}</>}
      {a.kind === 'add_section' && <><PageLink path={a.target} /><Part title={p.heading}><p className="whitespace-pre-line text-sm text-gray-700">{p.text}</p></Part></>}
      {a.kind === 'hide_page' && <><PageLink path={a.target} /><p className="text-sm text-gray-700">Sayfa sitede duruyor, Google sonuçlarında gösterilmiyor.</p></>}
      {a.kind === 'redirect' && <RedirectAction key={a.id} a={a} open={open} busy={busy === 'apply'} onSave={(to) => apply('Yönlendirme yayında.', { to })} no={no} />}

      {a.kind === 'index_request' && <IndexList info={p.info || []} paths={p.paths || []} open={open} busy={busy === 'apply'} onDone={() => apply('Kaydedildi. Google taradıkça sonuç Otopilot geçmişinde görünür.')} no={no} />}

      {a.kind === 'track_keyword' && <><ul className="flex flex-wrap gap-1.5">{(p.keywords || []).map((k: string) => <li key={k}><Tag tone="info" className="text-sm">{k}</Tag></li>)}</ul>{open && <div className="flex flex-wrap gap-2"><button type="button" disabled={!!busy} onClick={() => apply('Kelimeler takibe alındı.')} className={BTN.main}><Spin on={busy === 'apply'} />Takibe al</button>{no}</div>}</>}

      {a.kind === 'indexnow' && <><p className="text-sm text-gray-700">{nf(p.count)} sayfa bildirilir. Bing, DuckDuckGo, Ecosia ve Yahoo değişen sayfaları böyle daha çabuk tarar. Google bu yolu kullanmıyor.</p>{p.sample?.length > 0 && <p className="text-xs text-gray-600">Örnek: {p.sample.join(', ')}</p>}{open && <div className="flex flex-wrap gap-2"><Confirm label="Bildir" question={`${nf(p.count)} sayfa adresi Bing'e gönderilsin mi?`} yes="Evet, gönder" busy={busy === 'apply'} onYes={() => apply(`${nf(p.count)} sayfa bildirildi.`)} />{no}</div>}</>}

      {a.kind === 'revert_meta' && <>{p.old && <Part title="Şu an yayında"><Snippet old path={a.target} title={p.old.title} description={p.old.description} /></Part>}{open && <div className="flex flex-wrap gap-2"><button type="button" disabled={!!busy} onClick={() => apply('Eski metne dönüldü.')} className={BTN.main}><Spin on={busy === 'apply'} />Eski metne dön</button>{no}</div>}</>}

      {a.kind === 'notice' && open && <div className="flex flex-wrap gap-2"><button type="button" disabled={!!busy} onClick={() => apply('Tamam.')} className={BTN.main}>Gördüm</button><button type="button" onClick={() => { onClose(); go('backlinks'); }} className={BTN.plain}>Backlinkleri aç</button></div>}
    </Drawer>
  );
}

const PageLink = ({ path }: { path: string }) => <p className="text-sm"><a href={livePage(path)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 break-all font-semibold text-primary-600 underline">{path}<ArrowUpRight size={14} aria-hidden /></a></p>;

function LinksAction({ a, busy, onSave, no }: { a: Action; busy: boolean; onSave: (label: string, from: string[]) => void; no: React.ReactNode }) {
  const { data: d } = useApi<any>(`/page-extras?path=${encodeURIComponent(a.target)}`);
  if (!d) return <div className="h-48 animate-pulse rounded-xl bg-gray-100" />;
  return <LinkForm path={a.target} links={d.links} start={{ label: a.payload.label, from: a.payload.from }} busy={busy} onSave={onSave} saveLabel="Onayla ve yayınla" extra={no} />;
}

function RedirectAction({ a, open, busy, onSave, no }: { a: Action; open: boolean; busy: boolean; onSave: (to: string) => void; no: React.ReactNode }) {
  const { data: d } = useApi<any>(open ? '/not-found' : null);
  const [to, setTo] = useState<string>(a.payload.to);
  return (
    <>
      <dl className="space-y-2 text-sm"><div><dt className="text-gray-600">Olmayan adres</dt><dd className="break-all font-semibold text-gray-900">{a.target}</dd></div>
        <div><dt className="text-gray-600">Gideceği sayfa</dt><dd className="break-all font-semibold text-gray-900">{open ? <><input value={to} list="seo-redirect-pages" aria-label="Gideceği sayfa" onChange={(e) => setTo(e.target.value)} className={cn('mt-1 min-h-[40px] w-full rounded-lg border border-gray-300 bg-white px-3', FOCUS)} /><datalist id="seo-redirect-pages">{(d?.paths || []).map((p: string) => <option key={p} value={p} />)}</datalist></> : a.payload.to}</dd></div></dl>
      {open && <div className="flex flex-wrap gap-2"><Confirm label="Yönlendir" question={`${a.target} adresini açan herkes ${to} sayfasına gitsin mi?`} yes="Evet, yönlendir" busy={busy} disabled={!!d && !d.paths.includes(to)} onYes={() => onSave(to)} />{no}</div>}
    </>
  );
}

/** Google'a elle istek: adresi kopyala, Search Console'da aç, işaretle */
function IndexList({ info, paths, open, busy, onDone, no }: { info: Array<{ path: string; reason: string; last_crawl: string | null }>; paths: string[]; open: boolean; busy: boolean; onDone: () => void; no: React.ReactNode }) {
  const list = info.length ? info : paths.map((path) => ({ path, reason: '', last_crawl: null }));
  const [done, setDone] = useState<string[]>([]);
  const [copied, setCopied] = useState('');
  const flip = (p: string) => setDone((d) => (d.includes(p) ? d.filter((x) => x !== p) : [...d, p]));
  return (
    <>
      {open && <ol className="list-decimal space-y-1 rounded-xl bg-gray-50 py-3 pl-8 pr-3 text-sm text-gray-700"><li>Satırdaki „Aç“ düğmesi sayfayı Search Console'da açar.</li><li>Orada „Request indexing“ (Indexierung beantragen) düğmesine bas.</li><li>Geri dönüp satırı işaretle. Google günde yaklaşık 10 istek kabul eder.</li></ol>}
      <ul className="divide-y divide-gray-100">{list.map((r) => (
        <li key={r.path} className="flex items-center gap-2 py-2">
          {open && <input type="checkbox" checked={done.includes(r.path)} onChange={() => flip(r.path)} aria-label={`${r.path} gönderildi`} className="h-5 w-5 shrink-0 rounded border-gray-300 text-primary-600" />}
          <span className="min-w-0 flex-1"><span className={cn('block break-all text-sm font-medium', done.includes(r.path) ? 'text-gray-500 line-through' : 'text-gray-900')}>{r.path}</span><span className="block text-xs text-gray-600">{r.reason}{r.last_crawl && `, son tarama ${day(r.last_crawl)}`}</span></span>
          <button type="button" aria-label={`${r.path} adresini kopyala`} title="Adresi kopyala" onClick={() => void navigator.clipboard.writeText(livePage(r.path)).then(() => { setCopied(r.path); setTimeout(() => setCopied(''), 1500); })} className={BTN.icon}>{copied === r.path ? <Check size={15} /> : <Copy size={15} />}</button>
          <a href={inspectUrl(r.path)} target="_blank" rel="noopener noreferrer" onClick={() => open && !done.includes(r.path) && setDone((d) => [...d, r.path])} className={BTN.plain}>Aç<ArrowUpRight size={14} aria-hidden /></a>
        </li>
      ))}</ul>
      {open && <div className="flex flex-wrap items-center gap-2"><button type="button" disabled={busy || !done.length} onClick={onDone} className={BTN.main}><Spin on={busy} />İstekleri gönderdim</button>{no}<span className="text-sm tabular-nums text-gray-600">{done.length}/{list.length} işaretli</span></div>}
    </>
  );
}
