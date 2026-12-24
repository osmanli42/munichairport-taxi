'use client';

// Alle Abfragen der neuen Live-Ansicht an einer Stelle, dazu Browser-Hinweise, Ansage und Meilensteine (wie in der alten Ansicht).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { speakDe, useLiveAssistAdmin } from '../../LiveAssistAdmin';
import { fmtPct } from '../Prediction';
import { type Act, API, type Callback, type FeedRow, type Live, type Row, rowOfLive, rowOfVisit, sourceOf, type Today } from './model';

const MILESTONES = [1, 2, 5, 10, 15, 20, 25, 30, 50];
const AUTO = 'live_auto', BOTS = 'live_bots';
const read = (key: string, or: boolean) => { try { const v = localStorage.getItem(key); return v === null ? or : v === '1'; } catch { return or; } };
const write = (key: string, v: boolean) => { try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* privates Fenster */ } };

export function useLiveData(token: string) {
  const [live, setLive] = useState<Live[] | null>(null), [acts, setActs] = useState<Record<string, Act>>({}), [today, setToday] = useState<Today | null>(null), [todayError, setTodayError] = useState(false), [kpi, setKpi] = useState<{ count: number; revenue: number } | null>(null);
  const [feed, setFeed] = useState<FeedRow[] | null>(null), [callbacks, setCallbacks] = useState<Callback[]>([]), [updated, setUpdated] = useState<Date | null>(null), [error, setError] = useState(false), [milestone, setMilestone] = useState<string | null>(null);
  const [auto, setAutoState] = useState(() => read(AUTO, true)), [bots, setBotsState] = useState(() => read(BOTS, false)), [allowed, setAllowed] = useState(false);
  const deltas = useRef(new Map<string, number>()), probs = useRef(new Map<string, number>()), hotSaid = useRef(new Set<string>()), before = useRef(new Map<string, Live>()), announced = useRef<Set<string> | null>(null);
  const seenCalls = useRef<Set<number> | null>(null), lastCount = useRef<number | null>(null), bannerTimer = useRef<ReturnType<typeof setTimeout>>(), todayAt = useRef(0), botsRef = useRef(bots);
  botsRef.current = bots;
  const setAuto = (v: boolean) => { setAutoState(v); write(AUTO, v); };
  const setBots = (v: boolean) => { setBotsState(v); write(BOTS, v); };

  const ids = useMemo(() => (live || []).map(s => s.session_id), [live]);
  const la = useLiveAssistAdmin(token, ids);
  const voice = useRef(false); voice.current = la.settings?.voice_new_visitor === '1';

  const get = useCallback(async (path: string) => {
    const r = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  }, [token]);
  const notify = useCallback((title: string, body: string) => { if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, icon: '/favicon.ico' }); }, []);
  useEffect(() => { if ('Notification' in window) setAllowed(Notification.permission === 'granted'); }, []);
  const allow = useCallback(async () => { if ('Notification' in window) setAllowed(await Notification.requestPermission() === 'granted'); }, []);

  const loadToday = useCallback(async () => {
    todayAt.current = Date.now();
    try { setToday(await get('/admin/live/today')); setTodayError(false); } catch { setTodayError(true); }
  }, [get]);

  const announce = useCallback((list: Live[]) => {
    const humans = list.filter(s => s.is_bot === 0), known = announced.current;
    if (!known) { announced.current = new Set(humans.map(s => s.session_id)); return; }
    const fresh = humans.filter(s => !known.has(s.session_id));
    fresh.forEach(s => known.add(s.session_id));
    if (!voice.current || !fresh.length) return;
    if (fresh.length > 1) { speakDe(`${fresh.length} neue Besucher`); return; }
    speakDe(`${fresh[0].city ? `Neuer Besucher aus ${fresh[0].city}` : 'Neuer Besucher'}, ${sourceOf(fresh[0])}`);
  }, []);

  // Langsame Leitung: keine zweite Abfrage, solange die erste läuft
  const running = useRef(''), loadLive = useCallback(async () => {
    const withBots = botsRef.current, mine = String(withBots);
    if (running.current === mine) return;
    running.current = mine;
    try {
      // Was jeder gerade tut, kommt mit; fehlt es, bleibt die Liste trotzdem ganz
      const [res, now] = await Promise.all([get(`/admin/live-visitors${withBots ? '?bots=1' : ''}`), get('/admin/live/now').catch(() => null)]), list: Live[] = res.sessions || [];
      if (withBots !== botsRef.current) return;
      let changed = list.length !== before.current.size;
      for (const s of list) {
        const old = before.current.get(s.session_id), p = s.prediction?.p;
        if (!old) changed = true;
        if (old && (s.session_bookings_count ?? 0) > (old.session_bookings_count ?? 0)) { changed = true; notify('🎉 Yeni Rezervasyon!', `${s.city || 'Müşteri'} bir rezervasyon yaptı.`); }
        if (p == null) continue;
        const was = probs.current.get(s.session_id);
        deltas.current.set(s.session_id, was == null ? 0 : p - was); probs.current.set(s.session_id, p);
        if (p >= 0.5 && !(s.session_bookings_count ?? 0) && !hotSaid.current.has(s.session_id)) { hotSaid.current.add(s.session_id); notify('🔥 Sıcak müşteri', `${s.city || 'Ziyaretçi'} · %${fmtPct(p)} ihtimalle sipariş verecek`); }
      }
      announce(list);
      before.current = new Map(list.map(s => [s.session_id, s]));
      setLive(list); if (now) setActs(now); setUpdated(new Date()); setError(false);
      // Jemand kam, ging oder hat gebucht: die Tagesliste zieht nach, höchstens alle 8 Sekunden
      if (changed && todayAt.current && Date.now() - todayAt.current > 8000) void loadToday();
    } catch { setError(true); } finally { if (running.current === mine) running.current = ''; }
  }, [get, notify, announce, loadToday]);

  const loadFeed = useCallback(async () => { try { setFeed((await get('/admin/activity-events')).events || []); } catch { setFeed(f => f || []); } }, [get]);

  const loadKpi = useCallback(async () => {
    try {
      const d = await get('/admin/stats'), count = Number(d.today?.count) || 0, revenue = Number(d.today?.revenue) || 0, was = lastCount.current;
      setKpi({ count, revenue }); lastCount.current = count;
      const m = was === null ? undefined : MILESTONES.filter(n => n > was && n <= count).pop();
      if (!m) return;
      const text = m === 1 ? '🎉 Bugünün ilk rezervasyonu geldi!' : `🏆 Bugün ${m}. rezervasyon tamamlandı!`;
      setMilestone(text); clearTimeout(bannerTimer.current); bannerTimer.current = setTimeout(() => setMilestone(null), 6000);
      notify(text, `Toplam bugünkü gelir: ${revenue.toFixed(0)}€`);
    } catch { /* alte Zahl bleibt stehen */ }
  }, [get, notify]);

  const loadCallbacks = useCallback(async () => {
    try {
      const open: Callback[] = ((await get('/admin/callback-requests?days=7')).requests || []).filter((c: Callback) => c.status === 'open');
      setCallbacks(open);
      const seen = seenCalls.current; seenCalls.current = new Set([...Array.from(seen || []), ...open.map(c => c.id)]);
      if (seen) for (const c of open) if (!seen.has(c.id)) notify('📞 Geri arama talebi', `${c.phone}${c.name ? ` · ${c.name}` : ''}${c.pickup || c.dropoff ? `\n${[c.pickup, c.dropoff].filter(Boolean).join(' → ')}` : ''}`);
    } catch { /* nächster Versuch in 20 Sekunden */ }
  }, [get, notify]);
  const callbackDone = useCallback(async (id: number): Promise<boolean> => {
    try {
      const r = await fetch(`${API}/admin/callback-requests/${id}/done`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) return false;
      setCallbacks(l => l.filter(c => c.id !== id)); return true;
    } catch { return false; }
  }, [token]);

  const refresh = useCallback(async () => { await Promise.all([loadLive(), loadToday(), loadKpi(), loadFeed(), loadCallbacks()]); }, [loadLive, loadToday, loadKpi, loadFeed, loadCallbacks]);
  useEffect(() => { void refresh(); }, [refresh]);
  const firstBots = useRef(true);
  useEffect(() => { if (firstBots.current) { firstBots.current = false; return; } void loadLive(); }, [bots, loadLive]);
  // Läuft auch im Hintergrund weiter: Hinweise und Ansage sollen gerade dann kommen, wenn der Tab nicht vorne ist
  useEffect(() => {
    if (!auto) return;
    const t = [setInterval(loadLive, 5000), setInterval(loadFeed, 10_000), setInterval(loadCallbacks, 20_000), setInterval(loadKpi, 30_000), setInterval(loadToday, 30_000)];
    return () => t.forEach(clearInterval);
  }, [auto, loadLive, loadFeed, loadCallbacks, loadKpi, loadToday]);
  useEffect(() => () => clearTimeout(bannerTimer.current), []);

  const visits = useMemo(() => new Map((today?.visits || []).map(v => [v.session_id, v])), [today]);
  const online: Row[] = useMemo(() => (live || []).map(s => rowOfLive(s, visits.get(s.session_id), deltas.current.get(s.session_id) || 0, acts[s.session_id] || null, today?.return_discount || {})), [live, visits, acts, today]);
  const all: Row[] = useMemo(() => {
    const on = new Set(online.map(r => r.session_id));
    return [...online, ...(today?.visits || []).filter(v => !on.has(v.session_id)).map(rowOfVisit)].sort((a, b) => b.started.localeCompare(a.started));
  }, [online, today]);

  return { token, ready: live !== null, online, all, today, todayError, kpi, feed, callbacks, callbackDone, updated, error, milestone, auto, setAuto, bots, setBots, allowed, allow, la, refresh, get };
}
export type LiveData = ReturnType<typeof useLiveData>;
