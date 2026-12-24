'use client';

// Kopf der Live-Ansicht: vier Kennzahlen (Klick = Filter), „Şimdi ilgilen“ und der Tag nach Stunden.
import { ReactNode, useState } from 'react';
import { AlertTriangle, Check, Clock3, Eye, Flame, MessageCircle, PhoneCall, X } from 'lucide-react';
import { cn, formatPrice } from '@/lib/utils';
import { telLink } from '@/lib/tracking';
import { euro, money } from '../../dashboard/cockpit/model';
import { BTN } from '../../dispo/parts';
import { FOCUS } from '../../bookings/parts';
import { CARD } from './bits';
import { type Chat, waited } from '../chat/replies';
import { canChat, type Callback, type Count, dur, hesitating, isHot, type Row, spot, type Today, whenText } from './model';

function Tile({ label, value, sub, on, onClick, main, hint }: { label: string; value: ReactNode; sub: ReactNode; on: boolean; onClick: () => void; main?: boolean; hint: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} title={hint} className={cn('flex min-w-0 flex-col rounded-2xl p-4 text-left shadow-sm transition-shadow hover:shadow-md', main ? 'bg-primary-800 text-white' : 'bg-white ring-1 ring-gray-200/70', on && 'ring-2 ring-gold-400', FOCUS)}>
      <span className={cn('text-sm font-semibold', main ? 'text-gray-200' : 'text-gray-700')}>{label}</span>
      <span className={cn('mt-1 font-bold leading-none tracking-tight', main ? 'big text-5xl text-gold-400' : 'text-4xl text-primary-700')}>{value}</span>
      <span className={cn('mt-2 text-sm', main ? 'text-gray-200' : 'text-gray-600')}>{sub}</span>
    </button>
  );
}
function versus(now: number, was: number): string {
  if (now === was) return `dün bu saatte de ${was}`;
  return `dün bu saatte ${was} (${now > was ? '+' : '−'}${Math.abs(now - was)})`;
}

export type TileKey = 'online' | 'hot' | 'today' | 'booked';
export function Tiles({ ready, online, today, kpi, on, onPick, narrow }: { ready: boolean; online: Row[]; today: Today | null; kpi: { count: number; revenue: number } | null; on: TileKey | null; onPick: (k: TileKey) => void; narrow: boolean }) {
  const people = online.filter(r => !r.bot), open = people.filter(r => r.stage < 4), hot = open.filter(r => (r.p ?? 0) >= 0.4).length;
  const orders = open.reduce((n, r) => n + (r.p ?? 0), 0), worth = open.reduce((n, r) => n + (r.p ?? 0) * (r.live?.prediction?.price ?? 0), 0);
  const inForm = people.filter(r => r.stage === 3).length, atPrice = people.filter(r => r.stage === 2).length;
  const c: Count | undefined = today?.today, y = today?.yesterday;
  return (
    <div className={cn('grid grid-cols-2 gap-3', narrow ? 'lg:grid-cols-4 [&_.big]:text-4xl' : 'lg:grid-cols-4')}>
      <Tile main label="Şu an sitede" value={ready ? people.length : '–'} on={on === 'online'} onClick={() => onPick('online')} hint="Şu an sitede olanları göster"
        sub={!ready ? 'Yükleniyor' : people.length ? [atPrice && `${atPrice} fiyatta`, inForm && `${inForm} formda`, !atPrice && !inForm && 'hepsi geziyor'].filter(Boolean).join(', ') : 'Şu an kimse yok'} />
      <Tile label="Sıcak müşteri" value={ready ? hot : '–'} on={on === 'hot'} onClick={() => onPick('hot')} hint="Sipariş ihtimali %40 ve üzeri olanları göster"
        sub={people.some(r => r.p !== null) ? <>Beklenen: {orders.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} sipariş, yaklaşık {euro(worth)}</> : !ready ? 'Yükleniyor' : people.length ? 'İhtimal henüz hesaplanmadı' : 'Sipariş ihtimali %40 ve üzeri'} />
      <Tile label="Bugün ziyaretçi" value={c ? c.visitors : '–'} on={on === 'today'} onClick={() => onPick('today')} hint="Bugün gelen herkesi göster" sub={c && y ? versus(c.visitors, y.visitors) : 'Yükleniyor'} />
      <Tile label="Bugün rezervasyon" value={kpi ? kpi.count : '–'} on={on === 'booked'} onClick={() => onPick('booked')} hint="Bugün siteden rezervasyon yapan ziyaretçileri göster"
        sub={kpi ? <>{money(kpi.revenue)}{kpi.count > 0 && <>, ortalama {euro(kpi.revenue / kpi.count)}</>}{c && y && <><br />Siteden {c.bookings}, {versus(c.bookings, y.bookings)}</>}</> : 'Yükleniyor'} />
    </div>
  );
}

// ---- Şimdi ilgilen -------------------------------------------------------------------------------

