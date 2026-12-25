'use client';

// SEO kokpiti: ortak parçalar (veri, biçim, çekmece, küçük bileşenler).
// Backend: routes/admin-seo-cockpit.ts
import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, RefreshCw, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { FOCUS, Tag } from '../../bookings/parts';
import type { Tone } from '../../dashboard/cockpit/model';
import { BTN } from '../../dispo/parts';
import { nf } from '../common';

export { BTN, FOCUS, Tag, nf };
const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';

export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let token = '';
  try { token = localStorage.getItem('admin_token') || ''; } catch { /* ignore */ }
  const res = await fetch(`${API}/admin/seo-cockpit${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j?.error || `HTTP ${res.status}`);
  return j as T;
}

// Son cevap bellekte kalır: sekme değişince ekran hemen dolu gelir, veri arkada yenilenir.
const store = new Map<string, unknown>();
export function useApi<T = any>(path: string | null) {
  const { tick } = useSeo();
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string }>({ path, data: path ? (store.get(path) as T) ?? null : null, error: '' });
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setState((s) => (s.path === path ? s : { path, data: (store.get(path) as T) ?? null, error: '' }));
    setBusy(true);
    api<T>(path).then((data) => { store.set(path, data); if (live) setState({ path, data, error: '' }); }, (e) => { if (live) setState((s) => ({ ...s, path, error: e.message })); }).finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [path, tick, again]);
  const fresh = state.path === path;
  return { data: fresh ? state.data : null, error: fresh ? state.error : '', busy, reload: useCallback(() => setAgain((n) => n + 1), []) };
}

export type TabId = 'today' | 'keywords' | 'pages' | 'autopilot' | 'rivals' | 'backlinks' | 'health' | 'connections';
export type Panel = { kind: 'keyword'; keyword: string } | { kind: 'page'; path: string; focus?: string; part?: 'links' | 'section' | 'hide' } | { kind: 'action'; action: Action; queue?: Action[] };
export type Caps = Record<'serp' | 'metrics' | 'backlinks' | 'ai' | 'bing', string | null>;
export type Action = {
  id: number; rule: string; kind: 'set_meta' | 'add_links' | 'add_section' | 'hide_page' | 'redirect' | 'track_keyword' | 'indexnow' | 'index_request' | 'revert_meta' | 'notice'; target: string; title: string; reason: string | null; payload: any; before?: any;
  status: 'proposed' | 'applied' | 'rejected' | 'reverted' | 'failed'; source?: string; error: string | null; created_at?: string; decided_at?: string | null; reverted_at?: string | null; effect?: any; index_effect?: any;
};
type Ctx = {
  days: number; tick: number; bump: () => void; panel: Panel | null; open: (p: Panel | null) => void; go: (tab: TabId, target?: string) => void;
  say: (tone: 'good' | 'bad' | 'info', text: string, action?: { label: string; run: () => void }) => void;
};
export const SeoContext = createContext<Ctx>({ days: 28, tick: 0, bump: () => undefined, panel: null, open: () => undefined, go: () => undefined, say: () => undefined });
export const useSeo = () => useContext(SeoContext);

/** İşlemi çalıştırır, hatayı gösterir, sonra bütün listeleri yeniler. */
export function useRun() {
  const { say, bump } = useSeo();
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(async <T,>(key: string, f: () => Promise<T>, done?: string | ((r: T) => void)): Promise<T | null> => {
    setBusy(key);
    try { const r = await f(); if (typeof done === 'string') say('good', done); else done?.(r); bump(); return r; } catch (e: any) { say('bad', e.message); bump(); return null; } finally { setBusy(null); }
  }, [say, bump]);
  return { busy, run };
}

// ---- Biçim ---------------------------------------------------------------------------------------
export const eur = (n: number) => `${nf(Math.round(n))} €`;
/** 5 → „5“, 5,5 → „5,5“ */
export const dec = (n: number) => { const r = Math.round(n * 10) / 10; return nf(r, r % 1 ? 1 : 0); };
export const usd = (n: number, d = 2) => `${nf(n, d)} $`;
const parseDay = (s: string) => new Date(s.length === 10 ? `${s}T12:00:00` : s);
export const day = (s?: string | null) => (s ? parseDay(s).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' }) : '');
export const dayTime = (s?: string | null) => (s ? parseDay(s).toLocaleString('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
export const rank = (p: number | null | undefined) => (p == null || p === 0 ? '–' : nf(p, p < 10 ? 1 : 0));
export const inspectUrl = (path: string) => `https://search.google.com/search-console/inspect?resource_id=${encodeURIComponent('sc-domain:flughafen-muenchen.taxi')}&id=${encodeURIComponent(`https://flughafen-muenchen.taxi${path === '/' ? '/' : path}`)}`;
export const livePage = (path: string) => `https://flughafen-muenchen.taxi${path}`;
export const googleSearch = (q: string) => `https://www.google.de/search?${new URLSearchParams({ q, gl: 'de', hl: 'de', pws: '0' })}`;

export const rankTone = (p: number | null | undefined): Tone => (!p ? 'quiet' : p <= 3 ? 'good' : p <= 10 ? 'info' : p <= 20 ? 'warn' : 'quiet');
export const RankTag = ({ p, title }: { p: number | null | undefined; title?: string }) => <Tag tone={rankTone(p)} title={title} className="min-w-[38px] justify-center text-sm tabular-nums">{rank(p)}</Tag>;

/** Değişim: ok + sayı; yeşil = iyi. Sırada küçük sayı iyidir (invert). */
export function Change({ now, before, invert, unit = '', digits = 0, percent }: { now: number | null | undefined; before: number | null | undefined; invert?: boolean; unit?: string; digits?: number; percent?: boolean }) {
  if (now == null || before == null || (percent && !before)) return null;
  const diff = percent ? ((now - before) / before) * 100 : now - before;
  if (Math.abs(diff) < (digits ? 0.05 : 0.5)) return <span className="text-xs text-gray-500">aynı</span>;
  const good = invert ? diff < 0 : diff > 0;
  const Icon = good ? ChevronUp : ChevronDown;
  return <span className={cn('inline-flex items-center whitespace-nowrap text-xs font-semibold tabular-nums', good ? 'text-emerald-700' : 'text-red-700')}><Icon size={13} aria-hidden /><span className="sr-only">{good ? 'iyileşti ' : 'kötüleşti '}</span>{percent ? `%${nf(Math.abs(diff))}` : `${nf(Math.abs(diff), digits)}${unit}`}</span>;
}

// ---- Kutular -------------------------------------------------------------------------------------
export const CARD = 'rounded-2xl bg-white shadow-sm ring-1 ring-gray-200/70';
export function Box({ title, sub, right, children, className, id }: { title?: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={cn(CARD, 'overflow-hidden', className)}>
      {(title || right) && <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pb-2 pt-4 sm:px-5"><div className="mr-auto min-w-0"><h2 className="text-base font-bold text-gray-900">{title}</h2>{sub && <p className="mt-0.5 text-sm text-gray-600">{sub}</p>}</div>{right}</header>}
      {children}
    </section>
  );
}
export const Loading = ({ h = 220 }: { h?: number }) => <div role="status" aria-label="Yükleniyor" style={{ height: h }} className="animate-pulse rounded-2xl bg-white/70 motion-reduce:animate-none" />;
export const Problem = ({ text, retry }: { text: string; retry: () => void }) => <p className={cn(CARD, 'px-4 py-6 text-center text-sm text-red-700')}>{text} <button type="button" onClick={retry} className="font-semibold underline">Tekrar dene</button></p>;
export const Nothing = ({ children }: { children: ReactNode }) => <p className="px-5 py-8 text-center text-sm text-gray-600">{children}</p>;
export const Spin = ({ on, size = 15 }: { on?: boolean; size?: number }) => (on ? <RefreshCw size={size} className="animate-spin motion-reduce:animate-none" aria-hidden /> : null);
export const Chip = ({ on, onClick, children, count }: { on: boolean; onClick: () => void; children: ReactNode; count?: number }) => (
  <button type="button" aria-pressed={on} onClick={onClick} className={cn('inline-flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-sm font-semibold transition-colors', FOCUS, on ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50')}>{children}{count != null && <span className={cn('text-xs tabular-nums', on ? 'text-white/80' : 'text-gray-500')}>{nf(count)}</span>}</button>
);
export const Toggle = ({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50', FOCUS, on ? 'bg-emerald-600' : 'bg-gray-300')}><span className={cn('absolute left-0.5 top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform', on && 'translate-x-5')} /></button>
);

/** Düğme + yerinde soru: yayına giden veya silen her şey için */
export function Confirm({ label, question, yes, onYes, busy, className = BTN.main, disabled }: { label: ReactNode; question: string; yes: string; onYes: () => void; busy?: boolean; className?: string; disabled?: boolean }) {
  const [ask, setAsk] = useState(false);
  if (!ask) return <button type="button" disabled={busy || disabled} onClick={() => setAsk(true)} className={className}><Spin on={busy} />{label}</button>;
  return (
    <div role="group" aria-label={question} className="w-full space-y-2 rounded-xl bg-amber-50 p-3 ring-1 ring-amber-200">
      <p className="flex gap-2 text-sm font-semibold text-gray-900"><AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-700" aria-hidden />{question}</p>
      <div className="flex flex-wrap gap-2"><button type="button" autoFocus onClick={() => { setAsk(false); onYes(); }} className={BTN.main}>{yes}</button><button type="button" onClick={() => setAsk(false)} className={BTN.plain}>Vazgeç</button></div>
    </div>
  );
}

/** Sağdan açılan ayrıntı; telefonda alttan. Esc kapatır, ↑ ↓ listede gezer. */
export function Drawer({ label, head, foot, children, onClose, onNav }: { label: string; head: ReactNode; foot?: ReactNode; children: ReactNode; onClose: () => void; onNav?: ((by: number) => void) | null }) {
  const panel = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); body.current?.scrollTo(0, 0); }, [label]);
  return (
    <>
      <div className="!mt-0 fixed inset-0 z-[43] bg-black/40 sm:hidden" onClick={onClose} aria-hidden />
      <div ref={panel} tabIndex={-1} role="dialog" aria-label={label} className="cockpit !mt-0 fixed inset-x-0 bottom-0 z-[43] flex max-h-[88vh] animate-slide-up flex-col rounded-t-2xl bg-white shadow-2xl outline-none motion-reduce:animate-none sm:inset-x-auto sm:bottom-0 sm:right-0 sm:top-16 sm:max-h-none sm:w-[420px] sm:animate-none sm:rounded-none sm:border-l sm:border-gray-200">
        <div className="flex items-start gap-2 border-b border-gray-200 px-4 py-3">
          <div className="mr-auto min-w-0">{head}</div>
          {onNav && <><button type="button" onClick={() => onNav(-1)} aria-label="Önceki" className={cn(BTN.icon, 'hidden sm:inline-flex')}><ChevronUp size={17} /></button><button type="button" onClick={() => onNav(1)} aria-label="Sonraki" className={cn(BTN.icon, 'hidden sm:inline-flex')}><ChevronDown size={17} /></button></>}
          <button type="button" onClick={onClose} aria-label="Kapat" className={BTN.icon}><X size={17} /></button>
        </div>
        <div ref={body} className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4">{children}</div>
        {foot && <div className="flex flex-wrap items-center gap-2 border-t border-gray-200 bg-gray-50 px-4 py-3">{foot}</div>}
      </div>
    </>
  );
}
export const Part = ({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) => (
  <section><div className="mb-2 flex items-center justify-between gap-2"><h3 className="text-sm font-bold text-gray-900">{title}</h3>{right}</div>{children}</section>
);
export const Fact = ({ label, children, title }: { label: string; children: ReactNode; title?: string }) => <div title={title} className="rounded-xl bg-gray-50 px-3 py-2"><dt className="text-xs text-gray-600">{label}</dt><dd className="mt-0.5 text-base font-bold tabular-nums text-gray-900">{children}</dd></div>;

/** Listede klavyeyle gezinme: j/k veya ↑↓, Enter açar, / arar */
export function useRows<T>(rows: T[], idOf: (r: T) => string, openId: string | null, onOpen: (r: T) => void, extra?: (key: string, r: T) => boolean) {
  const [active, setActive] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const cur = openId ?? active;
  const at = rows.findIndex((r) => idOf(r) === cur);
  const move = (by: number) => {
    if (!rows.length) return;
    const next = rows[at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + by))];
    setActive(idOf(next));
    if (openId) onOpen(next);
    requestAnimationFrame(() => document.querySelector(`[data-row="${CSS.escape(idOf(next))}"]`)?.scrollIntoView({ block: 'nearest' }));
  };
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && (el as HTMLInputElement).type !== 'checkbox')) return;
    if (e.key === '/') { e.preventDefault(); search.current?.focus(); search.current?.select(); return; }
    if (e.key === 'j' || e.key === 'k') return move(e.key === 'j' ? 1 : -1);
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && cur) { e.preventDefault(); return move(e.key === 'ArrowDown' ? 1 : -1); }
    if (at < 0) return;
    if (extra?.(e.key, rows[at])) { e.preventDefault(); return; }
    if (e.key === 'Enter' && !/^(BUTTON|A)$/.test(el.tagName)) onOpen(rows[at]);
  };
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f); }, []);
  return { active: cur, setActive, move, search };
}

export function download(name: string, rows: Array<Array<string | number | null | undefined>>) {
  const cell = (v: unknown) => { const s = v == null ? '' : typeof v === 'number' ? String(Math.round(v * 100) / 100).replace('.', ',') : String(v); const safe = /^[=+\-@]/.test(s) && typeof v !== 'number' ? `'${s}` : s; return /[;"\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
  const url = URL.createObjectURL(new Blob([`\uFEFF${rows.map((r) => r.map(cell).join(';')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
