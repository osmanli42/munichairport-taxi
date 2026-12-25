// First screen of the SEO tab: honest numbers, one list of what to do today, and the trend with our
// own changes marked on it.

import crypto from 'crypto';
import { ISSUE_LABELS } from './audit';
import { query } from '../../db';
import { berlinDateSql } from '../../utils/berlinTime';
import { gscTotals, positionDistribution } from './analytics';
import { autopilotConfig, autopilotRunning, proposedCount, RULES } from './autopilot';
import { backlinkReminder } from './backlinks';
import { gscStatus } from './gsc';
import { buildTasks } from './insights';
import { keywordBoard } from './keywords';
import { organicSplit } from './organic';
import { capabilities } from './providers';

export type Todo = {
  id: string; source: 'action' | 'task' | 'keyword' | 'setup';
  title: string; detail: string; impact: number;
  tab: 'keywords' | 'pages' | 'autopilot' | 'health' | 'backlinks' | 'connections' | 'rivals'; target?: string; urls?: string[];
  action?: any; task_key?: string;
};
const sha = (s: string) => crypto.createHash('sha1').update(s).digest('hex');
const pathOnly = (u: string) => u.replace(/^https?:\/\/[^/]+/, '') || '/';

async function todos(kw: Awaited<ReturnType<typeof keywordBoard>>): Promise<Todo[]> {
  const [actions, tasks, foreign, caps, backlinks, states] = await Promise.all([
    query<any>(`SELECT id, rule, kind, target, title, reason, payload, status, error FROM seo_actions WHERE status IN ('proposed', 'failed') ORDER BY id DESC LIMIT 60`),
    buildTasks(),
    query<any>(`SELECT url, google_canonical, DATE_FORMAT(last_crawl, '%d.%m.%Y') AS last_crawl FROM seo_index_pages
      WHERE in_sitemap = 1 AND google_canonical IS NOT NULL AND google_canonical NOT LIKE '%flughafen-muenchen.taxi%'`),
    capabilities(), backlinkReminder().catch(() => null),
    query<any>(`SELECT task_key FROM seo_tasks WHERE status <> 'open'`),
  ]);
  const closed = new Set(states.map((s) => s.task_key));
  const out: Todo[] = [];
  const weight: Record<string, number> = { revert_meta: 96, notice: 70, index_request: 88, indexnow: 82, track_keyword: 62, set_meta: 74, add_links: 72, redirect: 80 };
  for (const a of actions) {
    const payload = (() => { try { return JSON.parse(a.payload); } catch { return {}; } })();
    out.push({ id: `a${a.id}`, source: 'action', title: a.title, detail: a.error ? `Olmadı: ${a.error}` : ['set_meta', 'add_links', 'redirect'].includes(a.kind) ? `${a.target} · ${a.reason}` : a.reason, impact: weight[a.kind] || 60, tab: 'autopilot', target: a.target, action: { ...a, payload } });
  }
  const add = (key: string, t: Omit<Todo, 'id' | 'task_key'>) => { const k = sha(key); if (!closed.has(k)) out.push({ id: `t${k}`, task_key: k, ...t }); };
  if (foreign.length) {
    add(`foreign|${foreign.map((f) => f.url).sort().join()}`, {
      source: 'task', impact: 97, tab: 'pages', target: 'foreign', urls: foreign.map((f) => f.url),
      title: `Google ${foreign.length} sayfanın yerine yabancı bir site gösteriyor`,
      detail: `${foreign.map((f) => pathOnly(f.url)).join(', ')}. Google bu sayfaları en son ${foreign[0].last_crawl} tarihinde taradı. Search Console'da „Request indexing“ ile yeniden taratman gerekir.`,
    });
  }
  // Terms that earn money in Ads and are missing on page 1 of the free results.
  const money = kw.rows.filter((r) => (r.ads?.conversions || 0) >= 2 && (r.position == null || r.position > 10)).sort((a, b) => b.worth.adsCost - a.worth.adsCost).slice(0, 3);
  for (const m of money) {
    add(`money|${m.keyword}`, {
      source: 'keyword', impact: 58, tab: 'keywords', target: m.keyword,
      title: `„${m.keyword}“ reklamda sipariş getiriyor, ücretsiz sonuçlarda ${m.position == null ? 'yoksun' : `${Math.round(m.position)}. sıradasın`}`,
      detail: `Son ${kw.ads.from && kw.ads.to ? '30 günlük reklam raporu' : 'rapor'}: ${m.ads!.conversions.toLocaleString('de-DE', { maximumFractionDigits: 1 })} sipariş, ${Math.round(m.ads!.cost)} €. İlk 3'e çıkarsan aynı tıklamalar ayda yaklaşık ${Math.round(m.worth.adsCost)} € reklama denk gelir.`,
    });
  }
  for (const t of tasks) {
    if (t.status !== 'open' || t.kind === 'competitor') continue; // competitor gaps are listed in the rivals tab
    if (t.kind === 'technical' && actions.some((x) => x.kind === 'set_meta') && [ISSUE_LABELS.title_long, ISSUE_LABELS.meta_long].some((l) => t.title.startsWith(l))) continue; // same work as the proposals above
    const score = t.kind === 'speed' ? Number(/skor (\d+)/.exec(t.title)?.[1]) : 0;
    if (score >= 90) continue; // green in PageSpeed: nothing to do today
    const tab: Todo['tab'] = t.kind === 'technical' || t.kind === 'speed' ? 'health' : t.kind === 'keyword' || t.kind === 'ctr' ? 'keywords' : t.kind === 'setup' ? 'connections' : 'pages';
    out.push({ id: `t${t.key}`, task_key: t.key, source: 'task', title: t.title, detail: t.detail, urls: t.urls, impact: Math.min(t.impact, 95), tab, target: t.kind === 'keyword' || t.kind === 'ctr' ? /„(.+?)“/.exec(t.title)?.[1] : t.urls?.[0] ? pathOnly(t.urls[0]) : undefined });
  }
  if (!caps.serp) add('setup|serp', { source: 'setup', impact: 56, tab: 'connections', target: 'serper', title: 'Canlı Google sıranı ölçmek için bir servis bağla', detail: 'Search Console sadece göründüğün aramaları bilir. Bir sıra servisi her kelimede gerçek yerini ve üstündeki rakipleri gösterir.' });
  if (backlinks && (backlinks as any).due) add(`backlinks|${berlinDateSql(0).slice(0, 7)}`, { source: 'setup', impact: 50, tab: 'backlinks', title: 'Backlink listesini yenile', detail: 'Search Console\'daki link listesini indirip yükle. Yeni ve kaybolan linkler böyle görünür.' });
  return out.sort((a, b) => b.impact - a.impact);
}

