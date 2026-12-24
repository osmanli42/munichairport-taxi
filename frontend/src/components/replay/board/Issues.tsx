'use client';

// Replay → Sorunlar: aynı sorunu yaşayanlar tek satırda; kaç kişi, ne kadar kaçtı, hangi cihaz, çözüldü mü.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, EyeOff, Play, RotateCcw, Undo2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { BTN } from '../../dispo/parts';
import { Segmented } from '../../bookings/parts';
import { addDays } from '../../dashboard/shared';
import { Board, clock, countBy, dayName, deviceName, ErrorType, euro, Issue, issuesOf, num, pct, periodRange, Period, place, Row, STEP, valueLabel, when } from './model';
import { CARD, DeviceIcon, Empty, FOCUS, StageTag } from './ui';

const TYPE: Record<ErrorType, { label: string; tone: string }> = {
  js: { label: 'Site hatası', tone: 'bg-red-100 text-red-800' }, api: { label: 'Sunucu hatası', tone: 'bg-red-100 text-red-800' }, rage: { label: 'Tepki yok', tone: 'bg-rose-100 text-rose-900' }, dead: { label: 'Tepki yok', tone: 'bg-rose-100 text-rose-900' },
  address: { label: 'Adres', tone: 'bg-orange-100 text-orange-900' }, field: { label: 'Form alanı', tone: 'bg-orange-100 text-orange-900' }, rule: { label: 'Site kuralı', tone: 'bg-violet-100 text-violet-900' },
};
type View = 'open' | 'done' | 'ignored' | 'rule';
type Props = { board: Board; rows: Row[]; period: Period; focus: string | null; openAt: (id: string, sec: number, list: Row[], starts?: Record<string, number>) => void; onStatus: (key: string, status: 'open' | 'done' | 'ignored') => void; onList: (key: string) => void };

export default function Issues({ board, rows, period, focus, openAt, onStatus, onList }: Props) {
  const all = useMemo(() => issuesOf(rows, board.issues), [rows, board.issues]), [view, setView] = useState<View>('open'), [open, setOpen] = useState<string | null>(focus);
  const lists: Record<View, Issue[]> = useMemo(() => ({ open: all.filter(i => i.t !== 'rule' && (i.state === 'open' || i.state === 'back')), done: all.filter(i => i.t !== 'rule' && i.state === 'done'), ignored: all.filter(i => i.t !== 'rule' && i.state === 'ignored'), rule: all.filter(i => i.t === 'rule') }), [all]);
  useEffect(() => { if (focus) { setOpen(focus); setView('open'); } }, [focus]);
  const list = lists[view], hit = useMemo(() => new Set(lists.open.flatMap(i => i.rows.map(r => r.id))).size, [lists.open]), days = useMemo(() => {
    const [a, z] = periodRange(period, board.today), out: string[] = [], from = a < addDays(z, -29) ? addDays(z, -29) : a;
    for (let d = from; d <= z; d = addDays(d, 1)) out.push(d);
    return out;
  }, [period, board.today]);
  return (
    <div className="space-y-4">
      <div className={cn(CARD, 'flex flex-wrap items-center gap-x-6 gap-y-3 p-4')}>
        <p className="min-w-0 flex-1 text-sm text-gray-700"><b className="text-base text-gray-900">{num(hit)} ziyaretçi</b> bu dönemde bir sorun yaşadı{rows.length ? ` (${pct(hit, rows.length)})` : ''}. Düzelttiğin sorunu «Çözüldü» yap: yeniden görülürse kendiliğinden listeye geri gelir.</p>
        <Segmented value={view} onChange={setView} label="Sorun durumu" options={[['open', `Açık ${lists.open.length}`], ['done', `Çözüldü ${lists.done.length}`], ['ignored', `Yoksayılan ${lists.ignored.length}`], ['rule', `Site kuralları ${lists.rule.length}`]]} />
      </div>
      {view === 'rule' && <p className="px-1 text-sm text-gray-700">Bunlar hata değil: site bilerek izin vermedi. Kaç kişinin geri çevrildiğini gösterir.</p>}
      {!list.length ? <div className={CARD}><Empty title={view === 'open' ? 'Bu dönemde açık sorun yok' : 'Burada bir şey yok'} /></div> : (
        <ul className="space-y-2">{list.map(i => <Item key={i.key} i={i} days={days} board={board} open={open === i.key} onToggle={() => setOpen(o => (o === i.key ? null : i.key))} openAt={openAt} onStatus={onStatus} onList={onList} />)}</ul>
      )}
    </div>
  );
}

