'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Users, ZoomIn } from 'lucide-react';
import { featureIcon } from '@/app/[locale]/vehicles/design';
import Bags from './Bags';
import VehicleViewer from './VehicleViewer';
import { media, showcaseText, type ShowcaseText, type VehicleInfo, type VehicleType, type ViewId } from './showcase';
import css from './vehicles.module.css';

type CardProps = {
  v: VehicleInfo;
  tx: ShowcaseText;
  popular: string;
  bookHref: string;
  bookLabel: string;
  onOpen: (view: ViewId) => void;
};

function VehicleCard({ v, tx, popular, bookHref, bookLabel, onOpen }: CardProps) {
  const m = media[v.type];
  const inside = m.views[1];
  const box = useRef<HTMLButtonElement>(null);
  // Lupenbild erst laden, wenn wirklich eine Maus auf der Karte ist
  const [lens, setLens] = useState(false);

  const follow = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse' || !box.current) return;
    const r = box.current.getBoundingClientRect();
    box.current.style.setProperty('--mx', `${e.clientX - r.left}px`);
    box.current.style.setProperty('--my', `${e.clientY - r.top}px`);
  };

  const enter = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    follow(e);
    if (!lens) {
      setLens(true);
      new Image().src = inside.src;
    }
  };

  return (
    <div className={`${css.card} ${v.featured ? `${css.featured} lg:-mt-4` : ''}`}>
      {v.featured && (
        <span
          className="absolute -top-3 left-1/2 -translate-x-1/2 z-10 rounded-full px-4 py-1 text-xs font-bold whitespace-nowrap"
          style={{ background: '#c9a84c', color: '#0f1b2d', boxShadow: '0 3px 10px rgba(201,168,76,.45)' }}
        >
          ★ {popular}
        </span>
      )}

      <button
        ref={box}
        type="button"
        className={css.media}
        onPointerEnter={enter}
        onPointerMove={follow}
        onClick={() => onOpen('innenraum')}
        aria-label={`${v.name}: ${tx.look}`}
      >
        <img src={m.card} alt={v.name} loading="lazy" width={800} height={344} className={css.outside} />
        {lens && <img src={inside.small} alt="" aria-hidden="true" className={css.inside} />}
        <span className={css.ring} aria-hidden="true" />
        <span className={css.look}><ZoomIn size={15} aria-hidden="true" /> {tx.look}</span>
      </button>

      <div className={css.thumbs}>
        {m.views.slice(1).map((x) => (
          <button key={x.id} type="button" onClick={() => onOpen(x.id)}>
            <span className={css.thumbImg}><img src={x.small} alt="" loading="lazy" width={160} height={120} /></span>
            <span>{tx.views[x.id]}</span>
          </button>
        ))}
      </div>

      <div className="px-2 pt-5 pb-1 flex flex-col flex-1">
        <span
          className="self-start inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-bold mb-3"
          style={{ background: '#fdf8ec', color: '#8a6d1f', border: '1px solid #f3e7c4' }}
        >
          <Users size={14} /> {v.persons}
        </span>

        <h2 className="text-2xl font-extrabold tracking-tight mb-2" style={{ color: '#0f1b2d' }}>{v.name}</h2>
        <p className="text-sm leading-relaxed mb-4" style={{ color: '#5a6b82' }}>{v.description}</p>

        <ul className="space-y-2.5 mb-6">
          {v.features.map((f, j) => {
            const Ikon = featureIcon(v.type, j);
            return (
              <li key={f} className="flex items-center gap-3 text-sm font-medium" style={{ color: '#25344a' }}>
                <span className={`flex items-center justify-center rounded-full shrink-0 ${j === 2 ? 'self-start' : ''}`} style={{ width: '28px', height: '28px', background: '#fdf8ec', border: '1px solid #f3e7c4' }}>
                  <Ikon size={14} style={{ color: '#c9a84c' }} />
                </span>
                <span className={j === 2 ? 'pt-1' : ''}>{f}{j === 2 && <Bags n={m.bags} />}</span>
              </li>
            );
          })}
        </ul>

        <Link
          href={bookHref}
          className="mt-auto flex items-center justify-center gap-2 rounded-xl font-bold text-sm py-3.5 transition-transform hover:-translate-y-0.5 active:translate-y-0"
          style={v.featured
            ? { background: '#c9a84c', color: '#0f1b2d', boxShadow: '0 4px 16px rgba(201,168,76,.35)' }
            : { background: '#0f1b2d', color: '#fff' }}
        >
          {bookLabel} <ArrowRight size={16} />
        </Link>
      </div>
    </div>
  );
}

type Props = {
  vehicles: VehicleInfo[];
  locale: string;
  popular: string;
  bookHref: string;
  bookLabel: string;
};

export default function VehicleShowcase({ vehicles, locale, popular, bookHref, bookLabel }: Props) {
  const tx = showcaseText[locale] || showcaseText.de;
  const [open, setOpen] = useState<{ type: VehicleType; view: ViewId } | null>(null);

  return (
    <>
      <div className="grid gap-6 lg:grid-cols-3 items-start">
        {vehicles.map((v) => (
          <VehicleCard
            key={v.type}
            v={v}
            tx={tx}
            popular={popular}
            bookHref={bookHref}
            bookLabel={bookLabel}
            onOpen={(view) => setOpen({ type: v.type, view })}
          />
        ))}
      </div>
      {open && (
        <VehicleViewer
          vehicles={vehicles}
          start={open}
          tx={tx}
          bookHref={bookHref}
          bookLabel={bookLabel}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}
