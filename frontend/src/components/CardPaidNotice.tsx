'use client';

// Short notice after "Abbuchen": was "KK ödendi" written into the calendar entry?
// Good news disappears by itself, anything left to do by hand stays until it is closed.
import { useEffect } from 'react';
import { AlertTriangle, CalendarCheck, X } from 'lucide-react';
import type { CardPaidCalendar } from '@/lib/api';

const HAND = 'Bitte „KK ödendi“ von Hand eintragen.';

function text(c: CardPaidCalendar): string | null {
  switch (c.status) {
    case 'marked': return c.changed > 1 ? `Kalender: „KK ödendi“ in ${c.changed} Terminen eingetragen (Hin- & Rückfahrt).` : 'Kalender: „KK ödendi“ eingetragen.';
    case 'already': return 'Kalender: „KK ödendi“ stand schon dort.';
    case 'partial': return `Kalender: nicht alle Termine geändert (${c.changed} von ${c.expected}). Bitte den anderen Termin prüfen.`;
    case 'not_found': return `Kalender: kein passender Termin gefunden. ${HAND}`;
    case 'no_permission': return `Kalender: keine Schreibrechte. ${HAND}`;
    case 'error': return `Kalender nicht erreichbar. ${HAND}`;
    default: return null; // off / disabled
  }
}

export default function CardPaidNotice({ result, onClose }: { result: CardPaidCalendar | null; onClose: () => void }) {
  const msg = result ? text(result) : null;
  const ok = result?.status === 'marked' || result?.status === 'already';

  useEffect(() => {
    if (!result) return;
    if (!msg) { onClose(); return; }
    if (!ok) return;
    const t = setTimeout(onClose, 7000);
    return () => clearTimeout(t);
  }, [result]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!result || !msg) return null;
  return (
    <div role="status" className={`fixed bottom-5 right-5 left-5 sm:left-auto sm:w-96 z-[70] flex items-start gap-3 rounded-xl border bg-white p-4 shadow-xl ${ok ? 'border-emerald-200' : 'border-amber-300'}`}>
      {ok ? <CalendarCheck size={18} className="mt-0.5 shrink-0 text-emerald-600" /> : <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" />}
      <div className="min-w-0 flex-1 text-sm">
        <div className="font-semibold text-gray-900 truncate">Karte abgebucht ✓{result.name ? ` · ${result.name}` : ''}</div>
        <div className="text-gray-600">{msg}</div>
      </div>
      <button onClick={onClose} aria-label="Schließen" className="shrink-0 text-gray-400 hover:text-gray-600"><X size={16} /></button>
    </div>
  );
}
