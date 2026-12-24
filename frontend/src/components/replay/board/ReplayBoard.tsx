'use client';

// Session Replay, yeni ekran: veri, süzgeç durumu, klavye ve dört sekme (Kayıtlar, Analiz, Sorunlar, Ayarlar).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, BarChart3, Film, History, Radio, RefreshCw, Settings2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import api from '@/lib/api';
import { BTN } from '../../dispo/parts';
import { Segmented, SWIPE, Toasts, useToasts } from '../../bookings/parts';
import { Board, csv, Filters, hhmm, issuesOf, loadDays, loadViews, matcher, num, Period, PERIODS, prepare, Row, sortRows, START, storeViews, TagDef, toggle } from './model';
import Records, { Bulk } from './Records';
import Analysis from './Analysis';
import Issues from './Issues';
import Settings from './Settings';
import Cinema from './Cinema';
import { CARD, FOCUS } from './ui';

type Tab = 'records' | 'analysis' | 'issues' | 'settings';
type Play = { id: string; sec: number; ids: string[]; starts?: Record<string, number>; run: number };
/** Sekme değiştirip geri gelince yeniden beklemesin */
let cache: { board: Board; at: number } | null = null;
const enough = (b: Board | null, days: number) => !!b && (b.days === 0 || (days !== 0 && b.days >= days));

