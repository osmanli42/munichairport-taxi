'use client';

// Buchungen, neue Ansicht: Kennzahlen, Arbeitslisten, Suche, Liste / Monat / Kunden und eine Seitenleiste je Buchung.
// Die Liste kommt aus GET /admin/bookings (dieselbe wie in der alten Ansicht), geändert wird nur über die bestehenden Wege.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CalendarDays, Keyboard, List, Plus, RefreshCw, Users, X } from 'lucide-react';
import { adminApi, type Booking, type CalendarListLeg } from '@/lib/api';
import { cn, formatPrice } from '@/lib/utils';
import { BTN } from '../dispo/parts';
import { berlinNowWall, hhmm, plural, wall } from '../dashboard/shared';
import { money, place } from '../dashboard/cockpit/model';
import BookingDrawer, { type Actions } from './BookingDrawer';
import BookingList, { EmptyList, ListSkeleton } from './BookingList';
import BulkBar from './BulkBar';
import CustomersView from './CustomersView';
import FilterBar from './FilterBar';
import MonthView from './MonthView';
import OverviewHead from './Overview';
import { apiParams, autoSendAt, type AutoVia, completeEffects, dayFilter, download, Filters, fromSaved, group, LegKind, legOf, Overview, Row, SavedView, StepKey, tidy, toCsv, toSaved } from './model';
import { FOCUS, Toasts, useToasts } from './parts';

export type Props = {
  /** Suche aus der Kopfleiste; das Objekt ist bei jeder Suche neu. */
  shell: { search: string }; onShellSearchTaken: () => void;
  /** Ändert sich, wenn außerhalb etwas an Buchungen geändert wurde. */
  changed: unknown; tick: number;
  autoInvoice: (b: Booking) => AutoVia; onInvoice: (b: Booking, mode: 'rechnung' | 'proforma') => void; onCharge: (id: number) => Promise<void>;
  onFull: (b: Booking) => void; onEdit: (b: Booking) => void; onCancel: (b: Booking) => void; onDelete: (id: number) => void;
  onNew: () => void; onCopy: (b: Booking, swap: boolean) => void; onClassic: () => void;
};
type View = 'list' | 'month' | 'customers';
const PAGE = 50, SESSION = 'bookings_board', SAVED = 'bookings_saved_views', DENSE = 'bookings_dense', SEEN = 'bookings_seen';
const MODAL = '.fixed.inset-0.z-50, .fixed.inset-0.z-\\[60\\], .fixed.inset-0.z-\\[70\\], .fixed.inset-0.z-\\[80\\], .fixed.inset-0.z-\\[100\\]';
const read = <T,>(s: () => Storage, key: string, or: T): T => { try { return JSON.parse(s().getItem(key) || '') ?? or; } catch { return or; } };
const write = (s: () => Storage, key: string, v: unknown) => { try { s().setItem(key, JSON.stringify(v)); } catch { /* privates Fenster */ } };
const session = () => sessionStorage, local = () => localStorage;
const why = (e: any, or: string) => e?.response?.data?.error || or;

const KEYS_HELP: Array<[string, string]> = [['/', 'Suchen'], ['↑ ↓ oder k j', 'Zeile wechseln'], ['Enter', 'Buchung öffnen'], ['x', 'Zeile auswählen'], ['n', 'Neue Buchung'], ['Esc', 'Schließen, Auswahl aufheben'], ['?', 'Diese Hilfe']];

