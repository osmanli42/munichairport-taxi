'use client';

// Alle fertigen Antworten zum Suchen: öffnet mit „/“ im Eingabefeld, Pfeile wählen, Enter übernimmt.
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { FOCUS, SWIPE } from '../../bookings/parts';
import { CATS, type Lang, type Reply, searchReplies } from './replies';

export default function ReplyPalette({ replies, lang, preview, onPick, onManage, onClose }: { replies: Reply[]; lang: Lang; preview: (r: Reply) => string; onPick: (r: Reply) => void; onManage: () => void; onClose: () => void }) {
  const [q, setQ] = useState(''), [cat, setCat] = useState<string | null>(null), [at, setAt] = useState(0), box = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null);
  const visible = useMemo(() => replies.filter(r => !r.hidden), [replies]);
  const list = useMemo(() => { const found = searchReplies(cat ? visible.filter(r => r.cat === cat) : visible, q); return q || cat ? found : [...found].sort((a, b) => b.used - a.used); }, [visible, cat, q]);
  useEffect(() => { field.current?.focus(); }, []);
  useEffect(() => setAt(0), [q, cat]);
  useEffect(() => { box.current?.querySelector(`[data-at="${at}"]`)?.scrollIntoView({ block: 'nearest' }); }, [at]);
  return (
    <div role="dialog" aria-label="Hazır cevaplar" className="absolute inset-x-2 bottom-full z-20 mb-2 flex max-h-[min(420px,48vh)] flex-col overflow-hidden rounded-xl bg-white shadow-xl ring-1 ring-gray-300"
      onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); setAt(i => Math.min(list.length - 1, i + 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(i => Math.max(0, i - 1)); }
        else if (e.key === 'Enter' && e.target === field.current && list[at]) { e.preventDefault(); onPick(list[at]); }
      }}>
      <div className="flex items-center gap-1 border-b border-gray-100 p-2">
        <label className="relative flex-1"><span className="sr-only">Hazır cevap ara</span><Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" /><input ref={field} value={q} onChange={e => setQ(e.target.value)} placeholder="Hazır cevap ara: bagaj, iptal, ödeme" className="h-10 w-full rounded-lg bg-gray-100 pl-9 pr-3 text-sm text-gray-900 placeholder:text-gray-600 focus:outline-none focus:ring-2 focus:ring-primary-500" /></label>
        <button type="button" onClick={onManage} title="Cevapları düzenle" aria-label="Cevapları düzenle" className={cn('grid h-10 w-10 place-items-center rounded-lg text-gray-600 hover:bg-gray-100', FOCUS)}><BookOpen size={17} /></button>
        <button type="button" onClick={onClose} aria-label="Kapat" className={cn('grid h-10 w-10 place-items-center rounded-lg text-gray-600 hover:bg-gray-100', FOCUS)}><X size={17} /></button>
      </div>
      <div className={cn('flex shrink-0 gap-1 border-b border-gray-100 px-2 py-1.5', SWIPE)}>
        {[['', 'En çok kullanılan'] as [string, string], ...CATS].map(([key, label]) => <button key={key} type="button" aria-pressed={(cat || '') === key} onClick={() => setCat(key || null)} className={cn('min-h-[32px] shrink-0 rounded-full px-3 text-sm font-semibold', (cat || '') === key ? 'bg-primary-600 text-white' : 'text-gray-700 hover:bg-gray-100', FOCUS)}>{label}</button>)}
      </div>
      <div ref={box} className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {!list.length && <p className="px-3 py-6 text-center text-sm text-gray-600">Buna uyan hazır cevap yok.</p>}
        {list.map((r, i) => (
          <button key={r.key} type="button" data-at={i} onMouseMove={() => setAt(i)} onClick={() => onPick(r)} className={cn('block w-full rounded-lg px-3 py-2 text-left', i === at && 'bg-primary-50', FOCUS)}>
            <span className="flex items-baseline gap-2 text-sm font-bold text-gray-900">{r.title}{r.used > 0 && <span className="ml-auto shrink-0 text-xs font-normal tabular-nums text-gray-600">{r.used} kez</span>}</span>
            <span className="line-clamp-2 text-sm text-gray-700" lang={lang}>{preview(r)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
