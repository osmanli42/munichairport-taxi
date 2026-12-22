'use client';

// Smart Rabatt → „Simülasyon": Tag wählen, gedachte Fahrten in die Zeitleiste setzen und ziehen, Kundenuhrzeit
// verschieben → sofort sehen, ob ein Rabatt möglich wäre. Rechnet das Backend (simulateDay), gespeichert wird nichts.

import { useEffect, useRef, useState } from 'react';
import { Plus, RotateCcw } from 'lucide-react';
import { autoDiscountsApi, SimState, SimulatedRide, SmartSimulationDay } from '@/lib/api';
import { minutesToHHMM } from '@/components/discount/format';
import { cn } from '@/lib/utils';

const DAY = 1440, STEP = 15;
const pct = (m: number) => `${(Math.min(DAY, Math.max(0, m)) / DAY) * 100}%`;
const berlinDate = (plus: number) => new Date(Date.now() + plus * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const COLOR: Record<SimState, string> = { free: 'bg-emerald-400', likely: 'bg-amber-400', full: 'bg-red-500' };

type Block = SimulatedRide & { fresh?: boolean }; // fresh = gedachte Fahrt, die der Server noch nicht verplant hat

export default function SmartSimulation({ vehicles: savedVehicles, rideMin: savedMin, rideMinWork: savedWork, byCars }: { vehicles: number; rideMin: number; rideMinWork: number; byCars: boolean }) {
  const [date, setDate] = useState(berlinDate(1));
  const [km, setKm] = useState(40);
  const [vehicles, setVehicles] = useState(savedVehicles);
  const [rideMin, setRideMin] = useState(savedMin);
  const [rideMinWork, setRideMinWork] = useState(savedWork);
  const [extra, setExtra] = useState<number[]>([]);
  const [customer, setCustomer] = useState(480);
  const [direction, setDirection] = useState<'to' | 'from'>('to');
  const [sim, setSim] = useState<SmartSimulationDay | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [drag, setDrag] = useState<{ index: number; minute: number } | null>(null);
  const noClick = useRef(false);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => setPicked(null), [date]);
  const chart = useRef<HTMLDivElement>(null);

  const extraKey = extra.join(',');
  useEffect(() => {
    let stale = false;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const d = await autoDiscountsApi.simulateAutopilot({ date, km, extra: extraKey, vehicles, rideMin, rideMinWork, direction });
        if (!stale) { setSim(d); setErr(''); }
      } catch (e: any) { if (!stale) setErr(e?.response?.data?.error || 'Simülasyon yüklenemedi'); }
      if (!stale) setLoading(false);
    }, 200);
    return () => { stale = true; clearTimeout(t); };
  }, [date, km, extraKey, vehicles, rideMin, rideMinWork, direction]);

  const rawMinute = (clientX: number) => {
    const r = chart.current!.getBoundingClientRect();
    return ((clientX - r.left) / r.width) * DAY;
  };
  const snap = (m: number) => Math.min(DAY - STEP, Math.max(0, Math.round(m / STEP) * STEP));
  const addRide = (m: number) => setExtra(x => (x.length < 30 ? [...x, m] : x));
  // Am window statt am Block: beim Ziehen kann der Block in eine andere Zeile wechseln und wird dann neu
  // aufgebaut, ein pointerup am Block käme nie an.
  const startDrag = (index: number, start: number, clientX: number, pointerId: number) => {
    const grab = rawMinute(clientX) - start;
    let minute = start, moved = false;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      const m = snap(rawMinute(e.clientX) - grab);
      if (m !== minute) { minute = m; moved = true; setDrag({ index, minute }); }
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      setDrag(null);
      if (e.type === 'pointercancel') return;
      noClick.current = true; // der Klick nach dem Loslassen soll keine neue Fahrt anlegen
      setTimeout(() => { noClick.current = false; }, 0);
      setExtra(x => (moved ? x.map((v, k) => (k === index ? minute : v)) : x.filter((_, k) => k !== index)));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  const changed = extra.length > 0 || vehicles !== savedVehicles || rideMin !== savedMin || rideMinWork !== savedWork;
  const reset = () => { setExtra([]); setVehicles(savedVehicles); setRideMin(savedMin); setRideMinWork(savedWork); };

  // Gedachte Fahrten sofort aus dem eigenen Stand zeigen; Dauer und Fahrzeug kommen vom Server
  const planned = (sim?.rides || []).filter(r => r.extra != null);
  const blocks: Block[] = sim ? [
    ...sim.rides.filter(r => r.extra == null),
    ...extra.map((m, i): Block => {
      const pickup = drag?.index === i ? drag.minute : m;
      const known = planned.length === extra.length ? planned.find(r => r.extra === i) : planned.find(r => r.pickup === m);
      if (!known) return { start: pickup, end: pickup + rideMin, pickup, arrive: pickup + rideMin / 2, lane: 0, direct: false, real: false, km: null, extra: i, from: null, to: null, ref: null, given: false, fresh: true };
      const by = pickup - known.pickup;
      return { ...known, extra: i, start: known.start + by, end: known.end + by, pickup, arrive: known.arrive + by };
    }),
  ] : [];
  const fleet = sim?.vehicles ?? vehicles;
  const lanes = Array.from({ length: Math.max(fleet, ...blocks.map(b => b.lane + 1)) }, (_, li) => blocks.filter(b => b.lane === li));
  const given = blocks.filter(b => b.given);
  const dayRides = blocks.filter(b => b.extra == null && b.pickup >= 0 && b.pickup < DAY).length;
  // Gleiche Nummer im Balken und in der Liste, nach Abholzeit
  const listed = [...blocks].sort((x, y) => x.pickup - y.pickup || x.lane - y.lane);
  const numberOf = new Map(listed.map((b, i) => [b, i + 1]));
  const before = (b: Block) => listed.filter(x => x.lane === b.lane && x.pickup < b.pickup).pop();
  const keyOf = (b: Block) => (b.extra != null ? `x${b.extra}` : `r${blocks.indexOf(b)}`);
  const clock = (m: number) => { const r = Math.round(m); return r < 0 ? `dün ${minutesToHHMM(r + DAY)}` : r >= DAY ? `ertesi gün ${minutesToHHMM(r - DAY)}` : minutesToHHMM(r); };
  const slot = sim?.slots[customer / STEP];
  const state = slot ? slot[byCars ? 'cars' : 'window'] : null;
  const target = sim?.target ?? null;
  const goalDone = !!target && target.percent <= 0;
  // Zusammenhängende Zeiten mit gleichem Ergebnis, Ende = erste Uhrzeit, ab der es wieder anders ist
  const rangesOf = (key: 'cars' | 'window') => {
    const out: { state: SimState; from: number; to: number }[] = [];
    for (const x of sim?.slots || []) {
      const last = out[out.length - 1];
      if (last && last.state === x[key]) last.to = x.minute + STEP; else out.push({ state: x[key], from: x.minute, to: x.minute + STEP });
    }
    return out;
  };
  const span = (r: { from: number; to: number }) => `${minutesToHHMM(r.from)}–${r.to >= DAY ? '24:00' : minutesToHHMM(r.to)}`;
  const current = rangesOf(byCars ? 'cars' : 'window').find(r => customer >= r.from && customer < r.to);
  const verdict = !slot || !sim || !state ? null
    : state === 'full' ? { cls: 'bg-red-50 border-red-200 text-red-800', title: `Müşteri ${minutesToHHMM(customer)} isterse: indirim yok, araçlar dolu`, why: byCars ? `Bu fahrt sürerken ${slot.busy} fahrt aynı anda yolda, boş araç yok.` : `±${sim.windowMin} dakika içinde ${slot.near} fahrt var.` }
    : state === 'likely' ? { cls: 'bg-amber-50 border-amber-200 text-amber-900', title: `Müşteri ${minutesToHHMM(customer)} isterse: Smart Rabatt yok, araçlar muhtemelen dolacak`, why: `Şu an ${slot.busy}/${sim.vehicles} araç dolu, kalanların dolma ihtimali %${slot.risk}.` }
    : goalDone ? { cls: 'bg-gray-50 border-gray-300 text-gray-800', title: `Müşteri ${minutesToHHMM(customer)} isterse: Smart Rabatt yok, günün hedefi doldu`, why: `Bu günde ${target!.rides} fahrt var. Araç boş ama ${target!.high} fahrttan sonra indirim verilmez.` }
    : { cls: 'bg-emerald-50 border-emerald-200 text-emerald-900', title: `Müşteri ${minutesToHHMM(customer)} isterse: ${target ? `%${target.percent} indirim çıkabilir` : 'indirim çıkabilir'}`, why: byCars ? `${slot.busy}/${sim.vehicles} araç dolu, kalanların dolma ihtimali %${slot.risk}.${sim.early ? ' Erken rezervasyon olduğu için ihtimale bakılmaz.' : ''}` : `±${sim.windowMin} dakika içinde ${slot.near} fahrt var.` };

  const input = 'mt-1 w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white';
  const label = 'text-xs text-gray-500';
  const strip = (key: 'cars' | 'window', name: string) => (
    <div>
      <p className="text-xs text-gray-500 mb-1">{name}{(key === 'cars') === byCars && <span className="ml-1 font-semibold text-gray-700">(şu an açık olan)</span>}</p>
      <div className="flex h-4 rounded overflow-hidden bg-gray-100">
        {sim?.slots.map(x => <div key={x.minute} title={minutesToHHMM(x.minute)} onClick={() => setCustomer(x.minute)} className={cn('flex-1 cursor-pointer', goalDone && x[key] === 'free' ? 'bg-gray-300' : COLOR[x[key]])} />)}
      </div>
      <p className="text-xs text-gray-600 mt-1">İndirim yok: {goalDone ? 'bütün gün, günün hedefi doldu' : rangesOf(key).filter(r => r.state !== 'free').map(r => `${span(r)}${r.state === 'likely' ? ' (muhtemelen dolacak)' : ''}`).join(', ') || 'hiçbir saatte'}</p>
    </div>
  );

  return (
    <div className="space-y-4">
      <p className="text-xs text-gray-500">Sadece deneme: hiçbir şey kaydedilmez, gerçek sipariş oluşmaz.</p>

      <div className="flex flex-wrap items-center gap-2">
        {['Bugün', 'Yarın', 'Öbür gün'].map((l, i) => (
          <button key={l} type="button" onClick={() => setDate(berlinDate(i))}
            className={cn('text-sm font-semibold px-3 py-1.5 rounded-lg border', date === berlinDate(i) ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-500 border-gray-200')}>{l}</button>
        ))}
        <input type="date" aria-label="Simülasyon tarihi" min={berlinDate(0)} max={berlinDate(365)} value={date} onChange={e => e.target.value && setDate(e.target.value)}
          className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm bg-white" />
      </div>

      {err && <p className="text-sm text-red-600">{err}</p>}

      <div className={cn('space-y-3 transition-opacity', loading && 'opacity-60')}>
        {/* Zeitleiste: eine Zeile je Fahrzeug */}
        <div>
          <p className="text-xs text-gray-500 mb-1">Kutu, şoför Münih’ten çıkınca başlar, Münih’e dönünce biter; havaalanında yeni müşterisi varsa doğrudan ona geçer. Boş yere dokun: hayali fahrt eklenir. Mavi fahrtı sürükle: saati değişir. Maviye dokun: silinir. Griye dokun: listede işaretlenir.</p>
          {dayRides > 0 && <p className="text-sm font-semibold text-gray-900 mb-1">{dayRides} fahrt{given.length > 0 && <span className="font-normal text-gray-500">, {given.length} tanesi başkasında: araç tutmadığı için indirim hesabına girmez</span>}</p>}
          {target && (
            <p className="text-sm text-gray-900 mb-1">Günlük hedef: <b>{target.rides}/{target.high}</b> → <b className={goalDone ? 'text-gray-600' : 'text-emerald-700'}>{goalDone ? 'indirim yok' : `%${target.percent} indirim`}</b>
              {target.rides < dayRides && <span className="text-xs text-gray-500"> (takvimde ❌ olanlar sayılmadı)</span>}</p>
          )}
          <div ref={chart} className="relative select-none space-y-1">
            {lanes.map((lane, li) => {
              const none = li >= fleet;
              return (
                <div key={li} onClick={e => { if (!noClick.current) addRide(snap(rawMinute(e.clientX))); }} aria-label={none ? 'Araç yetmiyor' : `Araç ${li + 1}`}
                  className={cn('relative h-9 rounded-lg cursor-copy overflow-hidden', none ? 'bg-red-50 ring-1 ring-inset ring-red-300' : 'bg-gray-100')}>
                  <span className={cn('absolute left-1.5 top-0.5 text-[10px]', none ? 'text-red-600 font-semibold' : 'text-gray-400')}>{none ? 'Araç yetmiyor' : `Araç ${li + 1}`}</span>
                  {lane.map(b => (
                    <div key={keyOf(b)} title={`Alış ${clock(b.pickup)} · araç ${clock(b.start)} – ${clock(b.end)} dolu`}
                      onClick={e => { e.stopPropagation(); if (b.extra == null) setPicked(picked === keyOf(b) ? null : keyOf(b)); }}
                      onPointerDown={b.extra == null ? undefined : e => { e.preventDefault(); startDrag(b.extra!, b.pickup, e.clientX, e.pointerId); }}
                      style={{ left: pct(b.start), width: `calc(${pct(b.end)} - ${pct(b.start)})` }}
                      className={cn('absolute top-1 bottom-1 rounded-md flex items-center justify-center overflow-hidden whitespace-nowrap text-[11px] font-bold text-white tabular-nums', none ? 'bg-red-500' : b.extra != null ? 'bg-blue-500' : 'bg-slate-600', b.extra != null ? 'cursor-grab touch-none ring-1 ring-blue-700' : 'cursor-pointer', b.fresh && 'opacity-50', picked === keyOf(b) && 'ring-2 ring-amber-400')}>
                      {numberOf.get(b)}{Math.min(DAY, b.end) - Math.max(0, b.start) >= 85 && <span className="hidden lg:inline font-normal text-[10px]">&nbsp;{minutesToHHMM(((b.pickup % DAY) + DAY) % DAY)}</span>}
                    </div>
                  ))}
                </div>
              );
            })}
            {given.length > 0 && (
              <div className="relative h-9 rounded-lg border border-dashed border-gray-300 overflow-hidden" aria-label="Başkasında">
                <span className="absolute left-1.5 top-0.5 text-[10px] text-gray-400">Başkasında</span>
                {given.map((b, i) => (
                  <div key={keyOf(b)} title={`Alış ${clock(b.pickup)} · başkasında`} onClick={() => setPicked(picked === keyOf(b) ? null : keyOf(b))}
                    style={{ left: pct(b.start), width: `calc(${pct(b.end)} - ${pct(b.start)})` }}
                    className={cn('absolute rounded-md flex items-center justify-center overflow-hidden whitespace-nowrap text-[11px] font-bold text-slate-700 tabular-nums bg-white border border-slate-400 cursor-pointer',
                      given.length > 1 ? (given.slice(0, i).filter(x => x.end > b.start).length % 2 ? 'top-1/2 bottom-0.5' : 'top-0.5 bottom-1/2') : 'top-1 bottom-1', picked === keyOf(b) && 'ring-2 ring-amber-400')}>
                    {numberOf.get(b)}{b.end - b.start >= 85 && <span className="hidden lg:inline font-normal text-[10px]">&nbsp;{minutesToHHMM(b.pickup)}</span>}
                  </div>
                ))}
              </div>
            )}
            <div className="absolute inset-y-0 w-0.5 bg-gray-900 pointer-events-none" style={{ left: pct(customer) }} />
          </div>
          <div className="flex justify-between text-[10px] text-gray-400 mt-1">{[0, 6, 12, 18, 24].map(h => <span key={h}>{String(h).padStart(2, '0')}:00</span>)}</div>
        </div>

        {listed.length > 0 && (
          <ul className="rounded-xl border border-gray-200 divide-y divide-gray-100 text-sm">
            {listed.map(b => {
              const none = b.lane >= fleet;
              const prev = b.direct ? before(b) : undefined;
              return (
                <li key={keyOf(b)} className={cn('flex items-start gap-3 px-3 py-2', none && 'bg-red-50', picked === keyOf(b) && 'bg-amber-50')}
                  onClick={() => setPicked(picked === keyOf(b) ? null : keyOf(b))}>
                  <span className={cn('flex-shrink-0 w-6 h-6 rounded-md text-white text-xs font-bold flex items-center justify-center tabular-nums', b.given ? 'bg-white border border-slate-400 text-slate-700' : none ? 'bg-red-500' : b.extra != null ? 'bg-blue-500' : 'bg-slate-600')}>{numberOf.get(b)}</span>
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-gray-900">{clock(b.pickup)} <span className="font-normal text-gray-500">→ varış ~{clock(b.arrive)}</span>
                      <span className={cn('ml-2 text-xs whitespace-nowrap', none ? 'font-semibold text-red-700' : 'font-normal text-gray-400')}>{b.given ? 'başkasında, araç tutmaz' : none ? 'boş araç yok' : `Araç ${b.lane + 1}`}</span></p>
                    <p className="text-xs text-gray-600 break-words">{b.extra == null ? <>{b.from || 'Alış adresi yok'} → {b.to || 'varış adresi yok'}{b.km ? ` · ${Math.round(b.km)} km` : ''} · {b.ref || 'Takvim'}</> : 'Hayali fahrt, Münih → Flughafen'}</p>
                    <p className="text-xs text-gray-400">
                      {prev ? <span className="font-semibold text-emerald-700">{numberOf.get(prev)} numaradan sonra doğrudan geçer</span> : <>Çıkış ~{clock(b.start)}</>}
                      {b.end > b.arrive + 1 && <> · Münih’te ~{clock(b.end)}</>}
                      {!b.real && ' · varsayılan süre'}
                    </p>
                  </div>
                  {b.extra != null && <button type="button" onClick={e => { e.stopPropagation(); setExtra(x => x.filter((_, k) => k !== b.extra)); }} className="text-xs font-semibold text-gray-500 hover:text-red-600 px-2 py-1">Sil</button>}
                </li>
              );
            })}
          </ul>
        )}

        {/* Kundenuhrzeit */}
        <div>
          <label className="text-sm font-semibold text-gray-900 flex items-center justify-between">Müşterinin istediği saat <span className="text-lg font-bold tabular-nums">{minutesToHHMM(customer)}</span></label>
          <input type="range" min={0} max={DAY - STEP} step={STEP} value={customer} onChange={e => setCustomer(Number(e.target.value))} aria-label="Müşterinin istediği saat" className="w-full accent-gray-900" />
          <div className="flex flex-wrap gap-2 mt-1">
            {([['to', 'Havaalanına'], ['from', 'Havaalanından']] as const).map(([d, t]) => (
              <button key={d} type="button" aria-pressed={direction === d} onClick={() => setDirection(d)}
                className={cn('text-xs font-semibold px-3 py-1.5 rounded-lg border', direction === d ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-500 border-gray-200')}>{t}</button>
            ))}
          </div>
        </div>
        {verdict && (
          <div className={cn('rounded-xl border px-4 py-3', verdict.cls)} aria-live="polite">
            <p className="font-bold">{verdict.title}</p>
            <p className="text-sm">{verdict.why}</p>
            {state !== 'free' && current && <p className="text-sm mt-1">Alış saati <strong>{span(current)}</strong> arasında olan herkes için geçerli.</p>}
            {state === 'free' && !goalDone && <p className="text-xs mt-1 opacity-80">Müşterinin puanı ve diğer koşullar da tutmalı.</p>}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => addRide(customer)} className="inline-flex items-center gap-1.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 px-3 py-2 rounded-lg"><Plus size={15} /> {minutesToHHMM(customer)} için hayali fahrt ekle</button>
          {changed && <button type="button" onClick={reset} className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 px-3 py-2 rounded-lg"><RotateCcw size={14} /> Sıfırla</button>}
        </div>

        {strip('cars', 'Yeni hesap: araç süresi')}
        {strip('window', `Eski hesap: ±${sim?.windowMin ?? ''} dakika`)}
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
          {([['free', goalDone ? 'araç boş ama günün hedefi doldu' : target ? `%${target.percent} indirim çıkabilir` : 'indirim çıkabilir'], ['likely', 'muhtemelen dolacak, Smart Rabatt yok'], ['full', 'araçlar dolu, hiç indirim yok']] as [SimState, string][]).map(([k, t]) => (
            <span key={k} className="inline-flex items-center gap-1.5"><span className={cn('w-2.5 h-2.5 rounded-sm', goalDone && k === 'free' ? 'bg-gray-300' : COLOR[k])} />{t}</span>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div><label className={label}>Araç sayısı: {vehicles}</label>
          <input type="range" min={1} max={8} value={vehicles} onChange={e => setVehicles(Number(e.target.value))} aria-label="Araç sayısı" className="mt-2 w-full accent-gray-900" /></div>
        <div><label className={label}>Müşterinin yolu (km)</label>
          <input type="number" min={1} max={1000} className={input} value={km || ''} onChange={e => setKm(Number(e.target.value))} /></div>
        <div><label className={label}>Trafiksiz süre: {rideMin} dk</label>
          <input type="range" min={45} max={240} step={15} value={rideMin} onChange={e => setRideMin(Number(e.target.value))} aria-label="Trafiksiz süre" className="mt-2 w-full accent-gray-900" /></div>
        <div><label className={label}>İş saati süresi: {rideMinWork} dk</label>
          <input type="range" min={45} max={240} step={15} value={rideMinWork} onChange={e => setRideMinWork(Number(e.target.value))} aria-label="İş saati süresi" className="mt-2 w-full accent-gray-900" /></div>
      </div>
    </div>
  );
}
