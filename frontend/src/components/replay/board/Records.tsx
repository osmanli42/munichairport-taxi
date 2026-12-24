'use client';

// Replay → Kayıtlar: huni, izlenecekler, günler, süzgeçler ve kayıt listesi.
import { RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, BookmarkPlus, Check, CheckSquare, Download, Eye, EyeOff, MapPin, Play, Repeat, Search, Star, StickyNote, Trash2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { BTN } from '../../dispo/parts';
import { SWIPE } from '../../bookings/parts';
import { addDays, dayLabel } from '../../dashboard/shared';
import { Board, countBy, dayName, devices, euro, Facet, FACET_NAME, Filters, flag, funnel, hhmm, isFiltered, lostBy, lostValue, matcher, num, pct, periodRange, place, QUEUES, Row, SavedView, SORTS, span, SRC, STAGE, Stage, START, toggle, valueLabel } from './model';
import { CARD, DeviceIcon, Empty, FOCUS, Option, Pop, SrcIcon, StageTag, Strip, TagChip } from './ui';

export type BarProps = { onOwn: (visitor: string, on: boolean) => void; board: Board; rows: Row[]; filters: Filters; setFilters: (f: Filters) => void; onExport: () => void; searchRef: RefObject<HTMLInputElement>; views: SavedView[]; onSaveView: (name: string) => void; onDropView: (name: string) => void; plain?: boolean };
type Props = BarProps & { openAt: (id: string, sec: number, list: Row[]) => void; selected: Set<string>; setSelected: (s: Set<string>) => void; cursor: string | null };

export default function Records(p: Props) {
  const { board, rows, filters, setFilters } = p;
  // Dönemdeki bütün kayıtlar: huni ve kuyruklar kendi filtrelerinden etkilenmesin ki geri dönülebilsin
  const period = useMemo(() => board.rows.filter(matcher({ ...filters, q: '', pick: {}, short: false }, board.today)), [board, filters.period, filters.range]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-4">
      <Ours board={board} onOwn={p.onOwn} />
      <Funnel rows={period} filters={filters} setFilters={setFilters} />
      <Queues rows={period} filters={filters} setFilters={setFilters} openAt={p.openAt} />
      <DayStrip board={board} filters={filters} setFilters={setFilters} />
      <Bar {...p} />
      <List {...p} rows={rows} />
    </div>
  );
}

// ---- Kendi cihazlarımız ------------------------------------------------------------------------

const SEEN = 'replay.board.notours';
function Ours({ board, onOwn }: { board: Board; onOwn: (visitor: string, on: boolean) => void }) {
  const [skip, setSkip] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(SEEN) || '[]'); } catch { return []; } });
  const list = useMemo(() => devices(board.rows).filter(d => !d.own && !d.booked && !skip.includes(d.visitor)).slice(0, 3), [board.rows, skip]);
  const no = (v: string) => { const n = [...skip, v]; setSkip(n); try { localStorage.setItem(SEEN, JSON.stringify(n)); } catch { /* gizli pencere */ } };
  if (!list.length) return null;
  return (
    <section aria-label="Sizin cihazınız mı?" className="rounded-2xl bg-primary-50 px-4 py-3 ring-1 ring-primary-100">
      <p className="text-sm text-primary-900"><b>Bunlar sizin cihazlarınız mı?</b> Çok sık geliyorlar. Kendi denemeleriniz gizlenirse sayılar gerçek müşterileri gösterir.</p>
      <ul className="mt-2 flex flex-wrap gap-2">{list.map(d => <li key={d.visitor} className="flex items-center gap-1 rounded-xl bg-white py-1 pl-3 pr-1 text-sm ring-1 ring-primary-100"><span className="min-w-0 flex-1 text-gray-900"><b className="tabular-nums">{d.visits} ziyaret</b>, {d.name}</span><button type="button" onClick={() => onOwn(d.visitor, true)} className={cn('ml-1 min-h-[36px] shrink-0 whitespace-nowrap rounded-lg bg-primary-600 px-3 font-semibold text-white hover:bg-primary-700', FOCUS)}>Bizim, gizle</button><button type="button" onClick={() => no(d.visitor)} className={cn('min-h-[36px] rounded-lg px-2.5 font-semibold text-gray-700 hover:bg-gray-100', FOCUS)}>Müşteri</button></li>)}</ul>
    </section>
  );
}

// ---- Huni -----------------------------------------------------------------------------------

