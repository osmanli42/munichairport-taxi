'use client';

// Aufzeichnung eines Besuchs in einem Fenster über der Live-Seite: Liste und geöffneter Besucher bleiben dahinter stehen.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { formatPrice } from '@/lib/utils';
import ReplayPlayer, { type MarkPatch } from '@/components/replay/ReplayPlayer';
import type { RecordingRow } from '@/components/replay/lib';
import { BTN } from '../../dispo/parts';
import { Presence, Source, Town } from './bits';
import { type Row, story } from './model';
import { Where } from './VisitorList';

type Props = { token: string; row: Row; today: string; label: string; get: (path: string) => Promise<any>; onClose: () => void; onPrev?: () => void; onNext?: () => void };

export default function RecordingPopup({ token, row, today, label, get, onClose, onPrev, onNext }: Props) {
  const id = row.session_id, box = useRef<HTMLDivElement>(null), shut = useRef(onClose);
  const [found, setFound] = useState<RecordingRow | null>(null), [marks, setMarks] = useState<Record<string, MarkPatch>>({});
  shut.current = onClose;

  // Stern und Notiz stehen in der Replay-Liste; der Film startet schon, bevor sie da sind (Bots fehlen dort ganz)
  useEffect(() => {
    let on = true;
    get(`/admin/recordings?limit=5&q=${encodeURIComponent(id)}`).then(d => { if (on) setFound((d.recordings || []).find((x: RecordingRow) => x.session_id === id) || null); }, () => undefined);
    return () => { on = false; };
  }, [id, get]);
  const onMark = useCallback((sid: string, p: MarkPatch) => setMarks(m => ({ ...m, [sid]: { ...m[sid], ...p } })), []);

  // Esc schließt nur dieses Fenster; im Vollbild und im Notizfeld gehört die Taste zuerst dorthin. Dahinter scrollt nichts mit
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null, root = document.documentElement, overflow = root.style.overflow;
    const f = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.fullscreenElement) return;
      e.stopPropagation();
      const el = e.target as HTMLElement;
      if (el.tagName === 'TEXTAREA') el.blur(); else shut.current();
    };
    window.addEventListener('keydown', f, true); root.style.overflow = 'hidden'; box.current?.focus({ preventScroll: true });
    return () => { window.removeEventListener('keydown', f, true); root.style.overflow = overflow; before?.focus?.({ preventScroll: true }); };
  }, []);

  const base = { session_id: id, visitor_id: row.visitor_id, ua_device: row.device, site: row.site, recorded_from: row.started, session_seconds: row.seconds, total_bytes: 0, starred: false, watched: false, note: null } as unknown as RecordingRow;
  const film: RecordingRow = { ...(found?.session_id === id ? found : base), ...marks[id] };

  return (
    <div className="fixed inset-0 z-[80] flex items-stretch justify-center bg-gray-900/60 sm:items-center sm:p-5" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`Kayıt: ${row.city || 'Ziyaretçi'}`} className="cockpit flex h-full w-full max-w-6xl flex-col overflow-hidden bg-white outline-none sm:h-[min(860px,94vh)] sm:rounded-2xl sm:shadow-2xl">
        <header className="flex items-start gap-3 border-b border-gray-200 px-4 py-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <h2 className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-base"><Town row={row} className="max-w-[240px]" /><Presence row={row} /><Source row={row} /></h2>
            <Where r={row} today={today} />
          </div>
          <a href={`/admin?tab=replay&replay=${encodeURIComponent(id)}`} target="_blank" rel="noopener noreferrer" title="Replay sekmesinde, yeni pencerede aç" className={`${BTN.plain} max-sm:hidden`}><ExternalLink size={15} aria-hidden />Replay&apos;de aç</a>
          <button type="button" onClick={onClose} aria-label="Kaydı kapat" title="Kapat (Esc)" className={BTN.icon}><X size={18} /></button>
        </header>
        <div className="min-h-0 flex-1 p-3 sm:p-4">
          <ReplayPlayer key={id} fill row={film} token={token} indexLabel={label} summary={story(row, formatPrice)} onPrev={onPrev} onNext={onNext} onMark={onMark} />
        </div>
      </div>
    </div>
  );
}
