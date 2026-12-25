'use client';

// Live, neue Ansicht: wer ist gerade da, wer braucht Hilfe, was war heute. Die alte Ansicht (LiveVisitorsTab) bleibt daneben bestehen.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { Bell, BellOff, Columns3, Keyboard, List, Map as MapIcon, MessagesSquare, RefreshCw, Search, SlidersHorizontal, Volume2, VolumeX, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import LivePlayer from '@/components/replay/LivePlayer';
import { berlinNowWall } from '../../dashboard/shared';
import { BTN } from '../../dispo/parts';
import { FOCUS, Segmented, SWIPE, Toasts, useToasts } from '../../bookings/parts';
import { LiveAssistPanel } from '../../LiveAssistAdmin';
import ChatDesk from '../chat/ChatDesk';
import ReplyManager from '../chat/ReplyManager';
import type { Chat } from '../chat/replies';
import { useChats } from '../chat/useChats';
import { ModelInfoCard } from '../Prediction';
import { CARD } from './bits';
import Feed from './Feed';
import { Attention, HourStrip, type TileKey, Tiles, todosOf } from './Head';
import Insights from './Insights';
import { canChat, API, type Callback, type FilterKey, FILTERS, hourOf, matches, MODAL, type Range, type Row, spot, type Trip } from './model';
import RecordingPopup from './RecordingPopup';
import SupportRoom, { type Contact } from './SupportRoom';
import { useLiveData } from './useLiveData';
import VisitorDrawer from './VisitorDrawer';
import { type RowActions, StageBoard, VisitorRow } from './VisitorList';

const VisitorMap = dynamic(() => import('./VisitorMap'), { ssr: false, loading: () => <div className="m-3 h-[440px] animate-pulse rounded-xl bg-gray-100" /> });
type View = 'list' | 'stages' | 'map' | 'chat'; type Scope = 'now' | 'today'; type Sort = 'prob' | 'recent';
type Saved = { view: View; scope: Scope; sort: Sort };
const SAVED = 'live_board', PAGE = 40;
const saved = (): Saved => { const or: Saved = { view: 'list', scope: 'now', sort: 'prob' }; try { return { ...or, ...JSON.parse(localStorage.getItem(SAVED) || '{}') }; } catch { return or; } };
const KEYS: Array<[string, string]> = [['/', 'Ara'], ['↑ ↓ veya k j', 'Ziyaretçi değiştir'], ['Enter', 'Aç'], ['c', 'Chat'], ['w', 'Canlı izle'], ['1 2 3 4', 'Liste, aşamalar, harita, sohbet'], ['Esc', 'Kapat, filtreyi temizle'], ['?', 'Bu yardım']];

