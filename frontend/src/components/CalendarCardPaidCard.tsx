'use client';

// System tab: after "Abbuchen" the note in the Google Calendar entry changes from "KK bende" to
// "KK ödendi" by itself (backend services/calendarCardPaid.ts). On by default.
import { useEffect, useState } from 'react';
import { CreditCard } from 'lucide-react';
import { adminApi, settingsApi } from '@/lib/api';

export default function CalendarCardPaidCard() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    settingsApi.getAll().then((s) => setOn((s?.calendar_card_paid_enabled ?? '1') === '1')).catch(() => {});
  }, []);

  async function toggle() {
    if (on == null) return;
    setBusy(true);
    try {
      const updated = await adminApi.updateSettings({ calendar_card_paid_enabled: on ? '0' : '1' });
      setOn((updated?.calendar_card_paid_enabled ?? '1') === '1');
    } catch { /* keep state */ }
    setBusy(false);
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm p-6 mb-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <CreditCard size={18} className="text-gray-700" />
            <h3 className="font-bold text-gray-900 text-lg">Nach „Abbuchen“ im Kalender „KK ödendi“ eintragen</h3>
          </div>
          <p className="text-sm text-gray-600 max-w-2xl">
            Wurde eine Karte erfolgreich abgebucht, wird im Google-Kalender-Termin aus <b>„KK bende“</b> automatisch <b>„KK ödendi“</b> —
            wie „Rechnung gön“ nach einer Rechnung. Der Rest des Feldes (Fahrer, Bus, Sitz) bleibt stehen; bei Hin- &amp; Rückfahrt
            werden beide Termine geändert. Stornierte Termine (❌/iptal) bleiben unberührt.
          </p>
        </div>
        <button
          onClick={toggle}
          disabled={busy || on == null}
          className={`relative w-14 h-7 rounded-full transition-colors shrink-0 ${on ? 'bg-green-500' : 'bg-gray-300'}`}
          aria-label="Nach Abbuchen im Kalender KK ödendi eintragen"
        >
          <span className={`absolute top-0.5 left-0 w-6 h-6 bg-white rounded-full shadow transition-transform ${on ? 'translate-x-7' : 'translate-x-0.5'}`} />
        </button>
      </div>
    </div>
  );
}
