'use client';

// Canlı destek: ein Kunde, alles auf einer Seite. Links sein Bildschirm, in der Mitte der Chat, rechts die Werkzeuge zum Helfen. Buchungsformular und Aufzeichnung öffnen sich darüber.
import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Film, PhoneCall, ReceiptText, X } from 'lucide-react';
import { cn, formatPrice } from '@/lib/utils';
import { telLink } from '@/lib/tracking';
import LivePlayer from '@/components/replay/LivePlayer';
import { FOCUS, Segmented } from '../../bookings/parts';
import { BTN, CopyButton } from '../../dispo/parts';
import type { LiveAssistState } from '../../LiveAssistAdmin';
import Conversation, { type ChatTool } from '../chat/Conversation';
import { contactIn } from '../chat/quote';
import { type ChatMessage, type Context, openQuestion, tripFrom } from '../chat/replies';
import type { Chats } from '../chat/useChats';
import CustomerHistory from '../CustomerHistory';
import { Chance, Device, Marks, Presence, Source, Town } from './bits';
import { canChat, clock, countryName, type Detail, doing, dur, MODAL, pageName, type Row, stepsOf, type Trip } from './model';
import TripTool from './TripTool';

export type Contact = { phone: string; email: string };
type Pane = 'chat' | 'screen' | 'help';
type Props = {
  token: string; row: Row; here: boolean; today: string; la: LiveAssistState; chats: Chats; /** ein anderes Fenster liegt darüber */ covered: boolean; waiting: Array<{ id: string; name: string }>; say: (tone: 'good' | 'bad' | 'info', text: string) => void; load: (id: string) => Promise<Detail>;
  onClose: () => void; onSwitch: (id: string) => void; onManage: () => void; onWatch: (r: Row) => void; onFilm: (r: Row) => void; onBooking: (id: number) => void; onBook: (t: Trip, who?: Contact) => void; onDone: (id: number) => void;
};

function useWidth(query: string) {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => { const m = window.matchMedia(query), f = () => setOn(m.matches); f(); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, [query]);
  return on;
}
const Part = ({ title, children }: { title: string; children: ReactNode }) => <section className="border-b border-gray-100 p-4 last:border-b-0"><h3 className="mb-2 text-sm font-bold text-gray-900">{title}</h3>{children}</section>;

