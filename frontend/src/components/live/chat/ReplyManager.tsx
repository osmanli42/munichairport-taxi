'use client';

// Fertige Antworten bearbeiten: Texte in drei Sprachen, Stichwörter, ausblenden, zurücksetzen und eigene anlegen.
import { useEffect, useMemo, useRef, useState } from 'react';
import { EyeOff, Languages, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { FOCUS, Tag } from '../../bookings/parts';
import { BTN } from '../../dispo/parts';
import { CATS, type Lang, LANG_NAME, MAX, type Reply, searchReplies } from './replies';
import type { Chats, ReplyInput } from './useChats';

const EMPTY: ReplyInput = { cat: 'extra', title: '', keywords: '', de: '', en: '', tr: '' };
const inputOf = (r: Reply): ReplyInput => ({ cat: r.cat, title: r.title, keywords: r.keywords.join(', '), de: r.de, en: r.en, tr: r.tr });
const FIELD = 'w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-500 focus:border-primary-600 focus:outline-none focus:ring-1 focus:ring-primary-600';

export default function ReplyManager({ chats, canTranslate, say, onClose }: { chats: Chats; canTranslate: boolean; say: (tone: 'good' | 'bad', text: string) => void; onClose: () => void }) {
  const [q, setQ] = useState(''), [openKey, setOpenKey] = useState<string | null>(null), [form, setForm] = useState<ReplyInput>(EMPTY), [busy, setBusy] = useState(''), [leave, setLeave] = useState<null | (() => void)>(null);
  const reply = chats.replies.find(r => r.key === openKey) || null, list = useMemo(() => searchReplies(chats.replies, q), [chats.replies, q]);
  const set = (k: keyof ReplyInput, v: string) => setForm(f => ({ ...f, [k]: v })), dirty = openKey === 'new' ? !!(form.title || form.de || form.en || form.tr) : !!reply && JSON.stringify(form) !== JSON.stringify(inputOf(reply));
  // Ungespeichertes nicht stillschweigend verwerfen
  const guard = (go: () => void) => { if (dirty) setLeave(() => go); else go(); }, close = useRef(() => undefined as void);
  close.current = () => guard(onClose);
  const open = (r: Reply | null) => guard(() => { setLeave(null); setOpenKey(r ? r.key : 'new'); setForm(r ? inputOf(r) : EMPTY); });
  useEffect(() => { const f = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close.current(); } }; window.addEventListener('keydown', f, true); return () => window.removeEventListener('keydown', f, true); }, []);
  const run = async (what: string, work: () => Promise<void>, ok: string) => { setBusy(what); try { await work(); if (ok) say('good', ok); } catch (e) { say('bad', e instanceof Error ? e.message : 'Kaydedilemedi'); } finally { setBusy(''); } };
  const save = () => run('save', async () => { setLeave(null); const saved = await chats.saveReply(openKey === 'new' ? null : openKey, { ...form, hidden: reply?.hidden }); setOpenKey(saved.key); setForm(inputOf(saved)); }, 'Hazır cevap kaydedildi.');
  // Türkisch getippt, zwei Sprachen dazu
  const translate = () => run('translate', async () => { const from = (['tr', 'de', 'en'] as Lang[]).find(l => form[l].trim()); if (!from) return; const rest = (['de', 'en', 'tr'] as Lang[]).filter(l => l !== from && !form[l].trim()); for (const l of rest) { const text = await chats.translate(form[from], l); set(l, text); } }, 'Eksik diller çevrildi, kaydetmeden önce oku.');
  const missing = (['de', 'en', 'tr'] as Lang[]).filter(l => !form[l].trim()).length;

  return (
    <div className="fixed inset-0 z-[44] flex items-stretch justify-center bg-gray-900/50 p-0 sm:items-center sm:p-6" onMouseDown={e => { if (e.target === e.currentTarget) close.current(); }}>
      <div role="dialog" aria-modal="true" aria-label="Hazır cevapları düzenle" className="flex w-full max-w-5xl flex-col overflow-hidden bg-white sm:h-[min(720px,90vh)] sm:rounded-2xl">
        <header className="flex items-center gap-2 border-b border-gray-200 px-4 py-3">
          <div className="mr-auto min-w-0"><h2 className="text-lg font-bold text-gray-900">Hazır cevaplar</h2><p className="text-sm text-gray-600 max-sm:hidden">Müşterinin sorusuna uyan cevap, anahtar kelimelerden bulunur.</p></div>
          <button type="button" onClick={() => open(null)} className={BTN.plain}><Plus size={16} aria-hidden />Yeni cevap</button>
          <button type="button" onClick={() => close.current()} aria-label="Kapat" className={BTN.icon}><X size={17} /></button>
        </header>
        <div className="grid min-h-0 flex-1 sm:grid-cols-[300px_minmax(0,1fr)]">
          <div className={cn('flex min-h-0 flex-col border-r border-gray-200', openKey && 'max-sm:hidden')}>
            <label className="relative m-2"><span className="sr-only">Cevaplarda ara</span><Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Ara" className={cn(FIELD, 'pl-9')} /></label>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
              {CATS.map(([cat, label]) => { const items = list.filter(r => r.cat === cat); return items.length > 0 && (
                <section key={cat} className="mb-2"><h3 className="px-2 py-1.5 text-xs font-semibold text-gray-600">{label}</h3>
                  {items.map(r => <button key={r.key} type="button" onClick={() => open(r)} aria-pressed={openKey === r.key} className={cn('flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2 text-left text-sm', openKey === r.key ? 'bg-primary-50 font-bold text-primary-700' : 'text-gray-900 hover:bg-gray-50', r.hidden && 'text-gray-500', FOCUS)}><span className="min-w-0 flex-1 truncate">{r.title}</span>{r.hidden ? <EyeOff size={14} aria-label="Gizli" /> : r.custom ? <Tag tone="info">Senin</Tag> : r.edited ? <Tag tone="warn">Değişti</Tag> : null}{r.used > 0 && <span className="text-xs tabular-nums text-gray-600">{r.used}</span>}</button>)}
                </section>); })}
              {!list.length && <p className="px-2 py-6 text-center text-sm text-gray-600">Buna uyan cevap yok.</p>}
            </div>
          </div>
          {openKey ? (
            <div className="min-h-0 space-y-3 overflow-y-auto p-4">
              <button type="button" onClick={() => guard(() => { setLeave(null); setOpenKey(null); })} className="text-sm font-semibold text-primary-700 underline sm:hidden">Listeye dön</button>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px]">
                <label className="block text-sm font-semibold text-gray-900">Başlık<input value={form.title} maxLength={80} onChange={e => set('title', e.target.value)} className={cn(FIELD, 'mt-1 font-normal')} /></label>
                <label className="block text-sm font-semibold text-gray-900">Konu<select value={form.cat} disabled={!!reply && !reply.custom} onChange={e => set('cat', e.target.value)} className={cn(FIELD, 'mt-1 h-[38px] font-normal disabled:bg-gray-100')}>{CATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
              </div>
              {(['de', 'en', 'tr'] as Lang[]).map(l => <label key={l} className="block text-sm font-semibold text-gray-900"><span className="flex justify-between">{LANG_NAME[l]}<span className="font-normal tabular-nums text-gray-600">{form[l].length}/{MAX}</span></span><textarea lang={l} rows={3} maxLength={MAX} value={form[l]} onChange={e => set(l, e.target.value)} className={cn(FIELD, 'mt-1 resize-y font-normal')} /></label>)}
              <label className="block text-sm font-semibold text-gray-900">Anahtar kelimeler<input value={form.keywords} onChange={e => set('keywords', e.target.value)} placeholder="koffer, suitcase, bavul" className={cn(FIELD, 'mt-1 font-normal')} /><span className="mt-1 block font-normal text-gray-600">Müşteri bunlardan birini yazınca cevap kendiliğinden önerilir. Virgülle ayır.</span></label>
              <p className="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700">Kendiliğinden dolan alanlar: {'{name} {route} {price} {date} {time} {pax} {code} {discount}'}. Köşeli parantez içindeki bölüm, bilgi yoksa çıkmaz: <span className="whitespace-nowrap">{'[Fiyat {price}. ]'}</span></p>
              <div className="sticky -bottom-4 -mx-4 -mb-4 flex flex-wrap items-center gap-2 border-t border-gray-200 bg-white px-4 py-3">
                {leave && dirty && <p role="alert" className="flex w-full flex-wrap items-center gap-x-3 rounded-lg bg-amber-50 px-3 py-1 text-sm text-amber-900">Değişiklikler kaydedilmedi.<button type="button" onClick={leave} className="min-h-[36px] font-semibold underline">Kaydetmeden devam et</button><button type="button" onClick={() => setLeave(null)} className="min-h-[36px] font-semibold underline">Düzenlemeye dön</button></p>}
                <button type="button" disabled={!dirty || !!busy} onClick={() => void save()} className={BTN.main}>{busy === 'save' ? 'Kaydediliyor' : 'Kaydet'}</button>
                {canTranslate && missing > 0 && missing < 3 && <button type="button" disabled={!!busy} onClick={() => void translate()} className={BTN.plain}><Languages size={15} aria-hidden />{busy === 'translate' ? 'Çevriliyor' : 'Eksik dilleri çevir'}</button>}
                {reply && !reply.custom && <button type="button" disabled={!!busy} onClick={() => void run('hide', async () => { await chats.saveReply(reply.key, { hidden: !reply.hidden }); }, reply.hidden ? 'Cevap yeniden görünüyor.' : 'Cevap gizlendi.')} className={BTN.plain}><EyeOff size={15} aria-hidden />{reply.hidden ? 'Göster' : 'Gizle'}</button>}
                {reply?.edited && <button type="button" disabled={!!busy} onClick={() => void run('reset', async () => { await chats.resetReply(reply.key); setOpenKey(null); }, 'İlk metin geri geldi.')} className={BTN.plain}><RotateCcw size={15} aria-hidden />İlk haline döndür</button>}
                {reply?.custom && <Delete busy={!!busy} onYes={() => void run('delete', async () => { await chats.resetReply(reply.key); setOpenKey(null); }, 'Cevap silindi.')} />}
              </div>
            </div>
          ) : <div className="grid place-items-center p-8 text-center text-sm text-gray-600 max-sm:hidden"><p>Düzenlemek için soldan bir cevap seç<br />ya da yeni bir cevap ekle.</p></div>}
        </div>
      </div>
    </div>
  );
}
function Delete({ busy, onYes }: { busy: boolean; onYes: () => void }) {
  const [sure, setSure] = useState(false);
  return sure ? <span className="inline-flex items-center gap-2 text-sm text-gray-900">Silinsin mi?<button type="button" autoFocus disabled={busy} onClick={onYes} className="min-h-[40px] rounded-lg bg-red-600 px-3 text-sm font-semibold text-white hover:bg-red-700">Sil</button><button type="button" onClick={() => setSure(false)} className={BTN.plain}>Vazgeç</button></span>
    : <button type="button" disabled={busy} onClick={() => setSure(true)} className={cn(BTN.plain, 'text-red-700')}><Trash2 size={15} aria-hidden />Sil</button>;
}
