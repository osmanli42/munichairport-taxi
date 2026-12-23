'use client';

// Kunden aus den Buchungen: wer fährt oft, wer bringt am meisten, wer war lange nicht da.
import { useEffect, useState } from 'react';
import { Building2, CopyPlus, Phone, Search } from 'lucide-react';
import { adminApi } from '@/lib/api';
import { telLink, waLink } from '@/lib/tracking';
import { cn } from '@/lib/utils';
import { BTN } from '../dispo/parts';
import { dayLabel, plural } from '../dashboard/shared';
import { euro, money, place } from '../dashboard/cockpit/model';
import type { Customer, CustomerPage } from './model';
import { FOCUS, Segmented } from './parts';
import { WhatsAppGlyph } from './WhatsAppGlyph';

type GroupKey = '' | 'repeat' | 'company' | 'upcoming' | 'lost';
const day = (s: string | null) => (s ? dayLabel(s.slice(0, 10), { day: '2-digit', month: '2-digit', year: '2-digit' }) : null);
const iconLink = cn('inline-flex h-10 w-10 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100 hover:text-gray-900', FOCUS);

export default function CustomersView({ tick, onBookings, onAgain }: { tick: number; onBookings: (c: Customer) => void; onAgain: (c: Customer) => void }) {
  const [sort, setSort] = useState('revenue'), [group, setGroup] = useState<GroupKey>('repeat'), [text, setText] = useState(''), [search, setSearch] = useState(''), [limit, setLimit] = useState(50);
  const [data, setData] = useState<CustomerPage | null>(null), [error, setError] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSearch(text.trim()), 250); return () => clearTimeout(t); }, [text]);
  useEffect(() => { setLimit(50); }, [sort, group, search]);
  useEffect(() => {
    let live = true; setError(false);
    adminApi.getBoardCustomers({ sort, group: search ? '' : group, search, limit }).then(d => { if (live) setData(d); }, () => { if (live) setError(true); });
    return () => { live = false; };
  }, [sort, group, search, limit, tick]);
  const s = data?.summary, top = Math.max(1, ...(data?.customers.map(c => c.revenue) || [1]));

  return (
    <section aria-label="Kunden" className="rounded-2xl bg-white shadow-sm ring-1 ring-gray-200/70">
      <div className="flex flex-wrap items-center gap-2 p-3">
        <label className="relative min-w-[200px] flex-1 basis-[240px]"><span className="sr-only">Kunden durchsuchen</span><Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden />
          <input type="search" value={text} onChange={e => setText(e.target.value)} placeholder="Name, Firma, Telefon oder E-Mail" className="min-h-[44px] w-full rounded-lg border border-gray-300 pl-9 pr-3 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500" /></label>
        <Segmented<GroupKey> label="Kundengruppe" value={search ? null : group} onChange={g => { setText(''); setSearch(''); setGroup(g); }} options={[['repeat', `Stammkunden${s ? ` ${s.repeat}` : ''}`], ['company', `Firmen${s ? ` ${s.company}` : ''}`], ['upcoming', `Fahrt geplant${s ? ` ${s.upcoming}` : ''}`], ['lost', `Lange nicht da${s ? ` ${s.lost}` : ''}`], ['', 'Alle']]} />
        <label className="flex items-center gap-2 text-sm text-gray-600"><span className="sr-only sm:not-sr-only">Sortieren</span>
          <select value={sort} onChange={e => setSort(e.target.value)} className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-2 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"><option value="revenue">nach Umsatz</option><option value="count">nach Anzahl</option><option value="recent">zuletzt gefahren</option></select></label>
      </div>
      {s && <p className="border-t border-gray-100 px-4 py-2.5 text-sm text-gray-600">
        {group === 'lost' && !search ? <>Früher mindestens 3 Buchungen, seit über {s.lost_after} Tagen keine Fahrt mehr. Zusammen waren das <b className="font-semibold text-gray-900">{money(s.lost_revenue)}</b>.</>
          : <><b className="font-semibold text-gray-900">{s.repeat} von {s.customers}</b> Kunden haben mehrmals gebucht, sie bringen <b className="font-semibold text-gray-900">{s.revenue ? Math.round((s.repeat_revenue / s.revenue) * 100) : 0} %</b> der Buchungssumme ({euro(s.repeat_revenue)}).</>}</p>}
      {error ? <p className="border-t border-gray-100 px-4 py-8 text-sm text-red-700">Die Kunden konnten nicht geladen werden.</p> : !data ? <p className="border-t border-gray-100 px-4 py-10 text-center text-sm text-gray-500" aria-busy="true">Kunden werden geladen</p>
        : !data.customers.length ? <p className="border-t border-gray-100 px-4 py-10 text-center text-sm text-gray-600">Keine Kunden gefunden.</p> : (
        <ul>
          {data.customers.map(c => (
            <li key={c.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-gray-100 px-4 py-3 hover:bg-gray-50 md:flex-nowrap">
              <div className="min-w-0 flex-1 basis-[220px]">
                <button type="button" onClick={() => onBookings(c)} className={cn('max-w-full truncate rounded text-left text-[15px] font-semibold text-gray-900 hover:underline', FOCUS)}>{c.name}</button>
                {c.company && <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 align-middle text-xs font-semibold text-amber-900"><Building2 size={11} aria-hidden />{c.company}</span>}
                <p className="truncate text-sm text-gray-600">{c.route ? <>meist {place(c.route.from)} → {place(c.route.to)}</> : 'nur stornierte Buchungen'}</p>
              </div>
              <p className="w-[150px] shrink-0 text-sm leading-snug text-gray-600">{c.next ? <>nächste Fahrt <b className="font-semibold text-primary-700">{day(c.next)}</b></> : c.last ? <>zuletzt {day(c.last)}</> : null}{!c.next && c.days_since !== null && <span className={cn('block text-xs', c.lost ? 'font-semibold text-red-700' : 'text-gray-500')}>vor {plural(c.days_since, 'Tag', 'Tagen')}</span>}</p>
              <div className="w-[130px] shrink-0"><p className="flex items-baseline justify-between gap-2 text-sm tabular-nums"><b className="text-[15px] font-bold text-gray-900">{euro(c.revenue)}</b><span className="text-gray-600">{c.count}×</span></p><span className="mt-1 block h-1.5 rounded-full bg-gray-100" aria-hidden><span className="block h-full rounded-full bg-primary-500" style={{ width: `${Math.max(3, (c.revenue / top) * 100)}%` }} /></span></div>
              <div className="ml-auto flex shrink-0 items-center gap-0.5">
                {c.phone && <><a href={telLink(c.phone_e164 || c.phone)} aria-label={`${c.name} anrufen`} title={c.phone} className={iconLink}><Phone size={16} /></a><a href={waLink(c.phone_e164 || c.phone)} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp an ${c.name}`} title="WhatsApp öffnen" className={iconLink}><WhatsAppGlyph /></a></>}
                <button type="button" onClick={() => onAgain(c)} aria-label={`Neue Buchung für ${c.name}`} title="Neue Buchung mit denselben Daten" className={iconLink}><CopyPlus size={16} /></button>
                <button type="button" onClick={() => onBookings(c)} className={cn(BTN.plain, 'ml-1')}>Buchungen</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {data && data.customers.length < data.total && <div className="border-t border-gray-100 p-3 text-center">{limit < 200 ? <button type="button" onClick={() => setLimit(l => Math.min(200, l + 50))} className={BTN.plain}>Weitere laden ({data.total - data.customers.length})</button> : <p className="text-sm text-gray-600">Die ersten 200 von {data.total}. Für die übrigen bitte suchen.</p>}</div>}
    </section>
  );
}
