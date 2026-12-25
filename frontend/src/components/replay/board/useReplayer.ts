'use client';

// rrweb oynatıcısının React kabuğu: kaydı indirir, kurar, oynatır; saat, hız, atlama ve "özet film" burada yönetilir.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import 'rrweb/dist/rrweb.min.css';
import { API_BASE, recordedViewport, type RecordingDetail } from '../lib';
import { Steady } from '../steady';

export type Seg = { start: number; end: number };
export type PlayerPrefs = { speed: number; skip: boolean; next: boolean };
export const SPEEDS = [0.5, 1, 2, 4, 8, 16];

const cache = new Map<string, Promise<RecordingDetail>>();
/** İndirilen kayıtlar (en çok 3): sıradaki kayıt önceden iner, arka arkaya izlerken beklenmez */
export function loadRecording(id: string, token: string, fresh = false): Promise<RecordingDetail> {
  if (fresh) cache.delete(id);
  let hit = cache.get(id);
  if (!hit) {
    hit = fetch(`${API_BASE}/admin/recordings/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` } }).then(async r => {
      if (r.status === 404) throw new Error('Bu kayıt silinmiş');
      if (!r.ok) throw new Error('Kayıt yüklenemedi');
      return r.json() as Promise<RecordingDetail>;
    });
    hit.catch(() => cache.delete(id));
    cache.set(id, hit);
    while (cache.size > 3) cache.delete(cache.keys().next().value as string);
  }
  return hit;
}

/** 10 saniyeden uzun, ziyaretçinin hiçbir şey yapmadığı aralar */
function idleOf(events: any[]): Seg[] {
  const t0 = events[0].timestamp, total = events[events.length - 1].timestamp - t0, out: Seg[] = [];
  let last = 0;
  for (const e of events) {
    if (e?.type !== 3 || !(e.data?.source > 0 && e.data.source <= 5)) continue;
    const at = e.timestamp - t0;
    if (at - last > 10_000) out.push({ start: last + 1000, end: at - 500 });
    last = at;
  }
  if (total - last > 10_000) out.push({ start: last + 1000, end: total });
  return out;
}

