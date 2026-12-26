'use client';

// Ein Gespräch: Verlauf, Vorschläge (fertige Antworten und KI) und Eingabe. `compact` = in der Seitenleiste, sonst im Chat-Arbeitsplatz mit Fahrtdaten rechts. `room` = nur der Chat, die Werkzeuge daneben stellt SupportRoom.
import { ClipboardEvent, DragEvent, MutableRefObject, ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, CalendarPlus, CornerDownLeft, Eye, ImagePlus, Languages, Loader2, MapPin, MessageCircleOff, PanelRightOpen, ReceiptText, Send, Sparkles, X, Zap } from 'lucide-react';
import { cn, formatPrice } from '@/lib/utils';
import { imageToDataUrl } from '@/lib/liveAssist';
import type { LiveAssistState } from '../../LiveAssistAdmin';
import { FOCUS, Tag } from '../../bookings/parts';
import { BTN } from '../../dispo/parts';
import { Chance, Device, Marks, Presence, Source, Town } from '../board/bits';
import { canChat, clock, countryName, dayOf, discountText, doing, dur, flag, refOf, type Row, spot, type Trip, VEHICLES, whenText } from '../board/model';
import ReplyPalette from './ReplyPalette';
import { type Chat, type ChatMessage, type Context, detectLang, fill, type Lang, LANG_NAME, MAX, openPlaceholder, openQuestion, promoLabel, type Reply, siteLang, stepOf, suggestFor, type Suggestions, type TripCard, tripFrom, valuesFor } from './replies';
import { cardText } from './quote';
import WishStrip, { offerOf, readWish, type Wish } from './WishStrip';
import { ChatError, type Chats, type Draft } from './useChats';

export type ConversationProps = {
  la: LiveAssistState; chats: Chats; id: string; row: Row | null; chat: Chat | null; today: string; compact?: boolean; bare?: boolean; say: (tone: 'good' | 'bad' | 'info', text: string) => void;
  room?: boolean; tool?: MutableRefObject<ChatTool | null>; onThread?: (msgs: ChatMessage[], ctx: Context | null) => void;
  onManage: () => void; onWatch: (r: Row) => void; onDetails?: () => void; onBooking: (id: number) => void; onBook: (t: Trip) => void; onBack?: () => void;
};
/** Werkzeuge neben dem Chat schreiben hierüber ins Eingabefeld; gesendet wird immer erst mit „Gönder“ */
export type ChatTool = { say: (text: Record<Lang, string>, key: string, trip?: TripCard) => void; add: (text: string) => void };
const NONE: Draft = { body: '', key: 'custom', tr: '', promo: '' };
const ACTION: Record<string, string> = { book: 'rezervasyona geçti', whatsapp: 'WhatsApp’a geçti', callback: 'geri arama istedi', trip: 'karttan fiyatlara geçti', dismiss: 'balonu kapattı' };
const AI_NOTE: Record<string, string> = {
  no_key: 'Yapay zekâ kapalı: sunucuda Claude anahtarı yok. Anahtar eklenince öneriler kendiliğinden gelir.', bad_key: 'Yapay zekâ çalışmıyor: sunucudaki Claude anahtarı geçersiz.', no_credit: 'Yapay zekâ çalışmıyor: Claude hesabında kredi bitmiş (console.anthropic.com, Billing).',
  busy: 'Yapay zekâ şu an yoğun, birazdan tekrar dene.', error: 'Yapay zekâ şu an cevap vermiyor, tekrar deneyebilirsin.',
};
const berlinDay = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });

function Picture({ id, chats, onLoad }: { id: number; chats: Chats; onLoad: () => void }) {
  const [url, setUrl] = useState<string | null>(null), [bad, setBad] = useState(false), load = useRef(chats.image); load.current = chats.image;
  useEffect(() => { let on = true, made = ''; load.current(id).then(u => { made = u; if (on) setUrl(u); else URL.revokeObjectURL(u); }).catch(() => on && setBad(true)); return () => { on = false; if (made) URL.revokeObjectURL(made); }; }, [id]);
  if (bad) return <span className="block text-sm">Resim yüklenemedi</span>;
  if (!url) return <span className="block h-28 w-40 animate-pulse rounded-lg bg-black/10 motion-reduce:animate-none" />;
  // eslint-disable-next-line @next/next/no-img-element
  return <a href={url} target="_blank" rel="noopener noreferrer" className={cn('block', FOCUS)}><img src={url} onLoad={onLoad} alt="Sohbette gönderilen resim" className="max-h-48 w-auto rounded-lg" /></a>;
}

function Tool({ icon, label, text, onClick, on, disabled }: { icon: ReactNode; label: string; text?: ReactNode; onClick: () => void; on?: boolean; disabled?: boolean }) {
  return <button type="button" onClick={onClick} disabled={disabled} title={label} aria-label={text ? undefined : label} aria-pressed={on} className={cn('inline-flex h-10 min-w-[40px] shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-sm font-semibold disabled:opacity-40', on ? 'bg-primary-50 text-primary-700' : 'text-gray-700 enabled:hover:bg-gray-100', FOCUS)}>{icon}{text}</button>;
}