function Funnel({ rows, filters, setFilters }: { rows: Row[]; filters: Filters; setFilters: (f: Filters) => void }) {
  const f = funnel(rows), gone = lostBy(rows);
  const steps: Array<{ label: string; n: number; from: number; stay: string; left: Stage | null; leftN: number }> = [
    { label: 'Ziyaret', n: f.visits, from: f.visits, stay: '', left: 'landing', leftN: rows.filter(r => r.stage === 'landing').length },
    { label: 'Fiyat gördü', n: f.prices, from: f.visits, stay: 'ziyaretten', left: 'prices', leftN: rows.filter(r => r.stage === 'prices').length },
    { label: 'Formu açtı', n: f.forms, from: f.prices, stay: 'fiyat görenden', left: 'form', leftN: rows.filter(r => r.stage === 'form').length },
    { label: 'Rezervasyon', n: f.booked, from: f.forms, stay: 'form açandan', left: null, leftN: 0 },
  ];
  const pick = filters.pick.stage || [], set = (s: Stage) => setFilters(toggle(filters, 'stage', s, true));
  return (
    <section aria-label="Ziyaretten rezervasyona" className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_250px]">
      <div className={cn(CARD, 'grid grid-cols-2 gap-2 p-2 md:grid-cols-4')}>
        {steps.map((s, i) => {
          const goal = i === 3 ? 'booked' as const : s.left!, on = pick.includes(goal);
          return (
            <button key={s.label} type="button" onClick={() => set(goal)} aria-pressed={on} title={i === 3 ? 'Rezervasyonla biten kayıtları göster' : `${STAGE[goal].label}: bu ${s.leftN} kaydı göster`}
              className={cn('relative flex flex-col overflow-hidden rounded-xl px-3 pb-3 pt-2.5 text-left transition-colors', FOCUS, on ? 'bg-primary-50 ring-2 ring-primary-600' : 'hover:bg-gray-50')}>
              <span className="text-sm font-medium text-gray-600">{s.label}</span>
              <span className="mt-0.5 flex items-baseline gap-2"><b className="text-2xl font-bold tabular-nums text-gray-900">{num(s.n)}</b>{i > 0 && <span className="truncate text-xs text-gray-500"><span className="max-sm:hidden">{s.stay} </span>{pct(s.n, s.from)}</span>}</span>
              <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-gray-100"><i className={cn('block h-full rounded-full', i === 3 ? 'bg-emerald-600' : 'bg-primary-600')} style={{ width: `${f.visits ? Math.max(1, (s.n / f.visits) * 100) : 0}%` }} /></span>
              <span className={cn('mt-2 inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold', i === 3 ? 'bg-sky-50 text-sky-800' : i === 2 ? 'bg-red-100 text-red-800' : i === 1 ? 'bg-amber-100 text-amber-900' : 'bg-gray-100 text-gray-600')}>{i === 3 ? `+ ${f.called} kişi aradı / yazdı` : `${num(s.leftN)} kişi burada çıktı`}</span>
            </button>
          );
        })}
      </div>
      <div className="flex flex-col justify-center rounded-2xl bg-primary-800 px-5 py-4 text-white shadow-sm" title="Fiyatı görüp almayanların gördüğü son fiyat, kişi başına bir kez. Sonradan rezervasyon yapan veya arayan sayılmaz.">
        <span className="text-sm font-medium text-primary-100">Kaçan sipariş değeri</span>
        <b className="mt-0.5 text-3xl font-bold tabular-nums text-gold-400">{euro(gone.value)}</b>
        <span className="mt-1 text-xs text-primary-100">{num(gone.people)} kişinin gördüğü son fiyat</span>
      </div>
    </section>
  );
}

// ---- İzlenecekler -----------------------------------------------------------------------------

