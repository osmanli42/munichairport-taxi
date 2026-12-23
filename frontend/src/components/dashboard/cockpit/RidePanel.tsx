'use client';

// Alles zu einer Fahrt: Fahrer eintragen, Gast anrufen oder anschreiben, Route, Fahrtdaten für den Fahrer.
// Rechts neben dem Dashboard, auf dem Handy von unten.
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Baby, Building2, CalendarDays, Check, ChevronLeft, ChevronRight, Copy, CreditCard, ExternalLink, Luggage, MapPin, Navigation, Phone, Plane, Signpost, StickyNote, UserRound, X } from 'lucide-react';
import { telLink } from '@/lib/tracking';
import { cn } from '@/lib/utils';
import { BTN, WhatsAppLink } from '../../dispo/parts';
import { dayLabel, fmtDuration, hhmm, plural, wallMinutes } from '../shared';
import type { DriverChoice } from '../types';
import { driverFit, driverText, fare, flightView, FREMD, guestText, mapsLink, Ride, stateOf, TEMPLATES, TemplateKey, TONE } from './model';

export function CopyText({ text, label = 'Kopieren' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 2000); return () => clearTimeout(t); }, [done]);
  return (
    <button type="button" onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true), () => window.prompt('Text kopieren:', text))} className={BTN.plain}>
      {done ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}<span aria-live="polite">{done ? 'Kopiert' : label}</span>
    </button>
  );
}

