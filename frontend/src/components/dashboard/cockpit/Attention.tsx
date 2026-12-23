'use client';

// Handlungsbedarf als Reiter: ein Stichwort öffnet nur seine eigene Liste. Ausblenden fragt in der Zeile nach
// und lässt sich zurückholen; es nimmt den Eintrag nur aus dieser Liste (wie in der klassischen Ansicht).
import { useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronRight, X } from 'lucide-react';
import { adminApi } from '@/lib/api';
import { formatPrice, cn } from '@/lib/utils';
import type { AttentionKey, CalMismatch, DashboardData } from '../../DashboardTab';
import { dayLabel, hhmm, plural } from '../shared';

type Row = { id: string; dismiss?: string; when?: string; main: string; sub?: string; amount?: number; go?: () => void };
type Group = { key: string; title: string; hint: string; urgent: boolean; rows: Row[]; all?: { label: string; go: () => void } };

const SIMPLE: Array<[AttentionKey, string, string, boolean]> = [
  ['mailFailed', 'Buchungsmail nicht zugestellt', 'Automatischer Versand mehrmals fehlgeschlagen. Bestätigung im Buchungsdetail erneut senden.', true],
  ['failedCharges', 'Kartenzahlung fehlgeschlagen', 'Abbuchung erneut versuchen oder Kunden kontaktieren.', true],
  ['unconfirmed', 'Noch nicht bestätigt', 'Neue Buchungen mit anstehender Fahrt.', false],
  ['unpaidTransfers', 'Überweisung offen', 'Fahrt in höchstens 3 Tagen oder vorbei, Zahlung nicht verbucht.', false],
  ['invoiceFailed', 'Rechnung nicht versendet', 'Automatischer Versand nach 3 Versuchen abgebrochen.', true],
  ['openStatus', 'Fahrt vorbei, Status offen', 'Noch „Bestätigt“, auf „Abgeschlossen“ setzen.', false],
];
const when = (t: string) => `${dayLabel(t.slice(0, 10), { weekday: 'short', day: '2-digit', month: '2-digit' })} ${hhmm(t)}`;
const month = (m: string) => dayLabel(`${m}-15`, { month: 'long', year: 'numeric' });
const date = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' });

