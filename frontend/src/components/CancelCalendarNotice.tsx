'use client';

// Short notice after a cancellation: did the calendar entry get its ❌? Text comes from the backend.
// Good news disappears by itself, anything to check stays until it is closed.
import { useEffect } from 'react';
import { AlertTriangle, CalendarCheck, X } from 'lucide-react';
import type { CancelCalendar } from '@/lib/api';

export default function CancelCalendarNotice({ result, onClose }: { result: CancelCalendar | null; onClose: () => void }) {
  useEffect(() => {
    if (!result?.ok) return;
    const t = setTimeout(onClose, 7000);
    return () => clearTimeout(t);
  }, [result]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!result) return null;
  return (
    <div role="status" className={`fixed bottom-5 right-5 left-5 sm:left-auto sm:w-96 z-[70] flex items-start gap-3 rounded-xl border bg-white p-4 shadow-xl ${result.ok ? 'border-emerald-200' : 'border-amber-300'}`}>
      {result.ok ? <CalendarCheck size={18} className="mt-0.5 shrink-0 text-emerald-600" /> : <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" />}
      <div className="min-w-0 flex-1 text-sm">
        <div className="font-semibold text-gray-900 truncate">{result.status.startsWith('restore') ? 'Fahrt wieder aktiv' : 'Storniert'}{result.name ? ` · ${result.name}` : ''}</div>
        <div className="text-gray-600">{result.text}</div>
      </div>
      <button onClick={onClose} aria-label="Schließen" className="shrink-0 text-gray-400 hover:text-gray-600"><X size={16} /></button>
    </div>
  );
}