export type Todo = { key: string; icon: 'chat' | 'call' | 'error' | 'hot' | 'wait'; title: string; text: string; row?: Row; call?: Callback };
const ICON = { chat: MessageCircle, call: PhoneCall, error: AlertTriangle, hot: Flame, wait: Clock3 };
const LOOK = { chat: 'bg-red-600 text-white', call: 'bg-red-600 text-white', error: 'bg-red-100 text-red-800', hot: 'bg-orange-100 text-orange-800', wait: 'bg-amber-100 text-amber-900' };

/** Je Besucher ein Eintrag, der dringendste Grund gewinnt */
export function todosOf(online: Row[], callbacks: Callback[], waiting: Map<string, Chat>, today: string): Todo[] {
  const list: Todo[] = callbacks.map(c => {
    const min = Number(c.minutes_ago) || 0;
    return { key: `call-${c.id}`, icon: 'call', call: c, title: `${c.name || 'Müşteri'} geri aranmak istiyor`, text: [`${dur(min * 60)} önce`, c.pickup && c.dropoff ? `${spot(c.pickup)} → ${spot(c.dropoff)}` : '', c.distance_km ? `${Math.round(Number(c.distance_km))} km` : '', c.trip_datetime ? whenText(c.trip_datetime.slice(0, 10), c.trip_datetime.slice(11, 16), today) : '', c.passengers ? `${c.passengers} kişi` : ''].filter(Boolean).join(' · ') };
  });
  const chats: Todo[] = [], rest: Todo[] = [];
  for (const r of online) {
    if (r.bot) continue;
    const who = r.city || 'Ziyaretçi', route = r.trip ? `${spot(r.trip.pickup)} → ${spot(r.trip.dropoff)}${r.price ? `, ${formatPrice(r.price)}` : ''}` : '', asks = waiting.get(r.session_id);
    // Gelesen, aber noch nicht beantwortet zählt auch
    if (asks) { const since = (Date.now() - Date.parse(asks.waiting_since!)) / 1000; chats.push({ key: `chat-${r.session_id}-${asks.last_at}`, icon: 'chat', row: r, title: `${who} cevap bekliyor${since >= 60 ? `, ${waited(since)}` : ''}`, text: asks.last.body ? `“${asks.last.body}”` : 'Resim gönderdi' }); }
    else if (r.stage < 4 && r.form_errors > 0) rest.push({ key: `error-${r.session_id}-${r.form_errors}`, icon: 'error', row: r, title: `${who} formda hata aldı`, text: route || 'Yardım teklif edebilirsin' });
    else if (isHot(r)) rest.push({ key: `hot-${r.session_id}`, icon: 'hot', row: r, title: `${who} rezervasyona çok yakın`, text: [route, r.idle >= 20 ? `${dur(r.idle)} hareketsiz` : ''].filter(Boolean).join(' · ') });
    else if (hesitating(r)) rest.push({ key: `wait-${r.session_id}`, icon: 'wait', row: r, title: `${who} kararsız görünüyor`, text: [route, `${dur(r.idle)} hareketsiz`].filter(Boolean).join(' · ') });
  }
  chats.sort((a, b) => waiting.get(a.row!.session_id)!.waiting_since!.localeCompare(waiting.get(b.row!.session_id)!.waiting_since!));
  return [...chats, ...list, ...rest.sort((a, b) => 'error hot wait'.indexOf(a.icon) - 'error hot wait'.indexOf(b.icon) || (b.row?.p ?? 0) - (a.row?.p ?? 0))];
}

