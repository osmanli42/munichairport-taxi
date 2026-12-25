'use client';

// Statistik-Tab: Fahrten nach Fahrer. Oben unsere Fahrer, darunter die, an die wir abgegeben haben. Eine Zeile je Name
// mit Anzahl und Summe, ein Klick zeigt die Fahrten mit den einzelnen Beträgen. Gezählt nach Fahrttag wie im Tagesarchiv.
import { useEffect, useState } from 'react';
import { ChevronDown, Pencil, Users } from 'lucide-react';
import { adminApi } from '@/lib/api';
import { cn, formatPrice } from '@/lib/utils';
import { firmName, monthName, rides, shiftMonth } from './cockpit/GivenAway';
import { money, place } from './cockpit/model';
import { berlinNowWall, Card, dayLabel, hhmm, plural } from './shared';
import type { DriverRide, DriverRole, DriverSum, DriverSums } from './types';

const NAMES = 12, FIRST = 30, SHOWN_KEY = 'stat_drivers_shown';
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500';
const COLS = 'grid w-full grid-cols-[18px_minmax(0,1fr)_auto_88px] items-center gap-x-2 pl-3 pr-1 sm:grid-cols-[18px_190px_minmax(0,1fr)_100px_120px] sm:gap-x-3 sm:px-5';
const nameOf = (d: DriverSum) => (d.kind === 'none' ? 'Kein Fahrer eingetragen' : d.kind === 'open' ? 'Noch nicht eingeteilt' : firmName(d.name));
/** Erst die jetzigen Fahrer, dann frühere Mitarbeiter, zuletzt Fahrten ohne eingetragenen Fahrer */
const rank = (d: DriverSum) => (d.kind === 'none' ? 3 : d.kind === 'open' ? 2 : d.kind === 'former' ? 1 : 0);
const total = (l: DriverRide[]) => l.reduce((a, r) => a + r.amount, 0);
const monthsOf = (l: DriverRide[]) => { const m = new Map<string, DriverRide[]>(); for (const r of l) m.set(r.time.slice(0, 7), [...(m.get(r.time.slice(0, 7)) || []), r]); return m; };

const ROLES: Array<[DriverRole, string, string]> = [['own', 'Unser Fahrer', 'zählt zu unserem Umsatz'], ['former', 'Früherer Mitarbeiter', 'zählt zu unserem Umsatz'], ['fremd', 'Anderer Fahrer', 'abgegeben, zählt nicht']];
/** Der Stift neben dem Namen: zu welcher Gruppe gehört er? Gilt für alle Jahre und überall, wo Umsatz steht. */
function Edit({ driver, onRole }: { driver: DriverSum; onRole: (d: DriverSum, role: DriverRole) => Promise<void> }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const pick = async (role: DriverRole) => { setBusy(true); setError(false); try { await onRole(driver, role); } catch { setError(true); setBusy(false); } };
  return (
    <div className="border-t border-gray-100 bg-gray-50/70 px-3 py-3 sm:px-5" role="group" aria-label={`${driver.name} zuordnen`}>
      <p className="text-[13px] font-semibold text-gray-900">Wer ist {driver.name}?</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-3">{ROLES.map(([role, label, effect]) => { const on = driver.kind === role; return (
        <button key={role} type="button" aria-pressed={on} disabled={busy || on} onClick={() => pick(role)} className={cn('min-h-[52px] rounded-lg px-3 py-2 text-left text-sm font-semibold ring-1', FOCUS, on ? 'bg-primary-50 text-primary-800 ring-primary-600' : 'bg-white text-gray-900 ring-gray-300 hover:bg-gray-50 disabled:opacity-50')}>{label}<span className="block text-xs font-normal text-gray-600">{effect}</span></button>); })}</div>
      <p role={error ? 'alert' : undefined} className={cn('mt-2 text-xs', error ? 'text-red-700' : 'text-gray-600')}>{error ? 'Speichern fehlgeschlagen.' : 'Gilt für alle Fahrten mit diesem Namen, auch in den Umsatzzahlen im Dashboard.'}</p>
    </div>
  );
}