export default function SupportRoom(p: Props) {
  const { row, la, chats, load } = p, id = row.session_id, wide = useWidth('(min-width: 1280px)'), mid = useWidth('(min-width: 768px)');
  const [pane, setPane] = useState<Pane>('chat'), [d, setD] = useState<Detail | null>(null), [msgs, setMsgs] = useState<ChatMessage[]>([]), [ctx, setCtx] = useState<Context | null>(null), [opening, setOpening] = useState(false);
  const box = useRef<HTMLDivElement>(null), tool = useRef<ChatTool | null>(null), shut = useRef(p.onClose), covered = useRef(p.covered); shut.current = p.onClose; covered.current = p.covered;
  const wasHere = useRef(''); if (row.live) wasHere.current = id; // geht der Kunde, bleibt sein letztes Bild stehen
  const enabled = la.settings?.enabled === '1', canSend = enabled && !!row.live && canChat(row);

  // Esc schließt nur diese Ansicht: erst das Fenster darüber, dann das Feld, in dem man schreibt. Dahinter scrollt nichts mit
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null, root = document.documentElement, overflow = root.style.overflow;
    const f = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key !== 'Escape' || covered.current || document.querySelector(MODAL) || el.closest?.('[aria-label="Hazır cevaplar"]')) return;
      e.stopPropagation();
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) { el.blur(); box.current?.focus({ preventScroll: true }); } else shut.current();
    };
    window.addEventListener('keydown', f, true); root.style.overflow = 'hidden'; box.current?.focus({ preventScroll: true });
    return () => { window.removeEventListener('keydown', f, true); root.style.overflow = overflow; before?.focus?.({ preventScroll: true }); };
  }, []);
  useEffect(() => { if (window.matchMedia('(min-width: 768px)').matches) box.current?.querySelector<HTMLTextAreaElement>('[data-chat-field]')?.focus({ preventScroll: true }); }, [id, canSend]);

  const pull = useCallback(() => load(id).then(setD, () => undefined), [id, load]);
  useEffect(() => { setD(null); setMsgs([]); setCtx(null); setPane('chat'); void pull(); const t = setInterval(() => { if (!document.hidden) void pull(); }, 10_000); return () => clearInterval(t); }, [pull]);
  const onThread = useCallback((m: ChatMessage[], c: Context | null) => { setMsgs(m); setCtx(c); }, []);

  const tall = row.device === 'mobile'; // Handy: hohes Bild, wenige Schritte darunter; Computer: flaches Bild, mehr Platz für den Ablauf
  const mine = d?.visit.session_id === id ? d : null, booking = mine?.visit.booking || row.booking, trip = tripFrom(ctx) || row.trip, customer = row.live?.customer || mine?.customer || null, asks = openQuestion(msgs).length;
  const contact = contactIn(msgs.filter(m => m.source === 'visitor').map(m => m.body || '')), calls = (mine?.callbacks || []).filter(c => c.status === 'open'), steps = mine ? stepsOf(mine.timeline, mine.visit.ended).slice(tall ? -4 : -12).reverse() : [];
  const side: Pane = pane === 'screen' ? 'screen' : 'help', shows = (x: Pane) => wide || (mid ? x === 'chat' || x === side : x === pane);
  const turnOn = async () => { setOpening(true); const e = await la.save({ enabled: '1' }); setOpening(false); p.say(e ? 'bad' : 'good', e || 'Canlı Asistan açık. Müşteriler artık yazabilir.'); };

  return (
    <div className="fixed inset-0 z-[44] flex bg-gray-900/50 lg:left-52">
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`Canlı destek: ${row.city || 'Ziyaretçi'}`} className="cockpit flex h-full w-full min-w-0 flex-col bg-white outline-none">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-gray-200 px-3 py-2.5 sm:px-4">
          <Chance row={row} size={44} />
          <div className="min-w-0 flex-1">
            <h2 className="flex min-w-0 items-center gap-2 text-base"><Town row={row} /><Presence row={row} /></h2>
            <p className="truncate text-sm text-gray-700">{doing(row)}</p>
          </div>
          {p.waiting.length > 0 && <button type="button" onClick={() => p.onSwitch(p.waiting[0].id)} className={cn(BTN.warn, 'max-sm:order-last max-sm:w-full')}>{p.waiting[0].name} cevap bekliyor{p.waiting.length > 1 ? ` (+${p.waiting.length - 1})` : ''}</button>}
          {(mine?.visit.recorded || row.recorded) && <button type="button" onClick={() => p.onFilm(row)} title="Kaydı izle" className={BTN.plain}><Film size={15} aria-hidden /><span className="max-sm:sr-only">Kaydı izle</span></button>}
          <button type="button" onClick={p.onClose} aria-label="Canlı desteği kapat" title="Kapat (Esc)" className={BTN.icon}><X size={18} /></button>
        </header>
        {la.settings && !enabled && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-amber-50 px-4 py-2.5 text-sm text-amber-900"><p className="min-w-0 flex-1 basis-64">Canlı Asistan kapalı, müşteriye yazamazsın. Açınca sohbet düğmesi sitedeki herkese görünür.</p><button type="button" disabled={opening} onClick={() => void turnOn()} className={BTN.warn}>Canlı Asistan’ı aç</button></div>}
        {!wide && <div className="border-b border-gray-200 px-3 py-2">{mid ? <div className="flex justify-end"><Segmented label="Sağ taraf" value={side} onChange={setPane} options={[['help', 'Yardım'], ['screen', 'Ekranı']]} /></div> : <Segmented label="Bölüm" value={pane} onChange={setPane} options={[['chat', asks && pane !== 'chat' ? `Sohbet (${asks} yeni)` : 'Sohbet'], ['help', 'Yardım'], ['screen', 'Ekranı']]} />}</div>}

        <div className={cn('grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)]', wide ? 'grid-cols-[minmax(0,1fr)_400px_320px]' : mid ? 'grid-cols-[minmax(0,1fr)_340px]' : 'grid-cols-[minmax(0,1fr)]')}>
          {shows('screen') && (
            <section aria-label="Müşterinin ekranı" className={cn('flex min-h-0 min-w-0 flex-col', !wide && 'order-2')}>
              <div className={cn('min-h-0', tall ? 'flex-1' : 'aspect-[4/3] max-h-[62%] shrink-0')}>{wasHere.current === id ? <LivePlayer key={id} embedded token={p.token} target={{ session_id: id, city: row.city, ua_device: row.device, current_path: row.last_path }} stillLive={p.here} onClose={p.onClose} onExpand={() => p.onWatch(row)} /> : <div className="grid h-full place-items-center bg-slate-950 px-6 text-center text-sm text-slate-300">Ziyaretçi siteden ayrıldı.</div>}</div>
              {steps.length > 0 && <div className={cn('overflow-y-auto border-t border-gray-200 px-4 py-3', tall ? 'max-h-[32%] shrink-0' : 'min-h-0 flex-1')}><h3 className="mb-1.5 text-sm font-bold text-gray-900">Son yaptıkları</h3><ol className="space-y-1.5">{steps.map((s, i) => <li key={`${s.at}${i}`} className="text-sm text-gray-800"><span className="flex gap-2"><span className="font-semibold text-gray-900">{pageName(s.path)}</span><span className="ml-auto shrink-0 tabular-nums text-gray-600">{clock(s.at)}, {dur(s.seconds)}</span></span>{s.facts.length > 0 && <span className="block text-gray-700">{s.facts.slice(-3).map(x => x.text).join(', ')}</span>}</li>)}</ol></div>}
            </section>
          )}

          {/* Der Chat bleibt immer eingehängt, sonst ginge auf dem Handy beim Umschalten der Entwurf aus dem Blick */}
          <section aria-label="Sohbet" className={cn('min-h-0 min-w-0', shows('chat') ? 'flex' : 'hidden', wide && 'border-x border-gray-200', mid && !wide && 'border-r border-gray-200')}>
            <Conversation key={id} room tool={tool} onThread={onThread} la={la} chats={chats} id={id} row={row} chat={chats.chats?.find(c => c.session_id === id) || null} today={p.today} say={p.say} onManage={p.onManage} onWatch={p.onWatch} onBooking={p.onBooking} onBook={p.onBook} />
          </section>

          <section aria-label="Yardım" className={cn('min-h-0 min-w-0 overflow-y-auto', !shows('help') && 'hidden', !wide && 'order-3')}>
            {calls.map(c => <Part key={c.id} title="Geri aranmak istiyor"><div className="flex flex-wrap gap-2"><a href={telLink(c.phone)} className={BTN.main}><PhoneCall size={15} aria-hidden />{c.phone}</a><button type="button" onClick={() => { p.onDone(c.id); setD(v => v && { ...v, callbacks: v.callbacks.filter(x => x.id !== c.id) }); }} className={BTN.plain}>Arandı</button></div>{c.name && <p className="mt-1.5 text-sm text-gray-700">{c.name}</p>}</Part>)}
            {(contact.phone || contact.email) && <Part title="Sohbette yazdığı bilgiler"><div className="space-y-2 text-sm text-gray-900">{contact.phone && <div className="flex flex-wrap items-center gap-2"><a href={telLink(contact.phone)} className={BTN.plain}><PhoneCall size={15} aria-hidden />{contact.phone}</a><CopyButton text={contact.phone} /></div>}{contact.email && <div className="flex flex-wrap items-center gap-2"><span className="min-w-0 break-all font-semibold">{contact.email}</span><CopyButton text={contact.email} /></div>}<p className="text-gray-700">Rezervasyon formuna kendiliğinden yazılır.</p></div></Part>}
            {booking && <Part title="Rezervasyonu"><button type="button" onClick={() => p.onBooking(booking.id)} className={cn(BTN.plain, 'w-full')}><ReceiptText size={15} aria-hidden />{booking.number}<b className="ml-auto tabular-nums">{formatPrice(booking.price)}</b></button></Part>}
            <TripTool key={id} trip={trip} ctx={ctx} today={p.today} canSend={canSend} booked={!!booking} tool={() => { if (!mid) setPane('chat'); return tool.current; }} prices={o => chats.prices(id, o)} onBook={t => p.onBook({ ...t, session: id }, contact)} />
            <Part title="Müşteri">
              <div className="flex flex-wrap gap-1.5"><Source row={row} /><Marks row={row} /></div>
              <p className="mt-2 flex items-center gap-1.5 text-sm text-gray-800"><Device kind={row.device} />{[countryName(row.country || ''), `${dur(row.seconds)} sitede`].filter(Boolean).join(', ')}</p>
              {customer && <div className="mt-3"><CustomerHistory c={customer} bookedNow={!!booking} /></div>}
            </Part>
          </section>
        </div>
      </div>
    </div>
  );
}
