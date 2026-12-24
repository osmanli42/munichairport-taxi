'use client';

// Alles zu einer Buchung, ohne die Liste zu verlassen: nächster Schritt, Ablauf, Fahrt, Nachricht an den Gast,
// Fahrerdaten, Kundengeschichte. Rechts neben der Liste, auf dem Handy von unten.
import { ReactNode, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeftRight, Baby, Building2, CalendarClock, Check, ChevronLeft, ChevronRight, CopyPlus, FileText, Languages, Luggage, MapPin, Maximize2, Navigation, Pencil, Phone, Plane, RefreshCw, Signpost, StickyNote, Tag as TagIcon, Trash2, UserRound, X, XCircle } from 'lucide-react';
import FinalConfirmButton from '@/components/booking/FinalConfirmButton';
import ResendAdminMailButton from '@/components/booking/ResendAdminMailButton';
import { GutscheinButton } from '@/components/discount/PersonalLinkPanel';
import BookingTrackingPanel from '@/components/tracking/BookingTrackingPanel';
import { adminApi } from '@/lib/api';
import { parsePhone } from '@/lib/phone';
import { telLink } from '@/lib/tracking';
import { cn, formatPrice } from '@/lib/utils';
import { BTN, WhatsAppLink } from '../dispo/parts';
import { CopyText } from '../dashboard/cockpit/RidePanel';
import { driverText, guestText, mapsLink, money, place, TEMPLATES, VEHICLE } from '../dashboard/cockpit/model';
import { dayLabel, fmtDuration, hhmm, plural, wall, wallMinutes } from '../dashboard/shared';
import { askFlightText, askInvoiceText, type AutoVia, berlin, canCharge, completeEffects, CustomerOf, flightLeg, isTransfer, LegKind, nextStep, payLabel, QUEUE, rideOf, Row, routeOf, Stage, stages, STATUS, STEP, StepKey } from './model';
import InvoiceSection from './InvoiceSection';
import { Ask, Badges, FOCUS, StageIcon, StatusTag } from './parts';

export type Actions = {
  status: (b: Row, status: 'confirmed' | 'completed') => Promise<void>; tax: (b: Row, rate: 7 | 19) => Promise<void>; transfer: (b: Row, paid: boolean) => Promise<void>;
  flight: (b: Row, no: string, leg: LegKind) => Promise<void>; charge: (b: Row) => Promise<void>; mail: (b: Row) => Promise<void>; sentConfirm: (b: Row, at: string) => void;
  stripeDate: (b: Row, day: string | null) => Promise<void>; changed: () => void;
  edit: (b: Row) => void; full: (b: Row) => void;
  invoice: (b: Row, mode: 'rechnung' | 'proforma') => void; autoInvoice: (b: Row, on: boolean, address: string) => Promise<void>; cancel: (b: Row) => void; remove: (b: Row) => void; copy: (b: Row, swap: boolean) => void; customer: (b: Row) => void; open: (id: number) => void;
};
type Text = { key: string; value: string };
const h4 = 'mb-2 text-sm font-bold text-gray-900', section = 'border-t border-gray-100 pt-4';

