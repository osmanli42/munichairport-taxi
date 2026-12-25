'use client';

// Dashboard, neue Ansicht: Laden, Auffrischen, Anordnung und alles, was mehrere Bereiche verbindet.
// Die klassische Ansicht (../../DashboardTab) bleibt daneben bestehen; Umschalten in ../../Dashboard.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, History, Move, RefreshCw, Settings2, Undo2, Wallet, X } from 'lucide-react';
import { adminApi, Booking } from '@/lib/api';
import { formatPrice, cn } from '@/lib/utils';
import { CalSplit, DashboardData, Kpi, MonthOverview, NetLine, Props, RecentBookings, ReportsCard, TomorrowCharges } from '../../DashboardTab';
import { ForecastCard, FunnelCard, ReceivablesCard } from '../BusinessCards';
import CapacityHeatmap from '../CapacityHeatmap';
import EventsStrip from '../EventsStrip';
import FlightBoard from '../FlightBoard';
import { DashGrid, LayoutEntry, useDashLayout } from '../LayoutGrid';
import MissedCustomers from '../MissedCustomers';
import QuickActions from '../QuickActions';
import { addDays, berlinNowWall, dayLabel, hhmm, MONTHS, Switch } from '../shared';
import type { DashSettings, Flights, WeekPlan, WidgetOverview } from '../types';
import Archive from './Archive';
import Attention from './Attention';
import { NOBODY } from './Board';
import Explorer, { View } from './Explorer';
import GivenAway from './GivenAway';
import { DayGoal, TomorrowCheck } from './Hero';
import { difference, KpiCard, KpiId, TodayDetail, WeekDetail } from './Kpis';
import { buildRides, euro, FilterKey, Ride, stateOf, sumRides } from './model';
import RidePanel from './RidePanel';
import Schedule from './Schedule';

const LAYOUT: LayoutEntry[] = [
  { id: 'kpis', w: 12 }, { id: 'quick', w: 12 }, { id: 'hero', w: 12 }, { id: 'attention', w: 12 }, { id: 'schedule', w: 12 },
  { id: 'charges', w: 6 }, { id: 'flights', w: 6 },
  { id: 'forecast', w: 3 }, { id: 'funnel', w: 3 }, { id: 'receivables', w: 3 }, { id: 'month', w: 3 },
  { id: 'given', w: 12 },
  { id: 'events', w: 12 }, { id: 'archive', w: 12 }, { id: 'missed', w: 12 }, { id: 'capacity', w: 12 },
  { id: 'recent', w: 8 }, { id: 'reports', w: 4 },
];
const LABELS: Record<string, string> = {
  quick: 'Schnellaktionen', hero: 'Tagesziel und Morgen', attention: 'Zu erledigen', schedule: 'Fahrplan', kpis: 'Kennzahlen und Verlauf', charges: 'Morgen abbuchen', flights: 'Flugstatus',
  forecast: 'Monatsprognose', funnel: 'Website heute', receivables: 'Offene Forderungen', month: 'Monat im Überblick', given: 'Abgegebene Fahrten', events: 'Feiertage und Events', archive: 'Tagesarchiv', missed: 'Verpasste Kunden',
  capacity: 'Auslastung 7 Tage', recent: 'Letzte Buchungen', reports: 'Finanzamt, Vormonat, Gesamtumsatz',
};
const FIXED = ['attention', 'schedule'];
// Karten, deren Einzelheiten der Verlauf je Tag ist
const HISTORY: Partial<Record<KpiId, View>> = { rides: { metric: 'count', mode: 'driven', range: 14 }, month: { metric: 'revenue', mode: 'booked', range: 'month' } };
const HIDDEN = 'dash_hidden_v2', KPI = 'dash_kpi', NEWS = 'dash_news_toast', SOUND = 'dash_news_sound';
const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';
const auth = () => ({ Authorization: `Bearer ${localStorage.getItem('admin_token') || ''}` });
const stored = (key: string, fallback: string) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const store = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* ignore */ } };

type Toast = { id: number; tone: 'ok' | 'bad' | 'news'; text: string; act?: { label: string; go: () => void } };

