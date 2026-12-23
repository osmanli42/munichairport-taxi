'use client';

// Alles zur Rechnung einer Buchung: jetzt senden, nach der Fahrt von selbst senden lassen (auch wenn der Gast erst
// später danach fragt), Proforma, gesendete Rechnung ansehen, erneut senden oder stornieren, Rechnungskunde.
import { useEffect, useState } from 'react';
import { AlertTriangle, CalendarClock, Check, ExternalLink, FileText, MailQuestion } from 'lucide-react';
import InvoiceStornoCard from '@/components/booking/InvoiceStornoCard';
import { InvoiceCustomerBookingCard } from '@/components/InvoiceCustomerAdmin';
import { cn } from '@/lib/utils';
import { BTN } from '../dispo/parts';
import { dayLabel, hhmm } from '../dashboard/shared';
import { autoSendAt, berlin, isTransfer, MAX_INVOICE_TRIES, type AutoVia, type Row } from './model';
import { Ask, FOCUS } from './parts';
import type { Actions } from './BookingDrawer';

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';
const day = (d: string) => dayLabel(d.slice(0, 10), { day: '2-digit', month: '2-digit', year: 'numeric' });

function PdfLink({ id, kind, children }: { id: number; kind: 'rechnung' | 'proforma'; children: string }) {
  const token = typeof window !== 'undefined' ? localStorage.getItem('admin_token') : '';
  return <a href={`${API}/admin/bookings/${id}/${kind}.pdf?token=${token}&v=${Date.now()}`} target="_blank" rel="noopener noreferrer" className={cn('inline-flex items-center gap-1 rounded text-sm font-semibold text-primary-600 hover:underline', FOCUS)}>{children}<ExternalLink size={13} aria-hidden /></a>;
}

/** Fragt ein Gast erst später nach der Rechnung: Adresse eintragen, den Versand übernimmt der Server */
function AutoInvoice({ b, now, via, busy, act, onAskAddress }: { b: Row; now: string; via: AutoVia; busy: boolean; act: Actions; onAskAddress: (() => void) | null }) {
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => { setDraft(null); }, [b.rechnung_adresse]);
  const saved = b.rechnung_adresse || '', value = draft ?? saved, on = !!b.rechnung_required || !!via, at = autoSendAt(b), over = !!at && at <= now;
  const tries = b.rechnung_attempts || 0, stuck = tries >= MAX_INVOICE_TRIES, reason = !b.rechnung_required && via ? ` (${via === 'card' ? 'Kreditkarte' : 'Bar'}-Automatik)` : '';
  const state = stuck ? `Nach ${MAX_INVOICE_TRIES} Versuchen gestoppt. Adresse prüfen und neu starten.`
    : !on ? over ? 'Die Fahrt ist vorbei. Adresse eintragen, dann geht die Rechnung sofort raus.' : 'Adresse eintragen und aktivieren, dann geht die Rechnung nach der Fahrt von selbst raus.'
    : over ? `Die Fahrt ist vorbei, die Rechnung geht in Kürze raus${reason}.`
    : `Wird ${at ? `am ${day(at)} gegen ${hhmm(at)} Uhr` : 'nach der Fahrt'} gesendet${reason}.`;
  const save = () => void act.autoInvoice(b, true, value.trim());
  const label = stuck ? 'Speichern und neu versuchen' : on ? 'Adresse speichern' : 'Automatisch senden', blocked = !value.trim() || (!!b.rechnung_required && !tries && value.trim() === saved);
  return (
    <div className={cn('rounded-xl p-3.5 ring-1', stuck ? 'bg-red-50 ring-red-200' : on ? 'bg-emerald-50 ring-emerald-200' : 'bg-gray-50 ring-gray-200')}>
      <p className="flex items-center gap-2 text-sm font-bold text-gray-900"><CalendarClock size={16} className="shrink-0" aria-hidden />Automatische Rechnung</p>
      <p className={cn('mt-1 flex gap-1.5 text-sm', stuck ? 'text-red-800' : on ? 'font-semibold text-emerald-800' : 'text-gray-700')}>{stuck ? <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden /> : on ? <Check size={15} className="mt-0.5 shrink-0" aria-hidden /> : null}{state}</p>
      {b.rechnung_error && <p className="mt-1 text-xs text-red-700">Letzter Fehler: {b.rechnung_error}</p>}
      <label htmlFor={`auto${b.id}`} className="mt-3 block text-sm font-semibold text-gray-900">Rechnungsadresse</label>
      <p className="text-xs text-gray-600">Jede Angabe in eine eigene Zeile, genau so steht sie auf der Rechnung.{on && !saved ? ' Ohne Adresse stehen dort Name und E-Mail.' : ''}</p>
      <textarea id={`auto${b.id}`} value={value} onChange={e => setDraft(e.target.value)} rows={5} maxLength={500} placeholder={'Firmenname\nVor- und Nachname\nStraße und Hausnummer\nPLZ Ort\nLand'}
        className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white p-2.5 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500" />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {over && !blocked ? <Ask key={b.id} label={label} question={`Die Rechnung geht gleich an ${b.email}. Senden?`} yes="Ja, senden" busy={busy} onYes={save} className={BTN.yes} />
          : <button type="button" disabled={busy || blocked} onClick={save} className={BTN.yes}><Check size={15} aria-hidden />{label}</button>}
        {!!b.rechnung_required && <button type="button" disabled={busy} onClick={() => void act.autoInvoice(b, false, saved)} className={BTN.plain}>Deaktivieren</button>}
      </div>
      {onAskAddress && !saved && <button type="button" onClick={onAskAddress} className={cn('mt-2.5 inline-flex items-center gap-1.5 rounded text-sm font-semibold text-primary-600 hover:underline', FOCUS)}><MailQuestion size={15} aria-hidden />Adresse beim Gast per WhatsApp erfragen</button>}
    </div>
  );
}

