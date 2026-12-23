'use client';

// Admin-Dashboard: neue Ansicht (dashboard/cockpit) oder die klassische (DashboardTab), je Browser gemerkt.
import { useEffect, useState } from 'react';
import Cockpit from './dashboard/cockpit/Cockpit';
import DashboardTab, { type Props } from './DashboardTab';

const KEY = 'dash_view';

export default function Dashboard(props: Props) {
  const [view, setView] = useState<'new' | 'classic' | null>(null);
  useEffect(() => { try { setView(localStorage.getItem(KEY) === 'classic' ? 'classic' : 'new'); } catch { setView('new'); } }, []);
  const change = (v: 'new' | 'classic') => { setView(v); try { localStorage.setItem(KEY, v); } catch { /* ignore */ } window.scrollTo({ top: 0 }); };
  if (!view) return null;
  return view === 'new' ? <Cockpit {...props} onClassic={() => change('classic')} /> : <DashboardTab {...props} onNewView={() => change('new')} />;
}
