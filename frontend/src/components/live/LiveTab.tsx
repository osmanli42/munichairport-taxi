'use client';

// Live-Tab: neue Ansicht, die alte bleibt unverändert und ist mit einem Klick erreichbar.
import type { Contact } from './board/SupportRoom';
import { useState } from 'react';
import LiveVisitorsTab from '../LiveVisitorsTab';
import { BTN } from '../dispo/parts';
import LiveBoard from './board/LiveBoard';
import type { Trip } from './board/model';

const KEY = 'live_view';
export default function LiveTab({ token, onOpenBooking, onBook }: { token: string; onOpenBooking: (id: number) => void; onBook: (t: Trip, who?: Contact) => void }) {
  const [view, setView] = useState<'new' | 'classic'>(() => { try { return localStorage.getItem(KEY) === 'classic' ? 'classic' : 'new'; } catch { return 'new'; } });
  const change = (v: 'new' | 'classic') => { setView(v); try { localStorage.setItem(KEY, v); } catch { /* privates Fenster */ } window.scrollTo({ top: 0 }); };
  if (view === 'new') return <LiveBoard token={token} onOpenBooking={onOpenBooking} onBook={onBook} onClassic={() => change('classic')} />;
  return <div className="space-y-4"><div className="flex justify-end"><button type="button" onClick={() => change('new')} className={BTN.main}>Yeni görünüm</button></div><LiveVisitorsTab token={token} /></div>;
}