function Item({ i, days, board, open, onToggle, openAt, onStatus, onList }: { i: Issue; days: string[]; board: Board; open: boolean; onToggle: () => void } & Pick<Props, 'openAt' | 'onStatus' | 'onList'>) {
  const el = useRef<HTMLLIElement>(null), first = useRef(open), daily = days.map(d => i.rows.filter(r => r.day === d).length), max = Math.max(1, ...daily);
  useEffect(() => { if (first.current) el.current?.scrollIntoView({ block: 'center' }); }, []);
  const dev = countBy(i.rows, 'device')[0], br = countBy(i.rows, 'browser')[0], left = i.rows.filter(r => r.stage !== 'booked').length;
  return (
    <li ref={el} className={cn(CARD, 'overflow-clip')}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3 pl-4">
        <button type="button" onClick={onToggle} aria-expanded={open} className={cn('flex min-w-0 flex-1 basis-[280px] items-start gap-3 rounded-lg text-left', FOCUS)}>
          <span className="w-12 shrink-0 text-center"><b className="block text-2xl font-bold leading-7 tabular-nums text-gray-900">{num(i.rows.length)}</b><span className="text-xs text-gray-600">kişi</span></span>
          <span className="min-w-0"><span className="flex flex-wrap items-center gap-1.5"><span className={cn('rounded-md px-1.5 py-0.5 text-xs font-semibold', TYPE[i.t].tone)}>{TYPE[i.t].label}</span><span className="text-xs text-gray-600">{STEP[i.step].label}</span>{i.state === 'back' && <span className="rounded-md bg-red-600 px-1.5 py-0.5 text-xs font-bold text-white">Geri geldi</span>}</span>
            <span className="mt-0.5 block font-semibold leading-snug text-gray-900">{i.label}</span>
            <span className="block text-xs text-gray-600">son: {when(i.last, board.today)}{dev && i.rows.length > 2 ? `, ${pct(dev.n, i.rows.length)} ${valueLabel('device', dev.value).toLowerCase()}` : ''}{br && i.rows.length > 2 ? `, ${pct(br.n, i.rows.length)} ${br.value}` : ''}</span></span>
        </button>
        {days.length > 1 && <span className="hidden h-9 w-[150px] shrink-0 items-end gap-px md:flex" role="img" aria-label={`Günlere göre: ${daily.join(', ')}`}>{daily.map((n, k) => <i key={days[k]} title={`${dayName(days[k], board.today)}: ${n} kişi`} className={cn('flex-1 rounded-t-sm', n ? 'bg-red-600' : 'bg-gray-200')} style={{ height: n ? `${Math.max(12, (n / max) * 100)}%` : 2 }} />)}</span>}
        <span className="w-[110px] shrink-0 text-right text-sm"><b className="block tabular-nums text-gray-900">{i.lost ? euro(i.lost) : '–'}</b><span className="text-xs text-gray-600">{pct(left, i.rows.length)} almadı</span></span>
        <span className="flex shrink-0 items-center gap-1.5">
          <button type="button" onClick={() => openAt(i.rows[0].id, 0, i.rows, i.at)} className={BTN.main} title="Kayıtlar sorunun yaşandığı andan başlar"><Play size={14} fill="currentColor" aria-hidden />İzle</button>
          {i.t !== 'rule' && (i.state === 'open' || i.state === 'back' ? <><button type="button" onClick={() => onStatus(i.key, 'done')} className={BTN.plain}><Check size={15} aria-hidden />Çözüldü</button><button type="button" onClick={() => onStatus(i.key, 'ignored')} aria-label="Yoksay" title="Yoksay" className={BTN.icon}><EyeOff size={16} /></button></> : <button type="button" onClick={() => onStatus(i.key, 'open')} className={BTN.plain}><Undo2 size={15} aria-hidden />Yeniden aç</button>)}
          <button type="button" onClick={onToggle} aria-expanded={open} aria-label="Yaşayan ziyaretçileri göster" className={BTN.icon}><ChevronDown size={16} className={cn('transition-transform', open && 'rotate-180')} /></button>
        </span>
      </div>
      {open && (
        <div className="border-t border-gray-100 bg-gray-50 p-3">
          {i.raw && i.raw !== i.label && <p className="mb-2 break-all rounded-lg bg-white px-3 py-2 font-mono text-xs text-gray-700 ring-1 ring-gray-200/70">{i.raw}</p>}
          <ul className="grid gap-1.5 md:grid-cols-2">{i.rows.slice(0, 12).map(r => <li key={r.id}><button type="button" onClick={() => openAt(r.id, i.at[r.id], i.rows, i.at)} className={cn('flex w-full items-center gap-2.5 rounded-lg bg-white px-3 py-2 text-left text-sm ring-1 ring-gray-200/70 hover:ring-primary-500', FOCUS)}><DeviceIcon device={r.device} className="shrink-0 text-gray-600" /><span className="min-w-0 flex-1"><span className="block truncate font-medium text-gray-900">{r.trip ? `${place(r.trip.from)} → ${place(r.trip.to)}` : r.city || 'Yolculuk aramadı'}</span><span className="block text-xs text-gray-600">{when(r.at, board.today)}, {deviceName(r.device)}{r.browser ? `, ${r.browser}` : ''}, {clock(i.at[r.id] * 1000)} anında</span></span><StageTag stage={r.stage} className="max-sm:hidden" /><Play size={14} className="shrink-0 text-primary-700" fill="currentColor" aria-hidden /></button></li>)}</ul>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-gray-600">{i.rows.length > 12 && <button type="button" onClick={() => onList(i.key)} className={cn('rounded-lg px-2 py-1 font-semibold text-primary-700 hover:bg-primary-50', FOCUS)}>{i.rows.length} kaydın hepsini listede aç</button>}{i.since !== null && <span className="inline-flex items-center gap-1"><RotateCcw size={13} aria-hidden />{when(i.since, board.today)} «{i.state === 'ignored' ? 'yoksay' : 'çözüldü'}» denildi</span>}</div>
        </div>
      )}
    </li>
  );
}
