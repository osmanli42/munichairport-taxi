'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api').replace(/\/api$/, '/api');
const FLUSH_INTERVAL_MS = 10_000;
// While an admin watches this session live (server answers `watched: true`), upload every
// 1.5 s instead of every 10 s. Only the watched visitor pays the extra requests.
const WATCHED_FLUSH_MS = 1_500;
const WATCHED_HOLD_MS = 60_000;
// How often the recorder asks "is an admin watching me?" (in-memory on the server, no DB)
const WATCH_CHECK_MS = 3_000;
const MAX_BUFFER = 500;
// Chrome's sendBeacon silently drops payloads larger than ~64KB.
// We use a conservative limit and fall back to fetch for large payloads.
const BEACON_SIZE_LIMIT = 60_000; // 60 KB
// Uploads go out one after the other and are repeated when the connection drops. A lost
// FullSnapshot used to leave the replay on the loading spinner for the rest of the page.
const RETRY_MS = 3_000; // grows to 15 s, so all tries together cover about two minutes
const MAX_TRIES = 12;
const SEND_TIMEOUT_MS = 30_000;
const MAX_WAITING_BYTES = 3_000_000; // give up on the oldest upload beyond this
interface Upload { body: string; tries: number }

// Same shape as VisitorTracker's uuid() so both components produce interchangeable IDs.
function newSessionId(): string {
  if (typeof crypto !== 'undefined' && (crypto as any).randomUUID) {
    return (crypto as any).randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/**
 * Records the user's session using rrweb and sends events to backend.
 *
 * Privacy / GDPR (must match the copy shown in the admin Replay tab):
 * - Password inputs and card-number fields are masked
 * - Text nodes inside '.sensitive' / '[data-mask]' are masked
 * - Everything else, including name / phone / email inputs, IS recorded
 *   (maskAllInputs is deliberately false — see the record() options below)
 * - Skipped on /admin paths
 *
 * Key design: the rrweb FullSnapshot (~200 KB) is sent immediately via
 * regular fetch as soon as it is emitted, bypassing the 64 KB sendBeacon
 * limit. Subsequent IncrementalSnapshot chunks are small and can use
 * sendBeacon for reliable delivery during page unload.
 */
export default function SessionRecorder() {
  const pathname = usePathname();
  const stopFnRef = useRef<(() => void) | null>(null);
  const bufferRef = useRef<any[]>([]);
  const sessionIdRef = useRef<string>('');
  const visitorIdRef = useRef<string>('');
  // Survives SPA navigations (the effect below restarts per pathname, the component doesn't)
  const watchedUntilRef = useRef(0);
  const uploadsRef = useRef<Upload[]>([]);
  const sendingRef = useRef<Upload | null>(null);
  const retryAtRef = useRef(0);

  useEffect(() => {
    if (typeof window === 'undefined' || !pathname) return;
    if (pathname.startsWith('/admin')) return;

    // Use the same session/visitor IDs as VisitorTracker. Previously we bailed out when
    // VisitorTracker hadn't written mt_session_id yet, which meant the very first pageview
    // of every session — the landing behaviour we most want to see — was never recorded.
    // Creating the ID here with the same keys is safe: whichever component runs first wins
    // and the other reads the same value back.
    let sessionId = sessionStorage.getItem('mt_session_id');
    if (!sessionId) {
      sessionId = newSessionId();
      try { sessionStorage.setItem('mt_session_id', sessionId); } catch { return; }
    }
    const visitorId = localStorage.getItem('mt_visitor_id');
    sessionIdRef.current = sessionId;
    visitorIdRef.current = visitorId || '';

    let stopped = false;
    const url = `${API_BASE}/track/recording`;

    // ------------------------------------------------------------------
    // Core send helper
    // While the page is alive: regular fetch, oldest upload first, repeated on failure.
    // A repeat carries `retry` so the server can skip what it already stored.
    // On unload: sendBeacon for small payloads (fire-and-forget), fetch for large ones.
    // ------------------------------------------------------------------
    const pump = async () => {
      if (sendingRef.current || Date.now() < retryAtRef.current) return;
      const next = uploadsRef.current[0];
      if (!next) return;
      sendingRef.current = next;
      const stop = new AbortController();
      const timeout = setTimeout(() => stop.abort(), SEND_TIMEOUT_MS);
      let done = false;
      try {
        const r = await fetch(next.tries ? `${url}?retry=1` : url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: next.body,
          // Chrome caps keepalive bodies at 64KB
          keepalive: next.body.length < BEACON_SIZE_LIMIT,
          signal: stop.signal,
        });
        done = r.status < 500; // a rejected upload (4xx) stays rejected
        if (r.ok) {
          const j = await r.json().catch(() => null);
          if (j?.watched) watchedUntilRef.current = Date.now() + WATCHED_HOLD_MS;
        }
      } catch { /* connection dropped: try again */ }
      clearTimeout(timeout);
      sendingRef.current = null;
      if (done || ++next.tries >= MAX_TRIES) uploadsRef.current = uploadsRef.current.filter((u) => u !== next);
      if (!done) retryAtRef.current = Date.now() + RETRY_MS * Math.min(next.tries, 5);
      else pump();
    };

    const sendLast = () => {
      const left = uploadsRef.current.filter((u) => u !== sendingRef.current);
      uploadsRef.current = uploadsRef.current.filter((u) => u === sendingRef.current);
      for (const { body, tries } of left) {
        const to = tries ? `${url}?retry=1` : url;
        try {
          if (navigator.sendBeacon && body.length < BEACON_SIZE_LIMIT
            && navigator.sendBeacon(to, new Blob([body], { type: 'application/json' }))) continue;
          fetch(to, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: body.length < BEACON_SIZE_LIMIT }).catch(() => {});
        } catch {}
      }
    };

    let lastFlush = Date.now();
    const flush = (fromUnload = false) => {
      lastFlush = Date.now();
      if (bufferRef.current.length > 0) {
        const events = bufferRef.current.splice(0, bufferRef.current.length);
        const body = JSON.stringify({
          session_id: sessionIdRef.current,
          visitor_id: visitorIdRef.current,
          events,
        });
        uploadsRef.current.push({ body, tries: 0 });
        let size = uploadsRef.current.reduce((n, u) => n + u.body.length, 0);
        while (size > MAX_WAITING_BYTES && uploadsRef.current.length > 1) {
          const at = uploadsRef.current[0] === sendingRef.current ? 1 : 0;
          size -= uploadsRef.current.splice(at, 1)[0].body.length;
        }
      }
      if (fromUnload) sendLast();
      else pump();
    };

    // Dynamically import rrweb to keep initial bundle slim
    import('rrweb').then((rrwebMod) => {
      if (stopped) return;
      const record = (rrwebMod as any).record || (rrwebMod as any).default?.record;
      if (!record) return;

      const stopFn = record({
        emit(event: any) {
          bufferRef.current.push(event);

          // FullSnapshot (type 2) is ~200KB — send immediately via fetch while
          // the page is still alive, bypassing Chrome's 64KB sendBeacon limit.
          if (event.type === 2) {
            flush(false); // regular fetch, not beacon
            return;
          }

          if (bufferRef.current.length >= MAX_BUFFER) {
            flush(false);
          }
        },
        // Privacy options — only mask passwords and card numbers.
        // NOTE: maskAllInputs stays false on purpose (deliberate product decision); the
        // admin Replay banner text must keep saying so.
        // maskTextSelector masks TEXT NODES, not input values.
        maskAllInputs: false,
        maskInputOptions: {
          password: true,
        },
        maskTextSelector: '.sensitive, [data-mask], input[name*=card]',
        blockClass: 'rr-block',
        ignoreClass: 'rr-ignore',
        // Sample mouse moves to keep size manageable
        sampling: {
          mousemove: 50,    // every 50ms
          scroll: 150,      // every 150ms
          input: 'last',    // only final value
        },
        // Skip media (videos, iframes)
        recordCanvas: false,
        // Inline styles for proper replay
        inlineStylesheet: true,
        collectFonts: false,
      });

      stopFnRef.current = stopFn;
    }).catch(() => {});

    // Tick fast, but only upload every 10 s — or every 1.5 s while being watched live.
    const flushInterval = setInterval(() => {
      const every = Date.now() < watchedUntilRef.current ? WATCHED_FLUSH_MS : FLUSH_INTERVAL_MS;
      if (Date.now() - lastFlush >= every - 50) flush(false);
      else pump(); // repeat a failed upload without waiting for the next flush
    }, WATCHED_FLUSH_MS);

    // Ask every 3 s whether an admin opened "Canlı izle" for this session (only while the
    // page is visible — a hidden tab has nothing to show).
    const watchCheck = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      fetch(`${API_BASE}/track/recording/watched?sid=${encodeURIComponent(sessionIdRef.current)}`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => {
          if (!j?.watched) return;
          const wasWatched = Date.now() < watchedUntilRef.current;
          watchedUntilRef.current = Date.now() + WATCHED_HOLD_MS;
          if (!wasWatched) flush(false); // send what we have right away
        })
        .catch(() => {});
    }, WATCH_CHECK_MS);

    const onUnload = () => flush(true); // use sendBeacon for small unload payloads
    window.addEventListener('pagehide', onUnload);

    return () => {
      stopped = true;
      clearInterval(flushInterval);
      clearInterval(watchCheck);
      window.removeEventListener('pagehide', onUnload);
      if (stopFnRef.current) {
        try { stopFnRef.current(); } catch {}
        stopFnRef.current = null;
      }
      // Final flush on SPA navigation (page still alive → ok to use fetch)
      flush(false);
    };
  }, [pathname]);

  return null;
}
