'use client';

// Suche, Schnellauswahl, weitere Filter, eigene Ansichten. Die Suche schickt nach kurzer Pause selbst ab.
import { RefObject, useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Download, Rows3, Rows4, Search, SlidersHorizontal, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { BTN } from '../dispo/parts';
import { chips, Filters, PRESETS, sameFilters, SavedView, SELECTS, SORTS, tidy } from './model';
import { FOCUS, Segmented } from './parts';

const field = 'min-h-[40px] w-full min-w-0 rounded-lg border bg-white px-3 text-sm text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500';

export default function FilterBar({ filters, today, onChange, searchRef, busy, dense, onDense, saved, onSave, onDropSaved, onExport, exporting }: {
  filters: Filters; today: string; onChange: (f: Filters) => void; searchRef: RefObject<HTMLInputElement>; busy: boolean;
  dense: boolean; onDense: () => void; saved: SavedView[]; onSave: (name: string) => void; onDropSaved: (name: string) => void; onExport: () => void; exporting: boolean;
}) {
  const [text, setText] = useState(filters.q || ''), [open, setOpen] = useState(false), [naming, setNaming] = useState<string | null>(null);
  const now = useRef({ filters, onChange }); now.current = { filters, onChange };
  useEffect(() => { setText(t => (t.trim() === (filters.q || '') ? t : filters.q || '')); }, [filters.q]);
  useEffect(() => {
    if (text.trim() === (now.current.filters.q || '')) return;
    const t = setTimeout(() => now.current.onChange(tidy({ ...now.current.filters, q: text.trim() })), 300);
    return () => clearTimeout(t);
  }, [text]);

  const set = (patch: Filters) => onChange(tidy({ ...filters, ...patch }));
  const { q: _q, ...rest } = filters, preset = PRESETS.find(p => sameFilters(rest, p.filters(today)))?.key || null;
  const active = chips(filters, today), extra = SELECTS.filter(s => filters[s.key]).length, any = active.length > 0 || !!filters.q;

  return (
    <div className="rounded-2xl bg-white shadow-sm ring-1 ring-gray-200/70">
      <div className="flex flex-wrap items-center gap-2 p-3">
        <label className="relative min-w-[220px] flex-1 basis-[300px]">
          <span className="sr-only">Buchungen durchsuchen</span>
          <Search size={17} className={cn('absolute left-3 top-1/2 -translate-y-1/2 text-gray-400', busy && 'animate-pulse text-primary-600')} aria-hidden />
          <input ref={searchRef} type="search" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { if (text) setText(''); else e.currentTarget.blur(); } }}
            placeholder="Name, Telefon, Ort, Flug, Nummer oder 24.12." className={cn(field, 'min-h-[44px] pl-9 pr-9 [&::-webkit-search-cancel-button]:hidden', text ? 'border-primary-500' : 'border-gray-300')} />
          {text ? <button type="button" onClick={() => setText('')} aria-label="Suche leeren" className={cn('absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-gray-500 hover:bg-gray-100', FOCUS)}><X size={15} /></button>
            : <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded border border-gray-300 px-1.5 text-xs text-gray-500 sm:block">/</kbd>}
        </label>
        <Segmented label="Schnellauswahl" value={preset} options={PRESETS.map(p => [p.key, p.label])} onChange={k => onChange(tidy({ ...PRESETS.find(p => p.key === k)!.filters(today), q: filters.q }))} />
        <div className="flex gap-2">
          <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className={cn(BTN.plain, (open || extra > 0) && 'border-primary-500 text-primary-700')}><SlidersHorizontal size={15} aria-hidden />Filter{extra > 0 && <span className="rounded-full bg-primary-600 px-1.5 text-xs text-white">{extra}</span>}</button>
          <button type="button" onClick={onDense} aria-pressed={dense} aria-label={dense ? 'Zeilen größer anzeigen' : 'Zeilen kompakt anzeigen'} title={dense ? 'Größere Zeilen' : 'Kompakte Zeilen'} className={BTN.icon}>{dense ? <Rows3 size={16} /> : <Rows4 size={16} />}</button>
          <button type="button" onClick={onExport} disabled={exporting} aria-label="Diese Liste als Excel-Tabelle (CSV) speichern" title="Als Excel-Tabelle (CSV) speichern" className={BTN.icon}><Download size={16} className={cn(exporting && 'animate-pulse')} /></button>
        </div>
      </div>

      {open && (
        <div className="grid grid-cols-2 gap-3 border-t border-gray-100 p-3 md:grid-cols-3 xl:grid-cols-5">
          {SELECTS.map(s => (
            <label key={s.key} className="min-w-0"><span className="mb-1 block text-xs font-medium text-gray-600">{s.label}</span>
              <select value={filters[s.key] || ''} onChange={e => set({ [s.key]: e.target.value })} className={cn(field, filters[s.key] ? 'border-primary-500 bg-primary-50 font-semibold' : 'border-gray-300')}>
                <option value="">Alle</option>{s.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select></label>
          ))}
          {([['Abholung von', 'date_from'], ['Abholung bis', 'date_to'], ['Gebucht von', 'booked_from'], ['Gebucht bis', 'booked_to']] as const).map(([label, key]) => (
            <label key={key} className="min-w-0"><span className="mb-1 block text-xs font-medium text-gray-600">{label}</span>
              <input type="date" value={filters[key] || ''} onChange={e => set({ [key]: e.target.value })} className={cn(field, filters[key] ? 'border-primary-500 bg-primary-50 font-semibold' : 'border-gray-300')} /></label>
          ))}
          <label className="min-w-0"><span className="mb-1 block text-xs font-medium text-gray-600">Sortierung</span>
            <select value={filters.sort || ''} onChange={e => set({ sort: e.target.value })} className={cn(field, 'border-gray-300')}>{SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        </div>
      )}

      {(any || saved.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-gray-100 px-3 py-2">
          {active.map(c => (
            <span key={c.label} className="inline-flex items-center gap-0.5 rounded-full bg-primary-50 py-0.5 pl-3 pr-1 text-xs font-semibold text-primary-700">{c.label}
              <button type="button" onClick={() => set(Object.fromEntries(c.keys.map(k => [k, ''])))} aria-label={`Filter „${c.label}“ entfernen`} className={cn('rounded-full p-1.5 hover:bg-primary-100', FOCUS)}><X size={12} /></button></span>
          ))}
          {any && <button type="button" onClick={() => { setText(''); onChange({}); }} className={cn('rounded px-2 py-1.5 text-xs font-semibold text-gray-600 hover:underline', FOCUS)}>Alles zurücksetzen</button>}
          {any && !saved.some(s => sameFilters(s.filters, filters)) && (naming === null
            ? <button type="button" onClick={() => setNaming('')} className={cn('inline-flex items-center gap-1 rounded px-2 py-1.5 text-xs font-semibold text-primary-600 hover:underline', FOCUS)}><BookmarkPlus size={14} aria-hidden />Ansicht merken</button>
            : <form onSubmit={e => { e.preventDefault(); if (naming.trim()) onSave(naming.trim()); setNaming(null); }} className="inline-flex items-center gap-1">
                <input autoFocus value={naming} maxLength={30} onChange={e => setNaming(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setNaming(null); } }} aria-label="Name der Ansicht" placeholder="Name der Ansicht" className="h-8 w-40 rounded-lg border border-gray-300 px-2 text-xs focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500" />
                <button type="submit" className={cn('h-8 rounded-lg bg-primary-600 px-3 text-xs font-semibold text-white hover:bg-primary-700', FOCUS)}>Merken</button>
              </form>)}
          {saved.length > 0 && <span className="ml-auto flex flex-wrap items-center gap-1.5"><span className="text-xs text-gray-500">Gemerkt:</span>
            {saved.map(s => { const on = sameFilters(s.filters, filters); return (
              <span key={s.name} className={cn('inline-flex items-center rounded-full border text-xs font-semibold', on ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-300 text-gray-700')}>
                <button type="button" aria-pressed={on} onClick={() => onChange(on ? {} : s.filters)} className={cn('rounded-full py-1.5 pl-3 pr-1', FOCUS)}>{s.name}</button>
                <button type="button" onClick={() => onDropSaved(s.name)} aria-label={`Ansicht „${s.name}“ löschen`} className={cn('rounded-full p-1.5 opacity-70 hover:opacity-100', FOCUS)}><X size={12} /></button></span>
            ); })}</span>}
        </div>
      )}
    </div>
  );
}
