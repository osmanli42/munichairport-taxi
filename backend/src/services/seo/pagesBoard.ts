// Page board (SEO → Sayfalar): one row per page with everything we know — Search Console, Google's
// index status, open audit issues, internal links, real organic visits and the title override.

import { query } from '../../db';
import { berlinDateSql } from '../../utils/berlinTime';
import { CHECKS } from './pageChecks';
import { pathOf } from './analytics';
import { reasonOf } from './indexing';
import { organicSplit } from './organic';
import { basePath, checkMeta, editable, listOverrides, localeOf, toTemplate, varsWithSamples } from './overrides';

const HOST = 'flughafen-muenchen.taxi';
const CHECK = new Map(CHECKS.map((c) => [c.type, c]));
const agg = `COALESCE(SUM(clicks), 0) AS clicks, COALESCE(SUM(impressions), 0) AS impressions, COALESCE(SUM(position * impressions) / NULLIF(SUM(impressions), 0), 0) AS position`;
const nums = (r: any) => ({ clicks: Number(r.clicks) || 0, impressions: Number(r.impressions) || 0, position: Number(r.position) || 0 });
const hostOf = (u: string | null) => { try { return u ? new URL(u).hostname.replace(/^www\./, '') : null; } catch { return null; } };
const STALE_DAYS = 45;

export async function pagesBoard(days: number) {
  const end = berlinDateSql(-2); const start = berlinDateSql(-(days + 1));
  const pEnd = berlinDateSql(-(days + 2)); const pStart = berlinDateSql(-(2 * days + 1));
  const [index, audit, issues, cur, prev, top, overrides, organic, extras] = await Promise.all([
    query<any>(`SELECT url, verdict, coverage, google_canonical, DATE_FORMAT(last_crawl, '%Y-%m-%d') AS last_crawl, checked_at IS NOT NULL AND error IS NULL AS checked FROM seo_index_pages WHERE in_sitemap = 1`),
    query<any>(`SELECT url, title, meta, word_count, inlinks FROM seo_audit_pages WHERE status = 200`),
    query<any>(`SELECT url, type, severity, detail FROM seo_audit_issues WHERE resolved_at IS NULL`),
    query<any>(`SELECT page, ${agg} FROM seo_gsc_daily WHERE date BETWEEN ? AND ? GROUP BY page`, [start, end]),
    query<any>(`SELECT page, ${agg} FROM seo_gsc_daily WHERE date BETWEEN ? AND ? GROUP BY page`, [pStart, pEnd]),
    query<any>(`SELECT page, query, ${agg} FROM seo_gsc_daily WHERE date BETWEEN ? AND ? GROUP BY page, query ORDER BY impressions DESC`, [start, end]),
    listOverrides(), organicSplit(days),
    query<any>(`SELECT path, kind FROM seo_page_extras UNION ALL SELECT DISTINCT to_path, 'links' FROM seo_page_links`),
  ]);
  const by = new Map<string, any>();
  const get = (p: string) => {
    if (!by.has(p)) {
      const b = basePath(p);
      by.set(p, { path: p, locale: localeOf(p), type: b === '/' ? 'home' : /^\/blog\/taxi-.+-flughafen-muenchen$/.test(b) ? 'city' : 'page', editable: editable(p), title: '', meta: '', words: null, inlinks: null,
        gsc: null, prev: null, queries: [], issues: [], index: null, organic: null, override: null, extras: [] });
    }
    return by.get(p);
  };
  const oldCrawl = berlinDateSql(-STALE_DAYS);
  for (const r of index) {
    const canonical = hostOf(r.google_canonical);
    const foreign = !!canonical && canonical !== HOST;
    const reason = reasonOf(r.coverage, r.verdict);
    get(pathOf(r.url)).index = { state: !r.checked ? 'unknown' : foreign ? 'foreign' : r.verdict === 'PASS' ? 'indexed' : 'out', reason: r.checked ? reason.label : null, fix: reason.fix || null, foreign: foreign ? canonical : null, last_crawl: r.last_crawl, stale: !!r.last_crawl && r.last_crawl < oldCrawl };
  }
  for (const r of audit) { const p = get(pathOf(r.url)); p.title = r.title || ''; p.meta = r.meta || ''; p.words = r.word_count; p.inlinks = r.inlinks; }
  for (const r of issues) get(pathOf(r.url)).issues.push({ type: r.type, label: CHECK.get(r.type)?.label || r.type, fix: CHECK.get(r.type)?.fix || '', by: CHECK.get(r.type)?.by || 'code', severity: r.severity, detail: r.detail });
  for (const r of cur) get(pathOf(r.page)).gsc = nums(r);
  for (const r of prev) get(pathOf(r.page)).prev = nums(r);
  for (const r of top) { const p = get(pathOf(r.page)); if (p.queries.length < 8) p.queries.push({ query: r.query, ...nums(r) }); }
  for (const l of organic.landings) if (by.has(l.path)) by.get(l.path).organic = l;
  for (const o of overrides) if (o.active) get(o.path).override = { title: o.title, description: o.description, updated_at: o.updated_at };
  for (const e of extras) get(e.path).extras.push(e.kind);
  const pages = Array.from(by.values()).sort((a, b) => (b.gsc?.impressions || 0) - (a.gsc?.impressions || 0) || a.path.localeCompare(b.path));
  const count = (f: (p: any) => boolean) => pages.filter(f).length;
  return {
    days, pages,
    counts: { all: pages.length, indexed: count((p) => p.index?.state === 'indexed'), out: count((p) => p.index?.state === 'out'), foreign: count((p) => p.index?.state === 'foreign'), issues: count((p) => p.issues.some((i: any) => i.severity !== 'notice')), edited: count((p) => !!p.override || p.extras.length > 0), seen: count((p) => (p.gsc?.impressions || 0) > 0) },
  };
}

/** What the editor needs for one page: live text, text as template, allowed placeholders, limits. */
export async function pageMeta(path: string) {
  const [a] = await query<any>(`SELECT title, meta FROM seo_audit_pages WHERE url IN (?, ?) AND status = 200 ORDER BY checked_at DESC LIMIT 1`, [`https://${HOST}${path === '/' ? '' : path}`, `https://${HOST}${path === '/' ? '/' : path}`]);
  const title = a?.title || ''; const description = a?.meta || '';
  const t = toTemplate(path, title); const d = toTemplate(path, description);
  return { path, editable: editable(path), live: { title, description }, template: { title: t, description: d }, vars: varsWithSamples(path, `${title} ${description}`), check: checkMeta(path, t, d) };
}