function StepCard({ b, step, now, hint, busy, act, onText }: { b: Row; step: StepKey; now: string; hint: string; busy: boolean; act: Actions; onText: (t: Text) => void }) {
  const [flight, setFlight] = useState(''), bad = step === 'mail' || step === 'invoice' || (step === 'charge' && b.charge_status === 'failed'), effects = completeEffects(b, now);
  const body: Record<StepKey, ReactNode> = {
    confirm: <button type="button" disabled={busy} onClick={() => act.status(b, 'confirmed')} className={BTN.main}><Check size={15} aria-hidden />Bestätigen</button>,
    confirm_mail: <FinalConfirmButton booking={b} onSent={at => act.sentConfirm(b, at)} />,
    charge: canCharge(b) ? <Ask label={b.charge_status === 'failed' ? 'Erneut abbuchen' : `${formatPrice(b.price)} abbuchen`} question={`${formatPrice(b.price)} jetzt von der Karte${b.card_last4 ? ` ···· ${b.card_last4}` : ''} abbuchen?`} yes="Ja, abbuchen" busy={busy} onYes={() => act.charge(b)} /> : <button type="button" onClick={() => act.full(b)} className={BTN.plain}><Maximize2 size={15} aria-hidden />Kartendaten in den Details</button>,
    transfer: <div className="flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={() => act.transfer(b, true)} className={BTN.yes}><Check size={15} aria-hidden />{formatPrice(b.price)} ist da</button><button type="button" onClick={() => act.invoice(b, 'proforma')} className={BTN.plain}><FileText size={15} aria-hidden />Proforma</button></div>,
    complete: effects.length ? <Ask label="Abschließen" question="Fahrt abschließen?" notes={effects} yes="Ja, abschließen" busy={busy} onYes={() => act.status(b, 'completed')} /> : <button type="button" disabled={busy} onClick={() => act.status(b, 'completed')} className={BTN.main}><Check size={15} aria-hidden />Abschließen</button>,
    mail: <><p className="mb-2 text-sm text-gray-700">{b.mail_last_error || `An ${b.email}`}</p><Ask label="Erneut senden" question={`Buchungs-E-Mail noch einmal an ${b.email} senden?`} yes="Ja, senden" busy={busy} onYes={() => act.mail(b)} /></>,
    invoice: <><p className="mb-2 text-sm text-gray-700">{b.rechnung_error || 'Kein Grund gespeichert.'}</p><button type="button" onClick={() => act.invoice(b, 'rechnung')} className={BTN.main}><FileText size={15} aria-hidden />Rechnung senden</button></>,
    flight: <div className="space-y-2">
      <form onSubmit={e => { e.preventDefault(); if (flight.trim()) void act.flight(b, flight.trim().toUpperCase(), flightLeg(b, now) || 'hin'); }} className="flex gap-2">
        <input value={flight} onChange={e => setFlight(e.target.value)} aria-label="Flugnummer" placeholder="z. B. LH1871" maxLength={10} className="h-10 min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 text-sm uppercase placeholder:normal-case focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500" />
        <button type="submit" disabled={busy || !flight.trim()} className={BTN.main}>Eintragen</button></form>
      {b.phone && <button type="button" onClick={() => onText({ key: 'flight', value: askFlightText(b, flightLeg(b, now) || 'hin') })} className="text-sm font-semibold text-primary-600 hover:underline">Beim Gast per WhatsApp nachfragen</button>}
    </div>,
    tax: <TaxButtons b={b} busy={busy} act={act} />,
  };
  return (
    <section aria-label="Nächster Schritt" className={cn('rounded-xl p-3.5', bad ? 'bg-red-50 ring-1 ring-red-200' : 'bg-gold-50 ring-1 ring-gold-200')}>
      <p className={cn('text-xs font-semibold', bad ? 'text-red-800' : 'text-gold-800')}>Nächster Schritt</p>
      <h4 className="mb-0.5 text-base font-bold text-gray-900">{STEP[step].title}</h4>
      <p className="mb-3 text-sm text-gray-700">{step === 'charge' && b.charge_error ? b.charge_error : hint}</p>
      {body[step]}
    </section>
  );
}
const TaxButtons = ({ b, busy, act }: { b: Row; busy: boolean; act: Actions }) => (
  <span className="inline-flex gap-1.5" role="group" aria-label="Steuersatz">{([7, 19] as const).map(r => <button key={r} type="button" disabled={busy} aria-pressed={b.steuersatz === r} onClick={() => act.tax(b, r)} className={cn('min-h-[36px] rounded-lg border px-3 text-sm font-semibold disabled:opacity-50', FOCUS, b.steuersatz === r ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50')}>{r} %</button>)}</span>
);
const HINT: Record<StepKey, string> = {
  ...Object.fromEntries(Object.values(QUEUE).map(q => [q.step, q.hint])) as Record<StepKey, string>,
  confirm: 'Die Buchung ist neu und noch nicht bestätigt.', charge: 'Die Karte ist hinterlegt, aber noch nicht belastet.', flight: 'Abholung am Terminal, aber es fehlt die Flugnummer.',
};

function Leg({ b, leg, label }: { b: Row; leg: LegKind; label?: string }) {
  const r = routeOf(b, leg), time = wall(leg === 'rueck' ? b.return_datetime : b.pickup_datetime), flight = leg === 'rueck' ? b.return_flight_number : b.flight_number, ride = rideOf(b, leg);
  return (
    <div className="space-y-2 text-sm">
      {label && <p className="font-semibold text-gray-900">{label} · {dayLabel(time.slice(0, 10), { weekday: 'short', day: '2-digit', month: '2-digit' })} um {hhmm(time)}</p>}
      {([['Von', r.from], ['Über', r.via], ['Nach', r.to]] as const).map(([k, address]) => (k !== 'Über' || address) && (
        <p key={k} className="flex gap-2.5"><MapPin size={16} className={cn('mt-0.5 shrink-0', k === 'Nach' ? 'text-primary-600' : 'text-gray-400')} aria-hidden /><span className="text-gray-900"><span className="mr-1 text-gray-500">{k}</span>{address || 'keine Adresse'}</span></p>
      ))}
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-[26px]">
        {flight && <a href={`https://www.google.com/search?q=${encodeURIComponent(`flight ${flight}`)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 font-semibold text-primary-600 hover:underline"><Plane size={15} aria-hidden />{flight}</a>}
        <a href={mapsLink(ride)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 font-semibold text-primary-600 hover:underline"><Navigation size={15} aria-hidden />Route</a>
        {leg === 'hin' && b.distance_km ? <span className="text-gray-500">{Math.round(Number(b.distance_km))} km{b.duration_minutes ? `, ${b.duration_minutes} Min` : ''}</span> : null}
      </p>
    </div>
  );
}

export default function BookingDrawer({ b, leg, now, queue, drivers, autoInvoice, busy, act, onClose, onNav }: {
  b: Row; leg: LegKind; now: string; queue?: string; drivers: string[]; autoInvoice: AutoVia; busy: boolean; act: Actions; onClose: () => void; onNav: ((by: number) => void) | null;
}) {
  const panel = useRef<HTMLDivElement>(null), msg = useRef<HTMLDivElement>(null);
  const [text, setText] = useState<Text | null>(null), [past, setPast] = useState<CustomerOf | null>(null);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); setText(null); }, [b.id]);
  useEffect(() => { let live = true; setPast(null); adminApi.getBoardCustomer(b.id).then(d => { if (live) setPast(d); }, () => undefined); return () => { live = false; }; }, [b.id]);
  useEffect(() => { if (text?.key === 'flight' || text?.key === 'invoice') msg.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [text?.key]);

  const time = wall(leg === 'rueck' ? b.return_datetime : b.pickup_datetime), mins = wallMinutes(time) - wallMinutes(now), off = b.status === 'cancelled', round = b.trip_type === 'roundtrip' && !!b.return_datetime;
  const step = nextStep(b, now, queue), list = stages(b, now, !!autoInvoice), ride = rideOf(b, leg), forDriver = driverText([ride], ride.date);
  const facts = ([
    [UserRound, [plural(b.passengers, 'Person', 'Personen'), VEHICLE[b.vehicle_type] || b.vehicle_type]],
    [Luggage, [b.luggage_count > 0 && `${b.luggage_count} Gepäck`, b.fahrrad_count ? plural(b.fahrrad_count, 'Fahrrad', 'Fahrräder') : null]],
    [Baby, [b.child_seat ? b.child_seat_details || 'Kindersitz' : null]],
    [Signpost, [b.pickup_sign && `Abholschild: ${b.pickup_sign}`]],
    [Building2, [b.company_name]],
    [TagIcon, [b.promo_code && `Code ${b.promo_code}`, Number(b.discount_amount) > 0 && `${money(Number(b.discount_amount))} Rabatt`]],
    [Languages, [b.language && b.language !== 'de' && `Sprache: ${b.language.toUpperCase()}`]],
    [StickyNote, [b.notes]],
    [FileText, [(b.rechnung_number || off) && b.rechnung_adresse && `Rechnung an:\n${b.rechnung_adresse}`]],
    [CalendarClock, [`gebucht ${dayLabel(berlin(b.created_at).slice(0, 10), { day: '2-digit', month: '2-digit', year: 'numeric' })} um ${hhmm(berlin(b.created_at))}`]],
  ] as const).map(([Icon, parts]) => ({ Icon, text: parts.filter(Boolean).join(' · ') })).filter(f => f.text);
  const warn = [
    b.phone && !parsePhone(b.phone_e164 || b.phone).ok && 'Telefonnummer nicht prüfbar, bitte vor der Fahrt bestätigen.',
    b.phone && b.phone_line_type && b.phone_line_type !== 'mobile' && `Kein Handy (${b.phone_line_type}), WhatsApp kommt eventuell nicht an.`,
    b.flight_number && b.flight_validated !== '1' && `Flug ${b.flight_number} ist nicht verifiziert.`,
    b.calendar_auto && !b.email && 'Keine E-Mail-Adresse, Bestätigung und Rechnung gehen so nicht raus.',
    b.calendar_price_estimated && 'Preis geschätzt, im Kalender stand keiner.',
  ].filter((x): x is string => !!x);
  const others = past?.bookings.filter(o => o.id !== b.id) || [], c = past?.customer;

  const line: Record<Stage['key'], ReactNode> = {
    confirm: b.status === 'new' && step !== 'confirm' ? <button type="button" disabled={busy} onClick={() => act.status(b, 'confirmed')} className={cn(BTN.plain, 'min-h-[36px]')}>Bestätigen</button> : null,
    pay: isTransfer(b) ? (b.ueberweisung_paid_at ? <button type="button" disabled={busy} onClick={() => act.transfer(b, false)} className="text-xs font-semibold text-gray-600 hover:underline">doch nicht</button> : step !== 'transfer' ? <button type="button" disabled={busy} onClick={() => act.transfer(b, true)} className={cn(BTN.plain, 'min-h-[36px]')}>Eingegangen</button> : null)
      : canCharge(b) && step !== 'charge' ? <Ask label="Abbuchen" question={`${formatPrice(b.price)} jetzt abbuchen?`} yes="Ja, abbuchen" busy={busy} onYes={() => act.charge(b)} className={cn(BTN.plain, 'min-h-[36px]')} /> : null,
    ride: b.status === 'confirmed' && step !== 'complete' ? <Ask label="Abschließen" question="Fahrt abschließen?" notes={completeEffects(b, now)} yes="Ja, abschließen" busy={busy} onYes={() => act.status(b, 'completed')} className={cn(BTN.plain, 'min-h-[36px]')} />
      : b.status === 'completed' ? <button type="button" disabled={busy} onClick={() => act.status(b, 'confirmed')} className="text-xs font-semibold text-gray-600 hover:underline">wieder öffnen</button> : null,
    invoice: null,
  };

  return (
    <>
      <div className="fixed inset-0 z-[43] bg-black/40 sm:hidden" onClick={onClose} aria-hidden />
      <div ref={panel} tabIndex={-1} role="dialog" aria-label={`Buchung ${b.booking_number}, ${b.name}`}
        className="cockpit fixed inset-x-0 bottom-0 z-[43] flex max-h-[88vh] animate-slide-up flex-col rounded-t-2xl bg-white shadow-2xl outline-none motion-reduce:animate-none sm:inset-x-auto sm:bottom-0 sm:right-0 sm:top-16 sm:max-h-none sm:w-[420px] sm:animate-none sm:rounded-none sm:border-l sm:border-gray-200">
        <header className="flex items-start gap-2 border-b border-gray-100 px-4 py-3">
          <div className="min-w-0 flex-1 leading-tight">
            <p className="flex flex-wrap items-center gap-2"><span className="text-2xl font-bold tabular-nums text-gray-900">{hhmm(time)}</span><StatusTag status={b.status} />
              {!off && b.status !== 'completed' && mins > 0 && <span className="text-xs font-semibold text-primary-600">in {fmtDuration(mins)}</span>}</p>
            <p className="mt-0.5 text-sm text-gray-600">{dayLabel(time.slice(0, 10), { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}{round ? ` · ${leg === 'hin' ? 'Hinfahrt' : 'Rückfahrt'}` : ''}</p>
          </div>
          {onNav && <><button type="button" onClick={() => onNav(-1)} aria-label="Vorherige Buchung" className={BTN.icon}><ChevronLeft size={16} /></button>
            <button type="button" onClick={() => onNav(1)} aria-label="Nächste Buchung" className={BTN.icon}><ChevronRight size={16} /></button></>}
          <button type="button" onClick={onClose} aria-label="Schließen" className={BTN.icon}><X size={16} /></button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          <div>
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 text-lg font-bold leading-tight text-gray-900">{b.name}</p>
              <p className="shrink-0 text-right leading-tight"><span className={cn('block text-lg font-bold tabular-nums text-gray-900', off && 'line-through')}>{b.calendar_price_estimated ? '~' : ''}{formatPrice(b.price)}</span><span className="text-xs text-gray-500">{payLabel(b)}{round ? ', Hin und Rück' : ''}</span></p>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5"><Badges b={b} onCustomer={() => act.customer(b)} /><span className="select-all font-mono text-xs text-gray-500">{b.booking_number}</span></div>
          </div>

          {step && <StepCard key={`${b.id}${step}`} b={b} step={step} now={now} hint={step === 'charge' && b.charge_status === 'failed' ? QUEUE.charge_failed.hint : HINT[step]} busy={busy} act={act} onText={setText} />}
          {off && <p className="rounded-xl bg-red-50 px-3.5 py-3 text-sm text-red-800">Storniert{b.cancelled_at ? ` am ${dayLabel(berlin(b.cancelled_at).slice(0, 10), { day: '2-digit', month: '2-digit', year: 'numeric' })}` : ''}{b.cancel_note ? `. Hinweis an den Kunden: ${b.cancel_note}` : '.'}</p>}

          <div className="grid grid-cols-2 gap-2">
            {b.phone && <a href={telLink(b.phone_e164 || b.phone)} className={BTN.main}><Phone size={15} aria-hidden />Anrufen</a>}
            {b.phone && <WhatsAppLink text="" phone={b.phone_e164 || b.phone}>WhatsApp</WhatsAppLink>}
            <button type="button" onClick={() => act.edit(b)} className={BTN.plain}><Pencil size={15} aria-hidden />Bearbeiten</button>
            <button type="button" onClick={() => act.full(b)} className={BTN.plain}><Maximize2 size={15} aria-hidden />Alle Details</button>
            <span className="col-span-2 flex flex-wrap items-center justify-end gap-2"><ResendAdminMailButton key={`am${b.id}`} bookingId={b.id} /><GutscheinButton key={`gs${b.id}`} prefill={{ name: b.name, email: b.email, lang: b.language }} /></span>
          </div>
          {warn.length > 0 && !off && <ul className="space-y-1.5 rounded-xl bg-amber-50 px-3.5 py-3 text-sm text-amber-900">{warn.map(w => <li key={w} className="flex gap-2"><AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />{w}</li>)}</ul>}

          <div className={cn(section, 'space-y-4')}>
            <Leg b={b} leg="hin" label={round ? 'Hinfahrt' : undefined} />{round && <Leg b={b} leg="rueck" label="Rückfahrt" />}
            <ul className="space-y-2 text-sm text-gray-800">{facts.map(({ Icon, text: t }) => <li key={t} className="flex gap-2.5"><Icon size={16} className="mt-0.5 shrink-0 text-gray-400" aria-hidden /><span className="min-w-0 whitespace-pre-line break-words">{t}</span></li>)}
              {b.email && <li className="pl-[26px]"><a href={`mailto:${b.email}`} className="break-all text-primary-600 hover:underline">{b.email}</a></li>}</ul>
          </div>

          {!off && <div className={cn(section, 'space-y-3')}>
            <BookingTrackingPanel key={b.id} booking={b} onChanged={act.changed} />
            <div className="flex flex-wrap items-center gap-2"><WhatsAppLink text={forDriver}>Fahrtdaten an Fahrer</WhatsAppLink><CopyText text={forDriver} />{drivers.length > 0 && <span className="text-sm text-gray-600">Eingeteilt: <b className="font-semibold text-gray-900">{drivers.join(' & ')}</b></span>}</div>
          </div>}

          {!off && (
            <div className={section}>
              <h4 className={h4}>Ablauf</h4>
              <ol className="space-y-2.5">
                {b.confirmed_email_sent_at && <li><FinalConfirmButton key={b.id} booking={b} onSent={at => act.sentConfirm(b, at)} /></li>}
                {list.filter(s => s.key !== 'confirm' || !b.confirmed_email_sent_at).map(s => <li key={s.key} className="flex flex-wrap items-center gap-2.5 text-sm"><StageIcon stage={s} /><span className="min-w-0 flex-1 basis-[150px] text-gray-900">{s.text}</span>{line[s.key]}</li>)}
                {step !== 'tax' && <li className="flex items-center gap-2.5 text-sm"><span className={cn('inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold', b.steuersatz ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900')} aria-hidden>%</span><span className="flex-1 text-gray-900">{b.steuersatz ? 'MwSt' : 'MwSt fehlt'}</span><TaxButtons b={b} busy={busy} act={act} /></li>}
                {b.payment_method === 'card' && <li className="flex items-center gap-2.5 text-sm"><span className={cn('inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', b.stripe_payment_date ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-500')} aria-hidden><CalendarClock size={15} /></span><label htmlFor={`stripe${b.id}`} className="flex-1 text-gray-900">Stripe-Zahlungsdatum</label>
                  <input key={`${b.id}${b.stripe_payment_date || ''}`} id={`stripe${b.id}`} type="date" disabled={busy} defaultValue={(b.stripe_payment_date || '').slice(0, 10)} onChange={e => { const v = e.target.value; if (!v || Number(v.slice(0, 4)) >= 2020) void act.stripeDate(b, v || null); }} className="h-9 rounded-lg border border-gray-300 bg-white px-2 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 disabled:opacity-50" /></li>}
              </ol>
              {b.calendar_auto ? <p className="mt-3 text-xs leading-relaxed text-gray-600">Aus dem Google Kalender übernommen. {b.calendar_locked ? 'Hier geändert, deshalb werden Änderungen im Kalender nicht mehr übernommen.' : 'Änderungen im Kalender werden automatisch übernommen, bis Sie die Fahrt hier ändern.'}</p> : null}
            </div>
          )}

          <div className={section}>
            <h4 className={h4}>Rechnung</h4>
            <InvoiceSection b={b} now={now} via={autoInvoice} busy={busy} act={act} onAskAddress={b.phone && !off ? () => setText({ key: 'invoice', value: askInvoiceText(b) }) : null} />
          </div>

          {b.phone && !off && (
            <div className={section} ref={msg}>
              <h4 className={h4}>Nachricht an den Gast</h4>
              <p className="-mt-1 mb-2 text-xs text-gray-600">Auf {ride.lang === 'de' ? 'Deutsch' : 'Englisch'}, änderbar. Gesendet wird erst in WhatsApp.</p>
              <div className="flex flex-wrap gap-1.5">
                {[...TEMPLATES.map(([key, label]) => [key, label, () => guestText(ride, key)] as const), ...(ride.fromAir ? [['flight', 'Flugnummer?', () => askFlightText(b, leg)] as const] : []), ...(b.rechnung_number ? [] : [['invoice', 'Rechnungsadresse?', () => askInvoiceText(b)] as const])].map(([key, label, make]) => <button key={key} type="button" aria-pressed={text?.key === key} onClick={() => setText(text?.key === key ? null : { key, value: make() })}
                  className={cn('min-h-[36px] rounded-full border px-3 text-xs font-semibold', FOCUS, text?.key === key ? 'border-primary-600 bg-primary-50 text-primary-700' : 'border-gray-300 text-gray-700 hover:bg-gray-50')}>{label}</button>)}
              </div>
              {text && <div className="mt-2 space-y-2">
                <textarea aria-label="Nachricht" value={text.value} onChange={e => setText({ ...text, value: e.target.value })} rows={7} className="w-full rounded-lg border border-gray-300 p-2.5 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500" />
                <div className="flex flex-wrap gap-2"><WhatsAppLink text={text.value} phone={b.phone_e164 || b.phone}>In WhatsApp öffnen</WhatsAppLink><CopyText text={text.value} /></div>
              </div>}
            </div>
          )}

          <div className={section}>
            <h4 className={h4}>Kunde</h4>
            {!c ? <p className="text-sm text-gray-500">{past === null ? 'Wird geladen' : 'Keine weiteren Buchungen.'}</p> : <>
              <p className="-mt-1 text-sm text-gray-700">{others.length || c.count > 1 ? <>{plural(c.count, 'Buchung', 'Buchungen')} für <b className="font-semibold text-gray-900">{money(c.revenue)}</b>{c.cancelled ? `, dazu ${c.cancelled} storniert` : ''}, seit {dayLabel(c.first, { month: 'long', year: 'numeric' })}</> : 'Erste Buchung dieses Kunden.'}</p>
              {others.length > 0 && <ul className="mt-2 divide-y divide-gray-100 rounded-lg border border-gray-200">
                {others.slice(0, 5).map(o => <li key={o.id}><button type="button" onClick={() => act.open(o.id)} className={cn('flex min-h-[44px] w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-gray-50', FOCUS)}>
                  <span className="w-[74px] shrink-0 tabular-nums text-gray-600">{dayLabel(wall(o.pickup_datetime).slice(0, 10), { day: '2-digit', month: '2-digit', year: '2-digit' })}</span><span className={cn('min-w-0 flex-1 truncate text-gray-900', o.status === 'cancelled' && 'line-through opacity-60')}>{place(o.pickup_address)} → {place(o.dropoff_address)}</span><span className="shrink-0 font-semibold tabular-nums">{formatPrice(o.price)}</span><span className="sr-only">{STATUS[o.status]?.label}</span></button></li>)}
              </ul>}
              {others.length > 1 && <button type="button" onClick={() => act.customer(b)} className={cn('mt-2 rounded text-sm font-semibold text-primary-600 hover:underline', FOCUS)}>Alle Buchungen dieses Kunden</button>}
            </>}
          </div>

          <div className={cn(section, 'grid grid-cols-2 gap-2')}>
            <button type="button" onClick={() => act.copy(b, false)} className={BTN.plain}><CopyPlus size={15} aria-hidden />Noch einmal</button>
            <button type="button" onClick={() => act.copy(b, true)} className={BTN.plain}><ArrowLeftRight size={15} aria-hidden />Rückfahrt</button>
            {off ? <button type="button" onClick={() => act.remove(b)} className={cn(BTN.plain, 'col-span-2 border-red-300 text-red-700 hover:bg-red-50')}><Trash2 size={15} aria-hidden />Endgültig löschen</button>
              : <button type="button" onClick={() => act.cancel(b)} className={cn(BTN.plain, 'col-span-2 border-red-300 text-red-700 hover:bg-red-50')}><XCircle size={15} aria-hidden />Stornieren</button>}
          </div>
        </div>
      </div>
    </>
  );
}
