'use client';

// Live tab → "Canlı izle": follow one visitor's screen in near real time.
//
// Same rrweb recording as the Replay tab, but rrweb's Replayer runs in liveMode and new
// events are appended as they arrive (GET /admin/recordings/:id/live?after=<chunk id>).
// While this window polls, the server tells that visitor's recorder it is being watched,
// so it uploads every 1.5 s instead of every 10 s (SessionRecorder.tsx) → ~2–4 s behind.
import 'rrweb/dist/rrweb.min.css';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Loader2, Maximize2, X } from 'lucide-react';
import { API_BASE, recordedViewport } from './lib';
import { Steady } from './steady';
import { useSmallScreen } from './useSmallScreen';

const POLL_MS = 1_500;
// Replay this far behind the visitor's "now": enough for upload (≤1.5 s) + poll (≤1.5 s)
// + mobile network, so events play smoothly instead of in bursts.
const LIVE_LAG_MS = 4_000;
const ENDED_AFTER_SEC = 60;

// What the visitor actually did: page load (Meta/FullSnapshot) or an interaction
// (mouse move/click, scroll, input, touch). DOM mutations are left out — the page
// changes by itself (sliders, timers) while nobody is there.
const USER_SOURCES = new Set([1, 2, 3, 5, 6]);
function lastUserActivityTs(evs: any[]): number {
  let t = 0;
  for (const e of evs) {
    if (e?.type === 2 || e?.type === 4 || (e?.type === 3 && USER_SOURCES.has(e?.data?.source))) {
      if (e.timestamp > t) t = e.timestamp;
    }
  }
  return t;
}

function fmtIdle(sec: number): string {
  if (sec < 60) return `${sec} sn`;
  const m = Math.floor(sec / 60);
  return sec < 3600 ? `${m} dk${sec % 60 >= 30 ? ' ' + (sec % 60) + ' sn' : ''}` : `${Math.floor(m / 60)} sa ${m % 60} dk`;
}

export interface LiveWatchTarget {
  session_id: string;
  city?: string | null;
  ua_device?: string | null;
  current_path?: string | null;
  sourceLabel?: string;
  /** „nereden → nereye“, steht in der Kopfzeile */
  route?: string | null;
}

type Status = 'loading' | 'waiting' | 'live' | 'not_recorded' | 'error';

