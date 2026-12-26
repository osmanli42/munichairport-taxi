'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Plus, Minus, RotateCcw } from 'lucide-react';
import type { ShowcaseText, View } from './showcase';
import css from './vehicles.module.css';

const MAX = 2.8;
const STEP = 1.6;

type Props = {
  view: View;
  alt: string;
  tx: ShowcaseText;
  pins: { x: number; y: number; label: string }[];
  /** Durchzählen von Koffern oder Sitzen: Nummern im Bild + Beschriftung unten links */
  count?: { label: string; at: [number, number][] };
  /** Außenfoto + Zielpunkt für die Kamerafahrt ins Auto; ohne Angabe wird nur überblendet */
  entry?: { src: string; x: number; y: number };
  /** Knopf zum Umdrehen in die andere Blickrichtung */
  turn?: { back: boolean; label: string; onTurn: () => void };
  /** Seite, von der das Bild nach dem Umdrehen hereinschwenkt */
  from?: 'left' | 'right';
};

/** Bildfläche zum Vergrößern und Umsehen: Klick/Tippen, Mausrad, zwei Finger, Ziehen, Tasten.
 *  Die Bewegung läuft am React-State vorbei direkt über style.transform. */
export default function PanZoomStage({ view, alt, tx, pins, count, entry, turn, from }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const pos = useRef({ x: 0, y: 0, s: 1 });
  const base = useRef({ W: 0, H: 0, w: 0, h: 0 });
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({ moved: false, dist: 0, onPin: false });

  const [scale, setScale] = useState(1);
  const [loaded, setLoaded] = useState(false);
  const [entering, setEntering] = useState(!!entry);
  const [openPin, setOpenPin] = useState<number | null>(null);

  // Außenfotos sind sehr breit: nicht auf volle Höhe ziehen. Innenraumfotos füllen die Fläche.
  const contain = view.id === 'aussen';

  const paint = useCallback((smooth: boolean) => {
    const el = layer.current;
    if (!el) return;
    const p = pos.current;
    const b = base.current;
    const mx = Math.max(0, (b.w * p.s - b.W) / 2);
    const my = Math.max(0, (b.h * p.s - b.H) / 2);
    p.x = Math.min(mx, Math.max(-mx, p.x));
    p.y = Math.min(my, Math.max(-my, p.y));
    el.style.transition = smooth ? '' : 'none';
    el.style.transform = `translate(-50%, -50%) translate(${p.x}px, ${p.y}px) scale(${p.s})`;
    el.style.setProperty('--inv', String(1 / p.s));
  }, []);

  /** Auf Faktor s zoomen; der Punkt cx/cy (ab Flächenmitte) bleibt unter dem Zeiger. */
  const zoomTo = useCallback((s: number, cx = 0, cy = 0, smooth = true) => {
    const p = pos.current;
    const next = Math.min(MAX, Math.max(1, s));
    const f = next / p.s;
    p.x = cx - (cx - p.x) * f;
    p.y = cy - (cy - p.y) * f;
    p.s = next;
    paint(smooth);
    setScale(next);
  }, [paint]);

  const reset = useCallback(() => {
    pos.current = { x: 0, y: 0, s: 1 };
    paint(true);
    setScale(1);
    setOpenPin(null);
  }, [paint]);

  const fromCentre = (clientX: number, clientY: number) => {
    const r = stage.current!.getBoundingClientRect();
    return { cx: clientX - r.left - r.width / 2, cy: clientY - r.top - r.height / 2 };
  };

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      const W = el.clientWidth;
      const H = el.clientHeight;
      const ar = view.w / view.h;
      // 1.3: das Auto steht mittig und füllt so die Breite, abgeschnitten wird nur Straße
      const w = contain ? Math.min(W * 1.3, H * ar) : Math.max(W, H * ar);
      base.current = { W, H, w, h: w / ar };
      if (layer.current) {
        layer.current.style.width = `${w}px`;
        layer.current.style.height = `${w / ar}px`;
      }
      paint(false);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // React meldet onWheel passiv an; hier muss das Scrollen der Seite unterbunden werden
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const { cx, cy } = fromCentre(e.clientX, e.clientY);
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomTo(pos.current.s * Math.exp(-delta * 0.0022), cx, cy, false);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { ro.disconnect(); el.removeEventListener('wheel', wheel); };
  }, [view, contain, paint, zoomTo]);

  // Kamerafahrt spätestens nach ihrer Dauer beenden, auch wenn animationend ausbleibt
  useEffect(() => {
    if (!entering) return;
    const id = setTimeout(() => setEntering(false), 1200);
    return () => clearTimeout(id);
  }, [entering]);

  const pinch = () => {
    const [a, b] = Array.from(fingers.current.values());
    return { d: Math.hypot(a.x - b.x, a.y - b.y), ...fromCentre((a.x + b.x) / 2, (a.y + b.y) / 2) };
  };

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const onPin = !!(e.target as HTMLElement).closest('[data-pin]');
    if (fingers.current.size === 1) gesture.current = { moved: false, dist: 0, onPin };
    else { gesture.current.moved = true; gesture.current.dist = pinch().d; }
    if (!onPin) stage.current?.setPointerCapture(e.pointerId);
  };

  const move = (e: React.PointerEvent) => {
    const last = fingers.current.get(e.pointerId);
    if (!last) return;
    const dx = e.clientX - last.x;
    const dy = e.clientY - last.y;
    if (fingers.current.size === 1) {
      // kleines Zittern beim Tippen ist noch kein Ziehen
      if (!gesture.current.moved && Math.hypot(dx, dy) < 6) return;
      gesture.current.moved = true;
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      pos.current.x += dx;
      pos.current.y += dy;
      paint(false);
    } else {
      fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const { d, cx, cy } = pinch();
      if (gesture.current.dist > 0) zoomTo(pos.current.s * (d / gesture.current.dist), cx, cy, false);
      gesture.current.dist = d;
    }
  };

  const up = (e: React.PointerEvent) => {
    if (!fingers.current.delete(e.pointerId)) return;
    if (e.type === 'pointercancel' || fingers.current.size > 0) return;
    if (gesture.current.moved || gesture.current.onPin) return;
    if (pos.current.s > 1.05) { reset(); return; }
    const { cx, cy } = fromCentre(e.clientX, e.clientY);
    setOpenPin(null);
    zoomTo(2.2, cx, cy);
  };

  const clickPin = (i: number) => {
    if (openPin === i) { reset(); return; }
    const b = base.current;
    const s = 1.7;
    pos.current = { s, x: -((pins[i].x / 100) - 0.5) * b.w * s, y: -((pins[i].y / 100) - 0.5) * b.h * s };
    paint(true);
    setScale(s);
    setOpenPin(i);
  };

  const zoomed = scale > 1.05;

  return (
    <div className={css.stageWrap}>
      <div
        ref={stage}
        className={css.stage}
        data-zoomed={zoomed}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        {contain && <img src={view.small} alt="" aria-hidden="true" draggable={false} className={css.backdropImg} />}

        <div className={entering ? css.arrive : from === 'right' ? css.fromRight : from === 'left' ? css.fromLeft : css.fade}>
          <div ref={layer} className={css.layer}>
            <img src={view.small} alt="" aria-hidden="true" draggable={false} className={css.photo} />
            <img
              src={view.src}
              alt={alt}
              draggable={false}
              ref={(el) => { if (el?.complete && el.naturalWidth) setLoaded(true); }}
              onLoad={() => setLoaded(true)}
              className={css.photo}
              style={{ opacity: loaded ? 1 : 0, transition: 'opacity .3s' }}
            />
            {count?.at.map(([x, y], i) => (
              <span
                key={i}
                aria-hidden="true"
                className={css.mark}
                style={{ left: `${x}%`, top: `${y}%`, ['--d' as string]: `${(entry ? 900 : 250) + i * 110}ms` }}
              >
                <span>{i + 1}</span>
              </span>
            ))}
            {pins.map((p, i) => (
              <button
                key={p.label}
                type="button"
                data-pin
                data-open={openPin === i}
                data-side={p.x > 60 ? 'left' : 'right'}
                aria-expanded={openPin === i}
                onClick={() => clickPin(i)}
                className={css.pin}
                style={{ left: `${p.x}%`, top: `${p.y}%` }}
              >
                <span className={css.pinDot}><Plus size={16} strokeWidth={2.5} aria-hidden="true" /></span>
                <span className={css.pinLabel}>{p.label}</span>
              </button>
            ))}
          </div>
        </div>

        {entry && entering && (
          <img
            src={entry.src}
            alt=""
            aria-hidden="true"
            draggable={false}
            className={css.entry}
            style={{ transformOrigin: `${entry.x}% ${entry.y}%` }}
            onAnimationEnd={() => setEntering(false)}
          />
        )}
      </div>

      {count && <p className={css.caption}>{count.label}</p>}

      {turn && (
        <button type="button" onClick={turn.onTurn} className={css.turn}>
          {turn.back && <ArrowLeft size={16} strokeWidth={2.5} aria-hidden="true" />}
          {turn.label}
          {!turn.back && <ArrowRight size={16} strokeWidth={2.5} aria-hidden="true" />}
        </button>
      )}

      <div className={css.tools}>
        <button type="button" onClick={() => zoomTo(pos.current.s / STEP)} disabled={!zoomed} aria-label={tx.zoomOut} title={tx.zoomOut}><Minus size={18} /></button>
        <button type="button" onClick={reset} disabled={!zoomed} aria-label={tx.zoomReset} title={tx.zoomReset}><RotateCcw size={16} /></button>
        <button type="button" onClick={() => zoomTo(pos.current.s * STEP)} disabled={scale >= MAX - 0.01} aria-label={tx.zoomIn} title={tx.zoomIn}><Plus size={18} /></button>
      </div>
    </div>
  );
}
