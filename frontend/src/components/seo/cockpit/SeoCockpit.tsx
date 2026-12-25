'use client';

// SEO sekmesi, yeni görünüm. Eski görünüm SeoTab.tsx içinde olduğu gibi duruyor (SeoScreen.tsx seçer).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, FileText, Gauge, HeartPulse, KeyRound, Keyboard, LayoutDashboard, Link2, Search, Swords, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Segmented, SWIPE, Toasts, useToasts } from '../../bookings/parts';
import Backlinks from '../Backlinks';
import { Tasks } from '../Extras';
import Indexing from '../Indexing';
import SiteCheck from '../SiteCheck';
import Technical from '../Technical';
import { ActionDrawer } from './actions';
import AutopilotTab from './AutopilotTab';
import ChecksTab from './ChecksTab';
import ConnectionsTab from './ConnectionsTab';
import KeywordsTab, { KeywordDrawer } from './KeywordsTab';
import { Box, BTN, CARD, day, FOCUS, nf, Panel, SeoContext, TabId, Tag, useApi, useSeo } from './lib';
import MissingTab from './MissingTab';
import PagesTab, { PageDrawer } from './PagesTab';
import RivalsTab from './RivalsTab';
import TodayTab from './TodayTab';

const TABS: Array<[TabId, string, typeof Search]> = [
  ['today', 'Kokpit', LayoutDashboard], ['keywords', 'Kelimeler', Search], ['pages', 'Sayfalar', FileText], ['autopilot', 'Otopilot', Bot],
  ['rivals', 'Rakipler', Swords], ['backlinks', 'Backlinkler', Link2], ['health', 'Site sağlığı', HeartPulse], ['connections', 'Bağlantılar', KeyRound],
];
const KEYS = [['1–8', 'sekme'], ['j / k', 'listede gez'], ['Enter', 'aç'], ['f', 'kelimeyi takip et'], ['x', 'seç'], ['/', 'ara'], ['Esc', 'kapat']];
const TAB_KEY = 'seo_cockpit_tab', DAYS_KEY = 'seo_cockpit_days';
const read = (k: string) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } };

