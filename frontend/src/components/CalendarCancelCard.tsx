'use client';

// System tab: after a cancellation the Google Calendar entry gets ❌ by itself
// (backend services/calendarCancel.ts). On by default.
import { useEffect, useState } from 'react';
import { CalendarX } from 'lucide-react';
import { adminApi, settingsApi } from '@/lib/api';

export default function CalendarCancelCard() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    settingsApi.getAll().then((s) => setOn((s?.calendar_cancel_mark_enabled ?? '1') === '1')).catch(() => {});
  }, []);

  async function toggle() {
    if (on == null) return;
    setBusy(true);
    try {
      const updated = await adminApi.updateSettings({ calendar_cancel_mark_enabled: on ? '0' : '1' });
      setOn((updated?.calendar_cancel_mark_enabled ?? '1') === '1');
    } catch { /* keep state */ }
    setBusy(false);
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm p-6 mb-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <CalendarX size={18} className="text-gray-700" />
            <h3 className="font-bold text-gray-900 text-lg">Stornierte Fahrten im Kalender mit ❌ markieren</h3>
          </div>
          <p className="text-sm text-gray-600 max-w-2xl">
            Wird eine Buchung storniert (vom Kunden, einer Firma oder im Admin), bekommt der Google-Kalender-Termin automatisch
            <b> ❌</b> vor Titel und Notiz und <b>„iptal“</b> ans Ende; der Rest bleibt stehen. Bei Hin- &amp; Rückfahrt beide Termine.
            Geändert wird nur ein Termin, bei dem Buchungsnummer, Zeit und Kunde stimmen. Hat der Kunde für denselben Tag neu gebucht und die neue Fahrt
            steht noch nicht im Kalender, bleibt der Termin unverändert und es kommt ein Hinweis.
          </p>
        </div>
        <button
          onClick={toggle}
          disabled={busy || on == null}
          className={`relative w-14 h-7 rounded-full transition-colors shrink-0 ${on ? 'bg-green-500' : 'bg-gray-300'}`}
          aria-label="Stornierte Fahrten im Kalender mit ❌ markieren"
        >
          <span className={`absolute top-0.5 left-0 w-6 h-6 bg-white rounded-full shadow transition-transform ${on ? 'translate-x-7' : 'translate-x-0.5'}`} />
        </button>
      </div>
    </div>
  );
}