/** Zwei kurze Töne; ohne vorherigen Klick auf der Seite bleibt der Browser stumm. */
function chime() {
  try {
    const ctx = new AudioContext();
    [660, 880].forEach((f, i) => { const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + i * 0.16; o.frequency.value = f; g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3); o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.3); });
    setTimeout(() => void ctx.close(), 1000);
  } catch { /* kein Ton möglich */ }
}

export default function Cockpit({ reloadToken, onOpenBooking, onShowCard, onCharge, chargingId, onNewBooking, onGoTab, onClassic }: Props & { onClassic: () => void }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [plan, setPlan] = useState<WeekPlan | null>(null);
  const [cards, setCards] = useState<Booking[]>([]);
  const [widgets, setWidgets] = useState<WidgetOverview | null>(null);
  const [flights, setFlights] = useState<Flights | null>(null);
  const [now, setNow] = useState(berlinNowWall());
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [date, setDate] = useState<string | null>(null); // null = heute, auch nach Mitternacht
  const [filters, setFilters] = useState<Set<FilterKey>>(new Set());
  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [kpi, setKpi] = useState<KpiId | null>('today'); // offene Kennzahl
  const [moved, setMoved] = useState<Record<string, string[]>>({});
  const [saving, setSaving] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [news, setNews] = useState(true);
  const [sound, setSound] = useState(false);
  const lastId = useRef<number | null>(null), serial = useRef(0), menuBox = useRef<HTMLDivElement>(null);
  const alerts = useRef({ news, sound });
  alerts.current = { news, sound };
  const lay = useDashLayout(LAYOUT, 'dash_layout_v3');

  const say = useCallback((t: Omit<Toast, 'id'>) => {
    const id = ++serial.current;
    setToasts(l => [...l.slice(-2), { ...t, id }]);
    setTimeout(() => setToasts(l => l.filter(x => x.id !== id)), t.tone === 'ok' && !t.act ? 5_000 : 12_000);
  }, []);

  useEffect(() => {
    try { setHidden(new Set(JSON.parse(stored(HIDDEN, '[]')))); } catch { /* ignore */ }
    const k = stored(KPI, 'today'); setKpi(['rides', 'today', 'week', 'month'].includes(k) ? k as KpiId : null);
    setNews(stored(NEWS, '1') === '1'); setSound(stored(SOUND, '0') === '1');
  }, []);

  const optional = useCallback(async <T,>(path: string, set: (v: T) => void) => {
    try { const r = await fetch(`${API}/admin/dashboard-widgets/${path}`, { headers: auth() }); if (r.ok) set(await r.json()); } catch { /* Bereich bleibt auf dem letzten Stand */ }
  }, []);
  const loadFlights = useCallback(() => optional<Flights>('flights', setFlights), [optional]);
  const loadWidgets = useCallback(() => optional<WidgetOverview>('overview', setWidgets), [optional]);
  // Eine Antwort von vor dem letzten Eintragen zeigt noch den alten Fahrer und wird verworfen
  const writes = useRef(0);
  const fetchPlan = useCallback(async () => {
    const before = writes.current, p = await adminApi.getDashboardPlan().catch(() => null);
    return () => { if (p && before === writes.current) { setPlan(p); setMoved({}); } };
  }, []);
  const load = useCallback(async () => {
    setLoading(true);
    void loadWidgets();
    try {
      const [d, c, applyPlan] = await Promise.all([adminApi.getDashboard() as Promise<DashboardData>, adminApi.getTomorrowCards(), fetchPlan()]);
      setData(d); setCards(c); applyPlan();
      setError(null); setLoadedAt(berlinNowWall()); setRound(n => n + 1);
      // Neue Buchung seit dem letzten Laden (nicht beim ersten)
      const top = Math.max(0, ...d.recent.map(r => r.id)), fresh = lastId.current === null ? [] : d.recent.filter(r => r.id > lastId.current!);
      lastId.current = Math.max(lastId.current ?? 0, top);
      if (fresh.length && alerts.current.news) {
        for (const r of fresh.slice(0, 3).reverse()) say({ tone: 'news', text: `Neue Buchung: ${r.name}, ${formatPrice(r.price)}, ${dayLabel(r.pickup_datetime.slice(0, 10), { weekday: 'short', day: '2-digit', month: '2-digit' })} ${hhmm(r.pickup_datetime)}`, act: { label: 'Öffnen', go: () => onOpenBooking(r.id) } });
        if (alerts.current.sound) chime();
      }
    } catch (e: any) {
      setError(e?.response?.data?.error || e?.message || 'Fehler beim Laden');
    } finally { setLoading(false); }
    // onOpenBooking ist bei jedem Rendern neu, der Inhalt aber gleich
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadWidgets, fetchPlan, say]);

  useEffect(() => { void load(); }, [load, reloadToken]);
  useEffect(() => {
    void loadFlights();
    const a = setInterval(load, 60_000), b = setInterval(() => setNow(berlinNowWall()), 15_000), c = setInterval(loadFlights, 5 * 60_000);
    return () => { clearInterval(a); clearInterval(b); clearInterval(c); };
  }, [load, loadFlights]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent | KeyboardEvent) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !menuBox.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [menu]);
  useEffect(() => {
    // „/“ springt in die Fahrtensuche
    const key = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName)) return;
      const el = document.getElementById('dash-search');
      if (el) { e.preventDefault(); el.scrollIntoView({ block: 'center' }); el.focus({ preventScroll: true }); }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);

  const rides = useMemo(() => (data ? buildRides(data, plan, flights, moved) : []), [data, plan, flights, moved]);
  const today = now.slice(0, 10), tomorrow = addDays(today, 1), shownDay = date && date > today ? date : today;
  const ride = rides.find(r => r.key === picked) || null;
  const closePanel = useCallback(() => setPicked(null), []);

  const assign = useCallback(async (r: Ride, drivers: string[], undoing = false) => {
    if (!r.entry) { say({ tone: 'bad', text: `${r.name}: ${r.locked || 'Fahrer kann nicht eingetragen werden'}` }); return; }
    const before = r.drivers;
    writes.current++;
    setSaving(true); setMoved(m => ({ ...m, [r.key]: drivers }));
    try {
      await adminApi.assignDriver({ ...r.entry, drivers, expect: before });
      say({ tone: 'ok', text: `${hhmm(r.time)} ${r.name}: ${drivers.length ? `${drivers.join(' & ')} im Kalender eingetragen` : 'Fahrer im Kalender entfernt'}`,
        act: undoing ? undefined : { label: 'Rückgängig', go: () => void assign({ ...r, drivers }, before, true) } });
      writes.current++;
      void fetchPlan().then(apply => apply());
    } catch (e: any) {
      writes.current++;
      setMoved(m => { const n = { ...m }; delete n[r.key]; return n; });
      say({ tone: 'bad', text: e?.response?.data?.error || 'Fahrer konnte nicht eingetragen werden' });
      void load();
    } finally { setSaving(false); }
  }, [load, fetchPlan, say]);

  if (!data) {
    return error ? (
      <div className="rounded-2xl bg-white p-8 text-center shadow-sm"><p className="text-sm text-red-700">{error}</p><button type="button" onClick={() => void load()} className="mt-3 text-sm font-semibold text-primary-600 hover:underline">Erneut laden</button></div>
    ) : <div className="animate-pulse space-y-5" aria-label="Lädt"><div className="h-12 rounded-2xl bg-white" /><div className="grid gap-5 xl:grid-cols-3">{[0, 1, 2].map(i => <div key={i} className="h-56 rounded-2xl bg-white" />)}</div><div className="h-96 rounded-2xl bg-white" /></div>;
  }

  const show = (id: string) => !hidden.has(id);
  const toggle = (id: string) => setHidden(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); store(HIDDEN, JSON.stringify(Array.from(n))); return n; });
  const goSchedule = (d: string, f: FilterKey[] = []) => { setDate(d); setFilters(new Set(f)); document.getElementById('dash-schedule')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const goCharges = () => document.getElementById('dash-charges')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const saveSettings = async (patch: Partial<DashSettings>) => {
    const settings = await adminApi.saveDashSettings(patch);
    setPlan(p => (p ? { ...p, settings } : p));
    if (patch.weather !== undefined) void load();
  };
  const flip = (patch: Partial<DashSettings>) => void saveSettings(patch).catch(() => say({ tone: 'bad', text: 'Einstellung konnte nicht gespeichert werden' }));
  const pick = (key: string) => { const r = rides.find(x => x.key === key); if (r) { setPicked(key); if (r.date !== shownDay) setDate(r.date); } };
  const step = (by: number) => { const i = rides.findIndex(r => r.key === picked), n = rides[i + by]; if (n) pick(n.key); };
  const drop = (r: Ride, from: string, to: string) => {
    // Fährt die Fahrt mit zwei Wagen, wechselt nur der gezogene
    const rest = r.drivers.filter(d => d.toLowerCase() !== from.toLowerCase());
    void assign(r, to === NOBODY ? rest : rest.some(d => d.toLowerCase() === to.toLowerCase()) ? rest : to === 'Fremdtaxi' ? [to] : [...rest, to]);
  };

  const s = plan?.settings, can = !!plan?.calendar && !!s?.driver_assign && plan.can_write;
  const assignHint = !plan ? 'Fahrplan aus dem Kalender nicht geladen' : !plan.calendar ? 'Google Kalender ist nicht verbunden' : !s?.driver_assign ? 'Fahrer eintragen ist ausgeschaltet (Anpassen)' : !plan.can_write ? 'Dieser Server schreibt nicht in den Kalender' : null;
  const todayRides = rides.filter(r => r.date === today), done = todayRides.filter(r => stateOf(r, now) === 'past').length, next = todayRides.find(r => r.time > now);
  const it = data.intake, monthName = MONTHS[+data.month.month.slice(5, 7) - 1], prevName = MONTHS[(+data.month.month.slice(5, 7) + 10) % 12];
  const todaySum = sumRides(todayRides);
  const openCards = cards.filter(c => c.charge_status !== 'succeeded');
  const chart = data.chart.map(c => c.revenue);
  const openKpi = (id: KpiId | null, v: View | null = null) => { setKpi(id); setView(v); store(KPI, id || ''); };
  const card = (id: KpiId) => ({ open: kpi === id, onClick: () => openKpi(kpi === id ? null : id) });
  const history = view || (kpi && HISTORY[kpi]);

  const blocks: Record<string, React.ReactNode> = {
    // am Handy eine Reihe zum Wischen statt vier Zeilen
    quick: <div className="max-sm:[&>div]:flex-nowrap max-sm:[&>div]:overflow-x-auto max-sm:[&>div]:py-0.5 max-sm:[&_button]:shrink-0"><QuickActions onNewBooking={onNewBooking} onGoTab={onGoTab} onSynced={load} /></div>,
    hero: (
      <div className="grid gap-5 md:grid-cols-2">
        <DayGoal rides={rides} now={now} goal={s?.day_goal ?? 1500} onGoal={n => saveSettings({ day_goal: n })} onOpen={() => { openKpi('rides', { metric: 'revenue', mode: 'driven', range: 14 }); setTimeout(() => document.getElementById('dash-kpis')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }} />
        <TomorrowCheck rides={rides.filter(r => r.date === tomorrow)} date={tomorrow} weather={plan?.weather || []} plan={!!plan?.calendar} chargesOpen={{ count: openCards.length, total: openCards.reduce((n, c) => n + (Number(c.price) || 0), 0) }} onDay={f => goSchedule(tomorrow, f ? [f] : [])} onCharges={goCharges} />
      </div>
    ),
    attention: <Attention data={data} keepOpen={editing} onOpen={onOpenBooking} onGoTab={onGoTab} onCharges={goCharges} onReload={load} />,
    schedule: <Schedule rides={rides} date={shownDay} now={now} plan={plan} picked={picked} canMove={can} filters={filters} onFilters={setFilters} onDate={setDate} onPick={pick} onAssign={drop} />,
    kpis: (
      <div id="dash-kpis" className="scroll-mt-20 space-y-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-[1fr_1.4fr_1fr_1fr]">
          <KpiCard label="Fahrten heute" count={todayRides.length} revenue={todaySum.revenue} given={[todaySum]} sub={<>{done} erledigt, {todayRides.length - done} noch offen{next && <><br />nächste um {hhmm(next.time)} Uhr</>}</>} spark={Array.from({ length: 7 }, (_, i) => rides.filter(r => r.date === addDays(today, i)).length)} mark={0} {...card('rides')} />
          <KpiCard main className="order-first col-span-2 md:col-span-3 xl:order-none xl:col-span-1" label="Neu gebucht heute" count={it.today.count} revenue={it.today.revenue} given={[it.today]} cur={it.today.revenue} prev={it.yesterdaySameTime.revenue} hint="Umsatz zu gestern bis zur gleichen Uhrzeit" sub={<>
            {it.yesterdaySameTime.count ? <>zu gestern um diese Zeit <span className="whitespace-nowrap">({it.yesterdaySameTime.count} für {euro(it.yesterdaySameTime.revenue)})</span><b className="mt-1.5 block text-sm text-white">{difference(it.today, it.yesterdaySameTime)}</b></> : 'Gestern um diese Zeit war noch keine Buchung da'}
            <span className="mt-0.5 block">Gestern am ganzen Tag {it.yesterday.count} für {euro(it.yesterday.revenue)}</span></>} spark={chart.slice(-10)} {...card('today')} />
          <KpiCard label="Gebucht in 7 Tagen" count={it.week.count} revenue={it.week.revenue} given={[it.week]} cur={it.week.revenue} prev={it.prevWeek.revenue} hint="Umsatz zu den 7 Tagen davor, bis zur gleichen Uhrzeit" sub={<>zu den 7 Tagen davor<span className="hidden sm:block">da waren es {it.prevWeek.count} für {euro(it.prevWeek.revenue)}</span></>} spark={chart.slice(-7)} {...card('week')} />
          <KpiCard className="max-md:col-span-2" label={`${monthName} bis heute`} count={it.mtd.count + (data.calendarMonth?.count ?? 0)} revenue={it.mtd.revenue + (data.calendarMonth?.revenue ?? 0)} given={[it.mtd, data.calendarMonth]} cur={it.mtd.revenue} prev={it.prevMtd.revenue} hint={`Buchungen zum ${prevName} bis zum gleichen Tag`} sub={<>zum 1.{+today.slice(8) > 1 && `–${+today.slice(8)}.`} {prevName}<br />{data.monthNet ? `uns bleibt ${euro(data.monthNet.mtd.net)}` : `da waren es ${it.prevMtd.count} für ${euro(it.prevMtd.revenue)}`}</>} spark={data.chart.filter(c => c.date.startsWith(data.month.month)).map(c => c.revenue).slice(-10)} {...card('month')} />
        </div>
        {kpi && (history ? <Explorer view={history} today={today} reloadToken={round} onView={setView} onClose={() => openKpi(HISTORY[kpi] ? null : kpi)} onOpenBooking={onOpenBooking} />
          : kpi === 'today' ? <TodayDetail data={data} now={now} onOpen={onOpenBooking} onHistory={() => setView({ metric: 'revenue', mode: 'booked', range: 14 })} />
          : <WeekDetail data={data} today={today} onDay={(day, metric) => setView({ metric, mode: 'booked', range: 14, day })} onHistory={metric => setView({ metric, mode: 'booked', range: 30 })} />)}
      </div>
    ),
    charges: <div id="dash-charges" className="[&>*]:h-full"><TomorrowCharges cards={cards} tomorrow={tomorrow} chargingId={chargingId} onCharge={id => { onCharge(id).finally(load); }} onShowCard={onShowCard} onOpen={onOpenBooking} /></div>,
    flights: <FlightBoard data={flights} today={today} onOpen={id => { const f = flights?.flights.find(x => x.booking_id === id), r = rides.find(x => x.booking?.id === id && (!f || x.time === f.time)); if (r) pick(r.key); else onOpenBooking(id); }} onToggle={on => void fetch(`${API}/admin/dashboard-widgets/flight-status`, { method: 'PUT', headers: { ...auth(), 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: on }) }).catch(() => null).then(loadFlights)} />,
    forecast: <ForecastCard f={widgets?.forecast ?? null} />,
    funnel: <FunnelCard f={widgets?.funnel ?? null} />,
    receivables: <ReceivablesCard r={widgets?.receivables ?? null} onGoTab={onGoTab} />,
    month: <MonthOverview month={data.month} />,
    given: <GivenAway now={now} reloadToken={round} onOpenBooking={onOpenBooking} />,
    events: widgets?.events ? <EventsStrip events={widgets.events} custom={widgets.custom_events || []} sources={widgets.event_sources} today={today} onSaved={loadWidgets} /> : null,
    archive: <Archive today={today} reloadToken={round} onOpenBooking={onOpenBooking} />,
    missed: <MissedCustomers data={widgets?.missed ?? null} onGoLive={() => onGoTab('live')} />,
    capacity: <CapacityHeatmap entries={rides.map(r => ({ time: r.time, bus: r.bus, label: r.name }))} today={today} onDay={d => goSchedule(d)} />,
    recent: <RecentBookings recent={data.recent.slice(0, 8)} now={now} onOpen={onOpenBooking} />,
    reports: (
      <div className="flex flex-col gap-5 [&>*:last-child]:flex-1">
        <ReportsCard />
        <Kpi label={`${prevName} (Vormonat)`} Icon={History} tone="bg-primary-50 text-primary-600" value={formatPrice(it.prevMonth.revenue + (data.calendarPrevMonth?.revenue ?? 0))} sub={<CalSplit bookings={it.prevMonth} cal={data.calendarPrevMonth} />} />
        <Kpi label="Gesamtumsatz" Icon={Wallet} tone="bg-primary-50 text-primary-600" value={formatPrice(data.allTime.revenue + (data.calendarTotal?.revenue ?? 0))} sub={<><CalSplit bookings={data.allTime} cal={data.calendarTotal} />{data.monthNet && <NetLine net={data.monthNet} />}</>} />
      </div>
    ),
  };
  const btn = 'inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 text-[13px] sm:gap-2 sm:px-3 font-semibold ring-1 ring-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';

  return (
    <>
    <div className={cn('cockpit space-y-5', ride && '2xl:pr-[400px]')}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-3xl font-bold tracking-tight text-gray-900">Übersicht</h2>
          <p className="mt-0.5 text-[15px] text-gray-600">{dayLabel(today, { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}, <b className="tabular-nums text-gray-800">{hhmm(now)} Uhr</b></p>
        </div>
        <div className="relative flex items-center gap-1.5 sm:gap-2" ref={menuBox}>
          <button type="button" onClick={() => { void load(); void loadFlights(); }} title="Aktualisiert sich jede Minute" className={cn(btn, 'bg-white text-gray-800 ring-gray-200 hover:bg-gray-50')}><RefreshCw size={16} className={loading ? 'animate-spin motion-reduce:animate-none' : ''} aria-hidden />{loadedAt ? `Stand ${hhmm(loadedAt)}` : 'Aktualisieren'}</button>
          <button type="button" onClick={() => setMenu(v => !v)} aria-expanded={menu} className={cn(btn, 'bg-white text-gray-800 ring-gray-200 hover:bg-gray-50')}><Settings2 size={16} aria-hidden /> Anpassen</button>
          <button type="button" onClick={onClassic} title="Zum bisherigen Dashboard wechseln" className={cn(btn, 'bg-white text-primary-700 ring-primary-200 hover:bg-primary-50')}><Undo2 size={16} className="hidden sm:block" aria-hidden /> Alte Ansicht</button>
          {menu && (
            <div className="absolute right-0 top-full z-30 mt-2 max-h-[70vh] w-80 max-w-[calc(100vw-2rem)] space-y-4 overflow-y-auto rounded-2xl bg-white p-4 shadow-xl ring-1 ring-gray-200">
              <button type="button" onClick={() => { setEditing(true); setMenu(false); }} className={cn(btn, 'w-full justify-center bg-white text-gray-800 ring-gray-200 hover:bg-gray-50')}><Move size={15} aria-hidden /> Bereiche anordnen</button>
              <div className="space-y-3 border-t border-gray-100 pt-3">
                <p className="text-xs font-semibold text-gray-500">Für alle Admins</p>
                <Switch on={!!s?.driver_assign} disabled={!s} onChange={() => flip({ driver_assign: !s?.driver_assign })} label="Fahrer im Google Kalender eintragen" />
                <Switch on={!!s?.weather} disabled={!s} onChange={() => flip({ weather: !s?.weather })} label="Wetter und Glätte zeigen (DWD)" />
              </div>
              <div className="space-y-3 border-t border-gray-100 pt-3">
                <p className="text-xs font-semibold text-gray-500">Nur in diesem Browser</p>
                <Switch on={news} onChange={() => { setNews(!news); store(NEWS, news ? '0' : '1'); }} label="Hinweis bei neuer Buchung" />
                <Switch on={sound} disabled={!news} onChange={() => { setSound(!sound); store(SOUND, sound ? '0' : '1'); if (!sound) chime(); }} label="Ton dazu" />
              </div>
              <fieldset className="border-t border-gray-100 pt-3"><legend className="sr-only">Bereiche</legend><p className="pb-1 text-xs font-semibold text-gray-500">Bereiche</p>
                {LAYOUT.filter(l => !FIXED.includes(l.id)).map(l => <label key={l.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-1 py-1.5 text-sm text-gray-700 hover:bg-gray-50"><input type="checkbox" checked={!hidden.has(l.id)} onChange={() => toggle(l.id)} className="rounded" />{LABELS[l.id]}</label>)}
              </fieldset>
            </div>
          )}
        </div>
      </div>
      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-800">Aktualisierung fehlgeschlagen: {error}</p>}
      {editing && (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-blue-50 px-4 py-3 text-sm text-blue-900 ring-1 ring-blue-200">
          <span className="min-w-[16rem] flex-1">Bereiche an der blauen Leiste ziehen, Breite mit ¼ bis 1 wählen. Gilt für diesen Browser.</span>
          <button type="button" onClick={lay.reset} className="rounded-lg bg-white px-3 py-1.5 font-semibold text-blue-700 ring-1 ring-blue-200 hover:bg-blue-100">Standard</button>
          <button type="button" onClick={() => setEditing(false)} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700"><CheckCircle2 size={15} aria-hidden /> Fertig</button>
        </div>
      )}
      <DashGrid even lay={lay} editing={editing} fixed={FIXED} onHide={toggle} labels={LABELS} blocks={Object.fromEntries(Object.entries(blocks).map(([id, node]) => [id, show(id) ? node : null]))} />
    </div>

      {ride && <RidePanel ride={ride} dayRides={rides.filter(r => r.date === ride.date)} now={now} choices={plan?.choices || []} canAssign={can} assignHint={assignHint} busy={saving} onAssign={(r, d) => void assign(r, d)} onClose={closePanel} onStep={step} onOpenBooking={onOpenBooking} />}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-3 bottom-4 z-[45] flex flex-col items-center gap-2 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2">
        {toasts.map(t => (
          <div key={t.id} className={cn('pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-xl px-4 py-2.5 text-sm text-white shadow-xl sm:w-auto', t.tone === 'bad' ? 'bg-red-700' : t.tone === 'news' ? 'bg-emerald-700' : 'bg-primary-900')}>
            <span className="min-w-0 flex-1">{t.text}</span>
            {t.act && <button type="button" onClick={() => { t.act!.go(); setToasts(l => l.filter(x => x.id !== t.id)); }} className="shrink-0 rounded-md bg-white/15 px-2.5 py-1 font-semibold hover:bg-white/25">{t.act.label}</button>}
            <button type="button" onClick={() => setToasts(l => l.filter(x => x.id !== t.id))} aria-label="Hinweis schließen" className="shrink-0 rounded p-1 hover:bg-white/15"><X size={14} /></button>
          </div>
        ))}
      </div>
    </>
  );
}
