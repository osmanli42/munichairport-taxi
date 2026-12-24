'use client';

// Buchungen, neue Ansicht: kleine Bausteine, die Liste, Seitenleiste, Monat und Kunden gemeinsam nutzen.
import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Building2, CalendarDays, Car, Check, CircleDollarSign, FileText, Info, MailCheck, PawPrint, RefreshCw, Repeat, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { TONE, type Tone } from '../dashboard/cockpit/model';
import { BTN } from '../dispo/parts';
import { STATUS, type Row, type Stage } from './model';

/** Seitlich wischbar ohne Balken: Safari zeigt sonst zwei davon und schneidet den Inhalt unten ab */
export const SWIPE = 'overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden';
export const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-1';

export function Tag({ tone, title, className, children }: { tone: Tone; title?: string; className?: string; children: ReactNode }) {
  return <span title={title} className={cn('inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold', TONE[tone], className)}>{children}</span>;
}
export const StatusTag = ({ status, className }: { status: Row['status']; className?: string }) => <Tag tone={STATUS[status].tone} className={className}>{STATUS[status].label}</Tag>;

/** Hinweise neben dem Namen. onCustomer = Klick auf „3 Buchungen“ zeigt alle dieses Kunden. */
export function Badges({ b, onCustomer }: { b: Row; onCustomer?: () => void }) {
  const n = b.customer_booking_count ?? 0;
  return (
    <>
      {n >= 2 && (onCustomer
        ? <button type="button" onClick={e => { e.stopPropagation(); onCustomer(); }} title={`${n} Buchungen von diesem Kunden. Klick zeigt alle.`} className={cn('inline-flex shrink-0 items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800 hover:bg-violet-200', FOCUS)}><Repeat size={11} aria-hidden />{n}×<span className="sr-only"> gebucht, alle anzeigen</span></button>
        : <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800"><Repeat size={11} aria-hidden />{n}×</span>)}
      {b.company_id && <Tag tone="warn" title="Firmenkunde" className="max-w-[160px]"><Building2 size={11} className="shrink-0" aria-hidden /><span className="truncate">{b.company_name || 'Firma'}</span></Tag>}
      {!!b.calendar_auto && <Tag tone="info" title={`Aus dem Google Kalender übernommen${b.calendar_locked ? ', im Admin geändert' : ''}`}><CalendarDays size={11} aria-hidden />Kalender</Tag>}
      {b.notes?.includes('🐾') && <Tag tone="warn" title="Haustier im Käfig"><PawPrint size={11} aria-hidden />Haustier</Tag>}
    </>
  );
}

const STAGE_ICON = { confirm: MailCheck, pay: CircleDollarSign, ride: Car, invoice: FileText };
const STAGE_COLOR: Record<Stage['state'], string> = { done: 'bg-emerald-100 text-emerald-800', open: 'bg-amber-100 text-amber-900', bad: 'bg-red-600 text-white', none: 'bg-gray-100 text-gray-400' };
/** Bestätigt · Bezahlt · Gefahren · Rechnung als vier kleine Zeichen, mit Text für Maus und Vorlesen */
export function Stages({ list }: { list: Stage[] }) {
  return (
    <span className="inline-flex gap-1" role="img" aria-label={list.map(s => s.text).join(', ')}>
      {list.map(s => { const Icon = STAGE_ICON[s.key]; return <span key={s.key} title={s.text} className={cn('inline-flex h-6 w-6 items-center justify-center rounded-md', STAGE_COLOR[s.state])}><Icon size={14} aria-hidden /></span>; })}
    </span>
  );
}
export const StageIcon = ({ stage, size = 16 }: { stage: Stage; size?: number }) => { const Icon = STAGE_ICON[stage.key]; return <span className={cn('inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', STAGE_COLOR[stage.state])}><Icon size={size} aria-hidden /></span>; };

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T | null; options: Array<[T, string]>; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className={cn('inline-flex max-w-full rounded-lg bg-gray-100 p-1', SWIPE)}>
      {options.map(([v, text]) => <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
        className={cn('min-h-[36px] whitespace-nowrap rounded-md px-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500', value === v ? 'bg-white text-primary-700 shadow-sm' : 'text-gray-600 hover:text-gray-900')}>{text}</button>)}
    </div>
  );
}

// ---- Meldungen unten links ---------------------------------------------------------------

/** Knopf mit Rückfrage an Ort und Stelle, für alles, was Geld bewegt oder eine Mail auslöst */
export function Ask({ label, question, notes = [], yes, busy, onYes, className = BTN.main }: { label: string; question: string; notes?: string[]; yes: string; busy: boolean; onYes: () => void; className?: string }) {
  const [ask, setAsk] = useState(false);
  if (!ask) return <button type="button" disabled={busy} onClick={() => setAsk(true)} className={className}>{busy ? <RefreshCw size={15} className="animate-spin" aria-hidden /> : null}{label}</button>;
  return (
    <div role="group" aria-label={question} className="space-y-2">
      <p className="text-sm font-semibold text-gray-900">{question}</p>
      {notes.length > 0 && <ul className="space-y-1 text-sm text-amber-900">{notes.map(n => <li key={n} className="flex gap-1.5"><AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />{n}</li>)}</ul>}
      <div className="flex flex-wrap gap-2"><button type="button" autoFocus disabled={busy} onClick={() => { setAsk(false); onYes(); }} className={BTN.main}>{yes}</button><button type="button" onClick={() => setAsk(false)} className={BTN.plain}>Abbrechen</button></div>
    </div>
  );
}

export type Toast = { id: number; tone: 'good' | 'bad' | 'info'; text: string; action?: { label: string; run: () => void } };
export function useToasts() {
  const [list, setList] = useState<Toast[]>([]), next = useRef(1), timers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const drop = useCallback((id: number) => setList(l => l.filter(t => t.id !== id)), []);
  const say = useCallback((tone: Toast['tone'], text: string, action?: Toast['action']) => {
    const id = next.current++;
    setList(l => [...l.slice(-2), { id, tone, text, action }]);
    timers.current.push(setTimeout(() => drop(id), action || tone === 'bad' ? 9000 : 4500));
  }, [drop]);
  return { list, say, drop };
}
export function Toasts({ list, drop }: { list: Toast[]; drop: (id: number) => void }) {
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-3 bottom-3 z-[45] flex flex-col items-start gap-2 sm:inset-x-auto sm:left-4 lg:left-[224px]">
      {list.map(t => (
        <div key={t.id} className="pointer-events-auto flex max-w-md animate-slide-up items-center gap-3 rounded-xl bg-gray-900 py-2 pl-4 pr-2 text-sm text-white shadow-xl motion-reduce:animate-none">
          {t.tone === 'good' ? <Check size={16} className="shrink-0 text-emerald-300" aria-hidden /> : t.tone === 'bad' ? <AlertTriangle size={16} className="shrink-0 text-red-300" aria-hidden /> : <Info size={16} className="shrink-0 text-sky-300" aria-hidden />}
          <span className="min-w-0 py-1">{t.text}</span>
          {t.action && <button type="button" onClick={() => { t.action!.run(); drop(t.id); }} className="min-h-[36px] shrink-0 rounded-lg px-2.5 font-bold text-gold-400 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400">{t.action.label}</button>}
          <button type="button" onClick={() => drop(t.id)} aria-label="Meldung schließen" className="shrink-0 rounded-lg p-2 text-gray-300 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"><X size={14} /></button>
        </div>
      ))}
    </div>
  );
}