export default function SeoCockpit({ onClassic, onRemindersChange }: { onClassic: () => void; onRemindersChange?: () => void }) {
  const [tab, setTab] = useState<TabId>('today');
  const [target, setTarget] = useState<{ value?: string; n: number }>({ n: 0 });
  const [days, setDays] = useState(28);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [tick, setTick] = useState(0);
  const [help, setHelp] = useState(false);
  const { list: toasts, say, drop } = useToasts();
  const back = useRef<HTMLElement | null>(null);
  useEffect(() => { const t = read(TAB_KEY); if (TABS.some(([id]) => id === t)) setTab(t as TabId); const d = Number(read(DAYS_KEY)); if ([7, 28, 90].includes(d)) setDays(d); }, []);
  const bump = useCallback(() => setTick((n) => n + 1), []);
  const open = useCallback((p: Panel | null) => {
    setPanel((old) => { if (!old && p) back.current = document.activeElement as HTMLElement; return p; });
    if (!p) setTimeout(() => back.current?.isConnected && back.current.focus({ preventScroll: true }));
  }, []);
  const go = useCallback((t: TabId, value?: string) => { setPanel(null); setTab(t); write(TAB_KEY, t); setTarget((o) => ({ value, n: o.n + 1 })); window.scrollTo({ top: 0 }); }, []);
  // Sekmeye geri dönünce veriler tazelenir
  useEffect(() => { let left = 0; const f = () => { if (document.hidden) left = Date.now(); else if (left && Date.now() - left > 60_000) bump(); }; document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f); }, [bump]);
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') { if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return el.blur(); return help ? setHelp(false) : panel ? open(null) : undefined; }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    if (e.key === '?') return setHelp((h) => !h);
    const n = Number(e.key); if (n >= 1 && n <= TABS.length) go(TABS[n - 1][0]);
  };
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f); }, []);
  const ctx = useMemo(() => ({ days, tick, bump, panel, open, go, say }), [days, tick, bump, panel, open, go, say]);
  // Tablosu açık olmayan sekmede de çekmece çalışsın
  const own = (panel?.kind === 'keyword' && tab === 'keywords') || (panel?.kind === 'page' && tab === 'pages');
  return (
    <SeoContext.Provider value={ctx}>
      <div className={cn('cockpit', panel && 'xl:pr-[404px]')}>
        <div className="space-y-4">
          <header className="flex min-h-[44px] flex-wrap items-center gap-2">
            <h1 className="mr-auto text-2xl font-bold text-gray-900">SEO</h1>
            {['today', 'keywords', 'pages'].includes(tab) && <Segmented label="Dönem" value={String(days)} options={[['7', '7 gün'], ['28', '28 gün'], ['90', '90 gün']]} onChange={(d) => { setDays(Number(d)); write(DAYS_KEY, d); }} />}
            <button type="button" onClick={() => setHelp((h) => !h)} aria-expanded={help} aria-label="Klavye kısayolları" title="Klavye kısayolları (?)" className={cn(BTN.icon, 'hidden lg:inline-flex')}><Keyboard size={16} /></button>
            <button type="button" onClick={onClassic} className={BTN.plain}>Eski görünüm</button>
          </header>
          {help && <section aria-label="Klavye kısayolları" className={cn(CARD, 'flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 text-sm text-gray-700')}>{KEYS.map(([k, t]) => <span key={k} className="inline-flex items-center gap-1.5"><kbd className="rounded border border-gray-300 bg-gray-50 px-1.5 py-0.5 font-sans text-xs font-semibold text-gray-800">{k}</kbd>{t}</span>)}<button type="button" onClick={() => setHelp(false)} aria-label="Kısayolları kapat" className={cn('ml-auto rounded-lg p-2 text-gray-500 hover:bg-gray-100', FOCUS)}><X size={15} /></button></section>}
          <Nav tab={tab} onTab={(t) => go(t)} />
          <div key={target.n}>
            {tab === 'today' && <TodayTab />}
            {tab === 'keywords' && <KeywordsTab target={target.value} />}
            {tab === 'pages' && <PagesTab target={target.value} />}
            {tab === 'autopilot' && <AutopilotTab />}
            {tab === 'rivals' && <RivalsTab />}
            {tab === 'backlinks' && <BacklinksTab onRemindersChange={onRemindersChange} />}
            {tab === 'health' && <HealthTab target={target.value} onRemindersChange={onRemindersChange} />}
            {tab === 'connections' && <ConnectionsTab target={target.value} />}
          </div>
        </div>
        {panel?.kind === 'action' && <ActionDrawer action={panel.action} queue={panel.queue} onClose={() => open(null)} />}
        {!own && panel?.kind === 'keyword' && <KeywordDrawer keyword={panel.keyword} />}
        {!own && panel?.kind === 'page' && <PageDrawer path={panel.path} focus={panel.focus} part={panel.part} />}
        <Toasts list={toasts} drop={drop} />
      </div>
    </SeoContext.Provider>
  );
}

function Nav({ tab, onTab }: { tab: TabId; onTab: (t: TabId) => void }) {
  const { data } = useApi('/autopilot');
  const { data: conn } = useApi('/connections');
  const bar = useRef<HTMLElement>(null);
  useEffect(() => { const el = bar.current?.querySelector<HTMLElement>('[aria-current]'); if (el && bar.current) bar.current.scrollLeft = el.offsetLeft - 48; }, [tab]);
  const waiting = data?.queue.filter((a: any) => a.status === 'proposed').length || 0;
  const broken = conn?.providers.some((p: any) => p.connected && p.enabled && p.test_ok === false);
  return (
    <nav ref={bar} aria-label="SEO bölümleri" className={cn(CARD, 'relative flex gap-1 p-1.5', SWIPE)}>{TABS.map(([id, label, Icon]) => (
      <button key={id} type="button" aria-current={tab === id ? 'page' : undefined} onClick={() => onTab(id)} className={cn('inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold transition-colors', FOCUS, tab === id ? 'bg-primary-600 text-white' : 'text-gray-700 hover:bg-gray-100')}><Icon size={15} aria-hidden />{label}
        {id === 'autopilot' && waiting > 0 && <span className={cn('rounded-full px-1.5 text-xs font-bold tabular-nums', tab === id ? 'bg-white/20' : 'bg-amber-100 text-amber-900')}>{waiting}<span className="sr-only"> öneri bekliyor</span></span>}
        {id === 'connections' && broken && <span className="h-2 w-2 rounded-full bg-red-600"><span className="sr-only">Çalışmayan bağlantı var</span></span>}
      </button>))}</nav>
  );
}

