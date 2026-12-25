'use client';

// Sayfa çekmecesi: kod değiştirmeden sayfada yapılabilen diğer şeyler (iç link, ek bölüm, Google'dan gizleme)
// ve sayfanın geçmişi. Hepsi geri alınabilir, kayıtlar Otopilot sekmesindeki „Yapılanlar“ listesinde.
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, EyeOff, KeyRound, Link2, Plus, Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import { act } from './actions';
import { api, BTN, Caps, Confirm, dayTime, FOCUS, Loading, nf, Part, Problem, Spin, Tag, useApi, useRun, useSeo } from './lib';

export type PartId = 'links' | 'section' | 'hide';
type Links = { label: string; current: Array<{ path: string; label: string }>; suggestions: Array<{ path: string; title: string; near: boolean }> };
type Extras = {
  path: string; can: { section: boolean; hide: boolean; links: boolean }; enabled: boolean; hidden: { action_id: number | null } | null; section: { heading: string; text: string; action_id: number | null } | null; links: Links;
  changes: Array<{ at: string; changes: Array<{ field: 'title' | 'meta' | 'h1' | 'text'; from: string; to: string }> }>; unique_share: number | null; checked_at: string | null;
};
const INPUT = cn('w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-[15px] text-gray-900', FOCUS);
const FIELD = { title: 'Google başlığı', meta: 'Google açıklaması', h1: 'Ana başlık', text: 'Sayfa metni' };

export default function PageExtras({ path, part, caps }: { path: string; part?: PartId; caps?: Caps | null }) {
  const { data: d, error, reload } = useApi<Extras>(`/page-extras?path=${encodeURIComponent(path)}`);
  const { go } = useSeo();
  const { busy, run } = useRun();
  const [open, setOpen] = useState<PartId | null>(part || null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { setOpen(part || null); }, [path, part]);
  const ready = !!d;
  useEffect(() => { if (part && ready) requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'start' })); }, [part, ready, path]);
  if (!d) return error ? <Problem text={error} retry={reload} /> : <Loading h={150} />;
  if (!d.can.section) return null;
  const undo = (id: number, text: string) => void run('undo', () => act(id, 'revert'), text);
  const row = (id: PartId, Icon: typeof Link2, title: string, state: React.ReactNode, body: React.ReactNode) => (
    <li className="py-1">
      <button type="button" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)} className={cn('flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-2 text-left hover:bg-gray-50', FOCUS)}>
        <Icon size={16} className="shrink-0 text-gray-500" aria-hidden /><span className="mr-auto text-sm font-semibold text-gray-900">{title}</span>{state}<ChevronDown size={16} className={cn('shrink-0 text-gray-500 transition-transform', open === id && 'rotate-180')} aria-hidden />
      </button>
      {open === id && <div className="space-y-3 px-2 pb-3 pt-1">{body}</div>}
    </li>
  );
  return (
    <>
      <div ref={box} className="scroll-mt-4">
        <Part title="Sayfada hemen değiştirebileceklerin">
          {!d.enabled && <p className="mb-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">Sayfa ekleri kapalı, sitede görünmezler. <button type="button" onClick={() => go('autopilot')} className="font-semibold underline">Otopilot sekmesinden aç</button></p>}
          <ul className="divide-y divide-gray-100">
            {d.can.links && row('links', Link2, 'Bu sayfaya link ver', d.links.current.length > 0 && <Tag tone="info">{d.links.current.length} link eklendi</Tag>, <LinkForm key={path} path={path} links={d.links} busy={busy === 'links'} onSave={(label, from) => run('links', () => api('/page-extras/links', 'POST', { path, label, from }), 'Linkler yayınlandı. 1–2 dakika içinde sitede.')} />)}
            {row('section', Plus, d.section ? 'Eklediğin bölüm' : 'Sayfaya bölüm ekle', d.section && <Tag tone="info">Yayında</Tag>, <SectionForm key={`${path}|${d.section?.action_id || ''}`} path={path} start={d.section} caps={caps} busy={busy === 'section'} onSave={(v) => run('section', () => api('/page-extras/section', 'POST', { path, ...v }), 'Bölüm yayınlandı. 1–2 dakika içinde sitede.')}
              extra={d.section?.action_id ? <Confirm label="Son değişikliği geri al" question="Bu bölümün son değişikliği geri alınsın mı?" yes="Evet, geri al" className={BTN.plain} busy={busy === 'undo'} onYes={() => undo(d.section!.action_id!, 'Bölüm geri alındı.')} /> : null} />)}
            {d.can.hide && row('hide', EyeOff, 'Google\'dan gizle', d.hidden && <Tag tone="warn">Gizli</Tag>, d.hidden
              ? <><p className="text-sm text-gray-700">Bu sayfa sitede duruyor, ama Google&apos;a „gösterme“ deniyor ve sitemap&apos;te yok.</p><button type="button" disabled={!!busy || !d.hidden.action_id} onClick={() => undo(d.hidden!.action_id!, 'Sayfa yeniden Google\'a açık.')} className={BTN.main}><Spin on={busy === 'undo'} />Yeniden göster</button></>
              : <><p className="text-sm text-gray-700">Ziyaretçi hiç getirmeyen, metni zayıf sayfalar için. Sayfa sitede kalır, Google sonuçlarından birkaç hafta içinde çıkar.</p><Confirm label="Gizle" question="Bu sayfa Google sonuçlarından çıkar, buradan gelen ziyaretçiler de biter. Gizlensin mi?" yes="Evet, gizle" className={BTN.plain} busy={busy === 'hide'} onYes={() => void run('hide', () => api('/page-extras/hide', 'POST', { path }), 'Sayfa Google\'a kapatıldı.')} /></>)}
          </ul>
        </Part>
      </div>
      {d.changes.length > 0 && <Part title="Bu sayfada ne değişti?"><ul className="space-y-3 text-sm">{d.changes.map((c) => <li key={c.at}><p className="text-xs font-semibold text-gray-600">{dayTime(c.at)}</p>{c.changes.map((x) => <p key={x.field} className="break-words text-gray-800"><b className="font-semibold">{FIELD[x.field]}</b>{x.field === 'text' ? ` değişti, ${nf(Number(x.from))} → ${nf(Number(x.to))} kelime` : <>: <span className="text-gray-500 line-through">{x.from || 'boş'}</span> {x.to || 'boş'}</>}</p>)}</li>)}</ul></Part>}
    </>
  );
}