export function Attention({ todos, chatOn, onOpen, onChat, onWatch, onDone, onHide }: { todos: Todo[]; chatOn: boolean; onOpen: (r: Row) => void; onChat: (r: Row) => void; onWatch: (r: Row) => void; onDone: (c: Callback) => void; onHide: (key: string) => void }) {
  const [all, setAll] = useState(false), shown = all ? todos : todos.slice(0, 4);
  if (!todos.length) return <p className={cn(CARD, 'flex items-center gap-2 px-4 py-3 text-sm text-gray-700')}><Check size={16} className="shrink-0 text-emerald-700" aria-hidden />Şu an seni bekleyen bir şey yok.</p>;
  return (
    <section aria-label="Şimdi ilgilen" className={cn(CARD, 'overflow-hidden')}>
      <h2 className="flex items-center gap-2 px-4 pb-1 pt-3 text-base font-bold text-gray-900">Şimdi ilgilen<span className="rounded-full bg-red-600 px-2 text-xs font-bold leading-5 text-white">{todos.length}</span></h2>
      <ul>
        {shown.map(t => {
          const Icon = ICON[t.icon];
          return (
            <li key={t.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-gray-100 px-4 py-2.5 first:border-t-0">
              <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-lg', LOOK[t.icon])}><Icon size={17} aria-hidden /></span>
              <span className="min-w-0 flex-1 basis-52"><span className="block text-sm font-bold text-gray-900">{t.title}</span><span className={cn('line-clamp-2 text-sm', t.call && Number(t.call.minutes_ago) > 15 ? 'text-red-700' : 'text-gray-600')}>{t.text}</span></span>
              <span className="flex flex-wrap items-center gap-2">
                {t.call && <><a href={telLink(t.call.phone)} className={BTN.main}><PhoneCall size={15} aria-hidden />{t.call.phone}</a><button type="button" onClick={() => onDone(t.call!)} className={BTN.plain}><Check size={15} aria-hidden />Arandı</button></>}
                {t.row && chatOn && canChat(t.row) && <button type="button" onClick={() => onChat(t.row!)} className={t.icon === 'chat' ? BTN.main : BTN.plain}><MessageCircle size={15} aria-hidden />{t.icon === 'chat' ? 'Cevapla' : 'Yardım teklif et'}</button>}
                {t.row && <button type="button" onClick={() => onWatch(t.row!)} className={BTN.plain}><Eye size={15} aria-hidden />İzle</button>}
                {t.row && <button type="button" onClick={() => onOpen(t.row!)} className={BTN.plain}>Detay</button>}
                {t.row && t.icon !== 'chat' && <button type="button" onClick={() => onHide(t.key)} aria-label={`${t.title}: gizle`} title="Bu uyarıyı gizle" className={cn('grid h-10 w-10 place-items-center rounded-lg text-gray-500 hover:bg-gray-100', FOCUS)}><X size={16} aria-hidden /></button>}
              </span>
            </li>
          );
        })}
      </ul>
      {todos.length > 4 && <button type="button" onClick={() => setAll(v => !v)} className={cn('w-full border-t border-gray-100 px-4 py-2.5 text-left text-sm font-semibold text-primary-700 hover:bg-gray-50', FOCUS)}>{all ? 'Daha az göster' : `${todos.length - 4} tane daha göster`}</button>}
    </section>
  );
}

// ---- Der Tag nach Stunden -----------------------------------------------------------------------

export function HourStrip({ data, nowHour, hour, onHour }: { data: Today; nowHour: number; hour: number | null; onHour: (h: number | null) => void }) {
  const [over, setOver] = useState<number | null>(null), max = Math.max(3, ...data.hours.map(h => h.visitors), ...data.typical), read = over ?? hour, H = 64;
  const text = (h: number) => `${String(h).padStart(2, '0')}:00–${String((h + 1) % 24).padStart(2, '0')}:00: ${data.hours[h].visitors} ziyaretçi, ${data.hours[h].bookings} rezervasyon (normalde ${data.typical[h].toLocaleString('de-DE')} ziyaretçi)`;
  return (
    <section aria-label="Bugün saat saat" className={cn(CARD, 'px-4 pb-2.5 pt-3')}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="text-sm font-bold text-gray-900">Bugün saat saat</h2>
        <p className="min-h-[20px] flex-1 text-sm text-gray-600" aria-live="polite">{read === null ? 'Bir saate tıkla, sadece o saatte gelenler listelensin.' : text(read)}</p>
        <span className="flex items-center gap-3 text-xs text-gray-600"><span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#3568b0]" aria-hidden />ziyaretçi</span>{data.typical_days > 0 && <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-3 bg-gray-500" aria-hidden />normal gün</span>}<span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-emerald-600" aria-hidden />rezervasyon</span></span>
      </div>
      <div className="mt-2 grid grid-cols-[repeat(24,minmax(0,1fr))]" onMouseLeave={() => setOver(null)}>
        {data.hours.map((h, i) => (
          <button key={i} type="button" aria-pressed={hour === i} aria-label={text(i)} disabled={i > nowHour} onMouseEnter={() => setOver(i)} onFocus={() => setOver(i)} onBlur={() => setOver(null)} onClick={() => onHour(hour === i ? null : i)}
            className={cn('group rounded-lg px-px pb-0.5 pt-1 enabled:hover:bg-gray-100', hour === i && 'bg-primary-50 ring-2 ring-primary-600', i === nowHour && hour !== i && 'bg-amber-50', FOCUS)}>
            <span className="relative mx-auto block w-full max-w-[24px]" style={{ height: H + 14 }}>
              {h.bookings > 0 && <span className="absolute left-1/2 grid h-4 min-w-[16px] -translate-x-1/2 place-items-center rounded-full bg-emerald-600 px-1 text-[10px] font-bold leading-none text-white" style={{ bottom: Math.round((h.visitors / max) * H) + 2 }}>{h.bookings}</span>}
              <span className={cn('absolute inset-x-[2px] bottom-0 rounded-t-[4px]', hour !== null && hour !== i ? 'bg-[#a9c3e6]' : 'bg-[#3568b0]')} style={{ height: h.visitors ? Math.max(3, Math.round((h.visitors / max) * H)) : 0 }} />
              {data.typical[i] > 0 && <span className="absolute inset-x-0 h-0.5 bg-gray-500" style={{ bottom: Math.round((data.typical[i] / max) * H) }} />}
            </span>
            <span className={cn('block border-t border-gray-200 pt-0.5 text-center text-[11px] tabular-nums', i === nowHour ? 'font-bold text-gray-900' : 'text-gray-600', i % 3 !== 0 && i !== nowHour && 'max-sm:invisible')}>{i}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