export async function cockpit(days: number) {
  const gsc = await gscStatus();
  const [totals, organic, positions, kw, index, changes, cfg, proposed] = await Promise.all([
    gscTotals(days), organicSplit(days), positionDistribution(days), keywordBoard(days),
    query<any>(`SELECT DATE_FORMAT(date, '%Y-%m-%d') AS date, total, indexed FROM seo_index_daily ORDER BY date DESC LIMIT 95`),
    query<any>(`SELECT DATE_FORMAT(decided_at, '%Y-%m-%d') AS date, COUNT(*) AS n, MIN(title) AS title FROM seo_actions WHERE status = 'applied' AND kind IN ('set_meta', 'add_links', 'add_section', 'hide_page', 'redirect', 'index_request', 'indexnow') AND decided_at >= NOW() - INTERVAL 95 DAY GROUP BY date`),
    autopilotConfig(), proposedCount(),
  ]);
  const ix = index[0] || null;
  const ixPrev = index.find((r) => r.date <= berlinDateSql(-days)) || null;
  const tracked = kw.rows.filter((r) => r.tracked);
  return {
    days, gsc: { connected: gsc.connected, email: gsc.email }, totals, organic, positions,
    index: ix ? { indexed: Number(ix.indexed), total: Number(ix.total), previous: ixPrev ? Number(ixPrev.indexed) : null, series: index.slice().reverse().map((r) => ({ date: r.date, indexed: Number(r.indexed), total: Number(r.total) })) } : null,
    tracked: { total: tracked.length, top10: tracked.filter((r) => r.position != null && r.position <= 10).length },
    changes, todos: await todos(kw),
    autopilot: { enabled: cfg.enabled, running: autopilotRunning(), proposed, active_rules: RULES.filter((r) => cfg.modes[r.id] !== 'off').length },
  };
}