type HealthView = 'checks' | 'missing' | 'index' | 'tech' | 'check' | 'tasks';
function HealthTab({ target, onRemindersChange }: { target?: string; onRemindersChange?: () => void }) {
  const [view, setView] = useState<HealthView>(target === 'checks' || target === 'missing' ? target : (read('seo_health_view') as HealthView) || 'checks');
  return (
    <div className="space-y-4">
      <Segmented<HealthView> label="Site sağlığı" value={view} options={[['checks', 'Kontroller'], ['missing', 'Kayıp adresler'], ['index', 'Google indeksi'], ['tech', 'Teknik tarama ve hız'], ['check', 'Website kontrolü'], ['tasks', 'Bütün görevler']]} onChange={(v) => { setView(v); write('seo_health_view', v); }} />
      {view === 'checks' && <ChecksTab />}
      {view === 'missing' && <MissingTab />}
      {view === 'index' && <Indexing onRemindersChange={onRemindersChange} />}
      {view === 'tech' && <Technical />}
      {view === 'check' && <SiteCheck />}
      {view === 'tasks' && <Tasks />}
    </div>
  );
}

function BacklinksTab({ onRemindersChange }: { onRemindersChange?: () => void }) {
  const { data: d } = useApi('/ref-domains');
  const { go } = useSeo();
  return (
    <div className="space-y-4">
      {d?.rows.length > 0 ? <Box title="Sana link veren alan adları" sub="Bağlı servisin son kontrolü. Yeni ve kaybolanları otopilot bildirir."><div className="max-h-96 overflow-y-auto"><table className="w-full text-sm"><thead className="sticky top-0 bg-white text-left text-gray-600"><tr><th className="px-5 py-2 font-semibold">Alan adı</th><th className="px-2 py-2 text-right font-semibold" title="Servisin kendi puanı">Güç</th><th className="px-2 py-2 text-right font-semibold">Link</th><th className="px-5 py-2 text-right font-semibold">İlk görülme</th></tr></thead><tbody className="divide-y divide-gray-100">{d.rows.map((r: any) => <tr key={r.domain}><td className="px-5 py-1.5 font-medium text-gray-900">{r.domain} {r.lost_at && <Tag tone="bad">kayboldu {day(r.lost_at)}</Tag>}</td><td className="px-2 py-1.5 text-right tabular-nums">{r.rank_score ?? '–'}</td><td className="px-2 py-1.5 text-right tabular-nums">{r.backlinks == null ? '–' : nf(r.backlinks)}</td><td className="px-5 py-1.5 text-right tabular-nums">{day(r.first_seen)}</td></tr>)}</tbody></table></div></Box>
        : d && !d.caps.backlinks && <div className={cn(CARD, 'flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5')}><Gauge size={18} className="text-gray-500" aria-hidden /><p className="min-w-[220px] flex-1 text-sm text-gray-700">Şimdilik linkler, Search Console'dan indirdiğin listeyle takip ediliyor. Bir backlink servisi bağlarsan yeni ve kaybolan linkler her hafta kendiliğinden bulunur.</p><button type="button" onClick={() => go('connections', 'dataforseo')} className={BTN.plain}>Servis bağla</button></div>}
      <Backlinks onRemindersChange={onRemindersChange} />
    </div>
  );
}