function groupsOf(a: DashboardData['attention'], mismatches: (CalMismatch & { dismiss_key?: string })[], deadline: string, open: (id: number) => void, tab: (t: string) => void, charges: () => void): Group[] {
  const cards = a.cardsUncharged || [], cardIds = new Set(cards.map(c => c.id)), out: Group[] = [];
  const add = (g: Group) => { if (g.rows.length) out.push(g); };
  add({ key: 'calendar', title: 'Nicht im Kalender', hint: 'Gebuchte Fahrt ohne Termin. Bitte mit Buchungsnummer eintragen.', urgent: true,
    rows: (a.calendarMissing || []).map(l => ({ id: `${l.booking_id}-${l.time}`, dismiss: l.dismiss_key, when: when(l.time), main: l.name, sub: `${l.roundtrip ? (l.leg === 'return' ? 'Rückfahrt · ' : 'Hinfahrt · ') : ''}${l.from || '?'} → ${l.to || '?'}`, go: () => open(l.booking_id) })) });
  add({ key: 'cards', title: 'Karte nicht abgebucht', hint: cards.some(c => c.day === 'tomorrow') ? `Fahrt morgen, sollte bis ${deadline} Uhr abgebucht sein.` : 'Fahrt heute steht bevor.', urgent: true, all: { label: 'Zu „Morgen abbuchen“', go: charges },
    rows: cards.map(c => ({ id: String(c.id), dismiss: c.dismiss_key, when: `${c.day === 'today' ? 'Heute' : 'Morgen'} ${hhmm(c.pickup_datetime)}`, main: c.name, amount: c.price, go: () => open(c.id),
      sub: [c.company_id ? 'Firmenkarte' : c.card_last4 ? `${(c.card_brand || 'Karte').toUpperCase()} •••• ${c.card_last4}` : c.legacy_card ? 'alte Karte, manuell' : 'keine Karte hinterlegt', c.charge_status === 'failed' && `fehlgeschlagen${c.charge_error ? `: ${c.charge_error}` : ''}`].filter(Boolean).join(' · ') })) });
  const end = a.monthEndInvoices;
  add({ key: 'month', title: 'Monatsende-Rechnungen', hint: 'Gesammelte Fahrten des Monats sind noch nicht abgerechnet.', urgent: true, rows: [
    ...(end?.companies || []).map(c => ({ id: `${c.company_id}-${c.month}`, dismiss: c.dismiss_key, main: c.company_name, sub: `${month(c.month)}, ${plural(c.rides, 'Fahrt', 'Fahrten')}`, amount: c.total, go: () => tab('b2b') })),
    ...(end?.calendar || []).map(c => ({ id: `cal-${c.month}`, dismiss: c.dismiss_key, main: 'Google Kalender', sub: `${month(c.month)}, ${plural(c.rides, 'Rechnungsfahrt', 'Rechnungsfahrten')}`, go: () => tab('kalender') }))] });
  for (const [key, title, hint, urgent] of SIMPLE) add({ key, title, hint, urgent, rows: (a[key] || []).filter(l => key !== 'failedCharges' || !cardIds.has(l.id)).map(l => ({ id: String(l.id), dismiss: l.dismiss_key, when: when(l.leg_time), main: l.name, amount: l.price, go: () => open(l.id) })) });
  add({ key: 'mismatch', title: 'Zeit weicht vom Kalender ab', hint: 'Buchung und Google-Kalender-Termin nennen verschiedene Zeiten.', urgent: false,
    rows: mismatches.map(m => ({ id: `${m.id}-${m.calendar_time}`, dismiss: m.dismiss_key, main: m.name, sub: `Buchung ${when(m.booking_time)}, Kalender ${when(m.calendar_time)}`, go: () => open(m.id) })) });
  const q = a.flightQuota;
  const jobs: Row[] = [
    ...(a.adsReports ? [{ id: 'ads', dismiss: a.adsReports.dismiss_key, main: 'Google Ads: Wochen-Reports hochladen', sub: `Kampagnen, Suchbegriffe, Keywords (CSV), ${a.adsReports.lastUpload ? `zuletzt ${date(a.adsReports.lastUpload)}` : 'noch nie hochgeladen'}`, go: () => tab('ads') }] : []),
    ...(a.seoIndex ? [{ id: 'index', dismiss: a.seoIndex.dismiss_key, main: `SEO: ${plural(a.seoIndex.dropped, 'Seite', 'Seiten')} aus dem Google-Index gefallen`, sub: 'SEO, Indexierung', go: () => tab('seo') }] : []),
    ...(a.seoBacklinks ? [{ id: 'links', dismiss: a.seoBacklinks.dismiss_key, main: 'SEO: Backlink-CSV hochladen', sub: `Monatlicher Search-Console-Export, ${a.seoBacklinks.lastUpload ? `zuletzt ${date(a.seoBacklinks.lastUpload)}` : 'noch nie hochgeladen'}`, go: () => tab('seo') }] : []),
    ...(q ? [{ id: 'quota', dismiss: q.dismiss_key, main: q.remaining <= 0 ? 'Flug-API: Kontingent aufgebraucht' : `Flug-API: nur noch ${q.remaining} von ${q.limit} Einheiten`, sub: `Flugnummer-Prüfung und Flugstatus ${q.remaining <= 0 ? 'funktionieren nicht' : 'stoppen bald'}, neu ab ${date(q.resetAt)}` }] : []),
  ];
  add({ key: 'jobs', title: 'Büro-Aufgaben', hint: 'Uploads und Kontingente.', urgent: jobs.length > 0, rows: jobs });
  const mkt = a.marketing || [];
  add({ key: 'marketing', title: 'Marketing-Mail', hint: 'Anlass steht bevor. Vorlage ist fertig, nur Empfänger prüfen und senden.', urgent: mkt.some(m => m.urgent),
    rows: mkt.map(m => ({ id: m.id, dismiss: m.dismiss_key, main: m.name, sub: `${dayLabel(m.date, { day: '2-digit', month: '2-digit' })}, ${m.daysLeft > 0 ? `in ${plural(m.daysLeft, 'Tag', 'Tagen')}` : m.daysLeft === 0 ? 'heute' : 'läuft'}`,
      go: () => { try { sessionStorage.setItem('mt_marketing_occasion', m.id); } catch { /* ignore */ } tab('marketing'); } })) });
  return out.sort((x, y) => Number(y.urgent) - Number(x.urgent));
}

