'use client';

// „Meşgulüm“: der Assistent antwortet sofort auf jede Nachricht, bis die Zeit um ist oder der Admin zurück ist.
import { useEffect, useRef, useState } from 'react';
import { Coffee } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { LiveAssistState } from '../../LiveAssistAdmin';
import { FOCUS } from '../../bookings/parts';
import { BTN } from '../../dispo/parts';

export const busyNow = (s: LiveAssistState['settings'], now: number) => s?.busy_until === 'on' || Number(s?.busy_until) * 1000 > now;

export default function BusyButton({ la, now, say, onSetup }: { la: LiveAssistState; now: number; say: (tone: 'good' | 'bad' | 'info', text: string) => void; onSetup: () => void }) {
  const [open, setOpen] = useState(false), [saving, setSaving] = useState(false), box = useRef<HTMLDivElement>(null), s = la.settings, busy = busyNow(s, now), mode = s?.day_mode || 'off';
  useEffect(() => { if (!open) return; const f = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }, k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); }; document.addEventListener('mousedown', f); document.addEventListener('keydown', k); return () => { document.removeEventListener('mousedown', f); document.removeEventListener('keydown', k); }; }, [open]);
  const set = async (until: string, text: string) => { setOpen(false); setSaving(true); const e = await la.save({ busy_until: until }); setSaving(false); say(e ? 'bad' : 'good', e || text); };
  const until = s?.busy_until && s.busy_until !== 'on' ? new Date(Number(s.busy_until) * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }) : '';
  const start = mode === 'live' ? 'Meşgul moduna geçtin, asistan cevaplıyor.' : 'Meşgul moduna geçtin. Asistan denemede: cevapları yazar ama göndermez.';
  const Pick = ({ l, v }: { l: string; v: () => string }) => <button type="button" onClick={() => void set(v(), start)} className={cn('block min-h-[40px] w-full rounded-lg px-3 text-left text-sm font-semibold text-gray-900 hover:bg-gray-50', FOCUS)}>{l}</button>;
  const after = (h: number) => () => String(Math.floor(Date.now() / 1000) + h * 3600);
  if (busy) return <button type="button" disabled={saving} onClick={() => void set('0', 'Tekrar buradasın, cevaplar sende.')} title="Bas, cevaplar tekrar sende olsun" className={BTN.warn}><Coffee size={16} aria-hidden /><span className="max-sm:sr-only">Meşgul{until ? `, ${until}’e kadar` : ''}:</span> Döndüm</button>;
  return (
    <div ref={box} className="relative">
      <button type="button" disabled={!s || saving} onClick={() => setOpen(o => !o)} aria-expanded={open} title="Meşgulüm" className={BTN.plain}><Coffee size={16} aria-hidden /><span className="max-sm:sr-only">Meşgulüm</span></button>
      {open && <div className="absolute right-0 top-12 z-30 w-72 max-sm:w-[260px] rounded-2xl bg-white p-2 shadow-xl ring-1 ring-gray-200">
        <p className="px-3 pb-1 pt-1.5 text-sm text-gray-700">{mode === 'live' ? 'Asistan bu sürede müşterilere hemen cevap verir.' : mode === 'trial' ? 'Asistan denemede: cevapları yazar ama müşteriye göndermez.' : 'Gündüz asistanı kapalı, önce onu aç.'}</p>
        {mode === 'off' ? <button type="button" onClick={() => { setOpen(false); onSetup(); }} className={cn(BTN.main, 'm-2')}>Asistanı aç</button> : <><Pick l="1 saat" v={after(1)} /><Pick l="2 saat" v={after(2)} /><Pick l="Ben kapatana kadar" v={() => 'on'} /></>}
      </div>}
    </div>
  );
}
