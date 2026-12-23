'use client';

// Dispo-Tab: kleine Bausteine, die Zeitachse, Listen und Fahrtansicht gemeinsam nutzen.
import { ReactNode, useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, MessageCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { waLink } from '@/lib/tracking';
import { OPEN, PARTNER, Tone, TONE } from './plan';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-1';
const base = `inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold transition-colors disabled:opacity-50 ${focus}`;
export const BTN = {
  main: `${base} bg-primary-600 text-white hover:bg-primary-700`,
  plain: `${base} border border-gray-300 bg-white text-gray-800 hover:bg-gray-50`,
  warn: `${base} border border-amber-400 bg-amber-50 text-amber-900 hover:bg-amber-100`,
  yes: `${base} bg-emerald-700 text-white hover:bg-emerald-800`,
  icon: `inline-flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-600 transition-colors hover:bg-gray-50 disabled:opacity-50 ${focus}`,
};

export const laneColor = (lane: number) => (lane === OPEN ? 'bg-red-600' : lane === PARTNER ? 'bg-violet-600' : 'bg-primary-600');

export function Num({ n, lane, className }: { n?: number; lane: number; className?: string }) {
  return <span className={cn('inline-flex h-5 min-w-[20px] flex-shrink-0 items-center justify-center rounded-md px-1 text-xs font-bold tabular-nums text-white', laneColor(lane), className)}>{n}</span>;
}

export function Pill({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold', TONE[tone], className)}>
      {tone === 'good' ? <Check size={12} aria-hidden /> : <AlertTriangle size={12} aria-hidden />}{children}
    </span>
  );
}

export function WhatsAppLink({ text, phone, children, className }: { text: string; phone?: string | null; children: ReactNode; className?: string }) {
  return <a href={waLink(phone, text)} target="_blank" rel="noopener noreferrer" className={cn(base, 'bg-[#128C7E] text-white hover:bg-[#0e7266]', className)}><MessageCircle size={15} aria-hidden />{children}</a>;
}

export function CopyButton({ text, label = 'Kopyala' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 2000); return () => clearTimeout(t); }, [done]);
  return (
    <button type="button" onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true), () => window.prompt('Metni kopyala:', text))} className={BTN.plain}>
      {done ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}<span aria-live="polite">{done ? 'Kopyalandı' : label}</span>
    </button>
  );
}
