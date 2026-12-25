'use client';

// Dispo: Tagesplan je Fahrzeug. Das System plant alle Fahrten; was der Admin verschiebt, bleibt fest (Schloss) und der
// Rest wird darum herum neu geplant. Nachrichten schickt der Admin selbst; Buchung und Kalender ändern sich nur mit „Kabul etti“,
// wenn der Tab mit dem Kalender verbunden ist, oder mit „Takvime yaz“. Andere Fahrer kommen nur mit „Takvime yaz“ in den Kalender.
import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarCheck2, ChevronLeft, ChevronRight, Lock, RefreshCw, Settings2, Undo2, Wand2, X } from 'lucide-react';
import { dispoApi, DispoDay, DispoMove, DispoRide } from '@/lib/api';
import { cn } from '@/lib/utils';
import AskCustomers, { Answer } from './dispo/AskCustomers';
import DispoBoard from './dispo/DispoBoard';
import DispoLists from './dispo/DispoLists';
import DispoSettings from './dispo/DispoSettings';
import RideDrawer from './dispo/RideDrawer';
import WriteDrivers, { unwritten, WriteDriver } from './dispo/WriteDrivers';
import { BTN } from './dispo/parts';
import { addDays, berlinDate, berlinMinute, dayName, driverName, euro, gapOf, OPEN, PARTNER, revenue } from './dispo/plan';

const REFRESH_MS = 2 * 60_000;
type ToWrite = { name: string; run: () => void }; // Fahrer, den „Takvime … yaz“ einträgt
const NOTICE = 90; // Minuten vor der Abholung, ab denen niemand mehr gefragt wird

