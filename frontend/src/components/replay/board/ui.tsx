'use client';

// Replay panosu: listede, oynatıcıda ve analizde ortak kullanılan küçük parçalar.
import { MouseEvent, ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Bot, Check, ChevronDown, Globe, Laptop, Link2, Megaphone, Search, Smartphone, Tablet } from 'lucide-react';
import { cn } from '@/lib/utils';
import { FOCUS } from '../../bookings/parts';
import { DOT, STAGE, STEP, TAG_DOT, TAG_TONE, clock, num, span, type Row, type Src, type Stage, type TagDef } from './model';

export const CARD = 'rounded-2xl bg-white shadow-sm ring-1 ring-gray-200/70';
export { FOCUS };

export const StageTag = ({ stage, className }: { stage: Stage; className?: string }) => (
  <span className={cn('inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold', STAGE[stage].tone, className)}><i className="h-1.5 w-1.5 rounded-full" style={{ background: STAGE[stage].dot }} aria-hidden />{STAGE[stage].label}</span>
);
export const TagChip = ({ tag, className }: { tag: TagDef; className?: string }) => <span className={cn('inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium', TAG_TONE[tag.color] || TAG_TONE.gray, className)}><i className="h-1.5 w-1.5 rounded-full" style={{ background: TAG_DOT[tag.color] }} aria-hidden />{tag.label}</span>;

const SRC_ICON: Record<Src, typeof Globe> = { ads: Megaphone, search: Search, ai: Bot, direct: Globe, other: Link2 };
export const SrcIcon = ({ src, size = 13, className }: { src: Src; size?: number; className?: string }) => { const I = SRC_ICON[src]; return <I size={size} className={className} aria-hidden />; };
export const DeviceIcon = ({ device, size = 14, className }: { device: string | null; size?: number; className?: string }) => { const I = device === 'mobile' ? Smartphone : device === 'tablet' ? Tablet : Laptop; return <I size={size} className={className} aria-hidden />; };