export default function Conversation(p: ConversationProps) {
  const { la, chats, id, row, compact, say } = p;
  const [msgs, setMsgs] = useState<ChatMessage[] | null>(null), [ctx, setCtx] = useState<Context | null>(null), [failed, setFailed] = useState(false), [draft, setDraftState] = useState<Draft>(() => chats.drafts.get(id) || NONE);
  const [ownLang, setOwnLang] = useState<Lang | null>(null), [palette, setPalette] = useState(false), [mode, setMode] = useState<'ready' | 'ai'>('ready'), [ai, setAi] = useState<{ for: number; data: Suggestions } | null>(null), [aiBusy, setAiBusy] = useState(false), [note, setNote] = useState(false);
  const [wish, setWish] = useState<{ for: number; data: Wish } | null>(null);
  const [sending, setSending] = useState<{ body: string; image: string } | null>(null), [image, setImage] = useState(''), [err, setErr] = useState(''), [translating, setTranslating] = useState(false), [turkish, setTurkish] = useState<Record<number, string>>({}), [closing, setClosing] = useState(false), [behind, setBehind] = useState(false), [over, setOver] = useState(false);
  const list = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null), file = useRef<HTMLInputElement>(null), draftRef = useRef(draft), alive = useRef(true), asked = useRef(0), chosen = useRef(0), nearEnd = useRef(true);
  draftRef.current = draft;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const setDraft = useCallback((d: Draft | ((o: Draft) => Draft)) => { const next = typeof d === 'function' ? d(draftRef.current) : d; draftRef.current = next; setDraftState(next); if (next.body || next.promo || next.trip) chats.drafts.set(id, next); else chats.drafts.delete(id); }, [chats.drafts, id]);

  const live = row ? !!row.live : !!p.chat?.online, enabled = la.settings?.enabled === '1', reachable = row ? canChat(row) : p.chat?.site !== 'fmt', canSend = live && enabled && reachable, name = la.settings?.agent_name || 'Osman', path = row?.last_path || p.chat?.path || null;
  const thread = useRef(chats.thread); thread.current = chats.thread;
  const told = useRef(p.onThread); told.current = p.onThread;
  const refreshInbox = useRef(chats.refresh); refreshInbox.current = chats.refresh;
  const load = useCallback(async () => {
    try {
      const j = await thread.current(id);
      if (!alive.current) return;
      setMsgs(j.messages); setCtx(j.context); setFailed(false); told.current?.(j.messages, j.context);
      if (j.messages.some(m => m.source === 'visitor' && !m.seen_at)) void refreshInbox.current(); // jetzt gelesen: Zähler nachziehen
    } catch { if (alive.current) setFailed(true); }
  }, [id]);
  // Im Hintergrund nicht abrufen: sonst gälten Nachrichten als gelesen, die niemand gesehen hat
  useEffect(() => {
    const look = () => { if (!document.hidden) void load(); };
    look(); document.addEventListener('visibilitychange', look);
    const t = live ? setInterval(look, 3000) : undefined;
    return () => { document.removeEventListener('visibilitychange', look); clearInterval(t); };
  }, [load, live]);

  // ---- Worum es gerade geht ---------------------------------------------------------------

  const open = useMemo(() => openQuestion(msgs || []), [msgs]), question = open.map(m => m.body || '').join(' ').trim(), lastId = msgs?.length ? msgs[msgs.length - 1].id : 0;
  const customerLang = useMemo<Lang>(() => { for (const m of [...(msgs || [])].reverse()) { const l = m.source === 'visitor' && m.body ? detectLang(m.body) : null; if (l) return l; } return siteLang(path); }, [msgs, path]);
  const lang = ownLang || customerLang, promo = la.promos.find(x => x.code === draft.promo) || null;
  const text = useCallback((r: Reply, l: Lang, code = draftRef.current.promo) => fill(r[l], valuesFor(l, name, ctx, la.promos.find(x => x.code === code) || null)), [name, ctx, la.promos]);
  const used = useMemo(() => (msgs || []).filter(m => m.source === 'admin' && m.template).map(m => m.template!), [msgs]);
  const quick = la.settings?.quick_replies_enabled !== '0', picks = useMemo(() => (!quick || !msgs ? [] : suggestFor(chats.replies, { question, step: stepOf(row), used, price: Object.keys(ctx?.prices || {}).length > 0, talked: used.length > 0 })), [quick, msgs, chats.replies, question, row, used, ctx]);

  // ---- KI ---------------------------------------------------------------------------------------

  const aiOn = la.settings?.ai_draft_enabled === '1', aiAuto = la.settings?.ai_auto_enabled === '1', aiDead = chats.ai === 'no_key' || chats.ai === 'bad_key' || chats.ai === 'no_credit', canTranslate = la.settings?.ai_translate_enabled !== '0' && !aiDead;
  const suggest = useCallback(async (auto: boolean, again = false) => {
    setAiBusy(true); if (!auto) setNote(true);
    try {
      // Erst lesen, was er möchte, und den echten Preis dazu holen; klappt das nicht, kommen die Vorschläge ohne
      let found: Wish | null = null;
      if (la.settings?.ai_facts_enabled !== '0' && msgs?.some(m => m.source === 'visitor' && m.body)) try {
        const facts = await chats.facts(id, auto);
        if (facts) found = await readWish(facts, ctx, o => chats.prices(id, o));
        if (alive.current && found) setWish({ for: lastId, data: found });
      } catch (e) { if (e instanceof ChatError && e.ai) throw e; }
      const data = await chats.suggest({ session_id: id, lang: siteLang(path), doing: row ? doing(row) : '', auto, fresh: again, facts: !!found, offer: found && offerOf(found) });
      if (!alive.current) return;
      const about = open[open.length - 1]?.id; if (about && data.question_tr) setTurkish(t => ({ ...t, [about]: data.question_tr }));
      setAi({ for: lastId, data }); if (!auto || chosen.current !== lastId) setMode('ai'); setNote(false); // selbst gewählte Ansicht nicht umschalten
    } catch (e) { if (alive.current && !auto && !(e instanceof ChatError && e.ai)) setErr(e instanceof Error ? e.message : 'Öneri alınamadı'); } finally { if (alive.current) setAiBusy(false); }
  }, [chats, id, path, row, lastId, open, msgs, ctx, la.settings]);
  // Kunde hat geschrieben: Vorschläge vorbereiten, einmal pro Nachricht
  useEffect(() => { if (!live || !aiOn || !aiAuto || aiDead || !open.length || asked.current === lastId) return; asked.current = lastId; void suggest(true); }, [live, aiOn, aiAuto, aiDead, open.length, lastId, suggest]);
  const wished = wish && wish.for === lastId ? wish.data : null, fresh = ai && ai.for === lastId ? ai.data : null, showAi = mode === 'ai' && (!!fresh || aiBusy);

  // Jede Anfrage kostet: liegt für diese Nachricht schon etwas bereit, erst das zeigen; neu gefragt wird nur aus der offenen Ansicht heraus
  const askAi = () => { chosen.current = lastId; if (fresh && !showAi) setMode('ai'); else void suggest(false, !!fresh); }, canAsk = aiOn && !aiDead && !aiBusy && !fresh && open.length > 0;

  // ---- Schreiben und Senden ------------------------------------------------------------------

  const put = (body: string, key: string, tr: string) => {
    const had = draft.body.trim(), join = had && had !== body && draft.key !== 'custom' && !had.includes(body); // zweite Antwort dazu statt ersetzen
    setDraft(d => ({ ...d, body: (join ? `${had} ${body}` : body).slice(0, MAX), key, tr: join && d.tr ? `${d.tr} ${tr}` : tr })); setErr(''); field.current?.focus();
  };
  const choose = (r: Reply) => {
    let code = draft.promo;
    if (r.promo && !code) { code = la.promos[0]?.code || ''; if (!code) { setErr('Şu an geçerli indirim kodu yok. Önce Aktionen sekmesinde bir kod oluştur.'); return; } setDraft(d => ({ ...d, promo: code })); }
    put(text(r, lang, code), r.key, lang === 'tr' ? '' : text(r, 'tr', code)); setPalette(false);
  };
  const changeLang = (l: Lang) => { const r = chats.replies.find(x => x.key === draft.key); if (r && draft.body === text(r, lang)) setDraft(d => ({ ...d, body: text(r, l), tr: l === 'tr' ? '' : text(r, 'tr') })); setOwnLang(l); };
  const changePromo = (code: string) => { const r = chats.replies.find(x => x.key === draft.key && x.promo); setDraft(d => ({ ...d, promo: code, ...(r && code ? { body: text(r, lang, code), tr: lang === 'tr' ? '' : text(r, 'tr', code) } : {}) })); };
  const made = useRef<Record<string, { text: string; tr: string }>>({});
  const prepare = (words: Record<Lang, string>, key: string, trip?: TripCard) => {
    // Was schon im Feld steht, bleibt; nur der eigene ältere Vorschlag derselben Art wird ausgetauscht
    const had = draftRef.current.body.trim(), text = words[lang], old = made.current[key], swap = !!old && had.includes(old.text), join = (a: string, b: string) => (!a || a.includes(b) ? a || b : `${a}\n${b}`);
    setDraft(d => ({ ...d, body: (swap ? had.replace(old.text, () => text) : join(had, text)).slice(0, MAX), key, tr: lang === 'tr' ? '' : swap ? d.tr.replace(old.tr, () => words.tr) || words.tr : join(d.tr, words.tr), trip: trip || d.trip || null }));
    made.current[key] = { text, tr: words.tr }; setErr(''); field.current?.focus();
  };
  const add = (extra: string) => { setDraft(d => ({ ...d, body: `${d.body}${d.body && !/\s$/.test(d.body) ? ' ' : ''}${extra}`.slice(0, MAX) })); field.current?.focus(); };
  if (p.tool) p.tool.current = { say: prepare, add };
  const submit = async (o: { body: string; key: string; promo: string; image: string; trip?: TripCard | null } = { body: draft.body.trim(), key: draft.key, promo: draft.promo, image, trip: draft.trip }) => {
    if (sending || !canSend || (!o.body && !o.image && !o.promo)) return;
    const hole = openPlaceholder(o.body);
    if (hole) { setErr(`Metinde ${hole} boş kaldı. Doldur ya da sil.`); return; }
    setSending({ body: o.body, image: o.image }); setErr(''); nearEnd.current = true;
    const e = await la.send(id, o.key, o.body, o.promo, o.image || undefined, o.trip || undefined);
    if (!alive.current) return;
    if (e) { setSending(null); setErr(e); return; }
    if (o.body === draftRef.current.body.trim()) setDraft(NONE); else if (o.promo) setDraft(d => ({ ...d, promo: '' }));
    setImage(''); await load(); setSending(null); void chats.refresh(); field.current?.focus();
  };
  const translate = async () => {
    const source = draft.body.trim(); if (!source) return;
    setTranslating(true); setErr('');
    try { const out = await chats.translate(source, lang); if (alive.current) setDraft(d => ({ ...d, body: out.slice(0, MAX), key: 'custom', tr: source })); } catch (e) { if (alive.current) setErr(e instanceof Error ? e.message : 'Çevrilemedi'); } finally { if (alive.current) setTranslating(false); }
  };
  const explain = async (m: ChatMessage) => { setTurkish(t => ({ ...t, [m.id]: 'Çevriliyor' })); try { const out = await chats.translate(m.body || '', 'tr'); if (alive.current) setTurkish(t => ({ ...t, [m.id]: out })); } catch (e) { if (alive.current) { setTurkish(({ [m.id]: _, ...rest }) => rest); setErr(e instanceof Error ? e.message : 'Çevrilemedi'); } } };
  const take = async (f?: File | null) => { if (!f) return; try { setImage(await imageToDataUrl(f)); setErr(''); } catch { setErr('Resim okunamadı. JPG, PNG, WebP veya GIF gönderebilirsin.'); } if (file.current) file.current.value = ''; };
  const paste = (e: ClipboardEvent) => { const f = Array.from(e.clipboardData.files).find(x => x.type.startsWith('image/')); if (f) { e.preventDefault(); void take(f); } };
  const dropped = (e: DragEvent) => { e.preventDefault(); setOver(false); if (canSend) void take(e.dataTransfer.files[0]); };
  const closeAtVisitor = async () => { setClosing(true); try { await chats.closeAtVisitor(id); say('good', 'Sohbet penceresi müşteride kapanıyor.'); await load(); } catch (e) { say('bad', e instanceof Error ? e.message : 'Kapatılamadı'); } finally { if (alive.current) setClosing(false); } };

  // ---- Verlauf ------------------------------------------------------------------------------------

  const count = (msgs?.length || 0) + (sending ? 1 : 0), toEnd = () => { const el = list.current; if (el) el.scrollTop = el.scrollHeight; nearEnd.current = true; setBehind(false); };
  useLayoutEffect(() => { if (nearEnd.current) toEnd(); else setBehind(true); }, [count, id]);
  useLayoutEffect(() => { const el = field.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight + 2, 168)}px`; } }, [draft.body]);
  const suggestions: Array<{ key: string; title: string; body: string; tr: string; why: string; pick: () => void; send: () => void }> = showAi
    ? (fresh?.replies || []).map((r, i) => ({ key: `ai${i}`, title: ['Kısa', 'Ayrıntılı', wished?.card ? 'Rezervasyon kartıyla' : 'Rezervasyona yönlendir'][i] || 'Öneri', body: r.text, tr: customerLang === 'tr' ? '' : r.tr, why: 'Yapay zekâ önerisi', pick: () => { put(r.text, `ai_${i + 1}`, customerLang === 'tr' ? '' : r.tr); const card = i === 2 && wished?.card; if (card) setDraft(d => ({ ...d, trip: card })); }, send: () => void submit({ body: r.text, key: `ai_${i + 1}`, promo: '', image: '', trip: i === 2 ? wished?.card : null }) }))
    : picks.map(({ reply, why }) => ({ key: reply.key, title: reply.title, body: text(reply, lang), tr: '', why, pick: () => choose(reply), send: () => void submit({ body: text(reply, lang), key: reply.key, promo: '', image: '' }) }));
  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit(); }
    else if (e.key === '/' && !draft.body) { e.preventDefault(); setPalette(true); }
    else if (e.altKey && /^Digit[123]$/.test(e.code) && suggestions[Number(e.code[5]) - 1]) { e.preventDefault(); suggestions[Number(e.code[5]) - 1].pick(); }
  };

  const trip = tripFrom(ctx) || row?.trip || null, booking = row?.booking || p.chat?.booking || null, prices = Object.entries(ctx?.prices || {}).sort((a, b) => a[1] - b[1]);
  let shownDay = '';

  const talk = (
    <div className={cn('relative flex min-h-0 min-w-0 flex-1 flex-col', over && 'ring-2 ring-inset ring-primary-500')} onDragOver={e => { if (canSend) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={dropped}>
      <div ref={list} onScroll={e => { const el = e.currentTarget; nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; if (nearEnd.current) setBehind(false); }} role="log" aria-label="Sohbet" tabIndex={0} className={cn('space-y-1 overflow-y-auto bg-gray-50 px-3 py-3', compact ? 'max-h-80 min-h-[120px]' : 'min-h-0 flex-1 sm:px-4', FOCUS, 'focus-visible:ring-inset')}>
        {!msgs && (failed ? <p className="py-6 text-center text-sm text-red-700">Sohbet yüklenemedi. <button type="button" onClick={() => void load()} className="font-semibold underline">Tekrar dene</button></p> : <p className="py-6 text-center text-sm text-gray-600">Yükleniyor</p>)}
        {msgs && !msgs.some(m => m.source !== 'auto') && <p className="py-4 text-center text-sm text-gray-600">{canSend ? 'Henüz mesaj yok. İlk mesajı sen yazabilirsin.' : 'Bu ziyaretçiyle mesajlaşılmadı.'}</p>}
        {msgs?.map((m, i) => {
          const day = berlinDay(m.created_at), head = day !== shownDay ? (shownDay = day, day === p.today ? 'Bugün' : dayOf(day, { weekday: 'long', day: 'numeric', month: 'long' })) : '', mine = m.source === 'admin', next = msgs[i + 1], end = !next || next.source !== m.source || next.template === 'close' || Date.parse(next.created_at) - Date.parse(m.created_at) > 120_000;
          const sys = m.source === 'auto' ? `Otomatik yardım balonu gösterildi${m.action && ACTION[m.action] ? `, müşteri ${ACTION[m.action]}` : ''}` : m.template === 'close' ? `Sohbet müşteride kapatıldı${m.delivered_at ? '' : ', henüz ulaşmadı'}` : '', known = turkish[m.id] || (m.tr && m.tr !== m.body ? m.tr : '');
          return (
            <div key={m.id}>
              {head && <p className="py-1.5 text-center text-xs font-semibold text-gray-600">{head}</p>}
              {sys ? <p className="py-1 text-center text-xs text-gray-600">{sys} · {clock(m.created_at)}</p> : (
                <div className={cn('flex flex-col', mine ? 'items-end' : 'items-start', end && 'pb-1.5')}>
                  <div className={cn('max-w-[85%] whitespace-pre-line break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed', mine ? 'bg-primary-600 text-white' : 'bg-white text-gray-900 shadow-sm ring-1 ring-gray-200', end && (mine ? 'rounded-br-md' : 'rounded-bl-md'))}>
                    {m.attachment_id && <Picture id={m.attachment_id} chats={chats} onLoad={() => { if (nearEnd.current) toEnd(); }} />}
                    {m.body && <p className={cn(m.attachment_id && 'mt-1.5')}>{m.body}</p>}
                    {m.trip && <p className={cn('mt-1.5 rounded-lg px-2.5 py-1.5 text-sm', mine ? 'bg-white/15' : 'bg-gray-50')}><span className="flex items-center gap-1.5 font-bold"><MapPin size={14} aria-hidden />Yolculuk kartı</span>{spot(m.trip.pickup)} → {spot(m.trip.dropoff)}, {whenText(m.trip.date, m.trip.time, p.today)}</p>}
                    {m.promo_code && <p className={cn('mt-1.5 rounded-lg px-2.5 py-1.5 text-sm font-bold', mine ? 'bg-white/15 text-gold-400' : 'bg-amber-50 text-amber-900')}>İndirim {m.promo_code}{m.action === 'book' ? ', müşteri aldı' : ''}</p>}
                  </div>
                  {known && <p className="mt-1 max-w-[85%] text-sm text-gray-700"><span className="font-semibold">Türkçesi:</span> {known}</p>}
                  {end && <p className="mt-0.5 flex items-center gap-2 px-1 text-xs text-gray-600">{m.template === 'ai' && <span className="font-semibold">Asistan</span>}{clock(m.created_at)}{mine ? `, ${m.action && ACTION[m.action] ? ACTION[m.action] : m.seen_at ? 'görüldü' : m.delivered_at ? 'iletildi' : 'gönderildi'}` : ''}{!mine && !known && canTranslate && m.body && detectLang(m.body) !== 'tr' && <button type="button" onClick={() => void explain(m)} className={cn('font-semibold text-primary-700 underline', FOCUS)}>Türkçeye çevir</button>}</p>}
                </div>
              )}
            </div>
          );
        })}
        {sending && <div className="flex flex-col items-end pb-1.5"><div className="max-w-[85%] whitespace-pre-line break-words rounded-2xl rounded-br-md bg-primary-600 px-3.5 py-2 text-sm leading-relaxed text-white opacity-70">{/* eslint-disable-next-line @next/next/no-img-element */}{sending.image && <img src={sending.image} alt="" className="max-h-48 rounded-lg" />}{sending.body || (sending.image ? '' : 'İndirim')}</div><p className="mt-0.5 px-1 text-xs text-gray-600">Gönderiliyor</p></div>}
      </div>
      {behind && <button type="button" onClick={toEnd} className={cn('absolute left-1/2 top-3 inline-flex min-h-[36px] -translate-x-1/2 items-center gap-1.5 rounded-full bg-gray-900 px-3 text-sm font-semibold text-white shadow-lg', FOCUS)}><ArrowDown size={14} aria-hidden />Yeni mesaj</button>}

      {!canSend ? <p className="border-t border-gray-200 px-4 py-3 text-sm text-gray-700">{!enabled ? 'Canlı Asistan kapalı, bu yüzden mesaj gönderilemez.' : !reachable ? 'Bu ziyaretçi flughafen-muenchen-taxi.de sitesinde, orada sohbet penceresi yok.' : booking ? 'Ziyaretçi artık sitede değil. Rezervasyonundaki telefon veya e-postadan ulaşabilirsin.' : 'Ziyaretçi artık sitede değil. Sohbet kayıtlı kalır.'}</p> : (
        <div className="relative border-t border-gray-200 bg-white">
          {palette && <ReplyPalette replies={chats.replies} lang={lang} preview={r => text(r, lang)} onPick={choose} onManage={() => { setPalette(false); p.onManage(); }} onClose={() => { setPalette(false); field.current?.focus(); }} />}
          {wished && <WishStrip wish={wished} writing={!!draft.body} today={p.today} canAdd={canSend} onPrice={n => add(formatPrice(n))} onCard={q => prepare(cardText(q.card), 'trip_card', q.card)} />}
          {(suggestions.length > 0 || aiBusy || note || canAsk) && (
            <section aria-label="Önerilen cevaplar" className="border-b border-gray-100 px-3 pb-2 pt-2">
              <div className="mb-1 flex min-h-[28px] items-center gap-1 text-xs font-semibold text-gray-600">
                {fresh || aiBusy ? <>{(['ai', 'ready'] as const).map(k => <button key={k} type="button" aria-pressed={mode === k} onClick={() => { chosen.current = lastId; setMode(k); }} className={cn('inline-flex min-h-[28px] items-center gap-1 rounded-md px-2', mode === k ? 'bg-primary-50 text-primary-700' : 'hover:bg-gray-100', FOCUS)}>{k === 'ai' && (aiBusy ? <Loader2 size={12} className="animate-spin" aria-hidden /> : <Sparkles size={12} aria-hidden />)}{k === 'ai' ? 'Yapay zekâ' : 'Hazır cevaplar'}</button>)}</> : <span className="min-w-0 truncate">{suggestions[0]?.why || 'Öneri'}</span>}
                {canAsk && <button type="button" onClick={askAi} title="Üç cevap, fiyat ve takvim durumu hazırlar" className={cn('order-last ml-auto inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-md bg-primary-50 px-2.5 text-primary-700 hover:bg-primary-100 lg:ml-2', FOCUS)}><Sparkles size={13} aria-hidden />Yapay zekâya sor</button>}
                {!compact && suggestions.length > 0 && <span className="ml-auto font-normal max-lg:hidden">Alt + 1, 2, 3</span>}
              </div>
              {note && !aiBusy && !fresh && chats.ai !== 'ok' && chats.ai !== 'untested' && <p role="status" className="mb-1.5 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900"><span className="min-w-0 flex-1">{AI_NOTE[chats.ai]}</span><button type="button" onClick={() => setNote(false)} aria-label="Kapat" className="shrink-0"><X size={15} /></button></p>}
              <ul className={cn('space-y-1 overflow-y-auto', wished ? (draft.body ? 'max-h-24' : 'max-h-24 sm:max-h-40') : compact ? 'max-h-44' : 'max-h-64')}>
                {showAi && aiBusy && !fresh && [0, 1].map(i => <li key={i} className="h-10 animate-pulse rounded-lg bg-gray-100 motion-reduce:animate-none" />)}
                {suggestions.map((s, i) => (
                  <li key={s.key} className="flex items-stretch gap-1 rounded-lg bg-gray-50 hover:bg-primary-50">
                    <button type="button" onClick={s.pick} title="Kutuya yaz, göndermeden önce değiştir" className={cn('min-h-[40px] min-w-0 flex-1 rounded-lg px-3 py-1.5 text-left text-sm', FOCUS)}><span className={cn('text-gray-900', showAi ? 'line-clamp-3' : 'line-clamp-1')}><b>{s.title}:</b> {s.body}</span>{s.tr && <span className="line-clamp-2 text-gray-600">{s.tr}</span>}</button>
                    <button type="button" disabled={!!sending} onClick={s.send} title="Hemen gönder" aria-label={`${s.title}: hemen gönder`} className={cn('grid w-10 shrink-0 place-items-center rounded-lg text-primary-700 hover:bg-primary-100 disabled:opacity-40', FOCUS)}><Send size={15} /></button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="space-y-2 p-3">
            {image && <div className="relative inline-block">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={image} alt="Gönderilecek resim" className="h-20 rounded-lg ring-1 ring-gray-200" /><button type="button" onClick={() => setImage('')} aria-label="Resmi çıkar" className="absolute -right-2 -top-2 grid h-7 w-7 place-items-center rounded-full bg-gray-900 text-white"><X size={14} /></button></div>}
            {promo && <p className="flex items-center gap-2 rounded-lg bg-amber-50 py-1 pl-3 pr-1 text-sm text-amber-900"><span className="min-w-0 flex-1">Müşteri <b>{promoLabel(promo)}</b> indirim kartını görür, basınca rezervasyona eklenir.</span><button type="button" onClick={() => changePromo('')} aria-label="İndirimi çıkar" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg hover:bg-amber-100"><X size={15} /></button></p>}
            {draft.trip && <p className="flex items-center gap-2 rounded-lg bg-primary-50 py-1 pl-3 pr-1 text-sm text-primary-800"><MapPin size={15} className="shrink-0" aria-hidden /><span className="min-w-0 flex-1"><b>{spot(draft.trip.pickup)} → {spot(draft.trip.dropoff)}</b>, {whenText(draft.trip.date, draft.trip.time, p.today)}. Müşteri karta basınca fiyatları açılır.</span><button type="button" onClick={() => setDraft(d => ({ ...d, trip: null }))} aria-label="Yolculuk kartını çıkar" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg hover:bg-primary-100"><X size={15} /></button></p>}
            <textarea ref={field} data-chat-field value={draft.body} maxLength={MAX} rows={compact ? 2 : 2} lang={lang} onPaste={paste} onKeyDown={onKey} aria-label="Mesaj" placeholder={compact ? 'Mesaj yaz, hazır cevap için /' : 'Mesaj yaz. Hazır cevaplar için / bas'} onChange={e => { const body = e.target.value; setDraft(d => ({ ...d, body, ...(body ? {} : { key: 'custom', tr: '' }) })); setErr(''); }}
              className="block w-full resize-none rounded-xl border border-gray-300 bg-white px-3.5 py-2.5 text-base text-gray-900 placeholder:text-gray-500 focus:border-primary-600 focus:outline-none focus:ring-1 focus:ring-primary-600 sm:text-sm" />
            {(draft.tr || draft.body.length > 400) && <p className="flex gap-3 px-1 text-sm text-gray-700"><span className="min-w-0 flex-1">{draft.tr && <><span className="font-semibold">Türkçesi:</span> {draft.tr}</>}</span>{draft.body.length > 400 && <span className="shrink-0 tabular-nums">{draft.body.length}/{MAX}</span>}</p>}
            {err && <p role="alert" className="px-1 text-sm font-semibold text-red-700">{err}</p>}
            <div className="flex flex-wrap items-center gap-1">
              <Tool icon={<Zap size={17} aria-hidden />} label="Hazır cevaplar ( / )" text={compact ? undefined : <span className="max-sm:sr-only">Cevaplar</span>} on={palette} onClick={() => setPalette(o => !o)} />
              {aiOn && <Tool icon={aiBusy ? <Loader2 size={17} className="animate-spin" aria-hidden /> : <Sparkles size={17} aria-hidden />} label="Yapay zekâ cevap önersin" disabled={aiBusy} onClick={askAi} />}
              {canTranslate && <Tool icon={translating ? <Loader2 size={17} className="animate-spin" aria-hidden /> : <Languages size={17} aria-hidden />} label={`Yazdığımı çevir (${LANG_NAME[lang]})`} disabled={translating || !draft.body.trim()} onClick={() => void translate()} />}
              <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="hidden" onChange={e => void take(e.target.files?.[0])} />
              <Tool icon={<ImagePlus size={17} aria-hidden />} label="Resim ekle (yapıştır veya sürükle de olur)" onClick={() => file.current?.click()} />
              <label className="min-w-0"><span className="sr-only">İndirim</span><select value={draft.promo} onChange={e => changePromo(e.target.value)} disabled={!la.promos.length} title={la.promos.length ? 'İndirim kartı ekle' : 'Şu an geçerli indirim kodu yok, Aktionen sekmesinde oluşturabilirsin'} className={cn('h-10 max-w-[96px] rounded-lg bg-transparent px-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-50', FOCUS)}><option value="">İndirim</option>{la.promos.map(x => <option key={x.code} value={x.code}>{promoLabel(x)}</option>)}</select></label>
              <span className="ml-auto flex items-center gap-2">
                <select aria-label="Cevap dili" value={lang} onChange={e => changeLang(e.target.value as Lang)} title={`Müşterinin dili: ${LANG_NAME[customerLang]}`} className={cn('h-10 rounded-lg bg-transparent px-1.5 text-sm font-semibold text-gray-700 hover:bg-gray-100', FOCUS)}>{(['de', 'en', 'tr'] as Lang[]).map(l => <option key={l} value={l}>{l.toUpperCase()}</option>)}</select>
                <button type="button" disabled={!!sending || (!draft.body.trim() && !image && !draft.promo)} onClick={() => void submit()} className={BTN.main}>{sending ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <CornerDownLeft size={15} aria-hidden />}Gönder</button>
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  const closeButton = canSend && !!msgs?.length && <button type="button" disabled={closing} onClick={() => void closeAtVisitor()} title="Müşterinin ekranındaki sohbet penceresini kapatır. Yeni mesaj yazarsan yeniden açılır." className={cn(BTN.plain, !compact && 'w-full')}><MessageCircleOff size={15} aria-hidden />Müşteride kapat</button>;
  if (compact) return <div className="overflow-hidden rounded-xl ring-1 ring-gray-200">{talk}{closeButton && <div className="border-t border-gray-100 px-3 py-2">{closeButton}</div>}</div>;

  if (p.room) return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex min-h-[52px] items-center gap-2 border-b border-gray-200 px-4 py-1.5"><h3 className="text-sm font-bold text-gray-900">Sohbet</h3><span className="text-sm text-gray-700">Müşterinin dili {LANG_NAME[customerLang]}</span><span className="ml-auto">{closeButton && <button type="button" disabled={closing} onClick={() => void closeAtVisitor()} title="Müşterinin ekranındaki sohbet penceresini kapatır. Yeni mesaj yazarsan yeniden açılır." className={cn('min-h-[36px] rounded-lg px-2 text-sm font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-50', FOCUS)}>Müşteride kapat</button>}</span></header>
      {talk}
    </div>
  );

  const ref = refOf(id), place = <>{flag(row?.country ?? p.chat?.country ?? null)} {row?.city || p.chat?.city || 'Konum bilinmiyor'}</>;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-gray-200 px-3 py-2.5 sm:px-4">
          {p.onBack && <button type="button" onClick={p.onBack} aria-label="Sohbet listesine dön" className={cn(BTN.icon, 'lg:hidden')}><ArrowLeft size={17} /></button>}
          {row && <span className="max-sm:hidden"><Chance row={row} size={40} /></span>}
          <div className="min-w-0 flex-1"><h2 className="flex min-w-0 items-center gap-2"><span className="truncate text-base font-bold text-gray-900">{row ? <Town row={row} /> : place}</span>{row ? <Presence row={row} /> : <span className="text-xs font-semibold text-gray-600">{live ? 'sitede' : 'ayrıldı'}</span>}</h2><p className="truncate text-sm text-gray-700">{row ? doing(row) : `Ref ${ref}`}{trip ? ` · ${spot(trip.pickup)} → ${spot(trip.dropoff)}` : ''}</p></div>
          {row?.live && <button type="button" onClick={() => p.onWatch(row)} title="Ekranını canlı izle" className={BTN.plain}><Eye size={16} aria-hidden /><span className="max-sm:sr-only">Canlı izle</span></button>}
        </header>
        {talk}
      </div>
      <aside aria-label="Müşteri bilgisi" className={cn('hidden w-[264px] shrink-0 overflow-y-auto border-l border-gray-200', !p.bare && 'xl:block')}>
        <section className="border-b border-gray-100 p-4">
          <h3 className="mb-1.5 text-sm font-bold text-gray-900">Yolculuk</h3>
          {trip ? <div className="space-y-1 text-sm text-gray-800"><p className="font-semibold text-gray-900">{spot(trip.pickup)} → {spot(trip.dropoff)}</p>{trip.date && <p>{whenText(trip.date, trip.time, p.today)}{trip.roundtrip ? `, dönüş ${whenText(trip.return_date, trip.return_time, p.today) || 'var'}` : ''}</p>}<p className="text-gray-700">{[trip.passengers ? `${trip.passengers} kişi` : '', trip.km ? `${Number(trip.km).toFixed(1).replace('.', ',')} km` : '', trip.minutes ? `${trip.minutes} dk` : ''].filter(Boolean).join(', ')}</p>{trip.via && <p className="text-gray-700">Ara durak: {trip.via}</p>}</div> : <p className="text-sm text-gray-600">Henüz yolculuk aramadı.</p>}
          {prices.length > 0 && <ul className="mt-2.5 space-y-1">{prices.map(([car, n]) => <li key={car}><button type="button" disabled={!canSend} onClick={() => add(formatPrice(n))} title={canSend ? 'Fiyatı mesaja ekle' : undefined} className={cn('flex min-h-[36px] w-full items-center gap-2 rounded-lg bg-gray-50 px-3 text-sm text-gray-800 enabled:hover:bg-primary-50', FOCUS)}>{VEHICLES[car] || car}{ctx?.vehicle === car && <Tag tone="good">Seçti</Tag>}<b className="ml-auto tabular-nums text-gray-900">{formatPrice(n)}</b></button></li>)}</ul>}
          {ctx?.discount && ctx.full_price && <p className="mt-1 text-sm text-gray-600">{discountText(ctx.discount)} düşülmüş, normali {formatPrice(ctx.full_price)}</p>}
        </section>
        <section className="space-y-2 border-b border-gray-100 p-4 text-sm text-gray-800">
          <h3 className="font-bold text-gray-900">Müşteri</h3>
          {row && <div className="flex flex-wrap gap-1.5"><Source row={row} /><Marks row={row} /></div>}
          <p className="flex items-center gap-1.5"><Device kind={row?.device ?? p.chat?.device ?? null} />{countryName(row?.country || p.chat?.country || '')}{row ? `, ${dur(row.seconds)} sitede` : ''}</p>
          <p>Dili: {LANG_NAME[customerLang]}</p><p className="text-gray-700">Ref {ref}</p>
        </section>
        <section className="space-y-2 p-4">
          {booking ? <button type="button" onClick={() => p.onBooking(booking.id)} className={cn(BTN.plain, 'w-full')}><ReceiptText size={15} aria-hidden />{booking.number}</button> : trip && <button type="button" onClick={() => p.onBook({ ...trip, session: id })} title="Bilgiler dolu olarak yeni rezervasyon formu açılır" className={cn(BTN.plain, 'w-full')}><CalendarPlus size={15} aria-hidden />Onun için rezervasyon</button>}
          {p.onDetails && <button type="button" onClick={p.onDetails} className={cn(BTN.plain, 'w-full')}><PanelRightOpen size={15} aria-hidden />Tüm ayrıntılar</button>}
          {closeButton}
        </section>
      </aside>
    </div>
  );
}