export default function DispoTab({ onOpenBooking }: { onOpenBooking: (id: number) => void }) {
  const [date, setDate] = useState(berlinDate(0));
  const [weekFrom, setWeekFrom] = useState(berlinDate(0));
  const [week, setWeek] = useState<Record<string, number>>({});
  const [day, setDay] = useState<DispoDay | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [asBooked, setAsBooked] = useState(false); // Plan ohne die vorgeschlagenen Zeiten zeigen
  const [picked, setPicked] = useState<string | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [toast, setToast] = useState<{ text: string; undo?: () => void; write?: ToWrite; stay?: boolean } | null>(null);
  const [now, setNow] = useState(berlinMinute());
  const request = useRef(0), working = useRef(0);

  // Nur die neueste Antwort zählt (undefined = überholt, null = Fehler); still = Aktualisierung im Hintergrund
  const load = useCallback(async (work: () => Promise<DispoDay>, still = false): Promise<DispoDay | null | undefined> => {
    if (still && working.current) return undefined;
    const id = ++request.current;
    if (!still) { working.current++; setBusy(true); }
    try {
      const d = await work();
      if (id !== request.current) return undefined;
      setDay(d);
      if (!still) setErr('');
      return d;
    } catch (e: any) {
      if (id !== request.current) return undefined;
      if (!still) setErr(e?.response?.data?.error || 'Sunucuya ulaşılamadı, tekrar dene.');
      return null;
    } finally {
      if (!still && !--working.current) setBusy(false);
    }
  }, []);
  useEffect(() => { setDay(null); setPicked(null); setToast(null); setErr(''); setAsBooked(false); void load(() => dispoApi.day(date)); }, [date, load]);
  useEffect(() => { dispoApi.week(weekFrom).then(days => setWeek(w => ({ ...w, ...Object.fromEntries(days.map(d => [d.date, d.rides])) }))).catch(() => {}); }, [weekFrom]);
  useEffect(() => {
    const minute = setInterval(() => setNow(berlinMinute()), 20_000);
    const refresh = setInterval(() => { if (!document.hidden) void load(() => dispoApi.day(date), true); }, REFRESH_MS);
    return () => { clearInterval(minute); clearInterval(refresh); };
  }, [date, load]);
  useEffect(() => { if (!err || !day) return; const t = setTimeout(() => setErr(''), 8000); return () => clearTimeout(t); }, [err, day]);
  useEffect(() => { if (!toast || toast.stay) return; const t = setTimeout(() => setToast(null), 8000); return () => clearTimeout(t); }, [toast]);

  const goTo = (d: string) => { setDate(d); if (d < weekFrom || d > addDays(weekFrom, 6)) setWeekFrom(d); };
  const close = useCallback(() => setPicked(p => { if (p) requestAnimationFrame(() => document.getElementById(`ride-${p}`)?.focus({ preventScroll: true })); return null; }), []);

  const base = day?.rides || [];
  const offered = !!day?.offer && !asBooked;
  const rides = offered ? day!.offer!.map((r, i) => ({ ...base[i], ...r })) : base;
  const numberOf = new Map(base.map((r, i) => [r.key, i + 1]));
  const isToday = date === berlinDate(0), minute = isToday ? now : null;

  /** Fahrten umsetzen: sofort zeigen, der Server plant den Rest neu. */
  const move = async (moves: DispoMove[], text: string, undoable = true, after = (_: DispoDay): { text: string; write?: ToWrite } => ({ text })) => {
    const old = day!, to = new Map(moves.map(m => [m.key, m.lane]));
    const before = moves.map(m => { const r = base.find(b => b.key === m.key)!; return { key: m.key, lane: r.fixed ? r.lane : null }; });
    const put = (r: DispoRide) => { const lane = to.get(r.key); return lane == null ? r : { ...r, lane, fixed: true }; };
    setDay({ ...old, rides: old.rides.map(put), offer: old.offer && old.offer.map(put) });
    const d = await load(() => dispoApi.move(date, moves));
    if (d) setToast({ ...after(d), undo: undoable ? () => void move(before, 'Geri alındı.', false) : undefined });
    else if (d === null) { setDay(cur => (cur && cur.date === old.date ? old : cur)); void load(() => dispoApi.day(date), true); }
  };
  const label = (key: string) => `${numberOf.get(key)} numara`;
  const toLane = (key: string, lane: number | null) => {
    const by = day!.rides.find(r => r.key === key)?.driver;
    const said = lane === null ? (by ? `${label(key)} yine takvimdeki gibi: ${by}.` : `${label(key)} otomatik planlanıyor.`) : lane === PARTNER ? `${label(key)} partnere verildi.` : `${label(key)} ${day!.cars[lane]} için kilitlendi.`;
    void move([{ key, lane }], said, true, d => { const r = d.rides.find(x => x.key === key); return r?.write ? { text: `${said} Takvimde ${r.driver ? `hâlâ ${driverName(r.driver)} yazıyor` : 'şoför yazmıyor'}.`, write: { name: driverName(r.write), run: () => void writeDrivers([{ key, name: r.write! }]) } } : { text: said }; });
  };
  const suggest = async () => {
    const before = new Map(base.map(r => [r.key, r.lane])), locks = base.filter(r => r.fixed && r.lane >= 0).map(r => ({ key: r.key, lane: r.lane }));
    const d = await load(() => dispoApi.unlock(date));
    if (!d) return;
    const changed = d.rides.filter(r => before.get(r.key) !== r.lane).length;
    setToast({ text: changed ? `${changed} fahrtın yeri değişti.` : 'Plan aynı kaldı, bu dağılım zaten en iyisi.', undo: locks.length ? () => void move(locks, 'Kilitler geri geldi.', false) : undefined });
  };
  const lock = async () => {
    const free = base.filter(r => r.lane >= 0 && !r.fixed).map(r => ({ key: r.key, lane: null }));
    if (await load(() => dispoApi.lock(date))) setToast({ text: 'Plan kilitlendi. Yeni sipariş gelirse bu fahrtlar yerinde kalır.', undo: free.length ? () => void move(free, 'Kilitler açıldı.', false) : undefined });
  };
  const answer: Answer = async (r, to) => {
    const d = await load(() => dispoApi.answer(date, r.key, r.pickup - r.by, to));
    if (d?.note) setToast({ text: d.note, stay: true, undo: to === null ? undefined : () => void answer(r, null) });
  };

  const write = async (r: DispoRide) => {
    const d = await load(() => dispoApi.writeAnswer(date, r.key));
    if (d?.note) setToast({ text: d.note, stay: true, undo: () => void answer(r, null) });
  };
  const writeDrivers: WriteDriver = async writes => {
    const d = await load(() => dispoApi.writeDrivers(date, writes));
    const undo = d ? writes.filter(w => w.name && d.rides.some(r => r.key === w.key && r.wrote != null)).map(w => ({ key: w.key, name: null })) : [];
    if (d?.note) setToast({ text: d.note, stay: true, undo: undo.length ? () => void writeDrivers(undo) : undefined });
    else if (d === null) void load(() => dispoApi.day(date), true);
  };
  const connect = async (on: boolean) => {
    const d = await load(() => dispoApi.connect(date, on));
    if (d) setToast({ text: on ? 'Takvime bağlandı. Önceden işaretlediğin saatler kendiliğinden yazılmaz, onlarda „Takvime yaz“ de.' : 'Bağlantı kesildi. Takvime yazılmış saatler yerinde kalır.' });
  };

  const own = rides.filter(r => r.lane >= 0), out = rides.filter(r => r.lane < 0), open = rides.filter(r => r.lane === OPEN).length;
  const late = own.filter(r => gapOf(r)?.tone === 'bad').length, tight = own.filter(r => gapOf(r)?.tone === 'tight').length;
  const slacks = own.flatMap(r => (r.slack === null ? [] : [r.slack]));
  const openNow = base.filter(r => r.lane === OPEN).length, openThen = day?.offer?.filter(r => r.lane === OPEN).length ?? openNow;
  const tiles: { label: string; value: string; hint: string; bad?: boolean }[] = [
    { label: 'Kendi araçlarımızda', value: `${own.length} / ${rides.length}`, hint: `fahrt, ${day?.cars.length} araç` },
    { label: 'Dışarı giden', value: String(out.length), hint: out.length ? `${open ? `${open} tanesi açıkta` : 'hepsi partnerde'}` : 'hepsi bizde', bad: open > 0 },
    { label: 'Bizde kalan ciro', value: euro(revenue(own)), hint: out.length ? `dışarı giden ${euro(revenue(out))}` : 'günün tamamı' },
    { label: 'En dar geçiş', value: late ? 'geç kalınır' : slacks.length ? `${Math.min(...slacks)} dk` : 'yok', hint: late ? `${late} müşteri bekler` : tight ? `${tight} sıkışık geçiş` : 'herkes zamanında alınır', bad: late > 0 },
  ];

  const toWrite = unwritten(base).length;
  const showWrites = () => { const box = document.getElementById('dispo-write'); box?.scrollIntoView({ block: 'start' }); box?.focus({ preventScroll: true }); };

  const ride = picked ? rides.find(r => r.key === picked) : undefined;
  const step = (by: number) => setPicked(rides[(rides.findIndex(r => r.key === picked) + by + rides.length) % rides.length].key);
  const canAsk = !!ride && !ride.shared && !ride.fromAir && !ride.answer && ride.lane !== PARTNER && (date > berlinDate(0) || (isToday && ride.pickup >= now + NOTICE));

  const tools = day && (
    <>
      {day.offer ? (
        <div role="radiogroup" aria-label="Hangi plan" className="flex rounded-lg bg-gray-100 p-1">{[
          { on: offered, set: false, text: 'Müşteriler kabul ederse', n: openThen }, { on: !offered, set: true, text: 'Şimdiki saatlerle', n: openNow },
        ].map(o => (
          <button key={o.text} type="button" role="radio" aria-checked={o.on} onClick={() => setAsBooked(o.set)} className={cn('min-h-[36px] rounded-md px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', o.on ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900')}>{o.text} <span className="font-medium text-gray-500">{o.n} açıkta</span></button>
        ))}</div>
      ) : <h3 className="px-1 font-bold text-gray-900">Günün planı</h3>}
      <button type="button" disabled={busy} onClick={() => void suggest()} title="Araç kilitlerini açar ve baştan planlar. Partnerdekiler partnerde, takvimde şoförü yazanlar o şoförde kalır" className={BTN.main}><Wand2 size={15} aria-hidden /> En iyi planı öner</button>
      {!offered && <button type="button" disabled={busy} onClick={() => void lock()} className={BTN.plain}><Lock size={15} aria-hidden /> Bu planı kilitle</button>}
      {toWrite > 0 && <button type="button" onClick={showWrites} title="Şoförü değişen fahrtları gösterir" className={BTN.warn}><CalendarCheck2 size={15} aria-hidden /> Takvime yaz ({toWrite})</button>}
    </>
  );

  return (<>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-xl font-bold text-gray-900">Dispo</h2><p className="text-sm text-gray-600">{dayName(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p></div>
        <div className="flex items-center gap-2">
          <input type="date" aria-label="Dispo tarihi" value={date} min={berlinDate(-31)} max={berlinDate(365)} onChange={e => e.target.value && goTo(e.target.value)} className="min-h-[40px] rounded-lg border border-gray-200 bg-white px-3 text-sm" />
          <button type="button" onClick={() => void load(() => dispoApi.day(date, true))} aria-label="Yenile" title="Yenile, takvimi de yeniden oku" className={BTN.icon}><RefreshCw size={16} className={cn(busy && 'animate-spin motion-reduce:animate-none')} /></button>
          <button type="button" onClick={() => setSettings(s => !s)} aria-expanded={settings} aria-controls="dispo-settings" aria-label="Ayarlar" title="Ayarlar" className={cn(BTN.icon, settings && 'border-primary-600 text-primary-600')}><Settings2 size={16} /></button>
        </div>
      </div>

      <nav aria-label="Gün seç" className="flex items-stretch gap-1.5">
        <button type="button" onClick={() => setWeekFrom(addDays(weekFrom, -7))} disabled={weekFrom <= berlinDate(-24)} aria-label="Önceki hafta" className={cn(BTN.icon, 'h-auto w-9')}><ChevronLeft size={16} /></button>
        <div className="flex flex-1 gap-1.5 overflow-x-auto [scrollbar-width:none]">{Array.from({ length: 7 }, (_, i) => addDays(weekFrom, i)).map(d => (
          <button key={d} type="button" onClick={() => setDate(d)} aria-current={d === date ? 'date' : undefined}
            className={cn('min-w-[88px] flex-1 whitespace-nowrap rounded-lg border px-2 py-1.5 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500', d === date ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-200 bg-white text-gray-900 hover:bg-gray-50')}>
            <span className={cn('block text-xs font-semibold', d === date ? 'text-primary-100' : 'text-gray-500')}>{d === berlinDate(0) ? 'Bugün' : d === berlinDate(1) ? 'Yarın' : dayName(d, { weekday: 'short' })} {dayName(d, { day: 'numeric' })}</span>
            <span className="block text-sm font-bold">{week[d] === undefined ? '…' : week[d] ? `${week[d]} fahrt` : 'boş'}</span>
          </button>
        ))}</div>
        <button type="button" onClick={() => setWeekFrom(addDays(weekFrom, 7))} disabled={weekFrom >= berlinDate(358)} aria-label="Sonraki hafta" className={cn(BTN.icon, 'h-auto w-9')}><ChevronRight size={16} /></button>
      </nav>

      {err && !day && <p role="alert" className="flex flex-wrap items-center gap-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{err}<button type="button" onClick={() => void load(() => dispoApi.day(date))} className={BTN.plain}>Tekrar dene</button></p>}
      {settings && day && <DispoSettings day={day} busy={busy} onNames={names => void load(() => dispoApi.rename(date, names))} onVans={vans => void load(() => dispoApi.carTypes(date, vans))} onCalendar={on => void load(() => dispoApi.calendarDrivers(date, on))} onConnect={on => void connect(on)}
        onShiftMax={m => void load(() => dispoApi.shiftMax(date, m))} onTraffic={on => void load(() => dispoApi.traffic(date, on))} onFlights={on => void load(() => dispoApi.flights(date, on))} onSlots={change => void load(() => dispoApi.slots(date, change))} />}
      {!day && (!err || busy) && <div aria-busy className="space-y-4"><p className="text-sm text-gray-600">Plan hesaplanıyor…</p><div className="h-24 animate-pulse rounded-xl bg-gray-200 motion-reduce:animate-none" /><div className="h-72 animate-pulse rounded-xl bg-gray-200 motion-reduce:animate-none" /></div>}
      {day && !rides.length && <p className="rounded-xl border border-gray-200 bg-white px-4 py-10 text-center text-sm text-gray-600">Bu gün için fahrt yok.</p>}
      {day && rides.length > 0 && <>
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">{tiles.map(t => (
          <div key={t.label} className={cn('rounded-xl border bg-white px-4 py-3', t.bad ? 'border-red-300' : 'border-gray-200')}>
            <dt className="text-xs font-semibold text-gray-600">{t.label}</dt>
            <dd className={cn('text-2xl font-bold', t.bad ? 'text-red-700' : 'text-gray-900')}>{t.value}</dd>
            <dd className="text-xs text-gray-600">{t.hint}</dd>
          </div>
        ))}</dl>
        <AskCustomers day={day} numberOf={numberOf} busy={busy} onAnswer={answer} onWrite={r => void write(r)} onPick={setPicked} />
        <DispoBoard day={day} rides={rides} numberOf={numberOf} now={minute} picked={picked} hot={hot} onPick={k => setPicked(p => (p === k ? null : k))} onHot={setHot} onMove={toLane} tools={tools} />
        <WriteDrivers day={day} numberOf={numberOf} busy={busy} onWrite={writeDrivers} onDrop={key => toLane(key, null)} onPick={setPicked} />
        <DispoLists day={day} rides={rides} numberOf={numberOf} busy={busy} picked={picked} hot={hot} onPick={setPicked} onHot={setHot} onMove={(m, t) => void move(m, t)} />
      </>}
    </div>
    {day && ride && <RideDrawer ride={ride} number={numberOf.get(ride.key)!} day={day} busy={busy} canAsk={canAsk} onClose={close} onStep={step} onLane={lane => toLane(ride.key, lane)} onAnswer={answer} onWrite={r => void write(r)} onDriver={writeDrivers} onOpenBooking={onOpenBooking} />}
    <div role="status" className={`pointer-events-none fixed inset-x-0 z-50 flex justify-center px-4 ${picked ? 'top-3 sm:top-auto sm:bottom-4' : 'bottom-4'}`}>
      {err && day ? <div className="pointer-events-auto flex max-w-lg items-center gap-3 rounded-xl bg-red-700 py-2 pl-4 pr-2 text-sm font-semibold text-white shadow-xl">
        <span className="min-w-0">{err}</span>
        <button type="button" onClick={() => setErr('')} aria-label="Hatayı kapat" className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg hover:bg-white/10"><X size={16} /></button>
      </div> : toast && <div className={cn('pointer-events-auto flex max-w-lg gap-3 rounded-xl bg-primary-900 py-2 pl-4 pr-2 text-sm font-medium text-white shadow-xl', toast.write ? 'items-start' : 'items-center')}>
        <div className={cn('flex min-w-0 flex-1 items-center', toast.write ? 'flex-wrap gap-x-2 gap-y-1.5 py-1' : 'gap-3')}>
          <span className={cn('min-w-0', toast.write ? 'basis-full' : 'flex-1')}>{toast.text}</span>
          {toast.write && <button type="button" onClick={() => { const { run } = toast.write!; setToast(null); run(); }} className="inline-flex min-h-[36px] flex-shrink-0 items-center gap-1 rounded-lg bg-gold-400 px-3 font-bold text-primary-900 hover:bg-gold-300"><CalendarCheck2 size={14} aria-hidden /> Takvime {toast.write.name} yaz</button>}
          {toast.undo && <button type="button" onClick={() => { const undo = toast.undo!; setToast(null); undo(); }} className="inline-flex min-h-[36px] flex-shrink-0 items-center gap-1 rounded-lg px-2 font-bold text-gold-400 hover:bg-white/10"><Undo2 size={14} aria-hidden /> Geri al</button>}
        </div>
        <button type="button" onClick={() => setToast(null)} aria-label="Mesajı kapat" className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-white/80 hover:bg-white/10"><X size={16} /></button>
      </div>}
    </div>
  </>);
}
