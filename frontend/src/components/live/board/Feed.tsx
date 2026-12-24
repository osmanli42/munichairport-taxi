'use client';

// Was heute auf der Seite passiert ist, neuestes oben. Klick öffnet den Besucher.
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { euro } from '../../dashboard/cockpit/model';
import { FOCUS } from '../../bookings/parts';
import { CARD } from './bits';
import { clock, dur, type FeedRow, type FeedType, flag, sourceOf } from './model';

const TEXT: Record<FeedType, [string, string]> = {
  new_visitor: ['bg-[#6b9ad6]', 'geldi'], price_viewed: ['bg-[#3568b0]', 'fiyatları gördü'], booking_started: ['bg-primary-600', 'formu açtı'], form_submit: ['bg-primary-600', 'göndermeyi denedi'],
  booking_completed: ['bg-emerald-600', 'rezervasyon yaptı'], visitor_left: ['bg-gray-300', 'ayrıldı'], milestone: ['bg-gold-400', ''],
};
const IMPORTANT: FeedType[] = ['booking_completed', 'form_submit', 'booking_started', 'milestone'];

export default function Feed({ rows, openId, onOpen }: { rows: FeedRow[] | null; openId: string | null; onOpen: (id: string) => void }) {
  const [only, setOnly] = useState(false), [n, setN] = useState(30);
  const list = (rows || []).filter(r => !only || IMPORTANT.includes(r.type));
  return (
    <section aria-label="Olay akışı" className={cn(CARD, 'flex min-w-0 flex-col overflow-hidden')}>
      <header className="flex items-center gap-2 px-4 py-3"><h2 className="mr-auto text-base font-bold text-gray-900">Olay akışı</h2>
        <label className="flex min-h-[36px] cursor-pointer items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} className="h-4 w-4 accent-primary-600" />Sadece önemli</label></header>
      <ol className="max-h-[560px] flex-1 overflow-y-auto border-t border-gray-100 pb-2">
        {rows && !list.length && <li className="px-4 py-8 text-center text-sm text-gray-600">{only ? 'Bugün henüz form veya rezervasyon yok.' : 'Bugün henüz hareket yok.'}</li>}
        {!rows && Array.from({ length: 6 }, (_, i) => <li key={i} className="px-4 py-2.5"><span className="block h-4 animate-pulse rounded bg-gray-100 motion-reduce:animate-none" /></li>)}
        {list.slice(0, n).map((r, i) => {
          const [dot, text] = TEXT[r.type], id = r.session_id;
          const body = (
            <>
              <time className="w-11 shrink-0 text-sm tabular-nums text-gray-600">{clock(r.ts)}</time><span aria-hidden className={cn('mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full', dot)} />
              <span className={cn('min-w-0 text-sm', IMPORTANT.includes(r.type) ? 'font-semibold text-gray-900' : 'text-gray-700')}>
                {r.type === 'milestone' ? (r.milestone === 1 ? 'Bugünün ilk rezervasyonu' : `Bugün ${r.milestone}. rezervasyon`) : <>{r.city ? `${flag(r.country || null)} ${r.city}` : 'Ziyaretçi'} {text}</>}
                <span className="font-normal text-gray-600">{r.type === 'new_visitor' ? ` · ${r.site === 'fmt' ? 'fmt, ' : ''}${sourceOf(r)}` : r.type === 'visitor_left' ? ` · sitede ${dur(r.session_seconds || 0)}` : r.type === 'milestone' ? ` · toplam ${euro(Number(r.revenue) || 0)}` : ''}</span>
              </span>
            </>
          );
          return <li key={`${r.type}-${r.ts}-${id || i}`}>{id ? <button type="button" onClick={() => onOpen(id)} className={cn('flex w-full items-start gap-2.5 px-4 py-2 text-left hover:bg-gray-50', openId === id && 'bg-primary-50', FOCUS, 'focus-visible:ring-inset focus-visible:ring-offset-0')}>{body}</button> : <div className="flex items-start gap-2.5 px-4 py-2">{body}</div>}</li>;
        })}
        {list.length > n && <li><button type="button" onClick={() => setN(v => v + 60)} className={cn('w-full px-4 py-2.5 text-left text-sm font-semibold text-primary-700 hover:bg-gray-50', FOCUS)}>Daha eskileri göster ({list.length - n})</button></li>}
      </ol>
    </section>
  );
}