/** Hangi sayfalar bu sayfaya link versin? En yakın sayfalar önceden seçili gelir. */
export function LinkForm({ path, links, start, busy, onSave, saveLabel = 'Linkleri yayınla', extra }: { path: string; links: Links; start?: { label: string; from: string[] }; busy: boolean; onSave: (label: string, from: string[]) => void; saveLabel?: string; extra?: React.ReactNode }) {
  const [label, setLabel] = useState(start?.label || links.label);
  const [from, setFrom] = useState<string[]>(start?.from || (links.current.length ? [] : links.suggestions).filter((s) => s.near).slice(0, 3).map((s) => s.path));
  const [all, setAll] = useState(false);
  const list = [...(start?.from || []).filter((p) => !links.suggestions.some((s) => s.path === p)).map((p) => ({ path: p, title: p, near: true })), ...links.suggestions];
  const flip = (p: string) => setFrom((f) => (f.includes(p) ? f.filter((x) => x !== p) : [...f, p]));
  return (
    <>
      {links.current.length > 0 && <div className="text-sm text-gray-700"><p className="font-semibold text-gray-900">Eklenmiş linkler</p><ul className="mt-1 space-y-0.5">{links.current.map((c) => <li key={c.path} className="break-all">{c.path}</li>)}</ul><p className="mt-1 text-xs text-gray-600">Kaldırmak için Otopilot sekmesindeki „Yapılanlar“ listesinden geri al.</p></div>}
      <label className="block"><span className="mb-1 block text-sm font-semibold text-gray-800">Link yazısı</span><input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} className={INPUT} /></label>
      <fieldset className="min-w-0"><legend className="mb-1 text-sm font-semibold text-gray-800">Linki gösterecek sayfalar <span className="font-normal text-gray-600">({from.length} seçili)</span></legend>
        {!list.length ? <p className="text-sm text-gray-600">Uygun sayfa kalmadı.</p> : <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200">{(all ? list : list.slice(0, 6)).map((s) => (
          <li key={s.path}><label className="flex min-h-[44px] cursor-pointer items-center gap-3 px-3 py-1.5 hover:bg-gray-50"><input type="checkbox" checked={from.includes(s.path)} onChange={() => flip(s.path)} className="h-5 w-5 shrink-0 rounded border-gray-300 text-primary-600" /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-gray-900">{s.title}</span><span className="block truncate text-xs text-gray-600">{s.path}</span></span>{s.near && <Tag tone="quiet">yakın</Tag>}</label></li>))}</ul>}
        {list.length > 6 && <button type="button" onClick={() => setAll(!all)} className="mt-2 min-h-[36px] text-sm font-semibold text-primary-600 underline">{all ? 'Daha az göster' : `${list.length - 6} sayfa daha`}</button>}
      </fieldset>
      <div className="flex flex-wrap gap-2"><Confirm label={saveLabel} question={`${from.length} sayfanın altında „${label}“ linki görünecek. Yayınlansın mı?`} yes="Evet, yayınla" busy={busy} disabled={!from.length || from.length > 10 || label.trim().length < 3} onYes={() => onSave(label.trim(), from)} />{extra}</div>
      {from.length > 10 && <p className="text-sm font-medium text-red-700">Bir seferde en fazla 10 sayfa.</p>}
    </>
  );
}

