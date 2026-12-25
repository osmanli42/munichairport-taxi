'use client';

// Chat-Arbeitsplatz im Live-Tab: links wer wartet, wer gerade auf der Seite ist und das Archiv, in der Mitte das Gespräch.
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Hand, MessageCircle, MessagesSquare, Bot, Search, SlidersHorizontal } from 'lucide-react';
import { cn, formatPrice } from '@/lib/utils';
import type { LiveAssistState } from '../../LiveAssistAdmin';
import { FOCUS, Segmented, Tag } from '../../bookings/parts';
import { BTN } from '../../dispo/parts';
import { CARD, Chance } from '../board/bits';
import { canChat, clock, doing, dayOf, dur, flag, type Row, spot, type Trip } from '../board/model';
import Conversation from './Conversation';
import { type AiState, type Chat, waited } from './replies';
import GreetPicker from './GreetPicker';
import BusyButton, { busyNow } from './BusyButton';
import NightPanel from './NightPanel';
import type { Chats } from './useChats';

type Box = 'chats' | 'online' | 'archive';
type Props = {
  la: LiveAssistState; chats: Chats; rows: Row[]; online: Row[]; today: string; selected: string | null; onSelect: (id: string | null) => void; say: (tone: 'good' | 'bad' | 'info', text: string) => void; views: ReactNode; narrow: boolean;
  onManage: () => void; onWatch: (r: Row) => void; onDetails: (id: string) => void; onBooking: (id: number) => void; onBook: (t: Trip) => void;
};
const DAYS: Array<[number, string]> = [[7, 'Son 7 gün'], [30, 'Son 30 gün'], [365, 'Son 1 yıl'], [3650, 'Tümü']];
const AI_STATE: Record<AiState, string> = { ok: 'Yapay zekâ hazır', untested: 'Anahtar tanımlı, ilk soruda denenecek', no_key: 'Sunucuda Claude anahtarı yok', bad_key: 'Claude anahtarı geçersiz', no_credit: 'Claude hesabında kredi bitmiş', busy: 'Yapay zekâ şu an yoğun', error: 'Son istek başarısız oldu' };
const when = (iso: string, today: string) => { const day = new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }); return day === today ? clock(iso) : dayOf(day, { day: 'numeric', month: 'short' }); };

function Line({ on, onClick, children, id }: { on: boolean; onClick: () => void; children: ReactNode; id: string }) {
  return <li><button type="button" data-chat={id} aria-pressed={on} onClick={onClick} className={cn('flex w-full items-center gap-3 px-3 py-2.5 text-left', on ? 'bg-primary-50 shadow-[inset_3px_0_0_#1a365d]' : 'hover:bg-gray-50', FOCUS, 'focus-visible:ring-inset')}>{children}</button></li>;
}

function ChatLine({ c, row, on, today, now, onClick }: { c: Chat; row: Row | null; on: boolean; today: string; now: number; onClick: () => void }) {
  const wait = c.waiting_since && c.online ? Math.max(0, (now - Date.parse(c.waiting_since)) / 1000) : null, missed = !!c.waiting_since && !c.online;
  return (
    <Line id={c.session_id} on={on} onClick={onClick}>
      <span className="relative grid h-10 w-10 shrink-0 place-items-center rounded-full bg-gray-100 text-lg" aria-hidden>{flag(c.country)}<span className={cn('absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-white', c.online ? 'bg-emerald-500' : 'bg-gray-300')} /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2"><b className="min-w-0 truncate text-sm text-gray-900">{c.city || 'Konum bilinmiyor'}</b><span className="sr-only">{c.online ? 'sitede' : 'ayrıldı'}</span><span className="ml-auto shrink-0 text-xs tabular-nums text-gray-600">{when(c.last_at, today)}</span></span>
        <span className={cn('block truncate text-sm', c.unread ? 'font-semibold text-gray-900' : 'text-gray-700')}>{c.last.from === 'admin' ? (c.last.ai ? 'Asistan: ' : 'Sen: ') : ''}{c.last.body || (c.last.image ? 'Resim' : c.last.promo ? `İndirim ${c.last.promo}` : '')}</span>
        {(wait !== null || missed || c.booking || c.night || row?.live) && <span className="mt-1 flex flex-wrap items-center gap-1.5">
          {c.night && <Tag tone={c.night === 'urgent' ? 'bad' : 'warn'}>{c.night === 'urgent' ? 'Acil yolculuk' : 'Seni bekliyor'}</Tag>}
          {wait !== null && <Tag tone={wait >= 120 ? 'bad' : 'warn'}>{wait < 60 ? 'Cevap bekliyor' : `${waited(wait)} bekliyor`}</Tag>}
          {missed && <Tag tone="quiet">Cevap almadan ayrıldı</Tag>}
          {c.booking && <Tag tone="good">Rezervasyon yaptı</Tag>}
          {wait === null && !c.booking && row?.live && <span className="truncate text-xs text-gray-600">{doing(row)}</span>}
        </span>}
      </span>
      {c.unread > 0 && <span className="grid h-6 min-w-[24px] shrink-0 place-items-center rounded-full bg-red-600 px-1.5 text-xs font-bold tabular-nums text-white">{c.unread}<span className="sr-only"> okunmamış mesaj</span></span>}
    </Line>
  );
}

