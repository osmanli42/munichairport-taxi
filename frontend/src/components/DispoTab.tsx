'use client';

// Dispo: Tagesplan je Fahrzeug. Das System plant alle Fahrten; was der Admin verschiebt, bleibt fest (Schloss) und der
// Rest wird darum herum neu geplant. Ändert keine Buchung und verschickt nichts.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Lock, LockOpen, Plane, RefreshCw } from 'lucide-react';
import { dispoApi, DispoDay, DispoRide } from '@/lib/api';
import { minutesToHHMM } from '@/components/discount/format';
import { cn } from '@/lib/utils';

const OPEN = -1, PARTNER = -2;
const TIGHT = 10; // weniger Minuten Luft = eng
const berlinDate = (plus: number) => new Date(Date.now() + plus * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const clock = (m: number) => minutesToHHMM(((Math.round(m) % 1440) + 1440) % 1440);
const VEHICLE: Record<string, string> = { kombi: 'Kombi', van: 'Van', grossraumtaxi: 'Großraum' };

function Gap({ ride }: { ride: DispoRide }) {
  if (ride.slack == null) return null;
  const [cls, text] = ride.late > 0 ? ['bg-red-100 text-red-700', `${ride.late} dk geç kalır`]
    : ride.slack < TIGHT ? ['bg-amber-100 text-amber-800', `${ride.slack} dk pay, sıkışık`]
    : ['bg-emerald-50 text-emerald-700', ride.slack >= 120 ? 'rahat yetişir' : `${ride.slack} dk pay`];
  return <p className="pl-9 text-xs"><span className={cn('inline-block rounded-full px-2 py-0.5 font-semibold', cls)}>↓ {text}{ride.direct ? ' · doğrudan geçer' : ''}</span></p>;
}

const PLAIN = 'Google’ın trafiksiz süresi, iş saatlerinde %15 uzatılmış';
function trafficText(t: DispoDay['traffic']): string {
  if (!t) return `Kapalı. Süreler: ${PLAIN}.`;
  const used = `Bu ay ${t.asks.toLocaleString('de-DE')} / ${t.limit.toLocaleString('de-DE')} sorgu.`;
  if (t.known >= t.total) return `Süreler Google’ın o gün ve saat için kötü trafik tahmini. Yol açıksa şoför daha erken varır. ${used}`;
  return `${t.total} yolun ${t.known} tanesi Google’ın kötü trafik tahmini, kalanı ${PLAIN}. ${used}${t.asks >= t.limit ? ' Bu ayın ücretsiz sorguları bitti, ayın 1’inde yeniden başlar.' : ''}`;
}

export default function DispoTab() {
  const [date, setDate] = useState(berlinDate(0));
  const [day, setDay] = useState<DispoDay | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ key: string; dy: number; lane: number | null } | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const request = useRef(0);

  // Nur die neueste Antwort zählt
  const load = useCallback(async (work: () => Promise<DispoDay>) => {
    const id = ++request.current;
    setBusy(true);
    setNote('');
    try {
      const d = await work();
      if (id === request.current) { setDay(d); setErr(''); return d; }
    } catch (e: any) {
      if (id === request.current) setErr(e?.response?.data?.error || 'Plan yüklenemedi');
    } finally {
      if (id === request.current) setBusy(false);
    }
    return null;
  }, []);
  useEffect(() => { setDay(null); setPicked(null); void load(() => dispoApi.day(date)); }, [date, load]);

  const rides = day?.rides || [];
  const cars = day?.cars || [];
  const numberOf = new Map(rides.map((r, i) => [r.key, i + 1]));
  const inLane = (lane: number) => rides.filter(r => r.lane === lane);
  const laneName = (l: number) => (l === PARTNER ? 'Partner' : l === OPEN ? 'Açıkta' : cars[l]);
  const move = (key: string, lane: number | null) => void load(() => dispoApi.move(date, key, lane));
  const suggest = async () => {
    const before = new Map(rides.map(r => [r.key, r.lane]));
    const d = await load(() => dispoApi.unlock(date));
    if (!d) return;
    const changed = d.rides.filter(r => before.get(r.key) !== r.lane).length;
    setNote(changed ? `${changed} fahrtın yeri değişti.` : 'Plan aynı kaldı, bu dağılım zaten en iyisi.');
  };

  const open = inLane(OPEN), late = rides.filter(r => r.late > 0), tight = rides.filter(r => r.slack != null && r.late === 0 && r.slack < TIGHT);
  const partner = inLane(PARTNER);
  const from = Math.floor(Math.min(...rides.map(r => r.start), 24 * 60) / 60) * 60;
  const to = Math.max(from + 360, Math.ceil(Math.max(...rides.map(r => r.end), 0) / 60) * 60);
  const pct = (m: number) => `${((m - from) / (to - from)) * 100}%`;
  const step = [1, 2, 3, 4, 6].find(h => (to - from) / 60 / h <= 8)! * 60;
  const ticks = Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

  const laneAt = (y: number): number | null => {
    for (const el of Array.from(board.current?.querySelectorAll<HTMLElement>('[data-lane]') || [])) {
      const r = el.getBoundingClientRect();
      if (y >= r.top && y <= r.bottom) return Number(el.dataset.lane);
    }
    return null;
  };
  // Am window, damit das Loslassen außerhalb des Balkens ankommt
  const startDrag = (ride: DispoRide, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const y0 = e.clientY, id = e.pointerId;
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      if (Math.abs(ev.clientY - y0) > 5) moved = true;
      if (moved) setDrag({ key: ride.key, dy: ev.clientY - y0, lane: laneAt(ev.clientY) });
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      setDrag(null);
      if (ev.type === 'pointercancel') return;
      if (!moved) { setPicked(p => (p === ride.key ? null : ride.key)); return; }
      const lane = laneAt(ev.clientY);
      if (lane != null && lane !== OPEN && lane !== ride.lane) move(ride.key, lane);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const rename = (i: number, name: string) => {
    if (name.trim() === cars[i]) return;
    const names = cars.map((c, k) => (k === i ? name.trim() : c === `Araç ${k + 1}` ? '' : c));
    void load(() => dispoApi.rename(date, names));
  };

  const laneRow = (lane: number) => (
    <div key={lane}>
      <p className={cn('text-xs font-semibold mb-0.5', lane === OPEN ? 'text-red-700' : lane === PARTNER ? 'text-violet-700' : 'text-gray-600')}>{lane === OPEN ? 'Açıkta: araç yok, partner bul' : laneName(lane)}</p>
      <div data-lane={lane} className={cn('relative h-10 rounded-lg', lane === OPEN ? 'bg-red-50 ring-1 ring-inset ring-red-300' : lane === PARTNER ? 'bg-violet-50' : 'bg-gray-100',
        drag && drag.lane === lane && lane !== OPEN && 'ring-2 ring-inset ring-blue-500')}>
        {day?.now != null && day.now >= from && day.now <= to && <div className="absolute inset-y-0 w-px bg-blue-500 pointer-events-none" style={{ left: pct(day.now) }} />}
        {inLane(lane).map((r, i, row) => {
          // Offene und Partner-Fahrten dürfen sich zeitlich überschneiden → versetzt zeichnen
          const overlap = lane < 0 ? row.slice(0, i).filter(x => x.end > r.start).length % 2 : 0;
          const wide = r.end - r.start >= (to - from) / 12;
          return (
            <button type="button" key={r.key} onPointerDown={e => startDrag(r, e)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPicked(r.key); } }}
              aria-label={`${numberOf.get(r.key)} numara, ${clock(r.pickup)}, ${laneName(lane)}`} title={`Alış ${clock(r.pickup)} · ${r.from || ''} → ${r.to || ''}`}
              style={{ left: pct(r.start), width: `calc(${pct(r.end)} - ${pct(r.start)})`, transform: drag?.key === r.key ? `translateY(${drag.dy}px)` : undefined }}
              className={cn('absolute rounded-md flex items-center justify-center gap-0.5 overflow-hidden whitespace-nowrap text-[11px] font-bold text-white tabular-nums cursor-grab touch-none select-none border border-white',
                lane < 0 && row.length > 1 ? (overlap ? 'top-1/2 bottom-0.5' : 'top-0.5 bottom-1/2') : 'top-1 bottom-1',
                r.late > 0 || lane === OPEN ? 'bg-red-500' : lane === PARTNER ? 'bg-violet-500' : r.slack != null && r.slack < TIGHT ? 'bg-amber-600' : 'bg-slate-600',
                picked === r.key && 'ring-2 ring-amber-400', drag?.key === r.key && 'z-10 shadow-lg opacity-90')}>
              {numberOf.get(r.key)}{wide && <span className="hidden sm:inline font-normal text-[10px]">&nbsp;{clock(r.pickup)}</span>}{r.fixed && lane >= 0 && <Lock size={9} className={cn('flex-shrink-0', !wide && 'hidden sm:block')} aria-hidden />}
            </button>
          );
        })}
      </div>
    </div>
  );

  const rideCard = (r: DispoRide) => (
    <li key={r.key}>
      <Gap ride={r} />
      <div className={cn('flex items-start gap-3 rounded-lg px-2 py-2', picked === r.key && 'bg-amber-50 ring-1 ring-amber-300')}>
        <span className={cn('flex-shrink-0 w-6 h-6 rounded-md text-white text-xs font-bold flex items-center justify-center tabular-nums', r.late > 0 || r.lane === OPEN ? 'bg-red-500' : r.lane === PARTNER ? 'bg-violet-500' : 'bg-slate-600')}>{numberOf.get(r.key)}</span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-gray-900">{clock(r.pickup)} <span className="font-normal text-gray-500">→ varış ~{clock(r.arrive)}</span>
            {r.flight && <span className="ml-2 inline-flex items-center gap-1 text-xs font-medium text-blue-700"><Plane size={11} aria-hidden />{r.flight}</span>}</p>
          <p className="text-xs text-gray-600 break-words">{r.from || 'Alış adresi yok'} → {r.to || 'varış adresi yok'}</p>
          <p className="text-xs text-gray-500">{[r.name, r.vehicle && (VEHICLE[r.vehicle] || r.vehicle), r.passengers && `${r.passengers} kişi`, r.km && `${Math.round(r.km)} km`, r.price && `${Math.round(r.price)} €`, r.ref || 'Takvim', !r.real && 'varsayılan süre'].filter(Boolean).join(' · ')}</p>
          {r.wrongCar && <p className="text-xs text-amber-700 mt-0.5">Bu fahrt Van istiyor, {laneName(r.lane)} Kombi.</p>}
          {r.alternative && <p className="text-xs text-red-700 mt-0.5">{laneName(r.alternative.lane)} alırsa: {r.alternative.late >= 1 ? `bu müşteri ${Math.round(r.alternative.late)} dk` : 'bu müşteri beklemez'}{r.alternative.others >= 1 ? `, aynı araçta bir diğeri ${Math.round(r.alternative.others)} dk` : ''}{r.alternative.late >= 1 || r.alternative.others >= 1 ? ' bekler' : ''}</p>}
        </div>
        <select aria-label={`${numberOf.get(r.key)} numaralı fahrtı kim yapacak`} value={r.fixed ? r.lane : 'auto'} disabled={busy}
          onChange={e => move(r.key, e.target.value === 'auto' ? null : Number(e.target.value))}
          className="flex-shrink-0 max-w-[7.5rem] border border-gray-200 rounded-lg px-1.5 py-1 text-xs bg-white">
          <option value="auto">Otomatik</option>
          {cars.map((c, i) => <option key={i} value={i}>🔒 {c}</option>)}
          <option value={PARTNER}>Partner</option>
        </select>
      </div>
    </li>
  );

  // Von der ersten Anfahrt bis zurück in München
  const shift = (lane: number) => {
    const row = inLane(lane);
    if (lane < 0 || !row.length) return '';
    const a = Math.min(...row.map(r => r.start)), b = Math.max(...row.map(r => r.end));
    return ` · ${clock(a)}–${clock(b)}, ${Math.round((b - a) / 60)} saat`;
  };
  const empty = (lane: number) => (lane < 0 ? 'Fahrt yok' : open.length ? 'Fahrt yok: açıktaki fahrtlar Van istiyor' : 'Fahrt yok: diğer araçlar yetiyor');

  const group = (lane: number, title: React.ReactNode, cls: string, hint?: string) => (
    <section key={lane} className={cn('rounded-xl border bg-white p-3', cls)}>
      <div className="flex items-center justify-between gap-2 mb-1">{title}<span className="flex-shrink-0 text-right text-xs text-gray-500">{inLane(lane).length} fahrt{shift(lane)}</span></div>
      {hint && <p className="text-xs text-gray-600 mb-1">{hint}</p>}
      {inLane(lane).length ? <ul className="space-y-1">{inLane(lane).map(rideCard)}</ul> : <p className="text-xs text-gray-400 py-2">{empty(lane)}</p>}
    </section>
  );

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-gray-900">Dispo</h2>
        <p className="text-sm text-gray-500">Hangi fahrtı kim yapacak? Siparişi değiştirmez, kimseye mesaj göndermez.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {['Bugün', 'Yarın', 'Öbür gün'].map((l, i) => (
          <button key={l} type="button" onClick={() => setDate(berlinDate(i))}
            className={cn('text-sm font-semibold px-3 py-1.5 rounded-lg border', date === berlinDate(i) ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-500 border-gray-200')}>{l}</button>
        ))}
        <input type="date" aria-label="Dispo tarihi" value={date} min={berlinDate(-31)} max={berlinDate(365)} onChange={e => e.target.value && setDate(e.target.value)} className="border border-gray-200 rounded-lg px-3 py-1.5 text-sm bg-white" />
        <button type="button" onClick={() => void load(() => dispoApi.day(date))} aria-label="Yenile" className="p-2 rounded-lg border border-gray-200 bg-white text-gray-500"><RefreshCw size={15} className={cn(busy && 'animate-spin')} /></button>
      </div>

      {err && <p role="alert" className="text-sm text-red-600">{err}</p>}
      {!day && !err && <p className="text-sm text-gray-500">Plan hesaplanıyor…</p>}
      {day && rides.length === 0 && <p className="text-sm text-gray-500">Bu gün için fahrt yok.</p>}
      {day && rides.length > 0 && (
        <div className={cn('space-y-4 transition-opacity', busy && 'opacity-60')}>
          <div aria-live="polite" className={cn('rounded-xl border px-4 py-3', open.length || late.length ? 'bg-red-50 border-red-200 text-red-800' : tight.length ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-emerald-50 border-emerald-200 text-emerald-900')}>
            <p className="font-bold flex items-center gap-2">{(open.length > 0 || late.length > 0) && <AlertTriangle size={16} aria-hidden />}
              {open.length ? `${open.length} fahrt için araç yok, partner bul` : late.length ? `${late.length} fahrta geç kalınır` : tight.length ? 'Plan tutuyor, ama sıkışık yer var' : 'Plan tutuyor, herkes zamanında alınır'}</p>
            <p className="text-sm">{rides.length} fahrt, {cars.length} araç{partner.length ? `, ${partner.length} partnerde` : ''}{open.length && late.length ? `, ${late.length} fahrta geç kalınır` : ''}{tight.length ? `, ${tight.length} sıkışık geçiş` : ''}.</p>
          </div>

          <div className="rounded-xl border border-gray-200 bg-white p-3">
            <div ref={board} className="space-y-1.5">
              {cars.map((_, i) => laneRow(i))}
              {laneRow(PARTNER)}
              {open.length > 0 && laneRow(OPEN)}
            </div>
            <div className="relative h-4 mt-1 text-[10px] text-gray-400">{ticks.map((t, i) => <span key={t} className={cn('absolute', i === 0 ? '' : t === to ? '-translate-x-full' : '-translate-x-1/2')} style={{ left: pct(t) }}>{clock(t)}</span>)}</div>
            <p className="text-xs text-gray-500 mt-2">Fahrtı yukarı ya da aşağı sürükle: o araca kilitlenir, kalanı yeniden planlanır. Kutu, şoför Münih’ten çıkınca başlar, dönünce biter.</p>
            <div className="flex flex-wrap gap-2 mt-3">
              <button type="button" disabled={busy} onClick={() => void suggest()} className="inline-flex items-center gap-1.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 px-3 py-2 rounded-lg"><LockOpen size={14} aria-hidden /> En iyi planı öner</button>
              <button type="button" disabled={busy} onClick={() => void load(() => dispoApi.lock(date))} className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 disabled:opacity-60 px-3 py-2 rounded-lg"><Lock size={14} aria-hidden /> Bu planı kilitle</button>
            </div>
            <p className="text-xs text-gray-500 mt-1">„En iyi planı öner“ araç kilitlerini açar, partnerdekiler partnerde kalır.</p>
            <p role="status" className={cn('text-sm font-semibold text-gray-800', note && 'mt-2')}>{note}</p>
          </div>

          {open.length > 0 && group(OPEN, <h3 className="font-bold text-red-700">Açıkta: araç yok</h3>, 'border-red-300', 'Bu saatlerde uygun araçlar dolu. Günün toplam kazancı en yüksek kalsın diye bu fahrtlar seçildi.')}
          <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
            {cars.map((c, i) => group(i, <div className="flex flex-wrap items-center gap-2 min-w-0"><input key={`${i}-${c}`} defaultValue={c} maxLength={30} aria-label={`${i + 1}. aracın adı`} onBlur={e => rename(i, e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} className="font-bold text-gray-900 bg-transparent border-b border-dashed border-gray-300 focus:border-blue-500 outline-none min-w-0 w-32" />
              <select aria-label={`${c} hangi fahrtları yapar`} value={day.vans[i] ? 'van' : 'kombi'} disabled={busy} onChange={e => void load(() => dispoApi.carTypes(date, day.vans.map((v, k) => (k === i ? e.target.value === 'van' : v))))}
                className="border border-gray-200 rounded-lg px-1.5 py-1 text-xs bg-white text-gray-700"><option value="van">Van: her fahrt</option><option value="kombi">Kombi: Van işi almaz</option></select></div>, 'border-gray-200'))}
            {group(PARTNER, <h3 className="font-bold text-violet-700">Partner</h3>, 'border-violet-200')}
          </div>
          <div className="rounded-xl border border-gray-200 bg-white px-4 py-3">
            <label className="flex items-center gap-2 text-sm font-semibold text-gray-900 cursor-pointer">
              <input type="checkbox" checked={!!day.traffic} disabled={busy} onChange={e => void load(() => dispoApi.traffic(date, e.target.checked))} className="w-4 h-4 accent-blue-600" /> Google trafik tahminini kullan
            </label>
            <p className="text-xs text-gray-500 mt-1">{trafficText(day.traffic)}</p>
          </div>
          <p className="text-xs text-gray-400">İki fahrt arasındaki yol doğrudan ölçülür, Münih’e dönüş sayılmaz. Bir şoförün günü 10 saati geçmesin diye fahrtlar mümkünse araçlara bölünür. Uçakla gelen müşteri için alış saatinden sonra 30 dakika pay var. Gidiş dönüşte ücret iki yola bölünür.</p>
        </div>
      )}
    </div>
  );
}
