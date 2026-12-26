'use client';

// Seitenleiste: ein Besucher mit Fahrt, Preisen, Chat, Kundenhistorie und Ablauf Schritt für Schritt.
import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ChevronDown, ChevronUp, Eye, Film, Headset, MessageCircle, PhoneCall, Plus, ReceiptText, X } from 'lucide-react';
import { cn, formatPrice } from '@/lib/utils';
import { telLink } from '@/lib/tracking';
import { smartLine } from '@/components/discount/format';
import { TONE } from '../../dashboard/cockpit/model';
import { BTN, CopyButton } from '../../dispo/parts';
import { FOCUS, Tag } from '../../bookings/parts';
import type { LiveAssistState } from '../../LiveAssistAdmin';
import Conversation from '../chat/Conversation';
import type { Chats } from '../chat/useChats';
import CustomerHistory from '../CustomerHistory';
import { FactorChips } from '../Prediction';
import { Chance, Marks, Presence, Source, STAGE_FILL, StageBar, Town } from './bits';
import { canChat, clock, countryName, type Detail, discountText, dur, pageName, refOf, type Row, rowOfVisit, shortDay, spot, STAGES, stepsOf, story, type Trip, VEHICLES, whenText } from './model';

type Props = {
  id: string; row: Row | null; today: string; la: LiveAssistState; chats: Chats | null; say: (tone: 'good' | 'bad' | 'info', text: string) => void; onManage: () => void; onDesk: (id: string) => void; onSupport: (r: Row) => void; load: (id: string) => Promise<Detail>; chatFirst: number;
  onClose: () => void; onPrev?: () => void; onNext?: () => void; onWatch: (r: Row) => void; onFilm: (r: Row) => void; onOpen: (id: string) => void; onBooking: (id: number) => void; onBook: (t: Trip) => void; onDone: (id: number) => void;
};
const Part = ({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) => <section className="border-t border-gray-100 px-4 py-3.5"><h3 className="mb-2 flex items-center gap-2 text-sm font-bold text-gray-900"><span className="mr-auto">{title}</span>{right}</h3>{children}</section>;

function Ride({ t, today }: { t: Trip; today: string }) {
  const when = whenText(t.date, t.time, today), back = t.roundtrip ? whenText(t.return_date, t.return_time, today) : '';
  return (
    <div className="space-y-1 text-sm text-gray-800">
      <p>{t.pickup.replace(/, (Deutschland|Germany|Almanya)$/, '')}</p><p className="flex items-center gap-1.5 text-gray-600"><ArrowDown size={14} aria-hidden />{t.via ? `${spot(t.via)} üzerinden` : t.km ? `${Math.round(t.km)} km` : ''}</p><p>{t.dropoff.replace(/, (Deutschland|Germany|Almanya)$/, '')}</p>
      <p className="font-semibold text-gray-900">{[when, t.passengers ? `${t.passengers} kişi` : ''].filter(Boolean).join(' · ') || 'Tarih seçmedi'}</p>
      {t.roundtrip && <p className="text-gray-700">Dönüş: {back || 'tarih seçmedi'}</p>}
    </div>
  );
}

export default function VisitorDrawer(p: Props) {
  const [d, setD] = useState<Detail | null>(null), [error, setError] = useState(''), [chat, setChat] = useState(false), [all, setAll] = useState(false);
  const panel = useRef<HTMLDivElement>(null), chatBox = useRef<HTMLDivElement>(null), { id, load } = p, live = !!p.row?.live;
  const fetchIt = useCallback(async (first: boolean) => { try { const v = await load(id); setD(v); setError(''); } catch (e: any) { if (first) setError(e?.message === '404' ? 'Bu ziyaret artık kayıtlı değil.' : 'Ziyaretin ayrıntıları yüklenemedi.'); } }, [id, load]);
  useEffect(() => { let on = true; setD(null); setError(''); setChat(false); setAll(false); panel.current?.focus({ preventScroll: true }); panel.current?.querySelector('[data-scroll]')?.scrollTo(0, 0); void load(id).then(v => { if (on) setD(v); }, e => { if (on) setError(e?.message === '404' ? 'Bu ziyaret artık kayıtlı değil.' : 'Ziyaretin ayrıntıları yüklenemedi.'); }); return () => { on = false; }; }, [id, load]);
  useEffect(() => { if (!live) return; const t = setInterval(() => void fetchIt(false), 10_000); return () => clearInterval(t); }, [live, fetchIt]);
  const unread = p.la.overview?.sessions?.[id]?.unread || 0;
  useEffect(() => { if (unread > 0) setChat(true); }, [unread]);
  useEffect(() => { if (!p.chatFirst) return; setChat(true); const t = setTimeout(() => chatBox.current?.scrollIntoView({ block: 'start' }), 60); return () => clearTimeout(t); }, [p.chatFirst, id]);

  const r: Row | null = p.row || (d && d.visit.session_id === id ? rowOfVisit(d.visit) : null), mine = d && d.visit.session_id === id ? d : null;
  const customer = r?.live?.customer || mine?.customer || null, pred = r?.live?.prediction || mine?.prediction || null, smart = r?.live?.smart || mine?.smart || null, trip = r?.trip || mine?.searches[0] || null, booking = mine?.visit.booking || r?.booking || null;
  const steps = mine ? stepsOf(mine.timeline, mine.visit.ended) : [], shown = all ? steps : steps.slice(-6), prices = Object.entries(mine?.prices || {}).sort((a, b) => a[1] - b[1]);
  const chatOn = p.la.settings?.enabled === '1' && canChat(r) && (live || (r?.chat || 0) > 0), assist = p.la.overview?.sessions?.[id], price = r?.price ?? assist?.price_shown?.price ?? null;
  const start = r ? `${r.started.slice(0, 10) === new Date().toISOString().slice(0, 10) ? '' : `${shortDay(r.started.slice(0, 10))} `}${clock(r.started)}` : '';

  return (
    <>
      <div className="fixed inset-0 z-[43] bg-black/40 sm:hidden" onClick={p.onClose} aria-hidden />
      <div ref={panel} tabIndex={-1} role="dialog" aria-label={`Ziyaretçi ${r?.city || ''}`} className="cockpit fixed inset-x-0 bottom-0 z-[43] flex max-h-[88vh] animate-slide-up flex-col rounded-t-2xl bg-white shadow-2xl outline-none motion-reduce:animate-none sm:inset-x-auto sm:bottom-0 sm:right-0 sm:top-16 sm:max-h-none sm:w-[420px] sm:animate-none sm:rounded-none sm:border-l sm:border-gray-200">
        <header className="flex items-start gap-3 px-4 pb-3 pt-3.5">
          {r ? <Chance row={r} size={52} /> : <span className="h-[52px] w-[52px] shrink-0 animate-pulse rounded-full bg-gray-100 motion-reduce:animate-none" />}
          <div className="min-w-0 flex-1">
            <h2 className="text-lg leading-tight">{r ? <Town row={r} className="block" /> : 'Yükleniyor'}</h2>
            {r && <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-sm text-gray-600"><Presence row={r} className="text-sm" /><span className="tabular-nums">{start}, {dur(r.seconds)}</span></p>}
          </div>
          <div className="flex shrink-0 gap-1">
            <button type="button" onClick={p.onPrev} disabled={!p.onPrev} aria-label="Önceki ziyaretçi" className={cn('grid h-9 w-9 place-items-center rounded-lg text-gray-600 hover:bg-gray-100 disabled:opacity-30', FOCUS)}><ChevronUp size={18} /></button>
            <button type="button" onClick={p.onNext} disabled={!p.onNext} aria-label="Sonraki ziyaretçi" className={cn('grid h-9 w-9 place-items-center rounded-lg text-gray-600 hover:bg-gray-100 disabled:opacity-30', FOCUS)}><ChevronDown size={18} /></button>
            <button type="button" onClick={p.onClose} aria-label="Kapat" className={cn('grid h-9 w-9 place-items-center rounded-lg text-gray-600 hover:bg-gray-100', FOCUS)}><X size={18} /></button>
          </div>
        </header>

        <div data-scroll className="min-h-0 flex-1 overflow-y-auto pb-6">
          {error && !r && <p className="px-4 py-3 text-sm text-red-700">{error} <button type="button" onClick={() => void fetchIt(true)} className="font-semibold underline">Tekrar dene</button></p>}
          {r && (
            <>
              <div className="space-y-3 px-4 pb-3.5">
                <div className="flex flex-wrap gap-1.5"><Marks row={r} unread={unread} /><Source row={r} /></div>
                <p className="text-sm text-gray-800">{story(r, formatPrice)}</p>
                <StageBar row={r} />
                <div className="flex flex-wrap gap-2">
                  {live && canChat(r) && <button type="button" onClick={() => p.onSupport(r)} title="Ekranını gör, yaz, fiyat ver, rezervasyon yap: hepsi tek sayfada" className={unread ? BTN.yes : BTN.main}><Headset size={15} aria-hidden />{unread ? `Canlı destek, ${unread} yeni mesaj` : 'Canlı destek'}</button>}
                  {live && !r.bot && <button type="button" onClick={() => p.onWatch(r)} className={canChat(r) ? BTN.plain : BTN.main}><Eye size={15} aria-hidden />Canlı izle</button>}
                  {chatOn && !live && p.chats && <button type="button" onClick={() => setChat(v => !v)} aria-expanded={chat} className={unread ? BTN.yes : BTN.plain}><MessageCircle size={15} aria-hidden />{unread ? `${unread} yeni mesaj` : live ? 'Sohbet' : 'Konuşma'}</button>}
                  {(mine?.visit.recorded || r.recorded) && <button type="button" onClick={() => p.onFilm(r)} className={BTN.plain}><Film size={15} aria-hidden />Kaydı izle</button>}
                  {booking && <button type="button" onClick={() => p.onBooking(booking.id)} className={BTN.plain}><ReceiptText size={15} aria-hidden />Rezervasyonu aç</button>}
                  {!booking && trip && <button type="button" onClick={() => p.onBook({ ...trip, session: id })} title="Telefonda sipariş veriyorsa: güzergâh, tarih ve araç hazır gelir" className={BTN.plain}><Plus size={15} aria-hidden />Onun için rezervasyon aç</button>}
                </div>
              </div>

              {chatOn && chat && p.chats && <div ref={chatBox}><Part title="Sohbet" right={<button type="button" onClick={() => (live ? p.onSupport(r) : p.onDesk(id))} className={cn('min-h-[32px] text-sm font-semibold text-primary-700 underline', FOCUS)}>{live ? 'Canlı desteği aç' : 'Büyük ekranda aç'}</button>}><Conversation key={id} compact la={p.la} chats={p.chats} id={id} row={r} chat={p.chats.chats?.find(c => c.session_id === id) || null} today={p.today} say={p.say} onManage={p.onManage} onWatch={p.onWatch} onBooking={p.onBooking} onBook={p.onBook} /></Part></div>}

              {(mine?.callbacks || []).filter(c => c.status === 'open').map(c => (
                <Part key={c.id} title="Geri aranmak istiyor"><div className="flex flex-wrap gap-2"><a href={telLink(c.phone)} className={BTN.main}><PhoneCall size={15} aria-hidden />{c.phone}</a><button type="button" onClick={() => { p.onDone(c.id); setD(v => v && { ...v, callbacks: v.callbacks.filter(x => x.id !== c.id) }); }} className={BTN.plain}>Arandı</button></div><p className="mt-1.5 text-sm text-gray-600">{[c.name, clock(c.created)].filter(Boolean).join(', ')}</p></Part>
              ))}

              {booking && <Part title="Rezervasyon"><p className="flex items-baseline gap-2 text-sm text-gray-800"><span className="font-semibold">{booking.number}</span>{booking.status === 'cancelled' && <Tag tone="bad">İptal</Tag>}<span>{clock(booking.created)}</span><b className="ml-auto text-base tabular-nums text-gray-900">{formatPrice(booking.price)}</b></p>{trip && <div className="mt-2"><Ride t={trip} today={p.today} /></div>}</Part>}
              {!booking && trip && (
                <Part title="Aradığı yolculuk" right={<CopyButton label="Kopyala" text={[`${trip.pickup} → ${trip.dropoff}`, whenText(trip.date, trip.time, p.today), prices.map(([k, n]) => `${VEHICLES[k] || k} ${formatPrice(n)}`).join(', ')].filter(Boolean).join('\n')} />}>
                  <Ride t={trip} today={p.today} />
                  {prices.length > 0 ? <ul className="mt-2.5 flex flex-wrap gap-2">{prices.map(([k, n]) => <li key={k} className={cn('rounded-lg px-2.5 py-1.5 text-sm ring-1', trip.vehicle === k ? 'bg-primary-50 font-bold text-primary-800 ring-primary-600' : 'text-gray-800 ring-gray-200')}>{VEHICLES[k] || k} <span className="tabular-nums">{formatPrice(n)}</span>{trip.vehicle === k && <span className="sr-only"> (seçti)</span>}</li>)}</ul>
                    : price ? <p className="mt-2 text-sm">Gördüğü fiyat: <b className="tabular-nums">{formatPrice(price)}</b></p> : null}
                  {mine?.discount && trip.price ? <p className="mt-1.5 text-sm text-gray-600">{discountText(mine.discount)} düşülmüş, normali {formatPrice(trip.price)}</p> : null}
                </Part>
              )}
              {!booking && !trip && !r.bot && <Part title="Aradığı yolculuk"><p className="text-sm text-gray-700">{r.stage >= 3 ? 'Forma adres girmeden gelmiş: nereden nereye gideceği henüz belli değil.' : 'Henüz fiyat aramadı.'}</p></Part>}
              {(mine?.searches.length || 0) > 1 && <Part title={`${mine!.searches.length} farklı arama yaptı`}><ul className="space-y-1 text-sm text-gray-700">{mine!.searches.map((t, i) => <li key={i}>{spot(t.pickup)} → {spot(t.dropoff)}{t.date ? `, ${whenText(t.date, t.time, p.today)}` : ''}{t.roundtrip ? ', gidiş dönüş' : ''}</li>)}</ul></Part>}

              {r.stage < 4 && ((pred && pred.factors.length > 0) || smart) && <Part title="İhtimal neden bu kadar?">{pred && <FactorChips factors={pred.factors} />}{smart && <p className="mt-2 text-sm text-gray-700">{smartLine(smart)}</p>}</Part>}
              {customer && (customer.count - (booking ? 1 : 0) > 0 || !booking) && <Part title="Müşteri"><CustomerHistory c={customer} bookedNow={!!booking} /></Part>}

              <Part title="Adım adım" right={steps.length > 6 ? <button type="button" onClick={() => setAll(v => !v)} className={cn('min-h-[32px] rounded-lg px-2 text-sm font-semibold text-primary-700 hover:bg-gray-100', FOCUS)}>{all ? 'Son 6 adım' : `Hepsi (${steps.length})`}</button> : undefined}>
                {!mine && !error && <span className="block h-24 animate-pulse rounded-lg bg-gray-100 motion-reduce:animate-none" />}
                {error && <p className="text-sm text-red-700">{error} <button type="button" onClick={() => void fetchIt(true)} className="font-semibold underline">Tekrar dene</button></p>}
                <ol className="space-y-0">
                  {shown.map((s, i) => { const last = i === shown.length - 1, stage = /\/(buchen|anfrage)/.test(s.path) ? 3 : /\/ergebnisse/.test(s.path) ? 2 : 1; return (
                    <li key={`${s.at}-${i}`} className="relative pb-3 pl-6 last:pb-0">
                      {!last && <span aria-hidden className="absolute bottom-0 left-[5px] top-3 w-0.5 bg-gray-200" />}<span aria-hidden className={cn('absolute left-0 top-1.5 h-3 w-3 rounded-full ring-2 ring-white', STAGE_FILL[stage as 1 | 2 | 3], last && live && 'animate-pulse motion-reduce:animate-none')} />
                      <p className="flex items-baseline gap-2 text-sm"><span className="min-w-0 truncate font-semibold text-gray-900" title={s.path}>{pageName(s.path)}</span><span className="ml-auto shrink-0 tabular-nums text-gray-600">{clock(s.at)}, {dur(s.seconds)}</span></p>
                      {s.facts.length > 0 && <ul className="mt-1 space-y-1">{s.facts.map((f, k) => <li key={k} className={cn('text-sm', f.tone === 'quiet' ? 'text-gray-600' : cn('inline-block rounded-md px-2 py-0.5', TONE[f.tone]), 'mr-1 break-words')}>{f.text}</li>)}</ul>}
                    </li>); })}
                </ol>
              </Part>

              {(mine?.earlier.length || 0) > 0 && (
                <Part title={`Önceki ziyaretleri (${mine!.earlier.length})`}>
                  <ul className="-mx-2">{mine!.earlier.map(e => <li key={e.session_id}><button type="button" onClick={() => p.onOpen(e.session_id)} className={cn('flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-gray-50', FOCUS)}><span aria-hidden className={cn('h-2.5 w-2.5 shrink-0 rounded-full', STAGE_FILL[e.stage])} /><span className="tabular-nums text-gray-800">{shortDay(e.started.slice(0, 10))} {clock(e.started)}</span><span className="min-w-0 flex-1 truncate text-gray-600">{e.booking_number || STAGES[e.stage - 1].label} · {e.source}</span><span className="shrink-0 tabular-nums text-gray-600">{dur(e.seconds)}</span></button></li>)}</ul>
                </Part>
              )}

              <Part title="Teknik bilgiler">
                <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                  {([
                    ['Ref', refOf(id)], ['Ülke', r.country ? countryName(r.country) : ''], ['Cihaz', [r.device === 'mobile' ? 'Telefon' : r.device === 'tablet' ? 'Tablet' : 'Bilgisayar', r.browser, r.live?.ua_os || mine?.os].filter(Boolean).join(', ')], ['Ekran', mine?.screen || (r.live?.screen_w ? `${r.live.screen_w}×${r.live.screen_h}` : '')], ['Tarayıcı dili', mine?.lang || r.live?.lang || ''],
                    ['Geldiği sayfa', pageName(r.landing)], ['Şu anki sayfa', live ? r.last_path?.split('?')[0] || '' : ''], ['Arama kelimesi', r.keyword ? `${r.keyword}${mine?.matchtype ? ` (${mine.matchtype})` : ''}` : ''], ['Kampanya', r.campaign || ''], ['Yönlendiren', mine?.referrer || r.live?.referrer || ''],
                    ['Kaydırma', mine?.scroll != null ? `%${mine.scroll}` : r.live?.max_scroll != null ? `%${r.live.max_scroll}` : ''], ['Fiyat tıklaması', r.live?.price_clicks ? `${r.live.price_clicks} kez` : ''], ['Buchen tıklaması', r.live?.booking_clicks ? `${r.live.booking_clicks} kez` : ''], ['Sayfa yükleme', mine?.load_ms || r.live?.avg_load_ms ? `${((mine?.load_ms || Number(r.live?.avg_load_ms)) / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} sn` : ''],
                  ] as Array<[string, string]>).filter(([, v]) => v).map(([k, v]) => <div key={k} className="contents"><dt className="text-gray-600">{k}</dt><dd className="break-words text-gray-900">{v}</dd></div>)}
                </dl>
              </Part>
            </>
          )}
        </div>
      </div>
    </>
  );
}
