'use client';

// Mehrere Buchungen auf einmal: erscheint unten, sobald etwas ausgewählt ist. Storno und Mails gibt es hier bewusst nicht.
import { useState } from 'react';
import { AlertTriangle, Check, CheckCheck, Copy, Download, X } from 'lucide-react';
import { waLink } from '@/lib/tracking';
import { cn } from '@/lib/utils';
import { SWIPE } from './parts';
import { dayLabel, plural, wall } from '../dashboard/shared';
import { driverText, money } from '../dashboard/cockpit/model';
import { completeEffects, legOf, Filters, rideOf, Row } from './model';
import { WhatsAppGlyph } from './WhatsAppGlyph';

const btn = 'inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-sm font-semibold text-white transition-colors hover:bg-white/15 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400';

/** Fahrtdaten aller ausgewählten Buchungen, nach Tagen */
export function bulkDriverText(list: Row[], filters: Filters): string {
  const rides = list.filter(b => b.status !== 'cancelled').map(b => rideOf(b, legOf(b, filters).leg)).sort((a, b) => a.time.localeCompare(b.time));
  return Array.from(new Set(rides.map(r => r.date))).map(d => driverText(rides.filter(r => r.date === d), d)).join('\n\n\n');
}

export default function BulkBar({ list, filters, now, busy, onConfirm, onComplete, onTax, onCsv, onClear }: {
  list: Row[]; filters: Filters; now: string; busy: string | null; onConfirm: (l: Row[]) => void; onComplete: (l: Row[]) => void; onTax: (l: Row[], rate: 7 | 19) => void; onCsv: () => void; onClear: () => void;
}) {
  const [ask, setAsk] = useState(false), [copied, setCopied] = useState(false);
  const fresh = list.filter(b => b.status === 'new'), open = list.filter(b => b.status === 'confirmed'), live = list.filter(b => b.status !== 'cancelled');
  const sum = live.reduce((a, b) => a + (Number(b.price) || 0), 0), text = live.length ? bulkDriverText(list, filters) : '';
  const notes = new Map<string, number>();
  for (const b of open) for (const e of completeEffects(b, now)) { const k = e.startsWith('Die Rechnung') ? 'bekommen sofort ihre Rechnung per E-Mail' : e.startsWith('Die Firmenkarte') ? 'belasten eventuell die Firmenkarte' : 'sind noch nicht gefahren'; notes.set(k, (notes.get(k) || 0) + 1); }
  const span = live.map(b => wall(b.pickup_datetime).slice(0, 10)).sort(), days = span.length ? (span[0] === span[span.length - 1] ? dayLabel(span[0], { day: '2-digit', month: '2-digit' }) : `${dayLabel(span[0], { day: '2-digit', month: '2-digit' })} bis ${dayLabel(span[span.length - 1], { day: '2-digit', month: '2-digit' })}`) : '';

  return (
    <div role="region" aria-label="Ausgewählte Buchungen" className="fixed inset-x-3 bottom-4 z-[42] mx-auto max-w-fit animate-slide-up rounded-2xl bg-primary-800 text-white shadow-2xl motion-reduce:animate-none lg:left-[224px]">
      {ask && (
        <div className="border-b border-white/15 px-4 py-3 text-sm">
          <p className="font-semibold">{plural(open.length, 'Buchung', 'Buchungen')} abschließen?</p>
          {Array.from(notes, ([k, n]) => <p key={k} className="mt-1 flex items-center gap-1.5 text-gold-300"><AlertTriangle size={14} aria-hidden />{n} {k}</p>)}
          <div className="mt-2 flex gap-2"><button type="button" autoFocus onClick={() => { setAsk(false); onComplete(open); }} className={cn(btn, 'bg-gold-400 text-primary-900 hover:bg-gold-300')}>Ja, abschließen</button><button type="button" onClick={() => setAsk(false)} className={btn}>Abbrechen</button></div>
        </div>
      )}
      <div className={cn('flex max-w-full items-center gap-1 p-2', SWIPE)}>
        <p className="shrink-0 whitespace-nowrap px-2 text-sm leading-tight"><b className="font-bold text-gold-400">{list.length} ausgewählt</b><span className="block text-xs text-primary-100">{busy || `${money(sum)}${days ? `, ${days}` : ''}`}</span></p>
        {fresh.length > 0 && <button type="button" disabled={!!busy} onClick={() => onConfirm(fresh)} className={btn}><Check size={15} aria-hidden />{fresh.length} bestätigen</button>}
        {open.length > 0 && <button type="button" disabled={!!busy} aria-expanded={ask} onClick={() => setAsk(a => !a)} className={btn}><CheckCheck size={15} aria-hidden />{open.length} abschließen</button>}
        {live.length > 0 && <span className="flex shrink-0 items-center text-sm text-primary-100"><span className="pl-2 pr-1">MwSt</span>{([7, 19] as const).map(r => <button key={r} type="button" disabled={!!busy} onClick={() => onTax(live, r)} aria-label={`MwSt ${r} % für alle ausgewählten`} className={cn(btn, 'px-2.5')}>{r} %</button>)}</span>}
        {live.length > 0 && <a href={waLink('', text)} target="_blank" rel="noopener noreferrer" className={btn} title="Fahrtdaten aller ausgewählten Buchungen an einen Fahrer"><WhatsAppGlyph size={15} />An Fahrer</a>}
        {live.length > 0 && <button type="button" onClick={() => void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }, () => window.prompt('Text kopieren:', text))} aria-label="Fahrtdaten kopieren" title="Fahrtdaten kopieren" className={btn}>{copied ? <Check size={15} /> : <Copy size={15} />}</button>}
        <button type="button" onClick={onCsv} aria-label="Auswahl als CSV speichern" title="Auswahl als Excel-Tabelle (CSV)" className={btn}><Download size={15} /></button>
        <button type="button" onClick={onClear} aria-label="Auswahl aufheben" className={btn}><X size={16} /></button>
      </div>
    </div>
  );
}