export function useReplayer({ id, token, from, prefs, film, onFinish }: { id: string; token: string; from: number; prefs: PlayerPrefs; film: Seg[] | null; onFinish: () => void }) {
  const mount = useRef<HTMLDivElement>(null), rep = useRef<any>(null), done = useRef(false);
  const [data, setData] = useState<RecordingDetail | null>(null), [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading'), [error, setError] = useState('');
  const [playing, setPlaying] = useState(false), [time, setTime] = useState(0), [skipping, setSkipping] = useState(false), [vp, setVp] = useState({ width: 1280, height: 720 }), [again, setAgain] = useState(0);
  const live = useRef({ prefs, film, onFinish, from }); live.current = { prefs, film, onFinish, from };
  // Kütüphane bir ana atlarken hata verirse oynatıcı aynı andan yeniden kurulur (kayıt başına en çok 2 kez)
  const [heal, setHeal] = useState(0), resume = useRef<number | null>(null), healed = useRef(0);
  const run = useCallback((r: any, t: number) => {
    try { r.play(t); return true; } catch (e) {
      console.warn('[replay]', e);
      if (healed.current < 2) { healed.current++; resume.current = t; setHeal(n => n + 1); } else { setError('Bu an oynatılamadı'); setStatus('error'); }
      return false;
    }
  }, []);

  useEffect(() => {
    let gone = false, unfollow: (() => void) | null = null;
    const at = resume.current; resume.current = null;
    if (at === null) healed.current = 0;
    setStatus('loading'); setError(''); setData(null); setPlaying(false); setTime(at || 0); setSkipping(false); done.current = false;
    (async () => {
      try {
        const [d, mod] = await Promise.all([loadRecording(id, token, again > 0 && at === null), import('rrweb') as Promise<any>]);
        if (gone || !mount.current) return;
        if (!d.events || d.events.length < 2) throw new Error('Bu kayıtta oynatılacak veri yok');
        const Replayer = mod.Replayer || mod.default?.Replayer;
        mount.current.innerHTML = '';
        // useVirtualDom kapalı: rrweb alpha.4'te sarma sırasında "insertBefore" hatası verip oynatıcıyı kilitliyor
        // triggerFocus kapalı: açıkken kayıttaki alan odağı alıyor, kısayollar ve not kutusu çalışmıyor
        const steady = new Steady(), events = steady.prepare(d.events);
        const r = new Replayer(events, { root: mount.current, speed: live.current.prefs.speed, skipInactive: live.current.prefs.skip, showWarning: false, triggerFocus: false, useVirtualDom: false, mouseTail: { duration: 700, lineCap: 'round', lineWidth: 3, strokeStyle: 'rgba(246,198,68,0.75)' } });
        rep.current = r;
        unfollow = steady.follow(r, () => d.events[0].timestamp + r.getCurrentTime());
        const v = recordedViewport(events);
        if (v) setVp(v);
        r.on('resize', (x: any) => { if (x?.width && x?.height) setVp({ width: x.width, height: x.height }); });
        r.on('skip-start', () => setSkipping(true));
        r.on('skip-end', () => setSkipping(false));
        r.on('finish', () => { if (gone) return; done.current = true; setPlaying(false); setSkipping(false); setTime(r.getMetaData().totalTime); live.current.onFinish(); });
        const start = Math.max(0, Math.min(at ?? live.current.from, r.getMetaData().totalTime - 500));
        setData(d); setStatus('ready'); setTime(start); if (run(r, start)) setPlaying(true);
      } catch (e: any) { if (!gone) { setError(e?.message || 'Oynatıcı açılamadı'); setStatus('error'); } }
    })();
    return () => {
      gone = true; unfollow?.();
      const r = rep.current; rep.current = null;
      if (r) { try { r.pause(); } catch { /* zaten durmuş */ } try { r.destroy?.(); } catch { /* sayfadan kalkmış */ } }
      if (mount.current) mount.current.innerHTML = '';
    };
  }, [id, token, again, heal, run]);

  const total = useMemo(() => (data ? Math.max(0, data.events[data.events.length - 1].timestamp - data.events[0].timestamp) : 0), [data]);
  const idle = useMemo(() => (data ? idleOf(data.events) : []), [data]);

  // Saat 8 kez/sn okunur. Özet filmde önemli anların dışında kalan yerler atlanır.
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      const r = rep.current;
      if (!r) return;
      const now = r.getCurrentTime(), segs = live.current.film;
      if (segs?.length && !segs.some(s => now >= s.start - 50 && now <= s.end)) {
        const next = segs.find(s => s.start > now);
        if (next) { if (run(r, next.start)) setTime(next.start); return; }
        done.current = true; r.pause(); setPlaying(false); setTime(now); live.current.onFinish(); return;
      }
      setTime(now);
    }, 120);
    return () => clearInterval(t);
  }, [playing, run]);
  useEffect(() => { rep.current?.setConfig?.({ speed: prefs.speed, skipInactive: prefs.skip && !film }); }, [prefs.speed, prefs.skip, film, status]);

  const seek = useCallback((ms: number, play?: boolean) => {
    const r = rep.current;
    if (!r) return;
    const t = Math.max(0, Math.min(ms, total - 50)), go = play ?? playing;
    done.current = false;
    if (go) { if (!run(r, t)) return; setPlaying(true); } else try { r.pause(t); } catch { if (!run(r, t)) return; r.pause(); }
    setTime(t);
  }, [playing, total, run]);
  const toggle = useCallback(() => {
    const r = rep.current;
    if (!r) return;
    if (playing) { r.pause(); setTime(r.getCurrentTime()); setPlaying(false); return; }
    const t = done.current || r.getCurrentTime() >= total - 150 ? live.current.film?.[0]?.start || 0 : r.getCurrentTime();
    done.current = false; if (run(r, t)) { setTime(t); setPlaying(true); }
  }, [playing, total, run]);
  const reload = useCallback(() => { resume.current = null; setAgain(n => n + 1); }, []);
  return { mount, data, status, error, playing, time, total, skipping, vp, idle, seek, toggle, reload };
}
