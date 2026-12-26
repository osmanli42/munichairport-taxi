'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Users, X } from 'lucide-react';
import { featureIcon } from '@/app/[locale]/vehicles/design';
import Bags from './Bags';
import PanZoomStage from './PanZoomStage';
import { media, pinLabel, type ShowcaseText, type VehicleInfo, type VehicleType, type ViewId } from './showcase';
import css from './vehicles.module.css';

type Props = {
  vehicles: VehicleInfo[];
  start: { type: VehicleType; view: ViewId };
  tx: ShowcaseText;
  bookHref: string;
  bookLabel: string;
  onClose: () => void;
};

/** Große Ansicht eines Fahrzeugs. Natives <dialog>: Fokusfalle, Esc und oberste Ebene bringt der Browser mit. */
export default function VehicleViewer({ vehicles, start, tx, bookHref, bookLabel, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [sel, setSel] = useState<{ type: VehicleType; view: ViewId; drive: boolean; from?: 'left' | 'right' }>({ ...start, drive: start.view === 'innenraum' });

  const v = vehicles.find((x) => x.type === sel.type)!;
  const m = media[sel.type];
  const view = m.views.find((x) => x.id === sel.view) ?? m.views[1];

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    // sonst bekäme der erste Punkt im Bild den Fokus und klappte sofort auf
    closeBtn.current?.focus();
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => { root.style.overflow = before; };
  }, []);

  const pickView = (id: ViewId) => {
    if (id === view.id) return;
    // von außen nach innen fährt die Kamera wieder durch das Fenster
    setSel({ type: sel.type, view: id, drive: view.id === 'aussen' && id === 'innenraum' });
  };
  // Umdrehen: der Knopf mit dem Fokus verschwindet mit dem alten Bild, darum Fokus zurück in den Dialog
  const turnTo = (id: ViewId) => {
    setSel({ type: sel.type, view: id, drive: false, from: id === 'cockpit' ? 'right' : 'left' });
    closeBtn.current?.focus({ preventScroll: true });
  };
  const pickVehicle = (type: VehicleType) => {
    if (type !== sel.type) setSel({ type, view: 'innenraum', drive: true });
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const i = m.views.findIndex((x) => x.id === view.id);
    const n = m.views.length;
    pickView(m.views[(i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n].id);
  };

  return (
    <dialog
      ref={dialog}
      className={css.dialog}
      aria-label={`${v.name}: ${tx.views[view.id]}`}
      onClose={onClose}
      onKeyDown={onKey}
      onClick={(e) => { if (e.target === dialog.current) dialog.current?.close(); }}
    >
      <div className={css.frame}>
        <PanZoomStage
          key={`${sel.type}-${view.id}`}
          view={view}
          alt={`${v.name}, ${tx.views[view.id]}`}
          tx={tx}
          pins={view.pins.map((p) => ({ x: p.x, y: p.y, label: pinLabel(v, tx, p.text) }))}
          count={view.count && { label: pinLabel(v, tx, view.count.text), at: view.count.at }}
          turn={view.turn && {
            back: view.turn !== 'cockpit',
            label: view.turn === 'cockpit' ? tx.lookFront : tx.lookBack,
            onTurn: () => turnTo(view.turn!),
          }}
          from={sel.from}
          entry={sel.drive ? { src: m.card, ...m.door } : undefined}
        />

        <button ref={closeBtn} type="button" className={css.close} onClick={() => dialog.current?.close()} aria-label={tx.close} title={tx.close}>
          <X size={20} />
        </button>

        <div className={css.panel}>
          <div className={css.views} role="group" aria-label={tx.chooseView}>
            {m.views.map((x) => (
              <button key={x.id} type="button" aria-pressed={x.id === view.id} onClick={() => pickView(x.id)}>
                <img src={x.small} alt="" width={160} height={120} draggable={false} />
                <span>{tx.views[x.id]}</span>
              </button>
            ))}
          </div>

          <div className={css.info}>
            <span className="self-start inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-bold" style={{ background: '#fdf8ec', color: '#8a6d1f', border: '1px solid #f3e7c4' }}>
              <Users size={14} /> {v.persons}
            </span>
            <h2 className="mt-3 text-2xl font-extrabold tracking-tight" style={{ color: '#0f1b2d' }}>{v.name}</h2>
            <p className="mt-2 text-sm leading-relaxed" style={{ color: '#5a6b82' }}>{v.description}</p>
            <ul className="mt-4 space-y-2.5">
              {v.features.map((f, i) => {
                const Ikon = featureIcon(v.type, i);
                return (
                  <li key={f} className="flex items-center gap-3 text-sm font-medium" style={{ color: '#25344a' }}>
                    <Ikon size={16} className="shrink-0 self-start mt-0.5" style={{ color: '#a8842c' }} />
                    <span>{f}{i === 2 && <Bags n={m.bags} />}</span>
                  </li>
                );
              })}
            </ul>
            <p className={css.hint}>
              <span className={css.mouseOnly}>{tx.hintMouse}</span>
              <span className={css.touchOnly}>{tx.hintTouch}</span>
            </p>
            <p className="mt-1 text-xs leading-relaxed" style={{ color: '#5a6b82' }}>{tx.note}</p>
          </div>

          <div className={css.foot}>
            <div className={css.switch} role="group" aria-label={tx.chooseVehicle}>
              {vehicles.map((x) => (
                <button key={x.type} type="button" aria-pressed={x.type === sel.type} onClick={() => pickVehicle(x.type)}>
                  {x.name.split(' / ')[0]}
                </button>
              ))}
            </div>
            <Link href={bookHref} className={css.book}>
              {bookLabel} <ArrowRight size={16} />
            </Link>
          </div>
        </div>
      </div>
    </dialog>
  );
}