const QUEUE_TONE = { bad: 'bg-red-600', warn: 'bg-amber-500', info: 'bg-sky-600' };
function Queues({ rows, filters, setFilters, openAt }: { rows: Row[]; filters: Filters; setFilters: (f: Filters) => void; openAt: Props['openAt'] }) {
  const list = useMemo(() => QUEUES.map(q => { const all = rows.filter(q.match), fresh = all.filter(r => !r.watched); return { ...q, all, fresh, value: lostValue(all) }; }).filter(q => q.all.length), [rows]);
  const on = filters.pick.queue?.[0];
  if (!list.length) return null;
  return (
    <section aria-label="İzlenecekler" className={cn(CARD, 'px-4 py-3')}>
      <div className="mb-2 flex flex-wrap items-baseline gap-x-2"><h2 className="text-base font-bold text-gray-900">İzlenecekler</h2><p className="text-sm text-gray-600">Müşteri kaçırdığın yerler. Kutuya bas: liste süzülür. ▶: hepsini arka arkaya izle.</p></div>
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {list.map(q => (
          <li key={q.key} className={cn('flex items-stretch overflow-hidden rounded-xl transition-shadow', on === q.key ? 'bg-primary-50 ring-2 ring-primary-600' : 'bg-gray-50 ring-1 ring-gray-200/70 hover:shadow-sm')}>
            <button type="button" onClick={() => setFilters(toggle(filters, 'queue', q.key, true))} aria-pressed={on === q.key} title={q.hint} className={cn('flex min-w-0 flex-1 gap-2.5 rounded-xl py-2 pl-3 pr-1 text-left', FOCUS)}>
              <span className={cn('mt-0.5 inline-flex h-7 min-w-[28px] shrink-0 items-center justify-center rounded-lg px-1.5 text-sm font-bold tabular-nums text-white', q.fresh.length ? QUEUE_TONE[q.tone] : 'bg-gray-400')}>{num(q.fresh.length)}</span>
              <span className="min-w-0"><span className="block text-sm font-semibold leading-snug text-gray-900">{q.label}</span><span className="block text-xs text-gray-600">{q.fresh.length ? '' : 'hepsi izlendi · '}{q.value ? `${euro(q.value)} kaçtı` : q.hint}</span></span>
            </button>
            <button type="button" onClick={() => { const l = q.fresh.length ? q.fresh : q.all; openAt(l[0].id, 0, l); }} aria-label={`${q.label}: ${q.fresh.length || q.all.length} kaydı arka arkaya izle`} title="Arka arkaya izle" className={cn('m-1.5 inline-flex w-9 shrink-0 items-center justify-center rounded-lg text-primary-700 hover:bg-primary-600 hover:text-white', FOCUS)}><Play size={16} fill="currentColor" aria-hidden /></button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- Günler (tek günde saatler) ------------------------------------------------------------------

const STACK: Array<[Stage, string]> = [['booked', '#059669'], ['called', '#0284c7'], ['form', '#dc2626'], ['prices', '#e0a100'], ['landing', '#d5dce6']];
function DayStrip({ board, filters, setFilters }: { board: Board; filters: Filters; setFilters: (f: Filters) => void }) {
  const [a, z] = periodRange(filters.period, board.today), one = a === z, anchor = useRef<string | null>(null);
  const cols = useMemo(() => {
    const all = board.rows.filter(matcher({ ...filters, range: null }, board.today, one ? 'slot' : 'range')), from = a === '0000-00-00' ? (all.length ? all[all.length - 1].day : board.today) : a, keys: string[] = [];
    if (one) for (let h = 0; h < 24; h++) keys.push(String(h)); else for (let d = from; d <= z && keys.length < 400; d = addDays(d, 1)) keys.push(d);
    const by = new Map<string, Record<Stage, number>>(keys.map(k => [k, { booked: 0, called: 0, form: 0, prices: 0, landing: 0 }]));
    for (const r of all) { const c = by.get(one ? String(r.hour) : r.day); if (c) c[r.stage]++; }
    return keys.map(k => ({ key: k, by: by.get(k)!, n: Object.values(by.get(k)!).reduce((x, y) => x + y, 0) }));
  }, [board, filters, a, z, one]);
  const max = Math.max(1, ...cols.map(c => c.n)), wd = one ? new Date(`${a}T12:00:00Z`).getUTCDay() : 0;
  const isOn = (k: string) => (one ? !!filters.pick.slot?.includes(`${wd}-${k}`) : !!filters.range && k >= filters.range[0] && k <= filters.range[1]);
  const any = one ? !!filters.pick.slot?.length : !!filters.range;
  const press = (k: string, shift: boolean) => {
    if (one) return setFilters(toggle(filters, 'slot', `${wd}-${k}`, !shift));
    if (shift && anchor.current) { const [x, y] = [anchor.current, k].sort(); return setFilters({ ...filters, range: [x, y] }); }
    anchor.current = k; setFilters({ ...filters, range: filters.range && filters.range[0] === k && filters.range[1] === k ? null : [k, k] });
  };
  return (
    <section aria-label={one ? 'Saatlere göre kayıtlar' : 'Günlere göre kayıtlar'} className={cn(CARD, 'px-4 pb-2 pt-3')}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600">
        <h2 className="text-sm font-bold text-gray-900">{one ? `${dayName(a, board.today)}, saat saat` : 'Gün gün'}</h2>
        {STACK.map(([s, c]) => <span key={s} className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: c }} aria-hidden />{STAGE[s].label}</span>)}
        {any ? <button type="button" onClick={() => setFilters(one ? { ...filters, pick: { ...filters.pick, slot: undefined } } : { ...filters, range: null })} className={cn('ml-auto rounded-md px-2 py-1 font-semibold text-primary-700 hover:bg-primary-50', FOCUS)}>Seçimi kaldır</button> : <span className="ml-auto hidden sm:block">Tıkla: seç. Shift + tıkla: aralık</span>}
      </div>
      <div className={cn('mt-2 flex h-24 items-end gap-[3px]', SWIPE, cols.length > 45 && 'gap-px')}>
        {cols.map(c => (
          <button key={c.key} type="button" onClick={e => press(c.key, e.shiftKey)} aria-pressed={isOn(c.key)} aria-label={`${one ? `Saat ${c.key}` : dayName(c.key, board.today)}: ${c.n} kayıt, ${c.by.booked} rezervasyon`}
            title={`${one ? `${c.key.padStart(2, '0')}:00` : dayName(c.key, board.today)}\n${c.n} kayıt · ${c.by.booked} rezervasyon · ${c.by.form} formda bıraktı`}
            className={cn('group flex h-full min-w-[4px] flex-1 flex-col justify-end rounded-t-md', FOCUS, any && !isOn(c.key) && 'opacity-35', !one && [0, 6].includes(new Date(`${c.key}T12:00:00Z`).getUTCDay()) && 'bg-gray-50')}>
            <span className="flex flex-col overflow-hidden rounded-t-md transition-transform group-hover:brightness-95" style={{ height: `${(c.n / max) * 76}%` }}>{STACK.map(([s, col]) => c.by[s] > 0 && <i key={s} style={{ flexGrow: c.by[s], background: col }} className="min-h-[1px] w-full" />)}</span>
            <span className={cn('relative z-[1] mt-1 flex h-4 justify-center whitespace-nowrap text-[11px] leading-4 tabular-nums', isOn(c.key) || c.key === board.today ? 'font-bold text-primary-700' : 'text-gray-500')}>{one ? (Number(c.key) % 3 === 0 ? c.key : '') : cols.length <= 31 || c.key.endsWith('-01') ? dayLabel(c.key, { day: '2-digit', ...(c.key.endsWith('-01') ? { month: '2-digit' } : {}) }) : ''}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

// ---- Süzgeç çubuğu ----------------------------------------------------------------------------------

const MAIN: Facet[] = ['stage', 'why', 'spot', 'src', 'tag', 'mark'], MORE: Facet[] = ['person', 'device', 'band', 'route', 'vehicle', 'campaign', 'keyword', 'landing', 'country', 'lang', 'browser', 'variant', 'site'];
function FacetOptions({ facet, board, filters, setFilters, limit = 14 }: { facet: Facet; board: Board; filters: Filters; setFilters: (f: Filters) => void; limit?: number }) {
  const list = useMemo(() => countBy(board.rows.filter(matcher(filters, board.today, facet)), facet), [board, filters, facet]), on = filters.pick[facet] || [];
  const extra = on.filter(v => !list.some(c => c.value === v)).map(value => ({ value, n: 0 }));
  if (!list.length && !extra.length) return <p className="px-2 py-3 text-sm text-gray-500">{facet === 'tag' ? 'Henüz etiketli kayıt yok. Oynatıcıda 1–9 tuşlarıyla etiketlersin.' : 'Bu seçimde değer yok'}</p>;
  return <>{[...extra, ...list.slice(0, limit)].map(c => <Option key={c.value} on={on.includes(c.value)} label={valueLabel(facet, c.value, board)} n={c.n} onClick={() => setFilters(toggle(filters, facet, c.value))} />)}</>;
}

export function Bar({ board, rows, filters, setFilters, searchRef, onExport, views, onSaveView, onDropView, plain }: BarProps) {
  const [text, setText] = useState(filters.q), [naming, setNaming] = useState<string | null>(null), live = useRef({ filters, setFilters }); live.current = { filters, setFilters };
  useEffect(() => { setText(t => (t.trim() === filters.q ? t : filters.q)); }, [filters.q]);
  useEffect(() => { if (text.trim() === live.current.filters.q) return; const t = setTimeout(() => live.current.setFilters({ ...live.current.filters, q: text.trim() }), 200); return () => clearTimeout(t); }, [text]);
  const chips = (Object.entries(filters.pick) as Array<[Facet, string[]]>).flatMap(([f, vs]) => (vs || []).map(v => ({ f, v }))), more = MORE.reduce((n, f) => n + (filters.pick[f]?.length || 0), 0);
  return (
    <section aria-label="Süzgeçler" className={CARD}>
      <div className="flex flex-wrap items-center gap-2 p-3">
        <label className="relative min-w-[220px] flex-1 basis-[260px]">
          <span className="sr-only">Kayıtlarda ara</span><Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden />
          <input ref={searchRef} type="search" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { if (text) setText(''); else e.currentTarget.blur(); } }} placeholder="Adres, şehir, kampanya, rezervasyon no, «Telefon alanında» …"
            className={cn('min-h-[44px] w-full rounded-lg border bg-white pl-9 pr-9 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 [&::-webkit-search-cancel-button]:hidden', text ? 'border-primary-500' : 'border-gray-300')} />
          {text ? <button type="button" onClick={() => setText('')} aria-label="Aramayı temizle" className={cn('absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-gray-500 hover:bg-gray-100', FOCUS)}><X size={15} /></button> : <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded border border-gray-300 px-1.5 text-xs text-gray-500 sm:block">/</kbd>}
        </label>
        {MAIN.map(f => <Pop key={f} label={FACET_NAME[f]} count={filters.pick[f]?.length} wide={false}>{() => <FacetOptions facet={f} board={board} filters={filters} setFilters={setFilters} limit={30} />}</Pop>)}
        <Pop label="Daha fazla" count={more} wide align="right">{() => <div className="grid gap-x-3 gap-y-2 sm:grid-cols-2">{MORE.map(f => <div key={f}><p className="px-2 pb-0.5 pt-1 text-xs font-bold text-gray-600">{FACET_NAME[f]}</p><FacetOptions facet={f} board={board} filters={filters} setFilters={setFilters} limit={5} /></div>)}</div>}</Pop>
        <Pop label={<BookmarkPlus size={16} aria-label="Görünümler" />} align="right">{close => (
          <div className="p-1">
            <p className="px-1 pb-1 text-xs font-bold text-gray-600">Kayıtlı görünümler</p>
            {views.map(v => <div key={v.name} className="flex items-center"><button type="button" onClick={() => { setFilters({ ...START, ...v.filters }); close(); }} className={cn('min-h-[36px] flex-1 truncate rounded-lg px-2 text-left text-sm font-medium text-gray-900 hover:bg-gray-50', FOCUS)}>{v.name}</button><button type="button" onClick={() => onDropView(v.name)} aria-label={`${v.name} görünümünü sil`} className={cn('rounded-lg p-2 text-gray-500 hover:bg-gray-100', FOCUS)}><X size={14} /></button></div>)}
            {!views.length && <p className="px-1 pb-2 text-sm text-gray-600">Sık baktığın süzgeci bir adla sakla, tek tıkla geri gelsin.</p>}
            <form onSubmit={e => { e.preventDefault(); if (naming?.trim()) { onSaveView(naming.trim()); setNaming(null); close(); } }} className="mt-1 flex gap-1.5 border-t border-gray-100 pt-2"><input value={naming ?? ''} onChange={e => setNaming(e.target.value)} maxLength={40} placeholder="Şu anki görünüme ad ver" aria-label="Görünüm adı" className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-gray-300 px-2 text-sm focus:border-primary-500 focus:outline-none" /><button type="submit" disabled={!naming?.trim()} className={BTN.main}>Sakla</button></form>
          </div>)}</Pop>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 px-3 py-2">
        <p className="text-sm text-gray-700" aria-live="polite"><b className="font-bold tabular-nums text-gray-900">{num(rows.length)}</b> kayıt{lostValue(rows) > 0 && <> · <b className="font-semibold text-gray-900">{euro(lostValue(rows))}</b> kaçtı</>}</p>
        {filters.range && <Chip label={filters.range[0] === filters.range[1] ? dayName(filters.range[0], board.today) : `${dayLabel(filters.range[0], { day: '2-digit', month: '2-digit' })} – ${dayLabel(filters.range[1], { day: '2-digit', month: '2-digit' })}`} onDrop={() => setFilters({ ...filters, range: null })} />}
        {chips.map(c => <Chip key={`${c.f}${c.v}`} name={FACET_NAME[c.f]} label={valueLabel(c.f, c.v, board)} onDrop={() => setFilters(toggle(filters, c.f, c.v))} />)}
        {isFiltered(filters) && <button type="button" onClick={() => setFilters({ ...START, period: filters.period, sort: filters.sort, short: filters.short })} className={cn('rounded-md px-2 py-1 text-sm font-semibold text-primary-700 hover:bg-primary-50', FOCUS)}>Hepsini kaldır</button>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={filters.short} onChange={e => setFilters({ ...filters, short: e.target.checked })} className="h-4 w-4 accent-primary-600" />10 sn altını gizle</label>
          {!plain && <label className="text-sm text-gray-700"><span className="sr-only">Sıralama</span><select value={filters.sort} onChange={e => setFilters({ ...filters, sort: e.target.value as Filters['sort'] })} className="min-h-[36px] rounded-lg border border-gray-300 bg-white px-2 text-sm font-semibold text-gray-800 focus:border-primary-500 focus:outline-none">{SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>}
          <button type="button" onClick={onExport} disabled={!rows.length} aria-label="Listeyi Excel tablosu (CSV) olarak indir" title="Excel tablosu (CSV)" className={cn(BTN.icon, 'h-9 w-9')}><Download size={15} /></button>
        </div>
      </div>
    </section>
  );
}
const Chip = ({ name, label, onDrop }: { name?: string; label: string; onDrop: () => void }) => <button type="button" onClick={onDrop} aria-label={`${label} süzgecini kaldır`} className={cn('inline-flex max-w-full items-center gap-1 rounded-full bg-primary-50 py-1 pl-2.5 pr-1.5 text-xs font-semibold text-primary-800 hover:bg-primary-100', FOCUS)}>{name && <span className="font-normal text-primary-700">{name}:</span>}<span className="truncate">{label}</span><X size={13} className="shrink-0" aria-hidden /></button>;

// ---- Liste --------------------------------------------------------------------------------------------

const PAGE = 50;
function List({ board, rows, filters, setFilters, openAt, selected, setSelected, cursor }: Props) {
  const [shown, setShown] = useState(PAGE), more = useRef<HTMLDivElement>(null), last = useRef<number | null>(null);
  useEffect(() => { setShown(PAGE); }, [filters]);
  useEffect(() => {
    const el = more.current;
    if (!el) return;
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) setShown(n => n + PAGE); }, { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [shown, rows]);
  const page = rows.slice(0, shown), byDay = filters.sort === 'new', all = rows.length > 0 && rows.every(r => selected.has(r.id));
  const days = useMemo(() => { const m = new Map<string, { n: number; booked: number }>(); for (const r of rows) { const d = m.get(r.day) || { n: 0, booked: 0 }; d.n++; if (r.stage === 'booked') d.booked++; m.set(r.day, d); } return m; }, [rows]);
  const check = (i: number, shift: boolean) => {
    const next = new Set(selected), on = !next.has(rows[i].id), [a, b] = shift && last.current !== null ? [Math.min(last.current, i), Math.max(last.current, i)] : [i, i];
    for (let n = a; n <= b; n++) if (on) next.add(rows[n].id); else next.delete(rows[n].id);
    last.current = i; setSelected(next);
  };
  if (!rows.length) return <section className={CARD}><Empty title="Bu seçime uyan kayıt yok">{isFiltered(filters) ? <button type="button" onClick={() => setFilters({ ...START, period: filters.period, short: filters.short })} className={cn(BTN.plain, 'mt-3')}>Süzgeçleri kaldır</button> : filters.short ? 'Kısa ziyaretler gizli. „10 sn altını gizle“ işaretini kaldırabilirsin.' : 'Dönemi genişletmeyi dene.'}</Empty></section>;
  return (
    <section aria-label="Kayıtlar" className={cn(CARD, 'overflow-clip')}>
      <div className="flex items-center gap-3 border-b border-gray-100 px-4 py-2 text-xs text-gray-600">
        <input type="checkbox" checked={all} onChange={() => setSelected(all ? new Set() : new Set(rows.slice(0, 1000).map(r => r.id)))} aria-label="Hepsini seç" className="h-4 w-4 accent-primary-600" />
        <span>Satıra tıkla: izle. Film şeridine tıkla: o saniyeden başlat.</span>
        <span className="ml-auto hidden gap-3 lg:flex">{([['home', 'Ana sayfa', '#94a3b8'], ['prices', 'Fiyat', '#e0a100'], ['form', 'Form', '#2b6cb0'], ['page', 'Diğer', '#cbd5e1']] as const).map(([k, l, c]) => <span key={k} className="inline-flex items-center gap-1.5"><i className="h-2 w-3 rounded-sm" style={{ background: c }} aria-hidden />{l}</span>)}</span>
      </div>
      <ul>
        {page.map((r, i) => {
          const head = byDay && r.day !== rows[i - 1]?.day, d = days.get(r.day);
          return (
            <li key={r.id}>
              {head && <h3 className="flex items-baseline gap-2 border-y border-gray-100 bg-gray-50 px-4 py-1.5 text-sm font-bold text-gray-900 first:border-t-0">{dayName(r.day, board.today)}<span className="text-xs font-normal text-gray-600">{d!.n} kayıt{d!.booked ? `, ${d!.booked} rezervasyon` : ''}</span></h3>}
              <Line r={r} board={board} byDay={byDay} on={selected.has(r.id)} current={cursor === r.id} onCheck={shift => check(i, shift)} onOpen={sec => openAt(r.id, sec, rows)} />
            </li>
          );
        })}
      </ul>
      {shown < rows.length && <div ref={more} className="px-4 py-3 text-center text-sm text-gray-600">{num(rows.length - shown)} kayıt daha yükleniyor…</div>}
    </section>
  );
}

function Line({ r, board, byDay, on, current, onCheck, onOpen }: { r: Row; board: Board; byDay: boolean; on: boolean; current: boolean; onCheck: (shift: boolean) => void; onOpen: (sec: number) => void }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => { if (current) el.current?.scrollIntoView({ block: 'nearest' }); }, [current]);
  const bad = r.errors.filter(e => !e.minor && e.t !== 'rule'), tags = r.tags.map(t => board.tags.find(d => d.id === t)).filter(Boolean) as Board['tags'];
  return (
    <div ref={el} onClick={() => onOpen(0)} className={cn('group grid scroll-mb-28 scroll-mt-28 cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-b border-gray-100 px-4 py-2.5 transition-colors lg:grid-cols-[auto_84px_minmax(0,1fr)_minmax(170px,23%)_auto]', on ? 'bg-primary-50' : 'hover:bg-gray-50', current && 'shadow-[inset_3px_0_0] shadow-primary-600')}>
      <input type="checkbox" checked={on} onClick={e => { e.stopPropagation(); onCheck(e.shiftKey); }} onChange={() => undefined} aria-label={`${hhmm(r.at)} kaydını seç`} className="h-4 w-4 self-start accent-primary-600 max-lg:mt-1 lg:self-center" />
      <div className="hidden leading-tight lg:block">
        <span className="flex items-center gap-1 text-sm font-bold tabular-nums text-gray-900">{hhmm(r.at)}{!r.watched && <i className="h-1.5 w-1.5 rounded-full bg-primary-600" title="Henüz izlenmedi" />}</span>
        <span className="text-xs tabular-nums text-gray-600">{byDay ? span(r.dur) : `${dayLabel(r.day, { day: '2-digit', month: '2-digit' })} · ${span(r.dur)}`}</span>
      </div>
      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-xs font-bold tabular-nums text-gray-700 lg:hidden">{byDay ? '' : `${dayLabel(r.day, { day: '2-digit', month: '2-digit' })} `}{hhmm(r.at)}</span>
          <span className={cn('min-w-0 max-w-full truncate text-sm font-semibold', r.trip ? 'text-gray-900' : 'text-gray-600')}>{r.trip ? `${place(r.trip.from)} → ${place(r.trip.to)}` : 'Yolculuk aramadı'}</span>
          {r.price !== null && <b className="shrink-0 rounded-md bg-gold-100 px-1.5 text-sm font-bold tabular-nums text-primary-900" title="Müşterinin gördüğü fiyat">{euro(r.price)}</b>}
          {r.star && <Star size={14} className="shrink-0 text-gold-500" fill="currentColor" aria-label="Yıldızlı" />}
          {(r.note || r.notes > 0) && <StickyNote size={14} className="shrink-0 text-gray-500" aria-label="Notu var" />}
          {r.visits > 1 && <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-violet-100 px-1.5 py-0.5 text-xs font-semibold text-violet-800" title={`Bu cihazdan toplam ${r.visits} ziyaret${r.before ? ', daha önce rezervasyon yapmış' : ''}`}><Repeat size={11} aria-hidden />{r.visits}{r.before ? ' · müşterimiz' : ''}</span>}
          {tags.map(t => <TagChip key={t.id} tag={t} />)}
        </div>
        <Place r={r} />
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2.5 text-xs text-gray-600">
          <span className="inline-flex items-center gap-1"><DeviceIcon device={r.device} size={13} />{r.city || 'Şehir yok'}{r.country && r.country !== 'DE' ? ` ${flag(r.country)}` : ''}</span>
          <span className={cn('inline-flex min-w-0 items-center gap-1', r.src === 'ads' && 'font-semibold text-primary-700')}><SrcIcon src={r.src} /><span className="truncate">{r.src === 'ads' ? `${SRC.ads}${r.keyword ? `: ${r.keyword}` : r.campaign && !/^\d+$/.test(r.campaign) ? `: ${r.campaign}` : ''}` : r.from}</span></span>
          {r.site === 'fmt' && <span className="rounded bg-gray-100 px-1 font-semibold text-gray-700" title="flughafen-muenchen-taxi.de">fmt</span>}
          <span className="lg:hidden">{span(r.dur)}</span>
          {bad.length > 0 && <span className="inline-flex min-w-0 items-center gap-1 font-medium text-red-700"><AlertTriangle size={12} className="shrink-0" aria-hidden /><span className="truncate">{bad[bad.length - 1].label}{bad.length > 1 ? ` (+${bad.length - 1})` : ''}</span></span>}
        </div>
      </div>
      <div className="max-lg:col-span-2 max-lg:col-start-2 max-lg:row-start-2"><Strip r={r} onSeek={onOpen} /></div>
      <div className="flex items-center gap-2 self-start lg:w-[176px] lg:justify-end lg:self-center">
        <StageTag stage={r.stage} className="max-sm:hidden" />
        <button type="button" onClick={e => { e.stopPropagation(); onOpen(0); }} aria-label={`${hhmm(r.at)} kaydını izle`} className={cn('inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors', FOCUS, r.watched ? 'bg-gray-100 text-gray-600 group-hover:bg-primary-600 group-hover:text-white' : 'bg-primary-600 text-white group-hover:bg-primary-700')}><Play size={15} fill="currentColor" className="ml-0.5" aria-hidden /></button>
      </div>
    </div>
  );
}

/** Tam olarak nerede bıraktı; rezervasyonda sonucu */
function Place({ r }: { r: Row }) {
  if (r.booking) return <p className="mt-0.5 truncate text-sm font-medium text-emerald-800"><Check size={14} className="mr-1 inline" aria-hidden />{r.booking.no} · {r.booking.name} · {euro(r.booking.price)}{r.match === 'visitor' ? ' (aynı cihazdan)' : ''}</p>;
  if (!r.left) return null;
  const l = r.left;
  return (
    <p className="mt-0.5 flex min-w-0 items-start gap-1 text-sm text-gray-800"><MapPin size={14} className="mt-0.5 shrink-0 text-gray-500" aria-hidden />
      <span className="min-w-0"><b className="font-semibold">{l.page}</b>, {l.spot}{l.afterPrice !== null && r.stage !== 'landing' ? <span className="text-gray-600"> · fiyattan {span(l.afterPrice)} sonra çıktı</span> : l.stay > 0 && <span className="text-gray-600"> · {span(l.stay)} kaldı</span>}{r.later && <span className="font-semibold text-emerald-700"> · sonra rezervasyon yaptı ({r.later.no})</span>}</span>
    </p>
  );
}

// ---- Toplu işlem -----------------------------------------------------------------------------------------

const act = 'inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-sm font-semibold text-white transition-colors hover:bg-white/15 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400';
export function Bulk({ list, board, onPlay, onMark, onTag, onDelete, onExport, onClear }: { list: Row[]; board: Board; onPlay: () => void; onMark: (m: { watched?: boolean; starred?: boolean }) => void; onTag: (tag: number, on: boolean) => void; onDelete: () => void; onExport: () => void; onClear: () => void }) {
  const [mode, setMode] = useState<'tags' | 'delete' | null>(null), seen = list.every(r => r.watched), stars = list.filter(r => r.star).length, booked = list.filter(r => r.stage === 'booked').length;
  return (
    <div role="region" aria-label="Seçilen kayıtlar" className="fixed inset-x-3 bottom-4 z-[42] mx-auto max-w-fit animate-slide-up rounded-2xl bg-primary-800 text-white shadow-2xl motion-reduce:animate-none lg:left-[224px]">
      {mode === 'tags' && <div className="flex max-w-2xl flex-wrap gap-1.5 border-b border-white/15 px-3 py-3">{board.tags.map(t => { const all = list.every(r => r.tags.includes(t.id)); return <button key={t.id} type="button" onClick={() => onTag(t.id, !all)} aria-pressed={all} className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400"><TagChip tag={t} className={cn('px-2 py-1.5 text-sm', all && 'ring-2 ring-gold-400')} /></button>; })}{!board.tags.length && <p className="text-sm">Ayarlar sekmesinden etiket ekleyebilirsin.</p>}</div>}
      {mode === 'delete' && <div className="border-b border-white/15 px-4 py-3 text-sm"><p className="font-semibold">{list.length} kayıt kalıcı olarak silinsin mi?</p><p className="mt-1 text-primary-100">Geri alınamaz.{stars ? ` ${stars} tanesi yıldızlı.` : ''}{booked ? ` ${booked} tanesi rezervasyonla bitti.` : ''} Rezervasyonların kendisi silinmez.</p><div className="mt-2 flex gap-2"><button type="button" onClick={() => { setMode(null); onDelete(); }} className={cn(act, 'bg-red-600 hover:bg-red-500')}>Evet, sil</button><button type="button" autoFocus onClick={() => setMode(null)} className={act}>Vazgeç</button></div></div>}
      <div className={cn('flex max-w-full items-center gap-1 p-2', SWIPE)}>
        <p className="shrink-0 whitespace-nowrap px-2 text-sm leading-tight"><b className="font-bold text-gold-400">{list.length} seçili</b><span className="block text-xs text-primary-100">{lostValue(list) ? `${euro(lostValue(list))} kaçtı` : 'kayıt'}</span></p>
        <button type="button" onClick={onPlay} className={cn(act, 'bg-gold-400 text-primary-900 hover:bg-gold-300')}><Play size={15} fill="currentColor" aria-hidden />Arka arkaya izle</button>
        <button type="button" onClick={() => onMark({ watched: !seen })} className={act}>{seen ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}{seen ? 'İzlenmedi yap' : 'İzlendi yap'}</button>
        <button type="button" onClick={() => onMark({ starred: stars < list.length })} className={act}><Star size={15} fill={stars === list.length ? 'currentColor' : 'none'} aria-hidden />{stars === list.length ? 'Yıldızı kaldır' : 'Yıldızla'}</button>
        <button type="button" aria-expanded={mode === 'tags'} onClick={() => setMode(m => (m === 'tags' ? null : 'tags'))} className={act}><CheckSquare size={15} aria-hidden />Etiketle</button>
        <button type="button" onClick={onExport} aria-label="Seçilenleri CSV olarak indir" title="Excel tablosu (CSV)" className={act}><Download size={15} /></button>
        <button type="button" aria-expanded={mode === 'delete'} onClick={() => setMode(m => (m === 'delete' ? null : 'delete'))} aria-label="Seçilenleri sil" title="Sil" className={act}><Trash2 size={15} /></button>
        <button type="button" onClick={onClear} aria-label="Seçimi kaldır" className={act}><X size={16} /></button>
      </div>
    </div>
  );
}
