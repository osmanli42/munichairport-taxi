'use client';

// SEO kokpiti: grafikler. Tek eksen, 2 px çizgi, fareyle ve ok tuşlarıyla okunur, tablo görünümü var.
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { day, FOCUS, nf } from './lib';

const LINE = '#2a66aa';
export type Point = { date: string; value: number | null };
export type Marker = { date: string; title: string; n: number };

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const o = new ResizeObserver(([e]) => setW(e.contentRect.width)); o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, w] as const;
}
const step = (max: number) => { const p = Math.pow(10, Math.floor(Math.log10(Math.max(max, 1)))); return [1, 2, 5, 10].map((m) => m * p).find((s) => max / s <= 4) || p * 10; };

export function LineChart({ data, label, format = (v) => nf(v), invert, markers = [], height = 200, table }: { data: Point[]; label: string; format?: (v: number) => string; invert?: boolean; markers?: Marker[]; height?: number; table?: boolean }) {
  const [box, w] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const vals = data.map((d) => d.value).filter((v): v is number => v != null);
  if (!vals.length) return <p className="py-6 text-center text-sm text-gray-600">Bu dönem için veri yok.</p>;
  if (table) return (
    <div className="overflow-y-auto" style={{ maxHeight: height + 28 }}><table className="w-full text-sm"><thead className="sticky top-0 bg-white text-left text-gray-600"><tr><th className="py-1 font-medium">Gün</th><th className="py-1 text-right font-medium">{label}</th></tr></thead>
      <tbody>{data.slice().reverse().map((d) => <tr key={d.date} className="border-t border-gray-100"><td className="py-1">{day(d.date)}</td><td className="py-1 text-right font-semibold tabular-nums">{d.value == null ? '–' : format(d.value)}</td></tr>)}</tbody></table></div>
  );
  const L = 40, R = 10, T = 14, B = 22;
  const s = step(Math.max(...vals)); const max = Math.max(s, Math.ceil(Math.max(...vals) / s) * s);
  const x = (i: number) => L + (data.length < 2 ? (w - L - R) / 2 : (i / (data.length - 1)) * (w - L - R));
  const y = (v: number) => (invert ? T + (v / max) * (height - T - B) : height - B - (v / max) * (height - T - B));
  let path = ''; let pen = false;
  data.forEach((d, i) => { if (d.value == null) { pen = false; return; } path += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(d.value).toFixed(1)}`; pen = true; });
  const ticks: number[] = []; for (let v = 0; v <= max + 1e-9; v += s) ticks.push(v);
  const near = (px: number) => { const i = Math.round(((px - L) / Math.max(1, w - L - R)) * (data.length - 1)); return Math.max(0, Math.min(data.length - 1, i)); };
  const cur = at == null ? null : data[at]; const mark = cur && markers.find((m) => m.date === cur.date);
  const labels = data.length < 2 ? [0] : Array.from(new Set([0, 1, 2, 3].map((k) => Math.round((k / 3) * (data.length - 1)))));
  return (
    <div ref={box} className="relative" style={{ height }}>
      {w > 0 && <svg width={w} height={height} tabIndex={0} role="img" aria-label={`${label}, ${day(data[0].date)} – ${day(data[data.length - 1].date)}. Son değer ${format(vals[vals.length - 1])}. Ok tuşlarıyla günleri gez.`} className={cn('block touch-pan-y rounded-lg', FOCUS)}
        onPointerMove={(e) => setAt(near(e.clientX - e.currentTarget.getBoundingClientRect().left))} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
        onKeyDown={(e) => { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault(); e.stopPropagation(); setAt((i) => Math.max(0, Math.min(data.length - 1, (i ?? data.length - 1) + (e.key === 'ArrowRight' ? 1 : -1)))); }}>
        {ticks.map((v) => <g key={v}><line x1={L} x2={w - R} y1={y(v)} y2={y(v)} stroke={v === 0 && !invert ? '#cbd5e1' : '#eef1f5'} /><text x={L - 8} y={y(v) + 4} textAnchor="end" className="fill-gray-500 text-[11px] tabular-nums">{invert && v === 0 ? '1' : nf(v)}</text></g>)}
        {labels.map((i, k) => <text key={i} x={x(i)} y={height - 5} textAnchor={k === 0 ? 'start' : k === labels.length - 1 ? 'end' : 'middle'} className="fill-gray-500 text-[11px]">{day(data[i].date)}</text>)}
        {markers.map((m) => { const i = data.findIndex((d) => d.date === m.date); return i < 0 ? null : <g key={m.date}><line x1={x(i)} x2={x(i)} y1={T} y2={height - B} stroke="#ca8a04" strokeDasharray="3 3" /><circle cx={x(i)} cy={T} r={4.5} fill="#ca8a04" stroke="#fff" strokeWidth={2} /></g>; })}
        <path d={path} fill="none" stroke={LINE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {data.length === 1 && data[0].value != null && <circle cx={x(0)} cy={y(data[0].value)} r={4} fill={LINE} />}
        {cur && at != null && <><line x1={x(at)} x2={x(at)} y1={T} y2={height - B} stroke="#94a3b8" />{cur.value != null && <circle cx={x(at)} cy={y(cur.value)} r={5} fill={LINE} stroke="#fff" strokeWidth={2} />}</>}
      </svg>}
      {cur && at != null && <div role="status" className="pointer-events-none absolute top-0 z-10 max-w-[220px] rounded-lg bg-gray-900 px-2.5 py-1.5 text-xs text-white shadow-lg" style={x(at) > w / 2 ? { right: w - x(at) + 10 } : { left: x(at) + 10 }}>
        <div className="text-gray-300">{day(cur.date)}</div><div className="font-bold tabular-nums">{cur.value == null ? 'veri yok' : `${format(cur.value)} ${label.toLowerCase()}`}</div>{mark && <div className="mt-1 text-amber-200">{mark.n > 1 ? `${mark.n} SEO değişikliği` : mark.title}</div>}
      </div>}
    </div>
  );
}

export function Spark({ values, width = 64 }: { values: number[]; width?: number }) {
  if (values.length < 2) return <span className="text-xs text-gray-400" aria-hidden>–</span>;
  const h = 20, max = Math.max(...values), min = Math.min(...values);
  const p = values.map((v, i) => `${(2 + (i / (values.length - 1)) * (width - 4)).toFixed(1)},${(3 + ((v - min) / (max - min || 1)) * (h - 6)).toFixed(1)}`).join(' ');
  return <svg width={width} height={h} role="img" aria-label={`Sıra: ${nf(values[0])} iken ${nf(values[values.length - 1])}`}><polyline points={p} fill="none" stroke={LINE} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" /></svg>;
}

/** Bir bütünün parçaları: yatay çubuk, 2 px aralık, altında adı ve sayısı */
export function Parts({ items, onPick }: { items: Array<{ key: string; label: string; value: number; color: string; note?: string; hint?: string }>; onPick?: (key: string) => void }) {
  const total = items.reduce((a, i) => a + i.value, 0);
  const [on, setOn] = useState<string | null>(null);
  return (
    <div>
      {total > 0 && <div className="flex h-4 gap-0.5 overflow-hidden rounded" aria-hidden>{items.filter((i) => i.value > 0).map((i) => <span key={i.key} onPointerEnter={() => setOn(i.key)} onPointerLeave={() => setOn(null)} style={{ width: `${(i.value / Math.max(1, total)) * 100}%`, background: i.color }} className={cn('min-w-[4px] transition-opacity', on && on !== i.key && 'opacity-40')} />)}</div>}
      <ul className="mt-2">{items.map((i) => {
        const inner = <><span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: i.color }} aria-hidden /><span className="min-w-0 flex-1 text-left"><span className="block text-gray-800">{i.label}</span>{i.note && <span className="block text-xs text-gray-600">{i.note}</span>}</span><b className="tabular-nums text-gray-900">{nf(i.value)}</b></>;
        const cls = cn('flex w-full items-start gap-2 rounded-lg px-1.5 py-1.5 text-sm', on === i.key && 'bg-gray-50');
        return <li key={i.key} title={i.hint} onPointerEnter={() => setOn(i.key)} onPointerLeave={() => setOn(null)}>{onPick ? <button type="button" onClick={() => onPick(i.key)} className={cn(cls, 'hover:bg-gray-50', FOCUS)}>{inner}</button> : <div className={cls}>{inner}</div>}</li>;
      })}</ul>
    </div>
  );
}