export default function LivePlayer({ token, target, stillLive, onClose, onPrev, onNext, embedded, onExpand }: {
  token: string;
  target: LiveWatchTarget;
  /** still in the Live list (last activity < 60 s) */
  stillLive: boolean;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  /** nur das Bild mit einer Statuszeile, als Teil einer anderen Ansicht (Live → Canlı destek); keine eigenen Tasten */
  embedded?: boolean;
  onExpand?: () => void;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const replayerRef = useRef<any>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [vp, setVp] = useState({ width: 1280, height: 800 });
  const [avail, setAvail] = useState({ w: 900, h: 600 });
  const [lastEventAt, setLastEventAt] = useState<number | null>(null);
  const [chunkAge, setChunkAge] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());

  // Poll + feed the live replayer
  useEffect(() => {
    let cancelled = false;
    let after = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Everything received since the current page's Meta+FullSnapshot, in time order.
    let buffer: any[] = [];
    let maxApplied = 0;
    // visitor clock − admin clock (ms), learned from the first answer
    let clockOffset: number | null = null;
    let Replayer: any = null;
    const steady = new Steady();
    let unfollow: (() => void) | null = null;
    setStatus('loading');
    setLastEventAt(null);

    const destroy = () => {
      unfollow?.();
      unfollow = null;
      const rep = replayerRef.current;
      replayerRef.current = null;
      if (rep) { try { rep.pause(); } catch {} try { rep.destroy?.(); } catch {} }
      if (mountRef.current) mountRef.current.innerHTML = '';
    };

    const byTime = (x: any, y: any) => (x?.timestamp || 0) - (y?.timestamp || 0);

    // Visitor's last real activity, converted to this browser's clock
    let lastActivity = 0;
    const noteActivity = (evs: any[]) => {
      const t = lastUserActivityTs(evs);
      if (t > lastActivity && clockOffset != null) {
        lastActivity = t;
        setLastEventAt(t - clockOffset);
      }
    };

    /** Keep only the newest Meta+FullSnapshot onwards (one page is all the player needs). */
    const trimToLastPage = (evs: any[]): any[] => {
      let full = -1;
      for (let i = evs.length - 1; i >= 0; i--) if (evs[i]?.type === 2) { full = i; break; }
      if (full < 0) return evs;
      let meta = full;
      for (let i = full; i >= 0; i--) if (evs[i]?.type === 4) { meta = i; break; }
      return evs.slice(meta);
    };

    /**
     * (Re)build the replayer from the buffer in correct time order. Needed whenever events
     * arrive out of order: on a page change the ~200 KB FullSnapshot upload often reaches
     * the server AFTER the small mutation that follows it (e.g. prices replacing the
     * spinner) — applied in arrival order that mutation was lost and the view froze.
     */
    const rebuild = () => {
      if (!mountRef.current || !Replayer || clockOffset == null) return;
      destroy();
      mountRef.current.innerHTML = '';
      steady.reset();
      const events = steady.prepare(buffer);
      const v = recordedViewport(events);
      if (v) setVp(v);
      const rep = new Replayer([], {
        root: mountRef.current,
        liveMode: true,
        // rrweb applies "past" (sync) mutations to a virtual DOM that only gets flushed
        // to the screen during normal playback — never in live mode. Without this the
        // view froze on the page's first snapshot (only page changes showed up).
        useVirtualDom: false,
        // rrweb pauses CSS animations unless it is in its "playing" state, and live mode
        // isn't — the home hero (headline + address search) fades in from opacity 0 and
        // stayed invisible.
        pauseAnimation: false,
        showWarning: false,
        triggerFocus: true,
        mouseTail: { duration: 700, lineCap: 'round', lineWidth: 3, strokeStyle: 'rgba(168,85,247,0.55)' },
      });
      rep.on('resize', (dim: any) => { if (dim?.width && dim?.height) setVp({ width: dim.width, height: dim.height }); });
      replayerRef.current = rep;
      // Baseline = the visitor's "now" (their device clock) minus a small lag. Everything
      // before it is applied at once; later events play at their own pace ~4 s behind.
      rep.startLive(Date.now() + clockOffset - LIVE_LAG_MS);
      for (const e of events) rep.addEvent(e);
      const shift = clockOffset - LIVE_LAG_MS;
      unfollow = steady.follow(rep, () => Date.now() + shift);
      maxApplied = buffer.length ? buffer[buffer.length - 1].timestamp || 0 : 0;
      noteActivity(buffer);
    };

    const tick = async () => {
      try {
        const r = await fetch(`${API_BASE}/admin/recordings/${encodeURIComponent(target.session_id)}/live${after ? `?after=${after}` : ''}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        if (!r.ok) throw new Error(String(r.status));
        const d: { events: any[]; last_id: number; recorded: boolean; waiting?: boolean; last_chunk_age_sec: number | null; visitor_skew_ms?: number; server_now?: number } = await r.json();
        const recvAt = Date.now();
        if (cancelled) return;
        setChunkAge(d.last_chunk_age_sec);
        const batch = [...d.events].sort(byTime);

        if (!replayerRef.current) {
          if (!d.recorded) { setStatus('not_recorded'); return; }
          if (d.waiting || !batch.some((e) => e?.type === 2)) { setStatus('waiting'); return; }
          const mod: any = await import('rrweb');
          Replayer = mod.Replayer || mod.default?.Replayer;
          if (cancelled || !mountRef.current) return;
          const serverOffset = d.server_now ? d.server_now - recvAt : 0;
          clockOffset = serverOffset + (d.visitor_skew_ms || 0);
          buffer = trimToLastPage(batch);
          rebuild();
          setStatus('live');
        } else if (batch.length) {
          const outOfOrder = batch[0].timestamp < maxApplied || batch.some((e) => e?.type === 2);
          buffer = trimToLastPage([...buffer, ...batch].sort(byTime));
          if (outOfOrder) {
            rebuild();
          } else {
            for (const e of steady.prepare(batch)) replayerRef.current.addEvent(e);
            maxApplied = batch[batch.length - 1].timestamp || maxApplied;
          }
          noteActivity(batch);
        }
        after = d.last_id || after;
      } catch {
        if (!cancelled && !replayerRef.current) setStatus('error');
      } finally {
        if (!cancelled) timer = setTimeout(tick, POLL_MS);
      }
    };
    tick();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      destroy();
    };
  }, [target.session_id, token]);

  // Clock for "son olay x sn önce"
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Scale the recorded viewport into the available stage
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setAvail({ w: entry.contentRect.width, h: entry.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Esc closes, ←/→ switch visitor
  useEffect(() => {
    if (embedded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && onPrev) onPrev();
      if (e.key === 'ArrowRight' && onNext) onNext();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, onPrev, onNext, embedded]);

  const small = useSmallScreen() && !embedded; // auf dem Handy ohne Rahmen, so groß wie möglich
  const isPhone = target.ua_device === 'mobile' || vp.width < 600;
  const pad = small ? 0 : isPhone ? 36 : 18;
  const scale = Math.max(0.1, Math.min((avail.w - pad) / vp.width, (avail.h - pad) / vp.height, small ? 1.25 : 1));
  const ended = !stillLive && (chunkAge == null || chunkAge > ENDED_AFTER_SEC);
  // Visitor idle time (their last interaction, shown ~4 s behind like the picture)
  const sinceLast = lastEventAt ? Math.max(0, Math.round((now - lastEventAt) / 1000)) : null;
  const idle = sinceLast != null && sinceLast >= 15;
  const ref = target.session_id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase();

  const stage = (
    <div
      ref={stageRef}
      className="relative flex-1 min-h-0 flex items-center justify-center"
      style={{ backgroundImage: 'radial-gradient(circle at 1px 1px, rgba(148,163,184,0.12) 1px, transparent 0)', backgroundSize: '18px 18px' }}
    >
      <div
        className={small ? 'overflow-hidden' : isPhone ? 'rounded-[1.6rem] bg-black p-[10px] shadow-2xl ring-1 ring-white/10' : 'rounded-lg overflow-hidden shadow-2xl ring-1 ring-white/10 bg-slate-800'}
        style={{ visibility: status === 'live' ? 'visible' : 'hidden' }}
      >
        <div className={`overflow-hidden bg-white ${isPhone && !small ? 'rounded-[1.1rem]' : ''}`} style={{ width: vp.width * scale, height: vp.height * scale }}>
          <div
            ref={mountRef}
            className="[&_.replayer-wrapper]:!m-0 [&_iframe]:border-0 [&_iframe]:block pointer-events-none"
            style={{ width: vp.width, height: vp.height, transform: `scale(${scale})`, transformOrigin: 'top left' }}
          />
        </div>
      </div>
  
      {status !== 'live' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-300 text-sm text-center px-6">
          {status === 'loading' && <><Loader2 className="animate-spin" size={22} /> Bağlanıyor…</>}
          {status === 'waiting' && <><Loader2 className="animate-spin" size={22} /> Ziyaretçinin ekranı bekleniyor… <span className="text-xs text-slate-500">(ilk görüntü en geç ~10 sn içinde gelir)</span></>}
          {status === 'not_recorded' && <>Bu oturum kaydedilmiyor (kayıt kapalı veya örnekleme dışında). <span className="text-xs text-slate-500">Replay → Ayarlar'dan kayıt oranını kontrol edin.</span></>}
          {status === 'error' && <>Bağlantı hatası — tekrar deneniyor…</>}
        </div>
      )}
      {!embedded && !ended && status === 'live' && sinceLast != null && sinceLast >= 60 && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-slate-900/90 text-amber-200 text-sm px-4 py-2 rounded-xl ring-1 ring-amber-300/20 text-center">
          Ziyaretçi {fmtIdle(sinceLast)}&apos;dır bir şey yapmıyor — sayfa açık, ama kaydırma/tıklama yok.
        </div>
      )}
      {!embedded && ended && status === 'live' && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-slate-900/90 text-slate-200 text-sm px-4 py-2 rounded-xl ring-1 ring-white/10">
          Ziyaretçi siteden ayrıldı — son görüntü. Tamamı için <b>Replay</b>.
        </div>
      )}
    </div>
  );

  if (embedded) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-slate-950">
        <div className="flex min-h-[44px] flex-wrap items-center gap-x-3 px-3 py-1 text-sm text-slate-200">
          {ended
            ? <span className="flex items-center gap-1.5 font-semibold text-slate-300"><i className="h-2.5 w-2.5 rounded-full bg-slate-500" /> Ziyaretçi ayrıldı</span>
            : <span className="flex items-center gap-1.5 font-semibold text-red-400"><i className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-500 motion-reduce:animate-none" /> CANLI</span>}
          {status === 'live' && sinceLast != null && !ended && <span className={idle ? 'text-amber-300' : 'text-emerald-300'}>{idle ? `${fmtIdle(sinceLast)}'dır hareketsiz` : 'şu an aktif'}</span>}
          {onExpand && <button type="button" onClick={onExpand} className="ml-auto inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2 font-semibold hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"><Maximize2 size={15} aria-hidden /> Büyüt</button>}
        </div>
        {stage}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[80] bg-black/70 flex items-center justify-center sm:p-3" onClick={onClose} role="dialog" aria-modal="true" aria-label="Canlı izle">
      <div className="w-full max-w-6xl h-full sm:h-[92vh] flex flex-col sm:rounded-2xl bg-slate-950 overflow-hidden shadow-2xl pt-[env(safe-area-inset-top)] sm:pt-0" onClick={(e) => e.stopPropagation()}>
        {/* Kopf: Schließen steht immer ganz rechts und wird nie weggeschoben */}
        <div className="shrink-0 bg-slate-900 border-b border-white/10 text-sm text-slate-200">
          <div className="flex items-center gap-2 sm:gap-3 pl-3 pr-1 py-1 sm:px-4 sm:py-2">
            <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden sm:gap-3">
              {ended
                ? <span className="flex shrink-0 items-center gap-1.5 font-semibold text-slate-400"><i className="w-2.5 h-2.5 rounded-full bg-slate-500" /> Ziyaretçi ayrıldı</span>
                : <span className="flex shrink-0 items-center gap-1.5 font-semibold text-red-400"><i className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" /> CANLI</span>}
              <span className="hidden truncate sm:inline">
                {[target.city, target.sourceLabel, target.current_path?.split('?')[0]].filter(Boolean).join(' · ')}
              </span>
              <span className="hidden shrink-0 font-mono text-[11px] bg-white/10 px-1.5 py-0.5 rounded sm:inline">Ref {ref}</span>
              {status === 'live' && sinceLast != null && !ended && (
                idle
                  ? <span className="truncate text-xs font-semibold text-amber-300 bg-amber-400/10 px-2 py-0.5 rounded"
                      title="Sayfa açık ama ziyaretçi kaydırmıyor, tıklamıyor, fareyi oynatmıyor (başka sekmede/pencerede ya da okuyor olabilir)">
                      {fmtIdle(sinceLast)}&apos;dır hareketsiz
                    </span>
                  : <span className="truncate text-xs font-semibold text-emerald-300 tabular-nums">aktif<span className="hidden sm:inline"> · son hareket {sinceLast} sn önce</span></span>
              )}
            </div>
            <div className="flex shrink-0 items-center">
              <button type="button" onClick={onPrev} disabled={!onPrev} className="grid h-11 w-10 place-items-center rounded-lg hover:bg-white/10 disabled:opacity-30" aria-label="Önceki ziyaretçi" title="Önceki ziyaretçi (←)"><ChevronLeft size={20} /></button>
              <button type="button" onClick={onNext} disabled={!onNext} className="grid h-11 w-10 place-items-center rounded-lg hover:bg-white/10 disabled:opacity-30" aria-label="Sonraki ziyaretçi" title="Sonraki ziyaretçi (→)"><ChevronRight size={20} /></button>
              <a href={`/admin?tab=replay&replay=${encodeURIComponent(target.session_id)}`} target="_blank" rel="noopener noreferrer"
                className="hidden items-center gap-1 text-xs px-2 py-1 rounded hover:bg-white/10 sm:flex" title="Baştan izle (Replay)">
                <ExternalLink size={14} /> Replay
              </a>
              <button type="button" onClick={onClose} className="ml-1 grid h-11 w-11 place-items-center rounded-lg bg-white/10 text-white hover:bg-white/20" aria-label="Kapat" title="Kapat (Esc)"><X size={22} /></button>
            </div>
          </div>
          <p className="truncate px-3 pb-2 text-[13px] text-slate-300 sm:px-4">{target.route || 'Güzergâh yok: henüz fiyat aramadı'}</p>
        </div>

        {stage}
      </div>
    </div>
  );
}
