'use client';

// Erste Zeile im Chatfenster des Kunden: fertigen Text wählen, ändern oder einen eigenen schreiben. Vorgaben: backend/src/services/liveGreet.ts.
import { useEffect, useRef, useState } from 'react';
import { Check, Languages, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { LiveAssistState } from '../../LiveAssistAdmin';
import { Tag } from '../../bookings/parts';
import { BTN } from '../../dispo/parts';
import { type Lang, LANG_NAME } from './replies';
import type { Chats } from './useChats';

export type GreetInput = { title: string; de: string; en: string; tr: string };
export type Greeting = GreetInput & { key: string; custom: boolean; edited: boolean };
const MAX = 300, LANGS: Lang[] = ['de', 'en', 'tr'], EMPTY: GreetInput = { title: '', de: '', en: '', tr: '' };
const FIELD = 'mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-normal text-gray-900 focus:border-primary-600 focus:outline-none focus:ring-1 focus:ring-primary-600';
const inputOf = (g: Greeting): GreetInput => ({ title: g.title, de: g.de, en: g.en, tr: g.tr });

export default function GreetPicker({ la, chats, say, onClose }: { la: LiveAssistState; chats: Chats; say: (tone: 'good' | 'bad' | 'info', text: string) => void; onClose: () => void }) {
  const [list, setList] = useState<Greeting[] | null>(null), [failed, setFailed] = useState(false), [lang, setLang] = useState<Lang>('de');
  const [edit, setEdit] = useState<string | null>(null), [form, setForm] = useState<GreetInput>(EMPTY), [busy, setBusy] = useState(''), [leave, setLeave] = useState<null | (() => void)>(null), [sure, setSure] = useState(false);
  const active = la.settings?.greet_key || 'route', item = list?.find(g => g.key === edit) || null;
  const dirty = edit === 'new' ? !!(form.title || form.de || form.en || form.tr) : !!item && JSON.stringify(form) !== JSON.stringify(inputOf(item));
  const canTranslate = la.settings?.ai_translate_enabled !== '0' && !/^(no_key|bad_key|no_credit)$/.test(chats.ai), missing = LANGS.filter(l => !form[l].trim()).length;
  const load = () => { setFailed(false); chats.greetings().then(setList).catch(() => setFailed(true)); }, first = useRef(load);
  useEffect(() => first.current(), []);
  const guard = (go: () => void) => { if (dirty) setLeave(() => go); else go(); }, back = () => { setLeave(null); setEdit(null); }, esc = useRef(() => undefined as void);
  esc.current = () => guard(edit ? back : onClose);
  useEffect(() => { const f = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); esc.current(); } }; window.addEventListener('keydown', f, true); return () => window.removeEventListener('keydown', f, true); }, []);

  const open = (g: Greeting | null) => { setLeave(null); setSure(false); setEdit(g ? g.key : 'new'); setForm(g ? inputOf(g) : EMPTY); };
  const run = async (what: string, work: () => Promise<string>) => { setBusy(what); try { const ok = await work(); if (ok) say('good', ok); } catch (e) { say('bad', e instanceof Error ? e.message : 'Kaydedilemedi'); } finally { setBusy(''); } };
  const pick = async (key: string) => { const e = await la.save({ greet_key: key }); if (e) throw new Error(e); };
  const use = (g: Greeting) => run(g.key, async () => { await pick(g.key); return `Müşteriler artık “${g.title}” yazısını görüyor.`; });
  const save = (andUse: boolean) => run(andUse ? 'use' : 'save', async () => {
    const r = await chats.saveGreeting(edit === 'new' ? null : edit, form);
    setList(r.greetings);
    // Bleibt offen, falls nur das Auswählen scheitert: der Text ist dann schon gespeichert
    const g = r.greetings.find(x => x.key === r.key); if (g) { setEdit(g.key); setForm(inputOf(g)); }
    if (andUse) await pick(r.key);
    back();
    return andUse || r.key === active ? 'Kaydedildi, müşteriler artık bunu görüyor.' : 'Kaydedildi.';
  });
  const translate = () => run('translate', async () => { const from = (['tr', 'de', 'en'] as Lang[]).find(l => form[l].trim()); if (!from) return ''; for (const l of LANGS.filter(x => !form[x].trim())) { const text = await chats.translate(form[from], l); setForm(f => ({ ...f, [l]: text.slice(0, MAX) })); } return 'Eksik diller çevrildi, kaydetmeden önce oku.'; });
  const reset = () => run('reset', async () => { setList(await chats.resetGreeting(edit!)); back(); return item?.custom ? 'Yazı silindi.' : 'İlk metin geri geldi.'; });
  const usable = !!form.title.trim() && !!form.de.trim();

  return (
    <div className="fixed inset-0 z-[44] flex items-stretch justify-center bg-gray-900/50 p-0 sm:items-center sm:p-6" onMouseDown={e => { if (e.target === e.currentTarget) guard(onClose); }}>
      <div role="dialog" aria-modal="true" aria-label="Açılış yazısı" className="flex w-full max-w-3xl flex-col overflow-hidden bg-white sm:h-[min(760px,90vh)] sm:rounded-2xl">
        <header className="flex items-center gap-2 border-b border-gray-200 px-4 py-3">
          <div className="mr-auto min-w-0"><h2 className="text-lg font-bold text-gray-900">{edit === 'new' ? 'Yeni açılış yazısı' : edit ? 'Yazıyı düzenle' : 'Açılış yazısı'}</h2><p className="text-sm text-gray-600 max-sm:hidden">Müşteri sohbeti açınca ilk bunu görür.</p></div>
          {!edit && <button type="button" onClick={() => open(null)} className={BTN.plain}><Plus size={16} aria-hidden />Kendin yaz</button>}
          <button type="button" onClick={() => guard(onClose)} aria-label="Kapat" className={BTN.icon}><X size={17} /></button>
        </header>
        {edit ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
              <label className="block text-sm font-semibold text-gray-900">Başlık (sadece sen görürsün)<input autoFocus value={form.title} maxLength={80} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} className={FIELD} /></label>
              {LANGS.map(l => <label key={l} className="block text-sm font-semibold text-gray-900"><span className="flex justify-between">{LANG_NAME[l]}<span className="font-normal tabular-nums text-gray-600">{form[l].length}/{MAX}</span></span><textarea lang={l} rows={5} maxLength={MAX} value={form[l]} onChange={e => setForm(f => ({ ...f, [l]: e.target.value }))} className={cn(FIELD, 'resize-y')} /></label>)}
              <p className="text-sm text-gray-600">Almanca gerekli. Boş bıraktığın dilde müşteri ilk hazır yazıyı görür.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t border-gray-200 px-4 py-3">
              {leave && dirty && <p role="alert" className="flex w-full flex-wrap items-center gap-x-3 rounded-lg bg-amber-50 px-3 py-1 text-sm text-amber-900">Değişiklikler kaydedilmedi.<button type="button" onClick={leave} className="min-h-[36px] font-semibold underline">Kaydetmeden çık</button><button type="button" onClick={() => setLeave(null)} className="min-h-[36px] font-semibold underline">Düzenlemeye dön</button></p>}
              <button type="button" disabled={!dirty || !usable || !!busy} onClick={() => void save(edit !== active)} className={BTN.main}>{busy === 'use' || busy === 'save' ? 'Kaydediliyor' : edit === active ? 'Kaydet' : 'Kaydet ve kullan'}</button>
              {edit !== active && <button type="button" disabled={!dirty || !usable || !!busy} onClick={() => void save(false)} className={BTN.plain}>Sadece kaydet</button>}
              {canTranslate && missing > 0 && missing < 3 && <button type="button" disabled={!!busy} onClick={() => void translate()} className={BTN.plain}><Languages size={15} aria-hidden />{busy === 'translate' ? 'Çevriliyor' : 'Eksik dilleri çevir'}</button>}
              {item?.edited && <button type="button" disabled={!!busy} onClick={() => void reset()} className={BTN.plain}><RotateCcw size={15} aria-hidden />İlk haline döndür</button>}
              {item?.custom && item.key !== active && (sure ? <span className="inline-flex items-center gap-2 text-sm text-gray-900">Silinsin mi?<button type="button" autoFocus disabled={!!busy} onClick={() => void reset()} className="min-h-[40px] rounded-lg bg-red-600 px-3 text-sm font-semibold text-white hover:bg-red-700">Sil</button><button type="button" onClick={() => setSure(false)} className={BTN.plain}>Vazgeç</button></span>
                : <button type="button" disabled={!!busy} onClick={() => setSure(true)} className={cn(BTN.plain, 'text-red-700')}><Trash2 size={15} aria-hidden />Sil</button>)}
              <button type="button" onClick={() => guard(back)} className={cn(BTN.plain, 'ml-auto')}>Listeye dön</button>
            </div>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div role="group" aria-label="Dil" className="flex rounded-lg bg-gray-100 p-1">{LANGS.map(l => <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)} className={cn('min-h-[36px] rounded-md px-3 text-sm font-semibold', lang === l ? 'bg-white text-primary-700 shadow-sm' : 'text-gray-700')}>{LANG_NAME[l]}</button>)}</div>
              <p className="text-sm text-gray-600">Müşteri kendi sayfa dilindeki yazıyı görür.</p>
            </div>
            {failed ? <p className="py-8 text-center text-sm text-gray-700">Yazılar yüklenemedi. <button type="button" onClick={load} className="font-semibold underline">Tekrar dene</button></p> : !list ? <p className="py-8 text-center text-sm text-gray-600">Yükleniyor</p> : (
              <ul className="grid gap-3 sm:grid-cols-2">
                {list.map(g => { const on = g.key === active; return (
                  <li key={g.key} className={cn('flex flex-col rounded-xl border p-3', on ? 'border-primary-700 ring-1 ring-primary-700' : 'border-gray-200')}>
                    <p className="mb-2 flex items-center gap-2 text-sm font-bold text-gray-900"><span className="min-w-0 flex-1 truncate">{g.title}</span>{g.custom ? <Tag tone="info">Senin</Tag> : g.edited ? <Tag tone="warn">Değişti</Tag> : null}</p>
                    <p lang={g[lang] ? lang : undefined} className="mb-3 flex-1 whitespace-pre-line break-words rounded-xl rounded-bl-sm bg-gray-50 px-3 py-2 text-sm leading-relaxed text-gray-900">{g[lang] || <span className="text-gray-600">Bu dilde yazı yok, müşteri ilk hazır yazıyı görür.</span>}</p>
                    <div className="flex items-center gap-2">
                      {on ? <span className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-semibold text-primary-700"><Check size={16} aria-hidden />Şu an bu görünüyor</span> : <button type="button" disabled={!!busy || !la.settings} onClick={() => void use(g)} className={BTN.main}>{busy === g.key ? 'Kaydediliyor' : 'Bunu kullan'}</button>}
                      <button type="button" onClick={() => open(g)} aria-label={`${g.title}: düzenle`} title="Düzenle" className={cn(BTN.icon, 'ml-auto')}><Pencil size={15} /></button>
                    </div>
                  </li>); })}
              </ul>)}
            <p className="mt-4 text-sm text-gray-600">Daha önce rezervasyon yapan müşteri ismiyle karşılanır, yapay zekâ asistanı da kendini ayrıca tanıtır. Bu ikisi değişmez.</p>
          </div>
        )}
      </div>
    </div>
  );
}
