'use client';

// System tab: rides that only exist in the Google Calendar become bookings automatically
// (backend services/calendarAutoBooking.ts). On by default; no automatic mail to the customer.
import { useEffect, useState } from 'react';
import { CalendarDays, RefreshCw } from 'lucide-react';
import { adminApi } from '@/lib/api';

type Last = { at: string; created: number; updated: number; cancelled: number; error: string | null } | null;

export default function CalendarAutoBookingCard() {
  const [on, setOn] = useState<boolean | null>(null);
  const [last, setLast] = useState<Last>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    adminApi.getCalendarAutoBooking().then((r) => { setOn(r.enabled); setLast(r.last); }).catch(() => setOn(false));
  }, []);

  async function toggle() {
    if (on == null) return;
    setBusy(true);
    try {
      const updated = await adminApi.updateSettings({ calendar_auto_booking: on ? '0' : '1' });
      setOn((updated?.calendar_auto_booking ?? '1') === '1');
    } catch { /* keep state */ }
    setBusy(false);
  }

  async function runNow() {
    setBusy(true);
    try { setLast((await adminApi.runCalendarAutoBooking()).last); } catch { /* ignore */ }
    setBusy(false);
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm p-6 mb-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <CalendarDays size={18} className="text-gray-700" />
            <h3 className="font-bold text-gray-900 text-lg">Kalender-Fahrten automatisch als Buchung</h3>
          </div>
          <p className="text-sm text-gray-600 max-w-2xl">
            Fahrten, die nur im Google Kalender stehen (ab dem 1. des laufenden Monats bis +60 Tage), werden alle 15 Minuten
            zu Buchungen mit eigener Buchungsnummer — bearbeitbar, mit Endgültiger Bestätigung und Rechnung wie bei Web-Buchungen.
            <b> Es geht keine automatische Mail an den Kunden</b> (keine Erinnerung, keine Auto-Rechnung, keine Tracking-Mail).
            Rechnungsfahrten („Rechnung“ im Termin) bleiben in der Kalender-Sammelrechnung. Ändert sich der Termin, wird die Buchung
            angepasst; ❌/iptal oder ein gelöschter Termin storniert sie still — außer Sie haben die Fahrtdaten im Admin geändert.
          </p>
          {last && (
            <p className={`text-xs mt-2 ${last.error ? 'text-red-600' : 'text-gray-500'}`}>
              Letzter Lauf {last.at.slice(0, 16).replace('T', ' ')}: {last.error
                ? `Fehler — ${last.error}`
                : `${last.created} neu · ${last.updated} geändert · ${last.cancelled} storniert`}
            </p>
          )}
        </div>
        <div className="flex flex-col items-end gap-2 shrink-0">
          <button
            onClick={toggle}
            disabled={busy || on == null}
            className={`relative w-14 h-7 rounded-full transition-colors ${on ? 'bg-green-500' : 'bg-gray-300'}`}
            aria-label="Kalender-Fahrten automatisch als Buchung"
          >
            <span className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-transform ${on ? 'translate-x-7' : 'translate-x-0.5'}`} />
          </button>
          {on && (
            <button onClick={runNow} disabled={busy} className="text-xs px-2 py-1 bg-gray-100 hover:bg-gray-200 rounded-lg inline-flex items-center gap-1">
              <RefreshCw size={12} className={busy ? 'animate-spin' : ''} /> Jetzt abgleichen
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