export default function Attention({ data, keepOpen, onOpen, onGoTab, onCharges, onReload }: {
  data: DashboardData; keepOpen: boolean; onOpen: (id: number) => void; onGoTab: (tab: string) => void; onCharges: () => void; onReload: () => void;
}) {
  const [sel, setSel] = useState<string | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  // sofort aus der Liste nehmen; der Server blendet sie ab dem nächsten Laden selbst aus
  const [gone, setGone] = useState<Record<string, string>>({});
  const [back, setBack] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const groups = groupsOf(data.attention, (data.calendar?.mismatches || []), data.card_deadline ?? '20:15', onOpen, onGoTab, onCharges)
    .map(g => ({ ...g, rows: g.rows.filter(r => !r.dismiss || !(r.dismiss in gone)) })).filter(g => g.rows.length);
  const hidden = [...Object.entries(gone).map(([item_key, label]) => ({ item_key, label: label as string | null })), ...(data.attentionDismissed || []).filter(d => !(d.item_key in gone))].filter(d => !back.has(d.item_key));
  const total = groups.reduce((s, g) => s + g.rows.length, 0), cur = groups.find(g => g.key === sel);
  if (!total && !hidden.length && !keepOpen) return null;

  const drop = (key: string) => setGone(g => { const n = { ...g }; delete n[key]; return n; });
  const dismiss = (key: string, label: string) => {
    setAsk(null); setError(''); setGone(g => ({ ...g, [key]: label })); setBack(b => { const n = new Set(b); n.delete(key); return n; });
    adminApi.dismissAttention(key, label).catch(() => { drop(key); setError('Konnte nicht ausgeblendet werden.'); });
  };
  const restore = (key: string) => {
    setError(''); setBack(b => new Set(b).add(key)); drop(key);
    adminApi.restoreAttention(key).then(onReload, () => { setBack(b => { const n = new Set(b); n.delete(key); return n; }); setError('Konnte nicht zurückgeholt werden.'); });
  };
  const chip = (key: string, label: string, n: number, urgent: boolean) => (
    <button key={key} type="button" aria-expanded={sel === key} onClick={() => { setSel(sel === key ? null : key); setAsk(null); }}
      className={cn('inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3 text-xs font-semibold ring-1 ring-inset transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500',
        sel === key ? (urgent ? 'bg-red-600 text-white ring-red-600' : 'bg-primary-600 text-white ring-primary-600') : urgent ? 'bg-red-50 text-red-800 ring-red-200 hover:bg-red-100' : 'bg-white text-gray-700 ring-gray-200 hover:bg-gray-50')}>
      {label}<span className={cn('rounded-full px-1.5 tabular-nums', sel === key ? 'bg-white/20' : urgent ? 'bg-red-100' : 'bg-gray-100')}>{n}</span>
    </button>
  );
  return (
    <section aria-label="Handlungsbedarf" className={cn('rounded-2xl bg-white shadow-sm ring-1', groups.some(g => g.urgent) ? 'ring-red-200' : 'ring-gray-200/70')}>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <h3 className="mr-1 flex items-center gap-2 text-sm font-bold text-gray-900">{total ? <AlertTriangle size={17} className="text-red-600" aria-hidden /> : <CheckCircle2 size={17} className="text-emerald-600" aria-hidden />}{total ? 'Zu erledigen' : 'Alles erledigt'}</h3>
        {groups.map(g => chip(g.key, g.title, g.rows.length, g.urgent))}
        {hidden.length > 0 && <button type="button" aria-expanded={sel === 'hidden'} onClick={() => setSel(sel === 'hidden' ? null : 'hidden')} className="ml-auto rounded px-1.5 py-1 text-xs font-medium text-gray-500 hover:text-gray-800 hover:underline">Ausgeblendet ({hidden.length})</button>}
      </div>
      {error && <p role="alert" className="px-4 pb-3 text-sm text-red-700">{error}</p>}
      {cur && (
        <div className="border-t border-gray-100 px-4 pb-3 pt-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs text-gray-600">{cur.hint}</p>{cur.all && <button type="button" onClick={cur.all.go} className="text-xs font-semibold text-primary-600 hover:underline">{cur.all.label}</button>}</div>
          <ul className="mt-1.5 max-h-80 divide-y divide-gray-100 overflow-y-auto">
            {cur.rows.map(r => (
              <li key={r.id} className="flex items-center gap-1">
                {ask === r.dismiss && r.dismiss ? (
                  <div className="flex min-h-[48px] flex-1 flex-wrap items-center gap-2 text-sm"><span className="text-gray-800">„{r.main}“ aus der Liste nehmen? Sonst ändert sich nichts.</span>
                    <button type="button" autoFocus onClick={() => dismiss(r.dismiss!, `${cur.title} · ${r.main}${r.when ? ` · ${r.when}` : ''}`)} className="rounded-lg bg-primary-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-700">Ausblenden</button>
                    <button type="button" onClick={() => setAsk(null)} className="rounded-lg px-3 py-1.5 text-xs font-semibold text-gray-700 ring-1 ring-gray-300 hover:bg-gray-50">Abbrechen</button></div>
                ) : <>
                  <button type="button" disabled={!r.go} onClick={r.go} className="group flex min-h-[48px] min-w-0 flex-1 items-center gap-3 rounded-lg px-1.5 py-1.5 text-left enabled:hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500">
                    {r.when && <span className="w-24 shrink-0 text-xs font-semibold tabular-nums text-gray-700">{r.when}</span>}
                    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-gray-900">{r.main}</span>{r.sub && <span className="block truncate text-xs text-gray-500">{r.sub}</span>}</span>
                    {r.amount !== undefined && <span className="shrink-0 text-sm font-semibold tabular-nums text-gray-900">{formatPrice(r.amount)}</span>}
                    {r.go && <ChevronRight size={15} className="shrink-0 text-gray-400" aria-hidden />}
                  </button>
                  {r.dismiss && <button type="button" onClick={() => setAsk(r.dismiss!)} aria-label={`${r.main} ausblenden`} title="Ausblenden" className="shrink-0 rounded-lg p-2.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X size={15} /></button>}
                </>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {sel === 'hidden' && hidden.length > 0 && (
        <ul className="max-h-60 divide-y divide-gray-100 overflow-y-auto border-t border-gray-100 px-4 py-2 text-sm">
          {hidden.map(d => <li key={d.item_key} className="flex items-center gap-2 py-1.5"><span className="min-w-0 flex-1 truncate text-gray-600">{d.label || d.item_key}</span><button type="button" onClick={() => restore(d.item_key)} className="shrink-0 text-xs font-semibold text-primary-600 hover:underline">Zurückholen</button></li>)}
        </ul>
      )}
    </section>
  );
}