export default function ReplayBoard({ token, onOpenBooking, onOpenLive, onOldView }: { token: string; onOpenBooking: (id: number) => void; onOpenLive: () => void; onOldView: () => void }) {
  const [board, setBoard] = useState<Board | null>(cache?.board || null), [loading, setLoading] = useState(false), [failed, setFailed] = useState(false), [tab, setTab] = useState<Tab>('records');
  const [filters, setFiltersRaw] = useState<Filters>(START), [selected, setSelected] = useState<Set<string>>(new Set()), [cursor, setCursor] = useState<string | null>(null), [play, setPlay] = useState<Play | null>(null), [views, setViews] = useState(loadViews), [focusIssue, setFocusIssue] = useState<string | null>(null);
  const toasts = useToasts(), { say } = toasts, search = useRef<HTMLInputElement>(null), req = useRef(0), edits = useRef<Array<(b: Board) => Board>>([]);

  // ---- Veri
  const load = useCallback(async (days: number) => {
    const n = ++req.current;
    edits.current = []; // yükleme sürerken yapılan işaretler, gelen eski listeyle silinmesin diye yeniden uygulanır
    setLoading(true); setFailed(false);
    try { const fresh = prepare((await api.get<Board>('/admin/replay/board', { params: { days }, timeout: 90_000 })).data); if (n !== req.current) return null; const data = edits.current.reduce((b, fn) => fn(b), fresh); cache = { board: data, at: Date.now() }; setBoard(data); return data; } catch { if (n === req.current) setFailed(true); return null; } finally { if (n === req.current) setLoading(false); }
  }, []);
  const need = loadDays(filters.period), boardRef = useRef(board); boardRef.current = board;
  useEffect(() => { if (!enough(boardRef.current, need) || !cache || Date.now() - cache.at > 5 * 60_000) void load(need); }, [need, load]);
  useEffect(() => { const h = () => { if (document.visibilityState === 'visible' && cache && Date.now() - cache.at > 5 * 60_000 && !document.querySelector('[aria-modal="true"]')) void load(Math.max(boardRef.current?.days || 0, 30)); }; document.addEventListener('visibilitychange', h); return () => document.removeEventListener('visibilitychange', h); }, [load]);
  const patch = useCallback((fn: (b: Board) => Board) => { edits.current = [...edits.current.slice(-400), fn]; setBoard(b => { if (!b) return b; const next = fn(b); cache = { board: next, at: cache?.at || Date.now() }; return next; }); }, []);
  const patchRows = useCallback((ids: string[], fn: (r: Row) => Row) => { const s = new Set(ids); patch(b => ({ ...b, rows: b.rows.map(r => (s.has(r.id) ? fn(r) : r)) })); }, [patch]);

  const setFilters = useCallback((f: Filters) => { setFiltersRaw(f); setSelected(new Set()); setCursor(null); }, []);
  const rows = useMemo(() => (board ? sortRows(board.rows.filter(matcher(filters, board.today)), filters.sort) : []), [board, filters]);
  const inPeriod = useMemo(() => (board ? board.rows.filter(matcher({ ...START, period: filters.period, short: false }, board.today)) : []), [board, filters.period]);
  const openIssues = useMemo(() => (board ? issuesOf(inPeriod, board.issues).filter(i => i.t !== 'rule' && (i.state === 'open' || i.state === 'back')).length : 0), [inPeriod, board]);

  // ---- Değişiklikler: önce ekranda, sunucu reddederse geri
  const mark = useCallback((ids: string[], m: { watched?: boolean; starred?: boolean }) => {
    const before = new Map((boardRef.current?.rows || []).filter(r => ids.includes(r.id)).map(r => [r.id, r]));
    patchRows(ids, r => ({ ...r, watched: m.watched ?? r.watched, star: m.starred ?? r.star }));
    api.put('/admin/replay/marks', { ids, ...m }).catch(() => { patchRows(ids, r => ({ ...r, watched: before.get(r.id)?.watched ?? r.watched, star: before.get(r.id)?.star ?? r.star })); say('bad', 'Kaydedilemedi'); });
  }, [patchRows, say]);
  const tag = useCallback((ids: string[], id: number, on: boolean) => {
    const had = new Set((boardRef.current?.rows || []).filter(r => ids.includes(r.id) && r.tags.includes(id)).map(r => r.id)), put = (r: Row, yes: boolean) => ({ ...r, tags: yes ? (r.tags.includes(id) ? r.tags : [...r.tags, id]) : r.tags.filter(t => t !== id) });
    patchRows(ids, r => put(r, on));
    api.put('/admin/replay/tags', { ids, tag: id, on }).catch(() => { patchRows(ids, r => put(r, had.has(r.id))); say('bad', 'Etiket kaydedilemedi'); });
  }, [patchRows, say]);
  const status = (key: string, st: 'open' | 'done' | 'ignored') => {
    const old = boardRef.current?.issues[key], set = (v: Board['issues'][string] | null | undefined) => patch(b => { const issues = { ...b.issues }; if (v) issues[key] = v; else delete issues[key]; return { ...b, issues }; });
    set(st === 'open' ? null : { status: st, at: boardRef.current?.now || Date.now() });
    api.put('/admin/replay/issues', { key, status: st }).then(({ data }) => { set(data.state); say('good', st === 'done' ? 'Çözüldü. Yeniden görülürse listeye geri gelir.' : st === 'ignored' ? 'Artık gösterilmeyecek' : 'Yeniden açıldı', st === 'open' ? undefined : { label: 'Geri al', run: () => status(key, 'open') }); }).catch(() => { set(old); say('bad', 'Durum kaydedilemedi'); });
  };
  const own = (visitor: string, on: boolean) => {
    const put = (v: boolean) => patch(b => prepare({ ...b, rows: b.rows.map(r => (r.visitor === visitor ? { ...r, own: v } : r)) }));
    put(on);
    api.put('/admin/replay/own', { visitor, on }).then(() => say('good', on ? 'Bu cihaz artık sayılmıyor' : 'Bu cihaz yeniden sayılıyor', on ? { label: 'Geri al', run: () => own(visitor, false) } : undefined)).catch(() => { put(!on); say('bad', 'Kaydedilemedi'); });
  };
  const remove = async (list: Row[]) => {
    const ids = list.map(r => r.id);
    try { await api.delete('/admin/recordings/bulk', { data: { session_ids: ids }, timeout: 90_000 }); const s = new Set(ids); patch(b => ({ ...b, rows: b.rows.filter(r => !s.has(r.id)) })); setSelected(new Set()); say('good', `${ids.length} kayıt silindi`); } catch { say('bad', 'Silinemedi, tekrar dene'); }
  };
  const save = (list: Row[]) => {
    if (!board) return;
    const a = document.createElement('a'), url = URL.createObjectURL(new Blob([csv(list, board)], { type: 'text/csv;charset=utf-8' }));
    a.href = url; a.download = `replay_${board.today}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  // ---- Oynatıcı
  const openAt = useCallback((id: string, sec: number, list: Row[], starts?: Record<string, number>) => setPlay(p => ({ id, sec: sec || starts?.[id] || 0, ids: list.map(r => r.id), starts, run: (p?.run || 0) + 1 })), []);
  const step = useCallback((id: string, sec: number) => {
    if (!boardRef.current?.rows.some(r => r.id === id)) { say('info', 'Eski kayıt, yükleniyor'); void load(0).then(b => { if (b?.rows.some(r => r.id === id)) setPlay(p => p && { ...p, id, sec, ids: [id, ...p.ids], run: p.run + 1 }); else if (b) say('bad', 'Bu kayıt silinmiş'); }); return; }
    setPlay(p => p && { ...p, id, sec: sec || p.starts?.[id] || 0, ids: p.ids.includes(id) ? p.ids : [id, ...p.ids], run: p.run + 1 });
  }, [load, say]);
  const byId = useMemo(() => new Map((board?.rows || []).map(r => [r.id, r])), [board]), playRow = play ? byId.get(play.id) : null, playList = useMemo(() => (play ? (play.ids.map(i => byId.get(i)).filter(Boolean) as Row[]) : []), [play, byId]);
  const close = () => { if (play) setCursor(play.id); setPlay(null); if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined); const u = new URL(window.location.href); if (u.searchParams.has('replay')) { u.searchParams.delete('replay'); u.searchParams.delete('t'); window.history.replaceState(null, '', u); } };

  // Bağlantıyla gelindi: ?replay=<oturum>&t=<sn>
  const linked = useRef(false);
  useEffect(() => {
    if (!board || linked.current) return;
    linked.current = true;
    const q = new URLSearchParams(window.location.search), id = q.get('replay'), sec = Math.max(0, Number(q.get('t')) || 0);
    if (!id) return;
    const go = (b: Board | null) => { const r = b?.rows.find(x => x.id === id); if (r) openAt(id, sec, [r]); return !!r; };
    if (!go(board)) void load(0).then(b => { if (b && !go(b)) say('bad', 'Bağlantıdaki kayıt silinmiş'); });
  }, [board, load, openAt, say]);

  // ---- Klavye (liste)
  const key = useRef<(e: KeyboardEvent) => void>(() => undefined);
  key.current = e => {
    if (play || tab !== 'records' || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) || document.querySelector('.fixed.inset-0')) return;
    const i = cursor ? rows.findIndex(r => r.id === cursor) : -1, k = e.key.toLowerCase();
    if (k === '/') { e.preventDefault(); search.current?.focus(); } else if (k === 'j' || k === 'k') { const n = rows[Math.max(0, Math.min(rows.length - 1, k === 'j' ? i + 1 : i - 1))]; if (n) setCursor(n.id); }
    else if (k === 'x' && i >= 0) { const s = new Set(selected); if (!s.delete(rows[i].id)) s.add(rows[i].id); setSelected(s); } else if (k === 'enter' && i >= 0 && (e.target as HTMLElement).tagName !== 'BUTTON') openAt(rows[i].id, 0, rows); else if (k === 'escape' && selected.size) setSelected(new Set());
  };
  useEffect(() => { const h = (e: KeyboardEvent) => key.current(e); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, []);

  const picked = useMemo(() => rows.filter(r => selected.has(r.id)), [rows, selected]), go = (t: Tab) => { setTab(t); setFocusIssue(null); };
  const bar = board && { onOwn: own, board, rows, filters, setFilters, searchRef: search, onExport: () => save(rows), views, onSaveView: (name: string) => { const v = [...views.filter(x => x.name !== name), { name, filters }]; setViews(v); storeViews(v); say('good', `«${name}» görünümü saklandı`); }, onDropView: (name: string) => { const v = views.filter(x => x.name !== name); setViews(v); storeViews(v); } };
  const covered = enough(board, need);
  return (
    <div className="cockpit space-y-4">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0"><h1 className="text-2xl font-bold text-gray-900">Session Replay</h1><p className="text-sm text-gray-600">{board ? `${num(board.rows.length)} kayıt, güncel: ${hhmm(board.now)}` : 'Kayıtlar yükleniyor'}{board?.truncated ? ' (en yeniler)' : ''}</p></div>
        {board && <button type="button" onClick={onOpenLive} title="Live sekmesini aç" className={cn('inline-flex min-h-[36px] items-center gap-2 rounded-full bg-white px-3 text-sm font-semibold text-gray-900 shadow-sm ring-1 ring-gray-200 hover:bg-gray-50', FOCUS)}><Radio size={15} className={board.online ? 'text-emerald-600' : 'text-gray-500'} aria-hidden />{board.online ? `Şu an sitede ${board.online} kişi` : 'Şu an sitede kimse yok'}</button>}
        <div className="ml-auto flex max-w-full flex-wrap items-center gap-2 max-sm:contents">
          <div className="min-w-0 max-w-full max-sm:order-last max-sm:w-full"><Segmented value={filters.period} options={PERIODS as Array<[Period, string]>} onChange={p => setFilters({ ...filters, period: p, range: null, pick: { ...filters.pick, slot: undefined } })} label="Dönem" /></div>
          <button type="button" onClick={() => void load(need)} disabled={loading} aria-label="Yenile" title="Yenile" className={BTN.icon}><RefreshCw size={16} className={loading ? 'animate-spin' : ''} /></button>
          <button type="button" onClick={onOldView} className={BTN.plain} title="Önceki Replay ekranı"><History size={15} aria-hidden /><span className="max-sm:sr-only">Eski görünüm</span></button>
        </div>
      </header>
      <nav aria-label="Replay bölümleri" className={cn('flex gap-1 border-b border-gray-200', SWIPE)}>
        {([['records', 'Kayıtlar', Film, 0], ['analysis', 'Analiz', BarChart3, 0], ['issues', 'Sorunlar', AlertTriangle, openIssues], ['settings', 'Ayarlar', Settings2, 0]] as const).map(([k, l, Icon, n]) => <button key={k} type="button" aria-current={tab === k ? 'page' : undefined} onClick={() => go(k)} className={cn('-mb-px inline-flex min-h-[44px] shrink-0 items-center gap-2 border-b-2 px-3 text-sm font-semibold', FOCUS, tab === k ? 'border-primary-600 text-primary-700' : 'border-transparent text-gray-600 hover:text-gray-900')}><Icon size={16} aria-hidden />{l}{n > 0 && <span className="rounded-full bg-red-600 px-1.5 text-xs font-bold text-white">{n}</span>}</button>)}
      </nav>
      {failed && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-red-50 p-3 text-sm text-red-900 ring-1 ring-red-200"><AlertTriangle size={16} aria-hidden />Kayıtlar yüklenemedi.<button type="button" onClick={() => void load(need)} className={BTN.plain}>Tekrar dene</button></div>}
      {!board && !failed && <Skeleton />}
      {board && !covered && loading && <p role="status" className="flex items-center gap-2 rounded-xl bg-primary-50 px-3 py-2 text-sm text-primary-800"><RefreshCw size={14} className="animate-spin" aria-hidden />Daha eski kayıtlar yükleniyor. Şimdilik son {board.days} gün görünüyor.</p>}
      {board && bar && tab === 'records' && <Records {...bar} openAt={openAt} selected={selected} setSelected={setSelected} cursor={cursor} />}
      {board && bar && tab === 'analysis' && <Analysis {...bar} onWatch={() => rows[0] && openAt(rows[0].id, 0, rows)} onIssue={k => { setFocusIssue(k); setTab('issues'); }} />}
      {board && tab === 'issues' && <Issues board={board} rows={inPeriod} period={filters.period} focus={focusIssue} openAt={openAt} onStatus={status} onList={k => { setFilters(toggle({ ...START, period: filters.period, short: false }, 'issue', k)); go('records'); }} />}
      {board && tab === 'settings' && <Settings board={board} say={say} onOwn={own} onTags={(tags: TagDef[]) => patch(b => { const ok = new Set(tags.map(t => t.id)); return { ...b, tags, rows: b.rows.map(r => (r.tags.some(t => !ok.has(t)) ? { ...r, tags: r.tags.filter(t => ok.has(t)) } : r)) }; })} onReload={() => void load(need)} />}

      {board && tab === 'records' && picked.length > 0 && !play && <Bulk list={picked} board={board} onPlay={() => openAt(picked[0].id, 0, picked)} onMark={m => mark(picked.map(r => r.id), m)} onTag={(t, on) => tag(picked.map(r => r.id), t, on)} onDelete={() => void remove(picked)} onExport={() => save(picked)} onClear={() => setSelected(new Set())} />}
      {board && play && playRow && <Cinema row={playRow} run={play.run} list={playList} board={board} token={token} from={play.sec} onOpen={step} onClose={close} onBooking={onOpenBooking} onMark={mark} onTag={tag} onOwn={own} onNotes={(id, n) => patchRows([id], r => ({ ...r, notes: n }))} say={say} />}
      {/* Oynatıcı açıkken bildirimler düğmelerin üstüne binmesin: dönüşümlü kutu, sabit konumun başlangıcı olur */}
      <div className={cn('z-[51] !m-0', play ? 'pointer-events-none fixed inset-x-0 bottom-36 h-0 transform-gpu' : 'relative')}><Toasts list={toasts.list} drop={toasts.drop} /></div>
    </div>
  );
}

const Skeleton = () => <div aria-hidden className="animate-pulse space-y-4 motion-reduce:animate-none"><div className={cn(CARD, 'h-32')} /><div className={cn(CARD, 'h-28')} /><div className={cn(CARD, 'h-32')} />{[0, 1, 2, 3].map(i => <div key={i} className={cn(CARD, 'h-20')} />)}</div>;