function SectionForm({ path, start, caps, busy, onSave, extra }: { path: string; start: { heading: string; text: string } | null; caps?: Caps | null; busy: boolean; onSave: (v: { heading: string; text: string }) => void; extra: React.ReactNode }) {
  const { go } = useSeo();
  const { busy: ai, run } = useRun();
  const [v, setV] = useState({ heading: start?.heading || '', text: start?.text || '' });
  const [notes, setNotes] = useState('');
  const [check, setCheck] = useState<{ errors: string[]; warnings: string[] } | null>(null);
  const lang = path.startsWith('/en') ? 'en' : path.startsWith('/tr') ? 'tr' : 'de';
  const dirty = v.heading !== (start?.heading || '') || v.text !== (start?.text || '');
  useEffect(() => {
    if (!v.heading.trim() && !v.text.trim()) { setCheck(null); return; }
    let live = true;
    const t = setTimeout(() => void api('/page-extras/section/check', 'POST', { path, ...v }).then((c) => { if (live) setCheck(c); }, () => undefined), 400);
    return () => { live = false; clearTimeout(t); };
  }, [path, v]);
  return (
    <>
      <p className="text-sm text-gray-700">Sayfanın altına bir başlık ve metin eklenir. En çok, sadece bu yere ait bilgiler işe yarar: alış noktası, yol, süre, sık yolculuklar. Dil: <b>{{ de: 'Almanca', en: 'İngilizce', tr: 'Türkçe' }[lang]}</b></p>
      {caps?.ai ? <div className="space-y-2 rounded-xl bg-gray-50 p-3"><label className="block"><span className="mb-1 block text-sm font-semibold text-gray-800">Claude neyi yazsın? (isteğe bağlı)</span><input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Örnek: S-Bahn durağından alış, erken uçuşlar" className={INPUT} /></label><button type="button" disabled={!!ai} onClick={() => void run('ai', () => api('/page-extras/section/suggest', 'POST', { path, notes }), (r: any) => setV(r))} className={BTN.plain}>{ai ? <Spin on /> : <Sparkles size={15} aria-hidden />}{ai ? 'Claude yazıyor, 10–20 saniye sürebilir' : 'Claude\'a yazdır'}</button></div>
        : caps && <button type="button" onClick={() => go('connections', 'anthropic')} className={cn(BTN.plain, 'w-full')}><KeyRound size={15} aria-hidden />Claude&apos;a yazdırmak için anahtar ekle</button>}
      <label className="block"><span className="mb-1 block text-sm font-semibold text-gray-800">Başlık</span><input lang={lang} value={v.heading} maxLength={90} onChange={(e) => setV({ ...v, heading: e.target.value })} className={INPUT} /></label>
      <label className="block"><span className="mb-1 flex justify-between text-sm font-semibold text-gray-800">Metin<span className="text-xs font-normal tabular-nums text-gray-600">{nf(v.text.trim().split(/\s+/).filter(Boolean).length)} kelime</span></span><textarea lang={lang} rows={8} value={v.text} onChange={(e) => setV({ ...v, text: e.target.value })} className={INPUT} /></label>
      {check && (check.errors.length > 0 || check.warnings.length > 0) && <ul className="space-y-1 text-sm" aria-live="polite">{check.errors.map((e) => <li key={e} className="font-medium text-red-700">{e}</li>)}{check.warnings.map((e) => <li key={e} className="text-amber-800">{e}</li>)}</ul>}
      <div className="flex flex-wrap gap-2"><Confirm label="Bölümü yayınla" question="Bu metin 1–2 dakika içinde sayfada görünür. Yayınlansın mı?" yes="Evet, yayınla" busy={busy} disabled={!dirty || !check || check.errors.length > 0} onYes={() => onSave(v)} />{extra}</div>
    </>
  );
}