function Rides({ driver, period, now, onOpenBooking }: { driver: DriverSum; period: string; now: string; onOpenBooking: (id: number) => void }) {
  const [list, setList] = useState<DriverRide[] | null>(null), [error, setError] = useState(false), [all, setAll] = useState(false);
  useEffect(() => { let live = true; adminApi.getRidesOfDriver(period, driver.key).then(l => { if (live) setList(l); }, () => { if (live) setError(true); }); return () => { live = false; }; }, [period, driver.key]);
  if (!list) return <p role={error ? 'alert' : 'status'} className={cn('border-t border-gray-100 bg-gray-50/70 px-5 py-4 text-sm', error ? 'text-red-700' : 'text-gray-600')}>{error ? 'Die Fahrten konnten nicht geladen werden.' : 'Fahrten werden geladen'}</p>;
  // Die Monatssumme gilt immer für den ganzen Monat, auch wenn die Liste noch gekürzt ist
  const full = monthsOf(list), cut = !all && list.length > FIRST + 5;
  return (
    <div className="border-t border-gray-100 bg-gray-50/70 px-3 pb-3 sm:px-5">
      {Array.from(monthsOf(cut ? list.slice(0, FIRST) : list), ([month, rows]) => (
        <div key={month} className="pt-3">
          <p className="flex items-baseline justify-between gap-3 px-1 text-[13px] font-semibold tabular-nums text-gray-700"><span>{monthName(month)}, {rides(full.get(month)!.length)}</span><span>{money(total(full.get(month)!))}</span></p>
          <ul className="mt-1 divide-y divide-gray-100 rounded-xl bg-white px-2 ring-1 ring-gray-200/70">{rows.map((r, i) => {
            // Fährt er bei Hin & Rück nur die Rückfahrt, zählen deren Tag und Richtung
            const back = r.leg === 'back', at = (back && r.back) || r.time, day = (s: string) => dayLabel(s.slice(0, 10), { weekday: 'short', day: '2-digit', month: '2-digit' });
            const look = 'flex w-full items-center gap-3 px-1 py-2 text-left', body = <>
              <span className="w-[72px] shrink-0 text-[13px] tabular-nums text-gray-600">{day(at)}<b className="block text-sm font-bold text-gray-900">{hhmm(at)}</b></span>
              <span className="min-w-0 flex-1"><span className="flex items-center gap-2"><span className="truncate text-sm font-semibold text-gray-900">{r.name || 'Kalender-Fahrt'}</span>{r.leg && <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-700">{back ? 'Rückfahrt' : 'Hinfahrt'}</span>}{at > now && <span className="hidden shrink-0 rounded-full bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-800 sm:inline">steht noch an</span>}</span>
                {(r.from || r.to) && <span className="block text-[13px] text-gray-600 sm:truncate">{place(back ? r.to : r.from)} → {place(back ? r.from : r.to)}{r.roundtrip && !r.leg && ', Hin & Rück'}</span>}
                {back && <span className="block text-[13px] text-gray-600">Hinfahrt am {day(r.time)}</span>}</span>
              <span className="shrink-0 text-right text-sm font-bold tabular-nums text-gray-900">{r.price === null ? <span className="text-xs font-normal text-gray-500">kein Preis</span> : <>{r.estimated && '~'}{money(r.amount)}{r.price - r.amount > 0.01 && <span className="block text-xs font-normal text-gray-500">von {formatPrice(r.price)}</span>}</>}</span>
            </>;
            return <li key={`${r.id}|${r.time}|${i}`}>{r.id !== null ? <button type="button" onClick={() => onOpenBooking(r.id!)} title="Buchung öffnen" className={cn(look, 'rounded-lg hover:bg-gray-50', FOCUS)}>{body}</button> : <div className={look} title="Steht nur im Google Kalender">{body}</div>}</li>;
          })}</ul>
        </div>))}
      {cut && <button type="button" onClick={() => setAll(true)} className={cn('mt-3 h-10 w-full rounded-lg bg-white text-[13px] font-semibold text-primary-700 ring-1 ring-gray-200 hover:bg-gray-100', FOCUS)}>Alle {list.length} Fahrten anzeigen</button>}
    </div>
  );
}

function Group({ title, note, sum, drivers, period, now, empty, onOpenBooking, onRole }: { title: string; note: string; sum: DriverSums['own']; drivers: DriverSum[]; period: string; now: string; empty: string; onOpenBooking: (id: number) => void; onRole: (d: DriverSum, role: DriverRole) => Promise<void> }) {
  const [open, setOpen] = useState<string[]>([]), [edit, setEdit] = useState<string | null>(null), [all, setAll] = useState(false);
  const short = !all && drivers.length > NAMES + 2, top = Math.max(1, ...drivers.map(d => d.sum));
  const facts = [sum.ahead > 0 && `${sum.ahead} davon noch nicht gefahren`, sum.unpriced > 0 && `${sum.unpriced} ohne Preis im Kalender`].filter(Boolean).join(', ');
  return (
    <section aria-label={title} className="border-t border-gray-200">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1 px-3 pb-3 pt-5 sm:px-5">
        <div className="min-w-0"><h4 className="text-[17px] font-bold text-gray-900">{title}</h4><p className="mt-0.5 text-[13px] leading-snug text-gray-600">{note}</p></div>
        <p className="tabular-nums sm:text-right"><span className="text-2xl font-bold tracking-tight text-gray-900">{money(sum.sum)}</span> <span className="text-sm font-semibold text-gray-700">{rides(sum.count)}</span>{facts && <span className="block text-[13px] text-gray-600">{facts}</span>}</p>
      </div>
      {drivers.length ? <ul className="divide-y divide-gray-100 border-t border-gray-100">{(short ? drivers.slice(0, NAMES) : drivers).map(d => {
        const on = open.includes(d.key), editable = d.kind === 'own' || d.kind === 'former' || (d.kind === 'fremd' && d.name !== 'Fremdtaxi');
        return <li key={d.key}>
          <div className={cn('flex items-center pr-1 sm:pr-3', on ? 'bg-primary-50' : 'hover:bg-gray-50')}>
          <button type="button" aria-expanded={on} onClick={() => setOpen(on ? open.filter(k => k !== d.key) : [...open, d.key])} title={d.name === 'Fremdtaxi' ? 'Im Kalender steht nur, dass ein fremdes Taxi fährt' : undefined} className={cn(COLS, 'min-h-[48px] min-w-0 flex-1 py-1.5 text-left text-sm tabular-nums', FOCUS)}>
            <ChevronDown size={18} className={cn('text-gray-500 transition-transform motion-reduce:transition-none', !on && '-rotate-90')} />
            <span className="min-w-0"><span className={cn('block text-[15px] font-semibold leading-snug sm:truncate', d.kind === 'none' || d.kind === 'open' ? 'text-gray-600' : 'text-gray-900')}>{nameOf(d)}</span>{(d.kind === 'former' || d.kind === 'open') && <span className="block text-xs text-gray-500">{d.kind === 'open' ? 'steht noch an' : 'früherer Mitarbeiter'}</span>}</span>
            <span className="hidden h-2.5 sm:block" aria-hidden><span className={cn('block h-full rounded-r', d.kind === 'none' || d.kind === 'open' ? 'bg-gray-300' : 'bg-primary-600')} style={{ width: `${(d.sum / top) * 100}%` }} /></span>
            <span className="whitespace-nowrap text-right text-[13px] text-gray-700 sm:text-sm">{rides(d.count)}</span><span className="whitespace-nowrap text-right text-[13px] font-bold text-gray-900 sm:text-sm">{money(d.sum)}</span>
          </button>
          {editable ? <button type="button" aria-expanded={edit === d.key} onClick={() => setEdit(edit === d.key ? null : d.key)} title="Zuordnung ändern" aria-label={`${d.name} zuordnen`} className={cn('inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-gray-100', FOCUS, edit === d.key ? 'text-primary-700' : 'text-gray-500')}><Pencil size={16} /></button> : <span className="w-10 shrink-0" />}
          </div>
          {edit === d.key && <Edit driver={d} onRole={async (x, role) => { await onRole(x, role); setEdit(null); }} />}
          {on && <Rides driver={d} period={period} now={now} onOpenBooking={onOpenBooking} />}
        </li>;
      })}</ul> : <p className="mx-3 mb-5 rounded-xl bg-gray-50 px-4 py-6 text-center text-sm text-gray-600 sm:mx-5">{empty}</p>}
      {short && <div className="px-3 pb-4 pt-2 sm:px-5"><button type="button" onClick={() => setAll(true)} className={cn('h-10 w-full rounded-lg bg-gray-50 text-[13px] font-semibold text-primary-700 hover:bg-gray-100', FOCUS)}>{plural(drivers.length - NAMES, 'weiteren Namen', 'weitere Namen')} anzeigen</button></div>}
    </section>
  );
}

export default function RidesByDriver({ onOpenBooking }: { onOpenBooking: (id: number) => void }) {
  const now = berlinNowWall(), thisMonth = now.slice(0, 7), lastMonth = shiftMonth(thisMonth, -1);
  /** '' = alles, sonst Jahr „2026“ oder Monat „2026-12“ */
  const [period, setPeriod] = useState(thisMonth), [data, setData] = useState<{ period: string; sums: DriverSums } | null>(null), [error, setError] = useState(false);
  const [shown, setShown] = useState(() => { try { return localStorage.getItem(SHOWN_KEY) !== '0'; } catch { return true; } });
  useEffect(() => {
    if (!shown) return;
    let live = true; setError(false);
    adminApi.getDriverSums(period).then(sums => { if (live) setData({ period, sums }); }, () => { if (live) setError(true); });
    return () => { live = false; };
  }, [period, shown]);
  const setRole = async (d: DriverSum, role: DriverRole) => { await adminApi.setDriverRole(d.name, role); setData({ period, sums: await adminApi.getDriverSums(period) }); };
  const flip = () => { setShown(!shown); try { localStorage.setItem(SHOWN_KEY, shown ? '0' : '1'); } catch { /* nur Komfort */ } };

  const first = data?.sums.first || thisMonth, months: string[] = [];
  for (let m = thisMonth; m >= first && months.length < 240; m = shiftMonth(m, -1)) months.push(m);
  const chip = (id: string, label: string) => <button key={id || 'all'} type="button" aria-pressed={period === id} onClick={() => setPeriod(id)} className={cn('h-9 rounded-lg px-3 text-[13px] font-semibold', FOCUS, period === id ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200')}>{label}</button>;
  const label = !period ? 'insgesamt' : period.length === 4 ? `im Jahr ${period}` : `im ${monthName(period)}`;

  return (
    <Card title="Fahrten nach Fahrer" icon={Users} right={<button type="button" onClick={flip} aria-expanded={shown} className={cn('inline-flex h-9 items-center gap-1 rounded-lg px-2 text-[13px] font-semibold text-primary-600 hover:bg-gray-50', FOCUS)}>{shown ? 'Einklappen' : 'Anzeigen'}<ChevronDown size={16} className={cn('transition-transform motion-reduce:transition-none', shown && 'rotate-180')} /></button>}>
      {shown && <>
        <div className="flex flex-wrap items-center gap-2 px-3 py-4 sm:px-5" role="group" aria-label="Zeitraum">
          {chip(thisMonth, 'Dieser Monat')}{chip(lastMonth, 'Letzter Monat')}
          {Array.from(new Set(months.map(m => m.slice(0, 4)))).map(y => chip(y, y))}{chip('', 'Gesamt')}
          <select aria-label="Monat wählen" value={period.length === 7 ? period : ''} onChange={e => { if (e.target.value) setPeriod(e.target.value); }} className={cn('h-9 rounded-lg border border-gray-300 bg-white px-2 text-[13px] font-semibold text-gray-700', FOCUS)}>
            <option value="">Monat wählen</option>{months.map(m => <option key={m} value={m}>{monthName(m)}</option>)}
          </select>
        </div>
        {error && <p role="alert" className="px-5 pb-4 text-sm text-red-700">Die Fahrten nach Fahrer konnten nicht geladen werden.</p>}
        {data ? <div className={cn(data.period !== period && 'opacity-50')} aria-busy={data.period !== period}>
          <Group key={`own${data.period}`} title="Unsere Fahrer" note={`Unser Umsatz ${data.period === period ? label : ''}, nach Fahrttag`} sum={data.sums.own} period={data.period} now={now} onOpenBooking={onOpenBooking} onRole={setRole}
            drivers={data.sums.drivers.filter(d => d.kind !== 'fremd').sort((a, b) => rank(a) - rank(b))} empty="In diesem Zeitraum gab es keine eigenen Fahrten." />
          <Group key={`given${data.period}`} title="Andere Fahrer" note="Abgegebene Fahrten, zählen nicht zu unserem Umsatz" sum={data.sums.given} period={data.period} now={now} onOpenBooking={onOpenBooking} onRole={setRole}
            drivers={data.sums.drivers.filter(d => d.kind === 'fremd')} empty="In diesem Zeitraum wurde keine Fahrt abgegeben." />
        </div> : !error && <div className="m-5 h-40 animate-pulse rounded-xl bg-gray-50 motion-reduce:animate-none" aria-label="Lädt" />}
      </>}
    </Card>
  );
}