export default function LiveBoard({ token, onOpenBooking, onBook, onClassic }: { token: string; onOpenBooking: (id: number) => void; onBook: (t: Trip, who?: Contact) => void; onClassic: () => void }) {
  const d = useLiveData(token), { la, online, all } = d;
  const [{ view, scope, sort }, setPrefs] = useState<Saved>(saved), [filter, setFilter] = useState<FilterKey | null>(null), [q, setQ] = useState(''), [hour, setHour] = useState<number | null>(null), [limit, setLimit] = useState(PAGE);
  const [openId, setOpenId] = useState<string | null>(null), [activeId, setActiveId] = useState<string | null>(null), [chatFirst, setChatFirst] = useState(0), [watch, setWatch] = useState<Row | null>(null), [film, setFilm] = useState<Row | null>(null), [support, setSupport] = useState<Row | null>(null), [hidden, setHidden] = useState<Set<string>>(new Set());
  const [help, setHelp] = useState(false), [menu, setMenu] = useState(false), [spin, setSpin] = useState(false), [now, setNow] = useState(berlinNowWall), { list: toasts, say, drop } = useToasts();
  const [chatId, setChatId] = useState<string | null>(null), [manage, setManage] = useState(false), [panelAge, setPanelAge] = useState(0);
  const search = useRef<HTMLInputElement>(null), menuBox = useRef<HTMLDivElement>(null), listTop = useRef<HTMLDivElement>(null), today = now.slice(0, 10), nowHour = Number(now.slice(11, 13));
  const set = useCallback((p: Partial<Saved>) => setPrefs(o => { const next = { ...o, ...p }; try { localStorage.setItem(SAVED, JSON.stringify(next)); } catch { /* privates Fenster */ } return next; }), []);
  useEffect(() => { const t = setInterval(() => setNow(berlinNowWall()), 30_000); return () => clearInterval(t); }, []);
  useEffect(() => { if (!menu) return; const f = (e: MouseEvent) => { if (!menuBox.current?.contains(e.target as Node)) setMenu(false); }; document.addEventListener('mousedown', f); return () => document.removeEventListener('mousedown', f); }, [menu]);

  // ---- Was gezeigt wird -----------------------------------------------------------------

  const unread = useCallback((id: string) => la.overview?.sessions?.[id]?.unread || 0, [la.overview]), chatOn = la.settings?.enabled === '1';
  const base = useMemo(() => (scope === 'now' ? online : all).filter(r => (hour === null || hourOf(r.started) === hour) && matches(r, q)), [scope, online, all, hour, q]);
  const rows = useMemo(() => {
    const test = FILTERS.find(f => f.key === filter)?.test, list = test ? base.filter(r => !r.bot && test(r)) : base, rank = (r: Row) => (unread(r.session_id) ? 3 : 0) + (r.stage === 4 ? 2 : r.p ?? -1);
    return scope === 'now' && sort === 'prob' ? [...list].sort((a, b) => rank(b) - rank(a) || b.started.localeCompare(a.started)) : [...list].sort((a, b) => b.started.localeCompare(a.started));
  }, [base, filter, scope, sort, unread]);
  const chips = FILTERS.filter(f => scope === 'now' || !f.liveOnly).map(f => ({ ...f, n: base.filter(r => !r.bot && f.test(r)).length }));
  const order = view === 'list' ? rows.slice(0, limit) : rows, openRow = openId ? all.find(r => r.session_id === openId) || null : null, at = order.findIndex(r => r.session_id === openId);
  const tile: TileKey | null = hour !== null || q ? null : scope === 'now' ? (filter === 'hot' ? 'hot' : filter ? null : 'online') : filter === 'booked' ? 'booked' : filter ? null : 'today';
  const pick = (k: TileKey) => { set({ scope: k === 'online' || k === 'hot' ? 'now' : 'today' }); setFilter(k === 'hot' ? (tile === 'hot' ? null : 'hot') : k === 'booked' ? 'booked' : null); setHour(null); setQ(''); setLimit(PAGE); };
  const clear = () => { setFilter(null); setQ(''); setHour(null); };

  // ---- Öffnen, Chat, Mitsehen --------------------------------------------------------------

  // Die Seitenleiste macht die Liste schmaler und den Kopf höher: die angeklickte Zeile bleibt trotzdem an ihrer Stelle stehen
  const held = useRef<{ id: string; top: number } | null>(null), isOpen = useRef(false), rowTop = (id: string) => document.querySelector(`[data-visit="${id}"]`)?.getBoundingClientRect().top; isOpen.current = !!openId;
  const keep = (id: string | null) => { const top = id ? rowTop(id) : undefined; held.current = id && top !== undefined && top > 0 && top < window.innerHeight ? { id, top } : null; };
  useLayoutEffect(() => { const h = held.current, top = h ? rowTop(h.id) : undefined; held.current = null; if (h && top !== undefined && Math.abs(top - h.top) > 1) window.scrollBy(0, top - h.top); }, [!!openId]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => { keep(openId); setOpenId(null); };
  const openVisit = useCallback((id: string, chat = false) => { if (!isOpen.current) keep(id); setOpenId(id); setActiveId(id); setChatFirst(c => (chat ? c + 1 : 0)); }, []);
  // „Cevapla“ führt in den Chat-Arbeitsplatz; dort gibt es Posteingang, Vorschläge und Fahrtdaten nebeneinander
  const goChat = useCallback((id: string | null) => { setOpenId(null); set({ view: 'chat' }); if (id) setChatId(id); setTimeout(() => listTop.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60); }, [set]);
  const helpWith = (id: string) => { const r = all.find(x => x.session_id === id); if (r) { setSupport(r); if (openId) openVisit(id); } else { setSupport(null); goChat(id); } };
  const incoming = (c: Chat) => {
    if (support?.session_id === c.session_id || (view === 'chat' && chatId === c.session_id) || (openId === c.session_id && chatFirst > 0)) return;
    const text = c.last.body || 'Resim gönderdi';
    say('info', `${c.city || 'Ziyaretçi'}: ${text.length > 90 ? `${text.slice(0, 90)}…` : text}`, { label: 'Cevapla', run: () => (support ? helpWith(c.session_id) : goChat(c.session_id)) });
  };
  const chats = useChats(token, true, incoming), unreadAll = (chats.chats || []).reduce((n, c) => n + c.unread, 0);
  const asking = useMemo(() => new Map((chats.chats || []).filter(c => c.online && c.waiting_since).map(c => [c.session_id, c])), [chats.chats]), waiting = asking.size;
  const todos = useMemo(() => todosOf(online, d.callbacks, asking, today).filter(t => !hidden.has(t.key)), [online, d.callbacks, asking, hidden, today]);
  // Ungelesenes steht auch im Titel des Browser-Tabs
  useEffect(() => { const base = document.title.replace(/^\(\d+\) /, ''); document.title = unreadAll ? `(${unreadAll}) ${base}` : base; return () => { document.title = document.title.replace(/^\(\d+\) /, ''); }; }, [unreadAll]);
  const load = useCallback((id: string) => d.get(`/admin/live/visit/${encodeURIComponent(id)}`), [d.get]), loadStats = useCallback((r: Range) => d.get(`/admin/live/stats?range=${r}`), [d.get]);
  const laDesk = useMemo(() => ({ ...la, save: async (v: Record<string, string>) => { const e = await la.save(v); if (!e) setPanelAge(n => n + 1); return e; } }), [la]);
  const actions: RowActions = { today, openId, activeId, unread, chatOn, onOpen: r => (openId === r.session_id ? close() : openVisit(r.session_id)), onChat: r => openVisit(r.session_id, true), onWatch: setWatch };
  const done = async (c: Pick<Callback, 'id'>) => { if (await d.callbackDone(c.id)) say('good', 'Arandı olarak işaretlendi.'); else say('bad', 'Kaydedilemedi. Bağlantını kontrol edip tekrar dene.'); };
  const refresh = async () => { setSpin(true); await d.refresh(); setSpin(false); };
  // Beim Mitsehen bleibt der Besucher stehen, auch wenn er aus der Liste fällt („ayrıldı“)
  const watched = watch && (online.find(r => r.session_id === watch.session_id) || watch), watchable = online.filter(r => !r.bot), watchAt = watched ? watchable.findIndex(r => r.session_id === watched.session_id) : -1;
  // Aufzeichnung im Fenster: blättert durch die Besucher der aktuellen Liste, die Seitenleiste geht mit
  const helped = support && (all.find(r => r.session_id === support.session_id) || support);
  const films = order.filter(r => r.recorded), filmAt = film ? films.findIndex(r => r.session_id === film.session_id) : -1;
  const goFilm = (r: Row) => { setFilm(r); if (openId) openVisit(r.session_id); };

  const step = (dir: 1 | -1) => {
    const i = order.findIndex(r => r.session_id === (openId || activeId)), next = order[i < 0 ? 0 : Math.min(order.length - 1, Math.max(0, i + dir))];
    if (!next) return;
    if (openId) openVisit(next.session_id); else setActiveId(next.session_id);
    document.querySelector(`[data-visit="${next.session_id}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = e => {
    const el = e.target as HTMLElement, typing = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable;
    if (e.metaKey || e.ctrlKey || e.altKey || watched || support || document.querySelector(MODAL)) return;
    if (e.key === 'Escape') { if (menu) setMenu(false); else if (typing) { if (el === search.current) setQ(''); el.blur(); } else if (openId) close(); else clear(); return; }
    if (typing) return;
    if (view === 'chat' && /^(j|k|ArrowDown|ArrowUp)$/.test(e.key)) { // durch die Gespräche
      const all = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-chat]')), i = all.findIndex(b => b.dataset.chat === chatId), to = all[i < 0 ? 0 : Math.min(all.length - 1, Math.max(0, i + (e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1)))];
      if (to) { e.preventDefault(); to.click(); to.scrollIntoView({ block: 'nearest' }); }
      return;
    }
    const row = order.find(r => r.session_id === (openId || activeId)), views: View[] = ['list', 'stages', 'map', 'chat'];
    if (e.key === '/') { e.preventDefault(); search.current?.focus(); }
    else if (e.key === '?') setHelp(h => !h);
    else if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); step(1); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
    else if (e.key === 'Enter' && row && el.tagName !== 'BUTTON' && el.tagName !== 'A') openVisit(row.session_id);
    else if (e.key === 'c' && row?.live && canChat(row) && chatOn) { e.preventDefault(); if (view === 'chat') goChat(row.session_id); else openVisit(row.session_id, true); }
    else if (e.key === 'w' && row?.live && !row.bot) setWatch(row);
    else if (e.key === '4') goChat(null);
    else if (/^[123]$/.test(e.key)) set({ view: views[Number(e.key) - 1] });
  };
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f); }, []);

  const Toggle = ({ on, onChange, title, text }: { on: boolean; onChange: (v: boolean) => void; title: string; text: string }) => <label className="flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2 hover:bg-gray-50"><input type="checkbox" checked={on} onChange={e => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 accent-primary-600" /><span><span className="block text-sm font-semibold text-gray-900">{title}</span><span className="block text-sm text-gray-600">{text}</span></span></label>;
  const empty = !d.ready ? null : scope === 'now' && !online.length
    ? <div className="px-6 py-12 text-center"><p className="text-base font-bold text-gray-900">Şu an sitede kimse yok</p><p className="mt-1 text-sm text-gray-600">Biri gelince burada kendiliğinden görünür.</p>{all.length > 0 && <button type="button" onClick={() => set({ scope: 'today' })} className={cn(BTN.plain, 'mt-4')}>Bugün gelen {all.length} ziyaretçiyi göster</button>}</div>
    : <div className="px-6 py-12 text-center"><p className="text-base font-bold text-gray-900">{filter || q || hour !== null ? 'Bu seçime uyan ziyaretçi yok' : 'Bugün henüz ziyaretçi yok'}</p>{(filter || q || hour !== null) && <button type="button" onClick={clear} className={cn(BTN.plain, 'mt-4')}>Filtreyi temizle</button>}</div>;

  const views = (
    <div role="group" aria-label="Görünüm" className="inline-flex rounded-lg bg-gray-100 p-1">{([['list', 'Liste', List], ['stages', 'Aşamalar', Columns3], ['map', 'Harita', MapIcon], ['chat', 'Sohbet', MessagesSquare]] as const).map(([v, label, Icon]) => <button key={v} type="button" aria-pressed={view === v} title={label} onClick={() => (v === 'chat' ? goChat(null) : set({ view: v }))} className={cn('inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-2.5 text-sm font-semibold transition-colors', view === v ? 'bg-white text-primary-700 shadow-sm' : 'text-gray-600 hover:text-gray-900', FOCUS)}><Icon size={15} aria-hidden /><span className="max-sm:sr-only">{label}</span>{v === 'chat' && waiting > 0 && <span className="grid h-5 min-w-[20px] place-items-center rounded-full bg-red-600 px-1 text-xs font-bold tabular-nums text-white">{waiting}<span className="sr-only"> kişi cevap bekliyor</span></span>}</button>)}</div>
  );

  return (
    <div className={cn('cockpit', openId && 'xl:pr-[404px]')}>
      <div className="space-y-4">
        <header className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold text-gray-900">Live</h1>
          <p className="mr-auto flex items-center gap-2 text-sm text-gray-600" role="status"><span aria-hidden className={cn('h-2.5 w-2.5 rounded-full', d.error ? 'bg-red-500' : d.auto ? 'animate-pulse bg-emerald-500 motion-reduce:animate-none' : 'bg-gray-400')} />{d.error ? 'Bağlantı yok, son veriler gösteriliyor' : d.updated ? `${d.auto ? 'Canlı' : 'Durduruldu'}, ${d.updated.toLocaleTimeString('de-DE')}` : 'Yükleniyor'}</p>
          <button type="button" onClick={() => void refresh()} aria-label="Yenile" title="Yenile" className={BTN.icon}><RefreshCw size={16} className={cn(spin && 'animate-spin motion-reduce:animate-none')} /></button>
          {!la.soundReady && <button type="button" onClick={la.unlockSound} title="Tarayıcılar sesi ancak bir tıklamadan sonra çalar" className={BTN.warn}><VolumeX size={16} aria-hidden />Sesi aç</button>}
          <div ref={menuBox} className="relative">
            <button type="button" onClick={() => setMenu(m => !m)} aria-expanded={menu} aria-label="Ayarlar" title="Ayarlar" className={BTN.icon}><SlidersHorizontal size={16} /></button>
            {menu && (
              <div className="absolute right-0 top-12 z-20 w-80 max-w-[calc(100vw-2rem)] rounded-2xl bg-white p-2 shadow-xl ring-1 ring-gray-200">
                <Toggle on={d.auto} onChange={d.setAuto} title="Kendiliğinden yenile" text="Liste her 5 saniyede bir güncellenir" />
                <Toggle on={d.bots} onChange={d.setBots} title="Botları göster" text="Arama motorları ve tarayıcı robotlar" />
                <div className="mt-1 space-y-2 border-t border-gray-100 px-3 pb-1 pt-3">
                  <p className="flex items-center gap-2 text-sm text-gray-800">{d.allowed ? <Bell size={15} className="text-emerald-700" aria-hidden /> : <BellOff size={15} aria-hidden />}{d.allowed ? 'Tarayıcı bildirimleri açık' : 'Tarayıcı bildirimleri kapalı'}{!d.allowed && <button type="button" onClick={() => void d.allow()} className="ml-auto min-h-[36px] font-semibold text-primary-700 underline">Aç</button>}</p>
                  <p className="flex items-center gap-2 text-sm text-gray-800">{la.soundReady ? <Volume2 size={15} className="text-emerald-700" aria-hidden /> : <VolumeX size={15} aria-hidden />}{la.soundReady ? 'Ses açık' : 'Ses kapalı'}</p>
                  <p className="text-sm text-gray-600">Sesli anons ve hangi olayda ses çalacağı aşağıda, Canlı Asistan ayarlarında.</p>
                </div>
              </div>
            )}
          </div>
          <button type="button" onClick={() => setHelp(h => !h)} aria-expanded={help} aria-label="Klavye kısayolları" title="Klavye kısayolları (?)" className={cn(BTN.icon, 'hidden lg:inline-flex')}><Keyboard size={16} /></button>
          <button type="button" onClick={onClassic} className={BTN.plain}>Eski görünüm</button>
        </header>
        {help && <section aria-label="Klavye kısayolları" className={cn(CARD, 'flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 text-sm text-gray-700')}>{KEYS.map(([k, t]) => <span key={k} className="inline-flex items-center gap-2"><kbd className="rounded-md border border-gray-300 bg-gray-50 px-1.5 py-0.5 text-xs font-semibold text-gray-800">{k}</kbd>{t}</span>)}</section>}
        {d.milestone && <p role="status" className="rounded-2xl bg-gold-400 px-4 py-3 text-center text-base font-bold text-primary-800">{d.milestone}</p>}

        <Tiles ready={d.ready} online={online} today={d.today} kpi={d.kpi} on={tile} onPick={pick} narrow={!!openId} />
        {d.ready && <Attention todos={todos} chatOn={chatOn} onOpen={r => openVisit(r.session_id)} onChat={r => goChat(r.session_id)} onWatch={setWatch} onDone={c => void done(c)} onHide={k => setHidden(h => new Set(h).add(k))} />}
        {d.today ? <HourStrip data={d.today} nowHour={nowHour} hour={hour} onHour={h => { setHour(h); if (h !== null) set({ scope: 'today' }); }} /> : d.todayError ? <p className={cn(CARD, 'px-4 py-3 text-sm text-red-700')}>Bugünün verileri yüklenemedi. <button type="button" onClick={() => void refresh()} className="font-semibold underline">Tekrar dene</button></p> : <div className="h-[132px] animate-pulse rounded-2xl bg-white/70 motion-reduce:animate-none" />}

        {view === 'chat' && <div ref={listTop} className="scroll-mt-20"><ChatDesk la={laDesk} chats={chats} rows={all} online={online} today={today} selected={chatId} onSelect={setChatId} say={say} views={views} narrow={!!openId} onManage={() => setManage(true)} onWatch={setWatch} onDetails={id => openVisit(id)} onBooking={onOpenBooking} onBook={onBook} /></div>}
        {view !== 'chat' && <div ref={listTop} className={cn('grid scroll-mt-20 items-start gap-4', openId ? '2xl:grid-cols-[minmax(0,1fr)_300px]' : 'xl:grid-cols-[minmax(0,1fr)_330px]')}>
          <section aria-label="Ziyaretçiler" className={cn(CARD, 'min-w-0 overflow-hidden')}>
            <div className="space-y-2.5 border-b border-gray-100 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <Segmented label="Kapsam" value={scope} onChange={v => { set({ scope: v }); if (v === 'now') setHour(null); if (v === 'today' && FILTERS.find(f => f.key === filter)?.liveOnly) setFilter(null); }} options={[['now', `Şu an (${online.length})`], ['today', `Bugün (${all.filter(r => !r.bot).length})`]]} />
                {views}
                <label className="relative min-w-[150px] flex-1"><span className="sr-only">Ziyaretçi ara</span><Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" aria-hidden /><input ref={search} value={q} onChange={e => setQ(e.target.value)} placeholder="Ara" title="Şehir, adres, isim, arama kelimesi veya Ref kodu" className="h-11 w-full rounded-lg border border-gray-300 bg-white pl-9 pr-9 text-sm text-gray-900 placeholder:text-gray-500 focus:border-primary-600 focus:outline-none focus:ring-1 focus:ring-primary-600" />{q && <button type="button" onClick={() => { setQ(''); search.current?.focus(); }} aria-label="Aramayı temizle" className="absolute right-1 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-md text-gray-500 hover:text-gray-900"><X size={15} /></button>}</label>
                {scope === 'now' && view !== 'map' && <Segmented label="Sıralama" value={sort} onChange={v => set({ sort: v })} options={[['prob', 'İhtimal'], ['recent', 'Yeni']]} />}
              </div>
              <div className={cn('flex gap-1.5', SWIPE)}>
                <button type="button" aria-pressed={!filter} onClick={() => setFilter(null)} className={cn('min-h-[36px] shrink-0 rounded-full px-3 text-sm font-semibold', !filter ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-800 hover:bg-gray-200', FOCUS)}>Hepsi {base.length}</button>
                {chips.map(f => <button key={f.key} type="button" aria-pressed={filter === f.key} title={f.hint} disabled={!f.n && filter !== f.key} onClick={() => { setFilter(filter === f.key ? null : f.key); setLimit(PAGE); }} className={cn('min-h-[36px] shrink-0 rounded-full px-3 text-sm font-semibold disabled:text-gray-500 disabled:opacity-70', filter === f.key ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-800 enabled:hover:bg-gray-200', FOCUS)}>{f.label} <span className="tabular-nums">{f.n}</span></button>)}
                {hour !== null && <button type="button" onClick={() => setHour(null)} className={cn('inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-full bg-gold-400 px-3 text-sm font-semibold text-primary-800', FOCUS)}>{String(hour).padStart(2, '0')}:00 arası<X size={14} aria-hidden /></button>}
              </div>
            </div>
            {!d.ready ? <ul>{Array.from({ length: 5 }, (_, i) => <li key={i} className="flex items-center gap-3 border-t border-gray-100 px-4 py-3.5 first:border-t-0">{d.error && i === 0 ? <span className="text-sm text-red-700">Ziyaretçiler yüklenemedi, tekrar deneniyor.</span> : <><span className="h-[46px] w-[46px] animate-pulse rounded-full bg-gray-100 motion-reduce:animate-none" /><span className="h-10 flex-1 animate-pulse rounded-lg bg-gray-100 motion-reduce:animate-none" /></>}</li>)}</ul>
              : view === 'map' ? <VisitorMap rows={rows} openId={openId} onOpen={r => openVisit(r.session_id)} />
              : !rows.length ? empty
              : view === 'stages' ? <StageBoard rows={rows.filter(r => !r.bot)} a={actions} />
              : <><ul>{rows.slice(0, limit).map(r => <VisitorRow key={r.session_id} r={r} a={actions} dense={!!openId} />)}</ul>{rows.length > limit && <button type="button" onClick={() => setLimit(l => l + PAGE)} className={cn('w-full border-t border-gray-100 px-4 py-3 text-sm font-semibold text-primary-700 hover:bg-gray-50', FOCUS)}>{Math.min(PAGE, rows.length - limit)} ziyaretçi daha göster ({rows.length - limit} kaldı)</button>}</>}
          </section>
          <Feed rows={d.feed} openId={openId} onOpen={id => openVisit(id)} />
        </div>}

        <LiveAssistPanel key={panelAge} la={la} />
        <Insights load={loadStats} />
        <ModelInfoCard token={token} apiBase={API} />
      </div>

      {openId && <VisitorDrawer id={openId} row={openRow} today={today} la={la} chats={view === 'chat' || support ? null : chats} say={say} onManage={() => setManage(true)} onDesk={goChat} onSupport={setSupport} load={load} chatFirst={chatFirst} onClose={close} onPrev={at > 0 ? () => step(-1) : undefined} onNext={at >= 0 && at < order.length - 1 ? () => step(1) : undefined} onWatch={setWatch} onFilm={setFilm} onOpen={id => openVisit(id)} onBooking={onOpenBooking} onBook={onBook} onDone={id => void done({ id })} />}
      {helped && <SupportRoom token={token} row={helped} here={online.some(r => r.session_id === helped.session_id)} today={today} la={laDesk} chats={chats} covered={!!watched || !!film || manage} waiting={(chats.chats || []).filter(c => c.online && c.waiting_since && c.session_id !== helped.session_id).map(c => ({ id: c.session_id, name: c.city || 'Bir ziyaretçi' }))} say={say} load={load} onClose={() => setSupport(null)} onSwitch={helpWith} onManage={() => setManage(true)} onWatch={setWatch} onFilm={setFilm} onBooking={onOpenBooking} onBook={onBook} onDone={id => void done({ id })} />}
      {watched && <LivePlayer token={token} target={{ session_id: watched.session_id, city: watched.city, ua_device: watched.device, current_path: watched.last_path, sourceLabel: watched.source, route: watched.trip ? `${spot(watched.trip.pickup)} → ${spot(watched.trip.dropoff)}${watched.trip.km ? `, ${Math.round(watched.trip.km)} km` : ''}` : null }} stillLive={watchAt >= 0} onClose={() => setWatch(null)} onPrev={watchAt > 0 ? () => setWatch(watchable[watchAt - 1]) : undefined} onNext={watchAt >= 0 && watchAt < watchable.length - 1 ? () => setWatch(watchable[watchAt + 1]) : undefined} />}
      {film && <RecordingPopup token={token} row={all.find(r => r.session_id === film.session_id) || film} today={today} label={filmAt >= 0 ? `${filmAt + 1} / ${films.length}` : '1 / 1'} get={d.get} onClose={() => setFilm(null)} onPrev={filmAt > 0 ? () => goFilm(films[filmAt - 1]) : undefined} onNext={filmAt >= 0 && filmAt < films.length - 1 ? () => goFilm(films[filmAt + 1]) : undefined} />}
      {manage && <ReplyManager chats={chats} canTranslate={la.settings?.ai_translate_enabled !== '0' && !/^(no_key|bad_key|no_credit)$/.test(chats.ai)} say={say} onClose={() => setManage(false)} />}
      <Toasts list={toasts} drop={drop} />
    </div>
  );
}