export default function BookingsBoard(props: Props) {
  const [view, setView] = useState<View>(() => read<{ view?: View }>(session, SESSION, {}).view || 'list');
  const [filters, setFilters] = useState<Filters>(() => tidy(read<{ filters?: Filters }>(session, SESSION, {}).filters || {}));
  const [head, setHead] = useState<Overview | null>(null), [headError, setHeadError] = useState(false), [stripFrom, setStripFrom] = useState('');
  const [rows, setRows] = useState<Row[]>([]), [count, setCount] = useState({ total: 0, sum: 0 }), [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true), [ready, setReady] = useState(false), [error, setError] = useState('');
  const [cals, setCals] = useState<CalendarListLeg[]>([]), [calError, setCalError] = useState(''), [drivers, setDrivers] = useState<Record<string, string[]>>({});
  const [picked, setPicked] = useState<Map<number, Row>>(new Map()), [open, setOpen] = useState<{ b: Row; leg: LegKind } | null>(null), [activeId, setActiveId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null), [bulk, setBulk] = useState<string | null>(null), [exporting, setExporting] = useState(false), [help, setHelp] = useState(false);
  const [dense, setDense] = useState(() => read(local, DENSE, false)), [saved, setSaved] = useState<SavedView[]>(() => read(local, SAVED, []));
  const [now, setNow] = useState(berlinNowWall), [localTick, setLocalTick] = useState(0), [since, setSince] = useState(Number.MAX_SAFE_INTEGER), seen = useRef(new Set<number>());
  const { list: toasts, say, drop } = useToasts();
  const searchRef = useRef<HTMLInputElement>(null), listTop = useRef<HTMLDivElement>(null), seq = useRef(0), lastId = useRef(0), lastIndex = useRef(0), loadedAt = useRef(0);
  const today = head?.today || now.slice(0, 10);
  const openRef = useRef(false); openRef.current = !!open;
  const state = useRef({ filters, pages, stripFrom }); state.current = { filters, pages, stripFrom };

  useEffect(() => write(session, SESSION, { view, filters }), [view, filters]);
  useEffect(() => { const t = setInterval(() => setNow(berlinNowWall()), 30_000); return () => clearInterval(t); }, []);

  // ---- Laden --------------------------------------------------------------------------

  const loadList = useCallback(async (silent: boolean) => {
    const { filters: f, pages: n } = state.current, mine = ++seq.current;
    if (!silent) setLoading(true);
    try {
      const parts = await Promise.all(Array.from({ length: n }, (_, i) => adminApi.getBookings({ ...apiParams(f), page: i + 1, limit: PAGE })));
      if (mine !== seq.current) return;
      const list: Row[] = Array.from(new Map(parts.flatMap(p => p.bookings as Row[]).map(b => [b.id, b])).values());
      setRows(list); setCount({ total: parts[0].pagination.total, sum: Number(parts[0].pagination.total_price) || 0 }); setError(''); setReady(true);
      const byId = new Map(list.map(b => [b.id, b]));
      setOpen(o => (o && byId.has(o.b.id) ? { ...o, b: byId.get(o.b.id)! } : o));
      setPicked(p => (p.size ? new Map(Array.from(p, ([id, b]) => [id, byId.get(id) || b])) : p));
    } catch (e) { if (mine === seq.current) { if (!silent) { setRows([]); setCount({ total: 0, sum: 0 }); } setError(why(e, 'Die Buchungen konnten nicht geladen werden.')); setReady(true); } }
    finally { if (mine === seq.current) { setLoading(false); loadedAt.current = Date.now(); } }
  }, []);

  const loadHead = useCallback(async (): Promise<Overview | null> => {
    try {
      const from = state.current.stripFrom, d = await adminApi.getBoardOverview(from || undefined);
      if (from !== state.current.stripFrom) return null;
      setHead(d); setHeadError(false);
      // „neu“ = seit dem letzten Besuch dazugekommen (Pause von mehr als 30 Minuten zählt als neuer Besuch)
      const s = read<{ since: number; last: number; at: number } | null>(local, SEEN, null), from2 = !s ? d.last_id : Date.now() - s.at > 30 * 60_000 ? s.last : s.since;
      setSince(from2); write(local, SEEN, { since: from2, last: d.last_id, at: Date.now() });
      return d;
    } catch { setHeadError(true); return null; }
  }, []);

  const refresh = useCallback(async () => {
    const before = lastId.current, d = await loadHead();
    void loadList(true); setLocalTick(t => t + 1);
    if (!d) return;
    lastId.current = d.last_id;
    if (before && d.last_id > before) {
      const r = await adminApi.getBookings({ limit: 1 }).catch(() => null), b: Row | undefined = r?.bookings?.[0];
      if (b) say('info', `Neue Buchung: ${b.name}, ${place(b.pickup_address)} → ${place(b.dropoff_address)}, ${formatPrice(b.price)}`, { label: 'Ansehen', run: () => show(b) });
    }
  // show ist stabil genug: es setzt nur State
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadHead, loadList, say]);

  useEffect(() => { void loadHead().then(d => { if (d) lastId.current = d.last_id; }); }, [loadHead, stripFrom]);
  useEffect(() => { void loadList(false); }, [loadList, filters, pages]);
  // Außerhalb geändert (Bearbeiten, Storno, Details geschlossen …): still nachladen
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } const t = setTimeout(() => void refresh(), 400); return () => clearTimeout(t); }, [props.changed, props.tick, refresh]);
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) void refresh(); }, 60_000);
    const back = () => { if (!document.hidden && Date.now() - loadedAt.current > 30_000) void refresh(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', back); };
  }, [refresh]);

  // Fahrten, die nur im Google Kalender stehen: bei einem Abholzeitraum ohne weitere Filter
  const { date_from: from, date_to: to } = filters;
  const calRange = from && to && from <= to && !Object.keys(tidy(filters)).some(k => !['date_from', 'date_to', 'live', 'sort', 'q'].includes(k)) && filters.sort !== 'price_desc' ? `${from}|${to}` : '';
  useEffect(() => {
    if (!calRange) { setCals([]); setCalError(''); return; }
    let live = true; const [a, z] = calRange.split('|');
    adminApi.getCalendarLegs(a, z).then(r => { if (live) { setCals(r.legs || []); setCalError(r.error || ''); } }, e => { if (live) { setCals([]); setCalError(why(e, 'nicht erreichbar')); } });
    return () => { live = false; };
  }, [calRange, localTick]);
  const calShown = useMemo(() => { const w = (filters.q || '').toLowerCase().split(/\s+/).filter(Boolean); return cals.filter(l => { const hay = [l.summary, l.location, l.guest, l.from, l.to].join(' ').toLowerCase(); return w.every(x => hay.includes(x)); }); }, [cals, filters.q]);

  const idKey = rows.map(b => b.id).join(',');
  useEffect(() => { if (!idKey) return; let live = true; const ids = idKey.split(',').map(Number); adminApi.getBoardDrivers(ids).then(d => { if (live) setDrivers(o => ({ ...o, ...Object.fromEntries(ids.map(id => [id, d[id] || []])) })); }, () => undefined); return () => { live = false; }; }, [idKey, localTick]);

  // ---- Auswahl und Bewegung ----------------------------------------------------------

  const change = useCallback((f: Filters) => { setPages(1); setFilters(tidy(f)); setPicked(new Map()); setView('list'); }, []);
  // Die Seitenleiste macht den Kopf höher: die angeklickte Zeile bleibt trotzdem an ihrer Stelle stehen
  const held = useRef<{ id: number; top: number } | null>(null), current = useRef<number | null>(null); current.current = open?.b.id ?? activeId;
  const rowTop = (id: number) => document.querySelector(`[data-row="${id}"]`)?.getBoundingClientRect().top;
  const keep = (id = current.current) => { const top = id === null ? undefined : rowTop(id); held.current = id !== null && top !== undefined && top > 0 && top < window.innerHeight ? { id, top } : null; };
  const wide = !!open;
  useLayoutEffect(() => { const h = held.current; held.current = null; const top = h && rowTop(h.id); if (h && top != null && Math.abs(top - h.top) > 1) window.scrollBy(0, top - h.top); }, [wide]);
  const show = useCallback((b: Row, leg?: LegKind) => { if (!openRef.current) keep(b.id); seen.current.add(b.id); setActiveId(b.id); setOpen({ b, leg: leg || legOf(b, state.current.filters).leg }); }, []);
  const showId = useCallback(async (id: number, leg?: LegKind) => {
    const here = rows.find(b => b.id === id);
    if (here) return show(here, leg);
    try { show(await adminApi.getBooking(id) as Row, leg || 'hin'); } catch { say('bad', 'Die Buchung konnte nicht geladen werden.'); }
  }, [rows, show, say]);
  const close = useCallback(() => { keep(); setOpen(null); }, []);

  // Suche aus der Kopfleiste der Verwaltung übernehmen
  const { shell, onShellSearchTaken } = props;
  useEffect(() => { if (shell.search.trim()) { change({ q: shell.search.trim() }); onShellSearchTaken(); } // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shell]);

  const groups = useMemo(() => group(rows, calShown, filters, today, rows.length >= count.total), [rows, calShown, filters, today, count.total]);
  const order = useMemo(() => groups.flatMap(g => g.items.flatMap(i => (i.kind === 'booking' ? [i] : []))), [groups]);
  const at = order.findIndex(i => i.b.id === (open?.b.id ?? activeId)); if (at >= 0) lastIndex.current = at;
  const move = useCallback((by: number) => {
    if (!order.length) return;
    // Erledigte Buchung ist aus der Liste verschwunden: an ihrer Stelle weitermachen
    const next = Math.max(0, Math.min(order.length - 1, at >= 0 ? at + by : by > 0 ? lastIndex.current : lastIndex.current - 1)), item = order[next];
    setActiveId(item.b.id);
    if (open) { seen.current.add(item.b.id); setOpen({ b: item.b, leg: item.leg }); }
    document.querySelector(`[data-row="${item.b.id}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [order, at, open]);
  const pick = (ids: number[], on: boolean) => setPicked(p => { const n = new Map(p); for (const id of ids) { const b = rows.find(x => x.id === id); if (on && b) n.set(id, b); else n.delete(id); } return n; });

  const pickedIds = useMemo(() => new Set(Array.from(picked.keys())), [picked]);

  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = e => {
    const el = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector(MODAL)) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && (el as HTMLInputElement).type !== 'checkbox') return;
    if (e.key === 'Escape') return help ? setHelp(false) : open ? close() : picked.size ? setPicked(new Map()) : setActiveId(null);
    if (e.key === '?') return setHelp(h => !h);
    if (e.key === 'n') { e.preventDefault(); return props.onNew(); }
    if (e.key === '/') { e.preventDefault(); setView('list'); setTimeout(() => { searchRef.current?.focus(); searchRef.current?.select(); }); return; }
    if (view !== 'list') return;
    if (e.key === 'j' || e.key === 'k') return move(e.key === 'j' ? (activeId === null ? 0 : 1) : -1);
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && activeId !== null) { e.preventDefault(); return move(e.key === 'ArrowDown' ? 1 : -1); }
    if (e.key === 'x' && activeId !== null) return pick([activeId], !picked.has(activeId));
    if (e.key === 'Enter' && activeId !== null && !/^(BUTTON|A)$/.test(el.tagName) && at >= 0) return show(order[at].b, order[at].leg);
  };
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f); }, []);

  // ---- Ändern ------------------------------------------------------------------------

  const patch = useCallback((id: number, p: Partial<Row>) => {
    setRows(l => l.map(b => (b.id === id ? { ...b, ...p } : b)));
    setOpen(o => (o && o.b.id === id ? { ...o, b: { ...o.b, ...p } } : o));
    setPicked(m => (m.has(id) ? new Map(m).set(id, { ...m.get(id)!, ...p }) : m));
  }, []);
  const work = useCallback(async (b: Row, run: () => Promise<Partial<Row> | void>, done: string, undo?: () => Promise<Partial<Row> | void>) => {
    setBusyId(b.id);
    try {
      const p = await run(); if (p) patch(b.id, p);
      say('good', done, undo && { label: 'Rückgängig', run: () => void undo().then(q => { if (q) patch(b.id, q); void refresh(); }, e => say('bad', why(e, 'Rückgängig hat nicht geklappt.'))) });
      void refresh();
    } catch (e) { say('bad', why(e, 'Das hat nicht geklappt. Bitte noch einmal versuchen.')); }
    finally { setBusyId(null); }
  }, [patch, say, refresh]);
  const setStatus = async (b: Row, status: Row['status']): Promise<Partial<Row>> => { await adminApi.updateStatus(b.id, status); return { status }; };

  const act: Actions = {
    status: (b, status) => work(b, () => setStatus(b, status), `${b.name}: ${status === 'confirmed' ? 'bestätigt' : 'abgeschlossen'}`, () => setStatus(b, b.status)),
    tax: (b, rate) => work(b, async () => { await adminApi.updateSteuersatz(b.id, rate); return { steuersatz: rate }; }, `${b.name}: ${rate} % MwSt`, async () => { await adminApi.updateSteuersatz(b.id, b.steuersatz ?? null); return { steuersatz: b.steuersatz ?? null }; }),
    transfer: (b, paid) => work(b, async () => ({ ueberweisung_paid_at: (await adminApi.setUeberweisungPaid(b.id, paid)).ueberweisung_paid_at }), `${b.name}: ${paid ? 'Überweisung eingegangen' : 'Überweisung wieder offen'}`, async () => ({ ueberweisung_paid_at: (await adminApi.setUeberweisungPaid(b.id, !paid)).ueberweisung_paid_at })),
    flight: (b, no, leg) => work(b, async () => { const p = leg === 'rueck' ? { return_flight_number: no } : { flight_number: no }; await adminApi.updateBooking(b.id, p); return p; }, `${b.name}: Flug ${no} eingetragen`),
    mail: b => work(b, async () => { await adminApi.resendConfirmation(b.id); return { mail_customer_sent_at: new Date().toISOString() }; }, `E-Mail an ${b.email} gesendet`),
    sentConfirm: (b, sentAt) => { patch(b.id, { confirmed_email_sent_at: sentAt }); void refresh(); },
    charge: async b => {
      setBusyId(b.id);
      try {
        await props.onCharge(b.id);
        const x = await adminApi.getBooking(b.id) as Row; patch(b.id, { charge_status: x.charge_status, charge_error: x.charge_error, stripe_charge_id: x.stripe_charge_id, stripe_payment_date: x.stripe_payment_date });
        if (x.charge_status === 'succeeded') say('good', `${formatPrice(b.price)} von ${b.name} abgebucht`); else say('bad', `Abbuchung fehlgeschlagen${x.charge_error ? `: ${x.charge_error}` : '.'}`);
      } catch (e) { say('bad', why(e, 'Der Stand der Abbuchung ist unklar. Bitte in den Details nachsehen.')); }
      finally { setBusyId(null); void refresh(); }
    },
    stripeDate: (b, day) => work(b, async () => { const v = day ? `${day}T12:00:00` : null; await adminApi.setStripeDate(b.id, v); return { stripe_payment_date: v }; }, day ? `${b.name}: Stripe-Zahlungsdatum gespeichert` : `${b.name}: Stripe-Zahlungsdatum entfernt`),
    changed: () => void refresh(),
    invoice: props.onInvoice,
    autoInvoice: (b, on, address) => work(b, async () => { const x = (await adminApi.setRechnungVormerken(b.id, on, address)).booking as Row; return { rechnung_required: x.rechnung_required, rechnung_adresse: x.rechnung_adresse, rechnung_attempts: x.rechnung_attempts, rechnung_error: x.rechnung_error }; },
      `${b.name}: ${!on ? 'Vormerkung für die Rechnung aufgehoben' : (autoSendAt(b) || '9') <= now ? 'Rechnung geht gleich raus' : 'Rechnung geht nach der Fahrt raus'}`),
    edit: props.onEdit, full: props.onFull, cancel: props.onCancel, remove: b => props.onDelete(b.id), copy: props.onCopy,
    customer: b => { setOpen(null); window.scrollTo({ top: 0 }); change({ same_as: String(b.id), same_as_label: b.name }); }, open: id => void showId(id, 'hin'),
  };
  const onStep = (b: Row, step: StepKey) => {
    if (step === 'confirm') return void act.status(b, 'confirmed');
    if (step === 'complete' && !completeEffects(b, now).length) return void act.status(b, 'completed');
    show(b);
  };

  /** Eine Aktion nacheinander für alle ausgewählten Buchungen */
  const each = async (list: Row[], what: string, run: (b: Row) => Promise<Partial<Row>>, undo?: (b: Row) => Promise<Partial<Row>>) => {
    const ok: Row[] = []; let bad = 0;
    for (const [i, b] of Array.from(list.entries())) { setBulk(`${i + 1} von ${list.length}`); try { patch(b.id, await run(b)); ok.push(b); } catch { bad++; } }
    setBulk(null);
    if (ok.length) say('good', `${plural(ok.length, 'Buchung', 'Buchungen')} ${what}`, undo && { label: 'Rückgängig', run: () => void each(ok, 'zurückgesetzt', undo) });
    if (bad) say('bad', `Bei ${plural(bad, 'Buchung', 'Buchungen')} hat es nicht geklappt.`);
    void refresh();
  };
  const csv = async () => {
    setExporting(true);
    try {
      const all: Row[] = []; let last = 1;
      for (let p = 1; p <= last && p <= 100; p++) { const r = await adminApi.getBookings({ ...apiParams(filters), page: p, limit: 100 }); all.push(...r.bookings); last = r.pagination.pages; }
      download(`buchungen-${today}.csv`, toCsv(all)); say('good', `${plural(all.length, 'Buchung', 'Buchungen')} als Tabelle gespeichert`);
    } catch (e) { say('bad', why(e, 'Die Tabelle konnte nicht erstellt werden.')); }
    finally { setExporting(false); }
  };
  const keepViews = (l: SavedView[]) => { setSaved(l); write(local, SAVED, l); };
  const asBooking = (c: { ids: number[] }, use: (b: Booking) => void) => adminApi.getBooking(c.ids[0]).then(use, () => say('bad', 'Die Daten konnten nicht geladen werden.'));

  const more = count.total - rows.length, narrow = !!open;
  return (
    <div className={cn('cockpit', open && 'xl:pr-[404px]', picked.size > 0 && 'pb-24')}>
      <div className="space-y-4">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-2xl font-bold text-gray-900">Buchungen</h1>
        <div role="group" aria-label="Ansicht" className="inline-flex rounded-lg bg-gray-200/80 p-1">
          {([['list', 'Liste', List], ['month', 'Monat', CalendarDays], ['customers', 'Kunden', Users]] as const).map(([v, label, Icon]) => <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={cn('inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-3 text-sm font-semibold transition-colors', FOCUS, view === v ? 'bg-white text-primary-700 shadow-sm' : 'text-gray-600 hover:text-gray-900')}><Icon size={15} aria-hidden />{label}</button>)}
        </div>
        <button type="button" onClick={() => setHelp(h => !h)} aria-expanded={help} aria-label="Tastenkürzel" title="Tastenkürzel (?)" className={cn(BTN.icon, 'hidden lg:inline-flex')}><Keyboard size={16} /></button>
        <button type="button" onClick={props.onClassic} className={BTN.plain}>Alte Ansicht</button>
        <button type="button" onClick={props.onNew} className={BTN.main}><Plus size={16} aria-hidden />Neue Buchung</button>
      </header>
      {help && <section aria-label="Tastenkürzel" className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl bg-white px-4 py-3 text-sm text-gray-700 shadow-sm ring-1 ring-gray-200/70">{KEYS_HELP.map(([k, t]) => <span key={k} className="inline-flex items-center gap-1.5"><kbd className="rounded border border-gray-300 bg-gray-50 px-1.5 py-0.5 font-sans text-xs font-semibold text-gray-800">{k}</kbd>{t}</span>)}<button type="button" onClick={() => setHelp(false)} aria-label="Hilfe schließen" className={cn('ml-auto rounded p-1.5 text-gray-500 hover:bg-gray-100', FOCUS)}><X size={15} /></button></section>}

      {view === 'list' && (head ? <OverviewHead data={head} narrow={!!open} filters={filters} onFilter={change} onStrip={setStripFrom} />
        : headError ? <p className="rounded-2xl bg-white px-4 py-3 text-sm text-red-700 shadow-sm">Die Kennzahlen konnten nicht geladen werden. <button type="button" onClick={() => void refresh()} className="font-semibold underline">Noch einmal versuchen</button></p>
        : <div aria-hidden className="h-[330px] animate-pulse rounded-2xl bg-white/70 motion-reduce:animate-none" />)}

      {view === 'month' && <MonthView today={today} tick={localTick} openId={open?.b.id ?? null} onDay={d => change(dayFilter(d))} onOpen={(id, leg) => void showId(id, leg)} />}
      {view === 'customers' && <CustomersView tick={localTick} onBookings={c => change({ ids: c.ids.slice(0, 300).join(','), ids_label: `Kunde: ${c.name}`, sort: 'pickup_desc' })} onAgain={c => void asBooking(c, b => props.onCopy(b, false))} />}

      {view === 'list' && <div ref={listTop} className="space-y-3">
        <FilterBar filters={filters} today={today} onChange={change} searchRef={searchRef} busy={loading} dense={dense} onDense={() => { setDense(!dense); write(local, DENSE, !dense); }}
          saved={saved.map(v => fromSaved(v, today))} onSave={name => keepViews([...saved.filter(s => s.name !== name), toSaved(name, filters, today)])} onDropSaved={name => keepViews(saved.filter(s => s.name !== name))} onExport={() => void csv()} exporting={exporting} />
        <div className="flex min-h-[20px] flex-wrap items-center gap-x-4 gap-y-1 px-1 text-sm text-gray-600" aria-live="polite">
          {ready && !error && <p><b className="font-bold tabular-nums text-gray-900">{count.total.toLocaleString('de-DE')}</b> {count.total === 1 ? 'Buchung' : 'Buchungen'}, zusammen <b className="font-bold tabular-nums text-gray-900" title="Ohne stornierte Buchungen">{money(count.sum)}</b></p>}
          {calShown.length > 0 && <p className="inline-flex items-center gap-1.5 text-teal-800"><CalendarDays size={14} aria-hidden />dazu {plural(calShown.length, 'Fahrt', 'Fahrten')} nur im Kalender</p>}
          {calError && <p className="inline-flex items-center gap-1.5 text-amber-800" title={calError}><AlertTriangle size={14} aria-hidden />Google Kalender nicht erreichbar</p>}
          {loading && ready && <RefreshCw size={14} className="animate-spin text-gray-400" aria-label="Wird geladen" />}
        </div>
        {!ready ? <ListSkeleton /> : error && !rows.length ? <p className="rounded-2xl bg-white px-4 py-8 text-center text-sm text-red-700 shadow-sm">{error} <button type="button" onClick={() => void loadList(false)} className="font-semibold underline">Noch einmal versuchen</button></p>
          : !groups.length ? (loading ? <ListSkeleton /> : <EmptyList filters={filters} onAll={() => change({ q: filters.q })} onReset={() => change({})} />) : (
          <div className={cn('transition-opacity', loading && 'opacity-60')}>
            <BookingList groups={groups} filters={filters} now={now} narrow={narrow} dense={dense} activeId={activeId} openId={open?.b.id ?? null} isNew={b => b.id > since && !seen.current.has(b.id)} drivers={drivers} busyId={busyId}
              picked={pickedIds} onPick={pick} autoInvoice={props.autoInvoice} onOpen={show} onStep={onStep} onCustomer={b => act.customer(b)} />
            {more > 0 && <div className="pt-3 text-center"><button type="button" disabled={loading} onClick={() => setPages(p => p + 1)} className={BTN.plain}>Weitere {Math.min(PAGE, more)} laden<span className="font-normal text-gray-500">({rows.length} von {count.total})</span></button></div>}
          </div>
        )}
      </div>}
      </div>

      {picked.size > 0 && view === 'list' && <BulkBar list={Array.from(picked.values())} filters={filters} now={now} busy={bulk} onClear={() => setPicked(new Map())}
        onConfirm={l => void each(l, 'bestätigt', b => setStatus(b, 'confirmed'), b => setStatus(b, 'new'))} onComplete={l => void each(l, 'abgeschlossen', b => setStatus(b, 'completed'), b => setStatus(b, 'confirmed'))}
        onTax={(l, rate) => void each(l, `auf ${rate} % MwSt gesetzt`, async b => { await adminApi.updateSteuersatz(b.id, rate); return { steuersatz: rate }; }, async b => { await adminApi.updateSteuersatz(b.id, b.steuersatz ?? null); return { steuersatz: b.steuersatz ?? null }; })}
        onCsv={() => { const l = Array.from(picked.values()).sort((a, b) => wall(a.pickup_datetime).localeCompare(wall(b.pickup_datetime))); download(`buchungen-auswahl-${today}-${hhmm(now).replace(':', '')}.csv`, toCsv(l)); }} />}
      {open && <BookingDrawer b={open.b} leg={open.leg} now={now} queue={view === 'list' ? filters.queue : undefined} drivers={drivers[open.b.id] || []} autoInvoice={props.autoInvoice(open.b)} busy={busyId === open.b.id} act={act} onClose={close} onNav={view === 'list' && order.length > 1 ? move : null} />}
      <Toasts list={toasts} drop={drop} />
    </div>
  );
}