export default function InvoiceSection({ b, now, via, busy, act, onAskAddress }: { b: Row; now: string; via: AutoVia; busy: boolean; act: Actions; onAskAddress: (() => void) | null }) {
  const off = b.status === 'cancelled', no = b.rechnung_number;
  return (
    <div className="space-y-3">
      {no && <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-emerald-50 px-3.5 py-3 text-sm text-emerald-900 ring-1 ring-emerald-200">
        <span className="flex gap-1.5"><Check size={15} className="mt-0.5 shrink-0" aria-hidden /><span><b className="font-semibold">{no}</b> gesendet{b.rechnung_sent_at ? ` am ${day(berlin(b.rechnung_sent_at))}` : ''}</span></span><PdfLink id={b.id} kind="rechnung">Ansehen</PdfLink></div>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => act.invoice(b, 'rechnung')} className={no ? BTN.plain : BTN.main}><FileText size={15} aria-hidden />{no ? 'Rechnung neu ausstellen' : 'Rechnung senden'}</button>
        {isTransfer(b) && <button type="button" onClick={() => act.invoice(b, 'proforma')} className={BTN.plain}><FileText size={15} aria-hidden />Proforma senden</button>}
      </div>
      {b.proforma_number && <p className="flex flex-wrap items-center gap-x-3 text-sm text-gray-700">Proforma {b.proforma_number} gesendet<PdfLink id={b.id} kind="proforma">Ansehen</PdfLink></p>}

      {!no && !off && (b.calendar_auto ? <p className="rounded-xl bg-gray-50 px-3.5 py-3 text-sm text-gray-700 ring-1 ring-gray-200">Fahrten aus dem Google Kalender bekommen keine automatische Rechnung. Bitte „Rechnung senden“ benutzen.</p>
        : !b.email ? <p className="flex gap-2 rounded-xl bg-amber-50 px-3.5 py-3 text-sm text-amber-900"><AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden /><span>Ohne E-Mail-Adresse kann keine Rechnung gesendet werden. <button type="button" onClick={() => act.edit(b)} className="font-semibold underline">E-Mail eintragen</button></span></p>
        : <AutoInvoice key={b.id} b={b} now={now} via={via} busy={busy} act={act} onAskAddress={onAskAddress} />)}

      <InvoiceStornoCard key={`st${b.id}`} booking={b} onChanged={act.changed} />
      <InvoiceCustomerBookingCard key={`rk${b.id}`} bookingId={b.id} isCompany={!!b.company_id} />
    </div>
  );
}
