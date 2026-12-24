'use client';

// Live-Tab, neue Ansicht: kleine Bausteine für Liste, Stufen, Karte und Seitenleiste.
import { AlertTriangle, Bot, Check, Monitor, PhoneCall, Repeat, Smartphone, Tablet, MessageCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Tag } from '../../bookings/parts';
import { fmtPct, heat } from '../Prediction';
import { doing, stuckFor, flag, presence, type Row, sourceTone, type StageNo, STAGES } from './model';

export const CARD = 'rounded-2xl bg-white shadow-sm ring-1 ring-gray-200/70';
/** Stufen sind eine Reihenfolge: ein Blau, hell nach dunkel; Buchung ist der Erfolg und deshalb grün. */
export const STAGE_FILL: Record<StageNo, string> = { 1: 'bg-[#6b9ad6]', 2: 'bg-[#3568b0]', 3: 'bg-primary-600', 4: 'bg-emerald-600' };

export function Chance({ row, size = 46 }: { row: Row; size?: number }) {
  const w = 4, r = (size - w) / 2, c = 2 * Math.PI * r;
  if (row.stage === 4) return <span style={{ width: size, height: size }} className="grid shrink-0 place-items-center rounded-full bg-emerald-600 text-lg font-bold text-white" title="Bu ziyarette rezervasyon yaptı"><Check size={20} strokeWidth={3} aria-hidden /><span className="sr-only">Rezervasyon yaptı</span></span>;
  if (row.p === null) return <span style={{ width: size, height: size }} className="grid shrink-0 place-items-center rounded-full bg-gray-100 text-gray-500">{row.bot ? <Bot size={18} aria-label="Bot" /> : <Device kind={row.device} size={18} />}</span>;
  const h = heat(row.p);
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }} title={`Sipariş ihtimali %${fmtPct(row.p)} (${h.label.toLowerCase()})${Math.abs(row.delta) >= 0.03 ? `, ${row.delta > 0 ? 'yükseliyor' : 'düşüyor'}` : ''}`}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden><circle cx={size / 2} cy={size / 2} r={r} stroke="#e5e7eb" strokeWidth={w} fill="none" /><circle cx={size / 2} cy={size / 2} r={r} stroke={h.ring} strokeWidth={w} fill="none" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0.03, Math.min(1, row.p)))} className="transition-[stroke-dashoffset] duration-700 motion-reduce:transition-none" /></svg>
      <span className="absolute inset-0 grid place-items-center text-xs font-bold tabular-nums text-gray-900">%{fmtPct(row.p)}</span>
      {Math.abs(row.delta) >= 0.03 && <span aria-hidden className={cn('absolute -right-1 -top-1 grid h-4 w-4 place-items-center rounded-full text-[10px] font-bold leading-none text-white ring-2 ring-white', row.delta > 0 ? 'bg-emerald-600' : 'bg-red-600')}>{row.delta > 0 ? '↑' : '↓'}</span>}
    </span>
  );
}

export function Device({ kind, size = 14 }: { kind: string | null; size?: number }) {
  const Icon = kind === 'mobile' ? Smartphone : kind === 'tablet' ? Tablet : Monitor;
  return <Icon size={size} className="shrink-0" aria-label={kind === 'mobile' ? 'Telefon' : kind === 'tablet' ? 'Tablet' : 'Bilgisayar'} />;
}

export function Presence({ row, className }: { row: Row; className?: string }) {
  const s = presence(row);
  return <span className={cn('inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold', s.tone, className)}><span className={cn('h-2 w-2 rounded-full', s.dot, row.live && row.idle <= 10 && 'animate-pulse motion-reduce:animate-none')} aria-hidden />{s.text}</span>;
}

export function StageBar({ row, className }: { row: Row; className?: string }) {
  const stuck = stuckFor(row);
  return (
    <span className={cn('block', className)} title={STAGES[row.stage - 1].hint}>
      <span className="block truncate text-xs font-semibold text-gray-800" title={doing(row)}>{doing(row)}{stuck && <span className="font-normal text-gray-600"> · {stuck}</span>}</span>
      <span className="mt-1 flex gap-0.5" aria-hidden>{STAGES.map(s => <span key={s.no} className={cn('h-1.5 flex-1 rounded-full', s.no <= row.stage ? STAGE_FILL[row.stage] : 'bg-gray-200')} />)}</span>
    </span>
  );
}

/** Ort und Herkunft; Kennzeichen, die eine Handlung auslösen können, stehen zuerst */
export function Marks({ row, unread = 0, short }: { row: Row; unread?: number; short?: boolean }) {
  const errors = row.form_errors + row.tech_errors;
  return (
    <>
      {row.bot && <Tag tone="bad">Bot</Tag>}
      {unread > 0 && <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-600 px-2 py-0.5 text-xs font-bold text-white"><MessageCircle size={11} aria-hidden />{unread} yeni mesaj</span>}
      {errors > 0 && row.stage < 4 && <Tag tone="bad" title={row.form_errors ? 'Formda hata mesajı gördü' : 'Sayfada teknik hata oldu'}><AlertTriangle size={11} aria-hidden />{short ? '' : 'Hata'}</Tag>}
      {!unread && row.chat > 0 && <Tag tone="good" title="Chat’e yazdı"><MessageCircle size={11} aria-hidden />{short ? '' : 'Yazdı'}</Tag>}
      {row.calls > 0 && <Tag tone="good" title="Telefon veya WhatsApp düğmesine bastı"><PhoneCall size={11} aria-hidden />{short ? '' : 'Aradı'}</Tag>}
      {row.past_bookings > 0 ? <span title={`Daha önce ${row.past_bookings} rezervasyon`} className="inline-flex shrink-0 items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-800"><Repeat size={11} aria-hidden />{row.past_bookings}×{short ? '' : ' müşteri'}</span>
        : row.prev_visits > 0 && !short && <Tag tone="quiet">{row.prev_visits + 1}. ziyaret</Tag>}
      {row.site === 'fmt' && <span title="Ziyaretçi flughafen-muenchen-taxi.de sitesinde" className="shrink-0 rounded-full bg-slate-800 px-2 py-0.5 text-xs font-semibold text-amber-300">fmt</span>}
    </>
  );
}
export const Source = ({ row }: { row: Row }) => <Tag tone={sourceTone(row.source)} title={row.keyword ? `Aranan kelime: ${row.keyword}` : row.campaign ? `Kampanya: ${row.campaign}` : undefined} className="max-w-[min(190px,100%)]"><span className="truncate">{row.source}{row.keyword ? ` · ${row.keyword}` : ''}</span></Tag>;
export const Town = ({ row, className }: { row: Row; className?: string }) => <span className={cn('truncate font-bold text-gray-900', className)}><span aria-hidden>{flag(row.country)} </span>{row.city || 'Konum bilinmiyor'}</span>;