export default function ChatDesk(p: Props) {
  const { la, chats, selected, today } = p;
  const [box, setBox] = useState<Box>('chats'), [q, setQ] = useState(''), [days, setDays] = useState(30), [found, setFound] = useState<Chat[] | null>(null), [error, setError] = useState(false), [menu, setMenu] = useState(false), [night, setNight] = useState(false), [greet, setGreet] = useState(false), [now, setNow] = useState(Date.now), menuBox = useRef<HTMLDivElement>(null), archive = useRef(chats.archive), desk = useRef<HTMLElement>(null);
  archive.current = chats.archive;
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 10_000); return () => clearInterval(t); }, []);
  useEffect(() => { if (!menu) return; const f = (e: MouseEvent) => { if (!menuBox.current?.contains(e.target as Node)) setMenu(false); }; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); }; document.addEventListener('mousedown', f); document.addEventListener('keydown', k); return () => { document.removeEventListener('mousedown', f); document.removeEventListener('keydown', k); }; }, [menu]);
  useEffect(() => {
    if (box !== 'archive') return;
    const stop = new AbortController(), t = setTimeout(() => { setFound(null); setError(false); archive.current(q.trim(), days, stop.signal).then(setFound).catch(e => { if (e?.name !== 'AbortError') { setError(true); setFound([]); } }); }, q ? 300 : 0);
    return () => { clearTimeout(t); stop.abort(); };
  }, [box, q, days]);

  const rowOf = useMemo(() => new Map([...p.rows, ...p.online].map(r => [r.session_id, r])), [p.rows, p.online]);
  // Wer am längsten wartet, steht oben; danach die neuesten Gespräche
  const list = useMemo(() => [...(chats.chats || [])].sort((a, b) => { const x = a.online && a.waiting_since, y = b.online && b.waiting_since; return x && y ? x.localeCompare(y) : x ? -1 : y ? 1 : b.last_at.localeCompare(a.last_at); }), [chats.chats]);
  const talking = new Set(list.map(c => c.session_id)), visitors = p.online.filter(r => canChat(r) && r.stage < 4 && !talking.has(r.session_id)).sort((a, b) => (b.p ?? -1) - (a.p ?? -1)), waiting = list.filter(c => c.online && c.waiting_since).length;
  // Auf dem Telefon füllt das Gespräch den Bildschirm: Kopf des Arbeitsplatzes nach oben holen
  useEffect(() => { if (selected && window.innerWidth < 1024) desk.current?.scrollIntoView({ block: 'start' }); }, [selected]);
  const chat = selected ? list.find(c => c.session_id === selected) || found?.find(c => c.session_id === selected) || null : null, row = selected ? rowOf.get(selected) || null : null;
  const busy = busyNow(la.settings, now), enabled = la.settings?.enabled === '1', d = chats.day;
  const save = async (key: string, on: boolean) => { const e = await la.save({ [key]: on ? '1' : '0' }); if (e) p.say('bad', e); };
  const Switch = ({ k, title, text, def = '1' }: { k: string; title: string; text: string; def?: string }) => <label className="flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2 hover:bg-gray-50"><input type="checkbox" checked={(la.settings?.[k] ?? def) === '1'} disabled={!la.settings} onChange={e => void save(k, e.target.checked)} className="mt-0.5 h-4 w-4 accent-primary-600" /><span><span className="block text-sm font-semibold text-gray-900">{title}</span><span className="block text-sm text-gray-600">{text}</span></span></label>;
  const nothing = (title: string, text: string) => <div className="px-5 py-10 text-center"><p className="text-sm font-bold text-gray-900">{title}</p><p className="mt-1 text-sm text-gray-600">{text}</p></div>;

  return (
    <section ref={desk} aria-label="Sohbetler" className={cn(CARD, 'scroll-mt-[72px] flex min-w-0 flex-col overflow-hidden max-lg:min-h-[420px]')}>
      <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 p-3">
        {p.views}
        {d && <p className={cn('mr-auto px-1 text-sm text-gray-700 max-sm:order-last max-sm:w-[calc(100%-56px)]', busy && 'sm:max-[1439px]:hidden', selected && 'max-lg:hidden')}>{d.chats === 0 ? 'Bugün henüz yazan olmadı' : <>Bugün <b className="text-gray-900">{d.chats}</b> kişi yazdı, <b className="text-gray-900">{d.answered}</b> cevaplandı{d.first_reply !== null && <>, ilk cevap ort. <b className="text-gray-900">{dur(d.first_reply)}</b></>}{d.bookings > 0 && <>, <b className="text-emerald-800">{d.bookings} rezervasyon</b></>}</>}</p>}
        <button type="button" onClick={p.onManage} title="Cevapları düzenle" className={cn(BTN.plain, busy ? 'max-[1439px]:ml-auto' : d && !selected ? 'max-sm:ml-auto' : 'ml-auto')}><BookOpen size={16} aria-hidden /><span className="max-[1439px]:sr-only">Cevapları düzenle</span></button>
        <button type="button" onClick={() => setGreet(true)} title="Açılış yazısı" className={cn(BTN.plain, 'max-sm:hidden')}><Hand size={16} aria-hidden /><span className="max-[1439px]:sr-only">Açılış yazısı</span></button>
        <BusyButton la={la} now={now} say={p.say} onSetup={() => setNight(true)} />
        <button type="button" onClick={() => setNight(true)} title="Yapay zekâ asistanı" className={BTN.plain}><Bot size={16} aria-hidden /><span className="max-sm:sr-only">Asistan</span></button>
        <div ref={menuBox} className="relative max-sm:ml-auto">
          <button type="button" onClick={() => setMenu(m => !m)} aria-expanded={menu} aria-label="Sohbet ayarları" title="Sohbet ayarları" className={BTN.icon}><SlidersHorizontal size={16} /></button>
          {menu && (
            <div className="absolute right-0 top-12 z-30 w-80 max-w-[calc(100vw-2rem)] rounded-2xl bg-white p-2 shadow-xl ring-1 ring-gray-200">
              <button type="button" onClick={() => { setMenu(false); setGreet(true); }} className={cn(BTN.plain, 'mb-1 w-full sm:hidden')}><Hand size={16} aria-hidden />Açılış yazısını değiştir</button>
              <Switch k="enabled" title="Canlı Asistan açık" text="Kapalıyken ziyaretçiler sohbeti görmez" def="0" />
              <Switch k="quick_replies_enabled" title="Uyan hazır cevapları öner" text="Müşterinin sorusuna ve bulunduğu adıma göre" />
              <Switch k="ai_draft_enabled" title="Yapay zekâ önerileri" text="Sorduğunda üç cevap hazırlar, sen gönderirsin" />
              <Switch k="ai_auto_enabled" title="Kendiliğinden hazırla" text="Her müşteri mesajında sormadan çalışır, daha çok bakiye harcar" def="0" />
              <Switch k="ai_facts_enabled" title="Fiyat ve takvim kontrolü" text="Yapay zekâ istenen yolculuğu okur, sitenin fiyatını ve o saatteki araç durumunu ekler" />
              <Switch k="ai_translate_enabled" title="Çeviri" text="Türkçe yaz, müşterinin dilinde gönder" />
              <p className="mx-3 mt-1 border-t border-gray-100 pb-1 pt-2.5 text-sm text-gray-700"><span aria-hidden className={cn('mr-2 inline-block h-2 w-2 rounded-full', chats.ai === 'ok' ? 'bg-emerald-500' : chats.ai === 'untested' ? 'bg-gray-400' : 'bg-amber-500')} />{AI_STATE[chats.ai]}</p>
            </div>
          )}
        </div>
      </div>
      {la.settings && !enabled && <p className="flex flex-wrap items-center gap-3 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">Canlı Asistan kapalı, ziyaretçiler sana yazamaz.<button type="button" onClick={() => void save('enabled', true)} className="min-h-[36px] font-semibold underline">Aç</button></p>}
      <div className={cn('grid min-h-0 grid-cols-[minmax(0,1fr)] lg:h-[clamp(560px,calc(100vh-150px),860px)] lg:grid-cols-[320px_minmax(0,1fr)]', selected && 'max-lg:h-[calc(100dvh-146px)]')}>
        <div className={cn('flex min-h-0 flex-col border-gray-200 lg:border-r', selected && 'max-lg:hidden')}>
          <div className="p-2.5"><Segmented label="Liste" value={box} onChange={setBox} options={[['chats', `Sohbet${waiting ? ` (${waiting})` : ''}`], ['online', `Sitede (${visitors.length})`], ['archive', 'Arşiv']]} /></div>
          {box === 'archive' && <div className="flex gap-2 px-2.5 pb-2.5"><label className="relative min-w-0 flex-1"><span className="sr-only">Arşivde ara</span><Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Metin veya Ref" className="h-10 w-full rounded-lg border border-gray-300 pl-9 pr-2 text-sm text-gray-900 placeholder:text-gray-500 focus:border-primary-600 focus:outline-none focus:ring-1 focus:ring-primary-600" /></label><select aria-label="Zaman aralığı" value={days} onChange={e => setDays(Number(e.target.value))} className={cn('h-10 rounded-lg border border-gray-300 bg-white px-2 text-sm text-gray-900', FOCUS)}>{DAYS.map(([n, l]) => <option key={n} value={n}>{l}</option>)}</select></div>}
          <ul className="min-h-0 flex-1 divide-y divide-gray-100 overflow-y-auto border-t border-gray-100 max-lg:max-h-[70vh]">
            {box === 'chats' && (!chats.chats ? <li className="px-4 py-6 text-sm text-gray-600">{chats.failed ? 'Sohbetler yüklenemedi, tekrar deneniyor.' : 'Yükleniyor'}</li> : list.length ? list.map(c => <ChatLine key={c.session_id} c={c} row={rowOf.get(c.session_id) || null} on={selected === c.session_id} today={today} now={now} onClick={() => p.onSelect(c.session_id)} />) : <li>{nothing('Son 24 saatte sohbet yok', visitors.length ? `Şu an sitede ${visitors.length} kişi var, “Sitede” bölümünden ilk mesajı sen yazabilirsin.` : 'Biri yazınca burada görünür.')}</li>)}
            {box === 'online' && (visitors.length ? visitors.map(r => <Line key={r.session_id} id={r.session_id} on={selected === r.session_id} onClick={() => p.onSelect(r.session_id)}><Chance row={r} size={40} /><span className="min-w-0 flex-1"><b className="block truncate text-sm text-gray-900">{flag(r.country)} {r.city || 'Konum bilinmiyor'}</b><span className="block truncate text-sm text-gray-700">{doing(r)}</span>{r.trip && <span className="block truncate text-xs text-gray-600">{spot(r.trip.pickup)} → {spot(r.trip.dropoff)}{r.price ? `, ${formatPrice(r.price)}` : ''}</span>}</span><MessageCircle size={16} aria-hidden className="shrink-0 text-gray-500" /></Line>) : <li>{nothing('Yazılacak kimse yok', 'Şu an sitedeki herkesle zaten konuşuyorsun ya da kimse yok.')}</li>)}
            {box === 'archive' && (!found ? <li className="px-4 py-6 text-sm text-gray-600">Aranıyor</li> : error ? <li className="px-4 py-6 text-sm text-red-700">Arşiv yüklenemedi. Tekrar dene.</li> : found.length ? found.map(c => list.find(x => x.session_id === c.session_id) || c).map(c => <ChatLine key={c.session_id} c={c} row={rowOf.get(c.session_id) || null} on={selected === c.session_id} today={today} now={now} onClick={() => p.onSelect(c.session_id)} />) : <li>{nothing('Sohbet bulunamadı', q ? 'Başka bir kelime ya da daha uzun bir aralık dene.' : 'Bu aralıkta sohbet yok.')}</li>)}
          </ul>
        </div>
        <div className={cn('flex min-h-0 min-w-0', !selected && 'max-lg:hidden')}>
          {selected ? <Conversation key={selected} la={la} chats={chats} id={selected} row={row} chat={chat} today={today} say={p.say} onManage={p.onManage} onWatch={p.onWatch} onDetails={row ? () => p.onDetails(selected) : undefined} onBooking={p.onBooking} onBook={p.onBook} onBack={() => p.onSelect(null)} bare={p.narrow} />
            : <div className="grid flex-1 place-items-center p-8 text-center"><div><MessagesSquare size={32} aria-hidden className="mx-auto text-gray-400" /><p className="mt-3 text-base font-bold text-gray-900">{waiting ? `${waiting} kişi cevap bekliyor` : 'Bir sohbet seç'}</p><p className="mt-1 text-sm text-gray-600">{waiting ? 'En uzun bekleyen listenin başında.' : 'Soldan birini seç ya da sitedeki bir ziyaretçiye ilk mesajı yaz.'}</p>{(waiting > 0 || visitors.length > 0) && <button type="button" onClick={() => { if (waiting) p.onSelect(list[0].session_id); else { setBox('online'); p.onSelect(visitors[0].session_id); } }} className={cn(BTN.main, 'mt-4')}>{waiting ? 'Cevapla' : 'İlk mesajı yaz'}</button>}</div></div>}
        </div>
      </div>
      {greet && <GreetPicker la={la} chats={chats} say={p.say} onClose={() => setGreet(false)} />}
      {night && <NightPanel la={la} chats={chats} today={today} say={p.say} onOpen={id => { setNight(false); p.onSelect(id); }} onClose={() => setNight(false)} />}
    </section>
  );
}