/** Kaydın film şeridi: hangi sayfada ne kadar kaldı, nerede ne oldu. Tıklanan yerden oynatır. */
export function Strip({ r, onSeek, tall }: { r: Pick<Row, 'steps' | 'dots' | 'dur'>; onSeek: (sec: number) => void; tall?: boolean }) {
  const [hover, setHover] = useState<{ x: number; sec: number } | null>(null), box = useRef<HTMLButtonElement>(null);
  const total = Math.max(r.dur, (r.steps[r.steps.length - 1]?.[1] || 0) + 1, 1), at = (e: MouseEvent) => { const b = box.current!.getBoundingClientRect(), x = Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)); return { x: x * 100, sec: x * total }; };
  const here = hover && [...r.steps].reverse().find(s => s[1] <= hover.sec), near = hover && r.dots.find(d => Math.abs(d[1] - hover.sec) < total * 0.025);
  return (
    <span className="relative block">
      <button ref={box} type="button" onClick={e => { e.stopPropagation(); onSeek(e.detail ? at(e).sec : 0); }} onMouseMove={e => setHover(at(e))} onMouseLeave={() => setHover(null)}
        aria-label={`Film şeridi, ${span(r.dur)}: ${r.steps.map(s => STEP[s[0]].label).join(', ')}. Tıklanan yerden oynatır.`} className={cn('relative block w-full cursor-pointer rounded-md', tall ? 'h-7' : 'h-6', FOCUS)}>
        <span className="absolute inset-x-0 top-1/2 flex h-2.5 -translate-y-1/2 gap-px overflow-hidden rounded-full bg-gray-100">
          {r.steps.map((s, i) => { const end = r.steps[i + 1]?.[1] ?? total; return <span key={i} className="h-full" style={{ flexGrow: Math.max(end - s[1], total * 0.02), background: STEP[s[0]].color }} />; })}
        </span>
        {r.dots.map((d, i) => <i key={i} className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white" style={{ left: `${Math.min(99, Math.max(1, (d[1] / total) * 100))}%`, background: DOT[d[0]]?.color || '#6b7280' }} aria-hidden />)}
        {hover && <i className="pointer-events-none absolute inset-y-0 w-0.5 bg-primary-800" style={{ left: `${hover.x}%` }} aria-hidden />}
      </button>
      {hover && <span className="pointer-events-none absolute bottom-full z-20 mb-1 -translate-x-1/2 whitespace-nowrap rounded-lg bg-primary-900 px-2 py-1 text-xs text-white shadow-lg" style={{ left: `${Math.min(80, Math.max(20, hover.x))}%` }}><b className="tabular-nums text-gold-400">{clock(hover.sec * 1000)}</b> {near ? DOT[near[0]]?.name : here ? STEP[here[0]].label : ''}</span>}
    </span>
  );
}

/** Yatay çubuklu, tıklanabilir dağılım satırı */
export function BarRow({ label, n, max, color = '#2b6cb0', active, dim, right, title, onClick }: { label: ReactNode; n: number; max: number; color?: string; active?: boolean; dim?: boolean; right?: ReactNode; title?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={!!active} title={title} className={cn('group relative flex min-h-[36px] w-full items-center gap-2 overflow-hidden rounded-lg px-2.5 text-left text-sm transition-colors', FOCUS, active ? 'ring-2 ring-primary-600' : 'hover:bg-gray-50', dim && !active && 'opacity-50')}>
      <i className="absolute inset-y-1 left-0 rounded-r-md opacity-[0.16] transition-all group-hover:opacity-25" style={{ width: `${max ? Math.max(1.5, (n / max) * 100) : 0}%`, background: color }} aria-hidden />
      <span className="relative min-w-0 flex-1 truncate text-gray-900">{label}</span>
      {right && <span className="relative shrink-0 text-xs tabular-nums text-gray-600">{right}</span>}
      <b className="relative w-10 shrink-0 text-right tabular-nums text-gray-900">{num(n)}</b>
    </button>
  );
}

/** Açılır liste; dışarı tıklama ve Esc kapatır */
export function Pop({ label, count, children, align = 'left', wide }: { label: ReactNode; count?: number; children: (close: () => void) => ReactNode; align?: 'left' | 'right'; wide?: boolean }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), id = useId();
  useEffect(() => {
    if (!open) return;
    const out = (e: globalThis.MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }, key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', out); document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', key, true); };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(o => !o)} className={cn('inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border bg-white px-3 text-sm font-semibold transition-colors hover:bg-gray-50', FOCUS, count ? 'border-primary-600 text-primary-700' : 'border-gray-300 text-gray-800')}>
        {label}{!!count && <span className="rounded-full bg-primary-600 px-1.5 text-xs text-white">{count}</span>}<ChevronDown size={14} className={cn('text-gray-500 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && <div id={id} className={cn('absolute top-full z-30 mt-1 max-h-[60vh] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl bg-white p-1.5 shadow-xl ring-1 ring-gray-200', wide ? 'w-[640px]' : 'w-72', align === 'right' ? 'right-0' : 'left-0')}>{children(() => setOpen(false))}</div>}
    </div>
  );
}
export function Option({ on, label, n, onClick }: { on: boolean; label: ReactNode; n?: number; onClick: () => void }) {
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={on} onClick={onClick} className={cn('flex min-h-[36px] w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-gray-50', FOCUS)}>
      <span className={cn('inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border', on ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-300')}>{on && <Check size={12} aria-hidden />}</span>
      <span className="min-w-0 flex-1 truncate text-gray-900">{label}</span>{n !== undefined && <span className="shrink-0 text-xs tabular-nums text-gray-500">{num(n)}</span>}
    </button>
  );
}
export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className={cn('relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-40', FOCUS, on ? 'bg-emerald-600' : 'bg-gray-300')}>
      <span className={cn('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all', on ? 'left-[22px]' : 'left-0.5')} />
    </button>
  );
}
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div className="px-6 py-12 text-center"><p className="font-semibold text-gray-900">{title}</p>{children && <div className="mt-1 text-sm text-gray-600">{children}</div>}</div>;