export default function RidePanel({ ride: r, dayRides, now, choices, canAssign, assignHint, busy, onAssign, onClose, onStep, onOpenBooking }: {
  ride: Ride; dayRides: Ride[]; now: string; choices: DriverChoice[]; canAssign: boolean; assignHint: string | null; busy: boolean;
  onAssign: (r: Ride, drivers: string[]) => void; onClose: () => void; onStep: (by: number) => void; onOpenBooking: (id: number) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [text, setText] = useState<{ key: TemplateKey; value: string } | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); setText(null); setAll(false); }, [r.key]);
  useEffect(() => {
    // Das Buchungsfenster liegt darüber und wird zuerst geschlossen
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.fixed.inset-0.z-50, .fixed.inset-0.z-\\[60\\]')) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const b = r.booking, state = stateOf(r, now), fv = flightView(r.flightRow);
  const facts = ([
    [UserRound, [r.passengers && plural(r.passengers, 'Person', 'Personen'), r.vehicle]],
    [Luggage, [b?.luggage_count && `${b.luggage_count} Gepäck`]],
    [Baby, [b?.child_seat && 'Kindersitz']],
    [Signpost, [r.fromAir && b?.pickup_sign && `Abholschild: ${b.pickup_sign}`]],
    [Building2, [b?.company_name]],
    [CreditCard, [r.price && `${fare(r)}${r.estimated ? ' (geschätzt)' : ''}`, r.pay, r.paid ? 'bezahlt' : r.payFailed ? 'Abbuchung fehlgeschlagen' : r.payOpen && 'noch nicht abgebucht', r.roundtrip && 'Preis für Hin- und Rückfahrt']],
    [StickyNote, [b?.notes]],
    [CalendarDays, [r.note && `Kalender: ${r.note}`]],
  ] as const).map(([Icon, parts]) => ({ Icon, text: parts.filter(Boolean).join(' · ') })).filter(f => f.text);

  const same = (x: string, y: string) => x.toLowerCase() === y.toLowerCase();
  const fit = (name: string) => driverFit(dayRides.filter(o => o.drivers.some(d => same(d, name))), r);
  const list = choices.filter(c => all || c.kind === 'own' || c.kind === 'partner' || c.name === FREMD || r.drivers.some(d => same(d, c.name)));
  const forDriver = driverText([r], r.date);

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/40 sm:hidden" onClick={onClose} aria-hidden />
      <div ref={panel} tabIndex={-1} role="dialog" aria-label={`Fahrt ${hhmm(r.time)} Uhr, ${r.name}`}
        className="cockpit fixed inset-x-0 bottom-0 z-40 flex max-h-[85vh] animate-slide-up flex-col rounded-t-2xl bg-white shadow-2xl outline-none motion-reduce:animate-none sm:inset-x-auto sm:bottom-0 sm:right-0 sm:top-16 sm:max-h-none sm:w-[400px] sm:animate-none sm:rounded-none sm:border-l sm:border-gray-200">
        <header className="flex items-center gap-2 border-b border-gray-100 px-4 py-3">
          <p className="min-w-0 flex-1 leading-tight"><span className="text-xl font-bold tabular-nums text-gray-900">{hhmm(r.time)}</span>
            <span className={cn('ml-2 rounded-full px-2 py-0.5 text-xs font-semibold', state === 'running' ? TONE.good : state === 'past' ? TONE.quiet : TONE.info)}>
              {state === 'running' ? 'läuft' : state === 'past' ? 'vorbei' : `in ${fmtDuration(wallMinutes(r.time) - wallMinutes(now))}`}</span>
            <span className="mt-0.5 block text-xs font-medium text-gray-500">{dayLabel(r.date, { weekday: 'long', day: '2-digit', month: 'long' })}{r.roundtrip ? ` · ${r.roundtrip === 'hin' ? 'Hinfahrt' : 'Rückfahrt'}` : ''}</span></p>
          <button type="button" onClick={() => onStep(-1)} aria-label="Vorherige Fahrt" className={BTN.icon}><ChevronLeft size={16} /></button>
          <button type="button" onClick={() => onStep(1)} aria-label="Nächste Fahrt" className={BTN.icon}><ChevronRight size={16} /></button>
          <button type="button" onClick={onClose} aria-label="Schließen" className={BTN.icon}><X size={16} /></button>
        </header>
        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          <div className="space-y-2 text-sm">
            <p className="text-lg font-bold leading-tight text-gray-900">{r.name}</p>
            {([['Von', r.from], ['Über', r.via], ['Nach', r.to]] as const).map(([label, address]) => (label !== 'Über' || address) && (
              <p key={label} className="flex gap-2.5"><MapPin size={16} className={cn('mt-0.5 shrink-0', label === 'Nach' ? 'text-primary-600' : 'text-gray-400')} aria-hidden /><span className="text-gray-900"><span className="mr-1 text-gray-500">{label}</span>{address || 'keine Adresse'}</span></p>
            ))}
            {r.flight && (
              <p className="flex items-center gap-2.5"><Plane size={16} className="shrink-0 text-gray-400" aria-hidden />
                <a href={`https://www.google.com/search?q=${encodeURIComponent(`flight ${r.flight}`)}`} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary-600 hover:underline">{r.flight}</a>
                {fv && <span className={cn('rounded-full px-2 py-0.5 text-xs font-semibold', TONE[fv.tone])}>{fv.text}</span>}</p>
            )}
            {r.conflict && <p className="flex gap-2 rounded-lg bg-red-50 px-3 py-2 text-red-800"><AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />{r.conflict}</p>}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {r.phone && <a href={telLink(r.phone)} className={BTN.main}><Phone size={15} aria-hidden /> Anrufen</a>}
            {r.from && r.to && <a href={mapsLink(r)} target="_blank" rel="noopener noreferrer" className={BTN.plain}><Navigation size={15} aria-hidden /> Route</a>}
            {b && <button type="button" onClick={() => onOpenBooking(b.id)} className={BTN.plain}><ExternalLink size={15} aria-hidden /> Buchung</button>}
            {r.link && <a href={r.link} target="_blank" rel="noopener noreferrer" className={BTN.plain}><CalendarDays size={15} aria-hidden /> Termin</a>}
          </div>
          {facts.length > 0 && <ul className="space-y-2 border-t border-gray-100 pt-4 text-sm text-gray-800">{facts.map(({ Icon, text: t }) => <li key={t} className="flex gap-2.5"><Icon size={16} className="mt-0.5 shrink-0 text-gray-400" aria-hidden /><span className="min-w-0 whitespace-pre-line break-words">{t}</span></li>)}</ul>}

          <div className="border-t border-gray-100 pt-4">
            <h4 id="dash-who" className="mb-1 text-sm font-bold text-gray-900">Fahrer</h4>
            {!canAssign || !r.entry ? (
              <p className="text-sm text-gray-600">{r.drivers.join(' & ') || 'Noch niemand eingeteilt'}<span className="mt-0.5 block text-xs text-gray-500">{r.locked || assignHint}</span></p>
            ) : <>
              <p className="mb-2 text-xs text-gray-600">Antippen trägt den Namen im Google Kalender ein.</p>
              <div role="group" aria-labelledby="dash-who" className="grid grid-cols-2 gap-1.5">
                {list.map(c => {
                  const on = r.drivers.some(d => same(d, c.name)), f = fit(c.name);
                  return (
                    <button key={c.name} type="button" aria-pressed={on} disabled={busy} onClick={() => onAssign(r, on ? r.drivers.filter(d => !same(d, c.name)) : [c.name])}
                      className={cn('min-h-[44px] rounded-lg border px-2.5 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 disabled:opacity-60', on ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-200 hover:bg-gray-50')}>
                      <span className="flex items-center gap-1 text-sm font-semibold">{on && <Check size={14} aria-hidden />}{c.name === FREMD ? 'Fremdtaxi' : c.name}</span>
                      <span className={cn('block text-xs', on ? 'text-primary-100' : f.warn && c.name !== FREMD ? 'font-semibold text-amber-800' : 'text-gray-500')}>{on ? 'antippen entfernt ihn' : c.name === FREMD ? '„Taxi gitti“' : f.warn ? f.text : c.kind === 'partner' ? 'Partner, frei' : 'frei'}</span>
                    </button>
                  );
                })}
              </div>
              {!all && choices.length > list.length && <button type="button" onClick={() => setAll(true)} className="mt-2 text-xs font-semibold text-primary-600 hover:underline">Weitere Fahrer anzeigen ({choices.length - list.length})</button>}
            </>}
          </div>

          {r.phone && (
            <div className="border-t border-gray-100 pt-4">
              <h4 className="mb-1 text-sm font-bold text-gray-900">Nachricht an den Gast</h4>
              <p className="mb-2 text-xs text-gray-600">Auf {r.lang === 'de' ? 'Deutsch' : 'Englisch'}, änderbar. Gesendet wird erst in WhatsApp.</p>
              <div className="flex flex-wrap gap-1.5">
                {TEMPLATES.map(([key, label]) => <button key={key} type="button" aria-pressed={text?.key === key} onClick={() => setText({ key, value: guestText(r, key) })}
                  className={cn('min-h-[36px] rounded-full border px-3 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', text?.key === key ? 'border-primary-600 bg-primary-50 text-primary-700' : 'border-gray-300 text-gray-700 hover:bg-gray-50')}>{label}</button>)}
              </div>
              {text && <div className="mt-2 space-y-2">
                <textarea aria-label="Nachricht" value={text.value} onChange={e => setText({ ...text, value: e.target.value })} rows={7} className="w-full rounded-lg border border-gray-300 p-2.5 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500" />
                <div className="flex flex-wrap gap-2"><WhatsAppLink text={text.value} phone={r.phone}>In WhatsApp öffnen</WhatsAppLink><CopyText text={text.value} /></div>
              </div>}
            </div>
          )}
          <div className="border-t border-gray-100 pt-4">
            <h4 className="mb-1 text-sm font-bold text-gray-900">Fahrtdaten für den Fahrer</h4>
            <p className="mb-2 text-xs text-gray-600">Name, Telefon, Adressen, Zahlung. Empfänger in WhatsApp wählen.</p>
            <div className="flex flex-wrap gap-2"><WhatsAppLink text={forDriver}>WhatsApp</WhatsAppLink><CopyText text={forDriver} /></div>
          </div>
        </div>
      </div>
    </>
  );
}
