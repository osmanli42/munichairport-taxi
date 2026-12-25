// Site audit — our own crawler over the sitemap (like Screaming Frog / Semrush Site Audit,
// limited to what matters here). One request per second, weekly + on demand.
// Rules follow frontend/scripts/seo-tracker/lib/onPageAudit.js.

import { query, run } from '../../db';
import { berlinDateSql } from '../../utils/berlinTime';
import { getConfig, setConfig } from './config';
import { localeOf } from './overrides';
import { analyze, CHECKS, Context, Issue, norm, PAGE_TYPES, PageData, Severity, sha1 as hash, SITE, stable, uniqueShare } from './pageChecks';

export { ISSUE_LABELS } from './pageChecks';
export type { Severity } from './pageChecks';

// Tests on a developer machine: crawl that server instead of the live site (addresses stay the public ones).
const ORIGIN = process.env.NODE_ENV === 'production' ? '' : process.env.SEO_AUDIT_ORIGIN || '';
const real = (u: string) => (ORIGIN ? u.replace(SITE, ORIGIN) : u);
const SITEMAP = `${SITE}/sitemap.xml`;
const UA = 'Mozilla/5.0 (compatible; FMT-SiteAudit/1.0; +https://flughafen-muenchen.taxi)';
const GOOGLEBOT = 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const DELAY_MS = ORIGIN ? 0 : 1000;
const TIMEOUT_MS = 20_000;
const MAX_PAGES = 600;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getOnce(url: string, ua = UA) {
  const start = Date.now();
  const res = await fetch(real(url), { redirect: 'manual', headers: { 'User-Agent': ua }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const html = res.status >= 200 && res.status < 300 ? await res.text() : '';
  return { status: res.status, ms: Date.now() - start, html, location: res.headers.get('location') };
}

// A deploy restarts the frontend and nginx answers 502 for a few seconds. Retry server errors and
// network failures before reporting them, so an audit that overlaps a deploy shows no false errors.
async function get(url: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await getOnce(url);
      if (r.status < 500 || attempt >= 4) return r;
    } catch (e) {
      if (attempt >= 4) throw e;
    }
    await sleep(20_000);
  }
}

let sitemapDates: string[] = [];
export async function sitemapUrls(): Promise<string[]> {
  const load = async (u: string) => (await fetch(real(u), { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(TIMEOUT_MS) })).text();
  const locsOf = (x: string) => Array.from(x.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)).map((m) => (ORIGIN ? m[1].replace(/^https?:\/\/[^/]+/, SITE) : m[1]));
  let xml = await load(SITEMAP);
  let locs = locsOf(xml);
  // Sitemap index → follow child sitemaps.
  if (/<sitemapindex/i.test(xml)) {
    const parts = [];
    for (const sm of locs) parts.push(await load(sm));
    xml = parts.join('\n'); locs = parts.flatMap(locsOf);
  }
  sitemapDates = Array.from(xml.matchAll(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/g)).map((m) => m[1]);
  return Array.from(new Set(locs)).slice(0, MAX_PAGES);
}

let running: Promise<any> | null = null;
let progress: { done: number; total: number; started_at: string } | null = null;
export const auditProgress = () => progress;

export function runAudit(): Promise<any> {
  if (running) return running;
  running = doAudit().finally(() => { running = null; progress = null; });
  return running;
}

const pathOf = (u: string) => { try { return new URL(u).pathname.replace(/\/$/, '') || '/'; } catch { return u; } };
async function context(urls: string[]): Promise<Context> {
  return { sitemap: new Set(urls.map(pathOf)), knownHosts: await getConfig<string[]>('known_hosts', []), today: berlinDateSql(0) };
}

type Checked = { url: string; issues: Issue[]; status: number; ms: number; data: PageData | null };
/** Loads one page and judges everything that can be judged from the page alone. */
async function checkPage(url: string, ctx: Context): Promise<Checked> {
  const issues: Issue[] = [];
  const r = await get(url);
  if (r.status >= 300 && r.status < 400) issues.push({ url, type: 'redirect', severity: 'warning', detail: `${r.status} → ${r.location || '?'}` });
  else if (r.status >= 400) issues.push({ url, type: 'http_error', severity: 'error', detail: `HTTP ${r.status}` });
  if (r.ms > 2500) issues.push({ url, type: 'slow', severity: 'notice', detail: `${r.ms} ms` });
  if (!r.html) return { url, issues, status: r.status, ms: r.ms, data: null };
  const a = analyze(url, r.html, ctx);
  return { url, issues: [...issues, ...a.issues], status: r.status, ms: r.ms, data: a.data };
}

/** "Şimdi kontrol et" in the page drawer: one page, right after a change. */
export async function auditOne(path: string): Promise<{ checked: boolean; open: number }> {
  const known = await query<{ url: string }>(`SELECT url FROM seo_audit_pages`);
  const url = known.map((k) => k.url).find((u) => pathOf(u) === path);
  if (!url) throw new Error('Bu sayfa henüz taranmadı');
  const c = await checkPage(url, await context(known.map((k) => k.url)));
  await savePages([c]);
  const keys = await store(c.issues);
  const marks = PAGE_TYPES.map(() => '?').join(',');
  const open = await query<any>(`SELECT issue_key FROM seo_audit_issues WHERE url = ? AND resolved_at IS NULL AND type IN (${marks})`, [url, ...PAGE_TYPES]);
  await resolve(open.map((o) => o.issue_key).filter((k) => !keys.has(k)));
  return { checked: true, open: keys.size };
}

const waiting = new Map<string, NodeJS.Timeout>();
/** After a change in the admin the lists must not keep showing the old finding. The site takes changes over
 *  within a minute and still answers the first visit after that with the old text: load once, then check. */
export function recheckSoon(path: string, ms = 75_000) {
  clearTimeout(waiting.get(path));
  const t = setTimeout(async () => {
    waiting.delete(path);
    try {
      await get(`${SITE}${path === '/' ? '' : path}`);
      await sleep(5000);
      await auditOne(path);
    } catch (e: any) { console.error('[seo-cockpit] recheck:', path, e?.message || e); }
  }, ms);
  t.unref();
  waiting.set(path, t);
}

/** Visible text of a page as it is now (material for the section writer). */
export async function pageText(path: string): Promise<string> {
  const r = await get(`${SITE}${path === '/' ? '' : path}`);
  return r.html ? analyze(`${SITE}${path}`, r.html, { sitemap: new Set(), knownHosts: [], today: berlinDateSql(0) }).data.text : '';
}

async function doAudit() {
  const res = await run(`INSERT INTO seo_audit_runs (started_at) VALUES (NOW())`) as any;
  const runId = res.insertId;
  const urls = await sitemapUrls();
  progress = { done: 0, total: urls.length, started_at: new Date().toISOString() };
  const ctx = await context(urls);
  const issues: Issue[] = [];
  const checked: Checked[] = [];
  const pages = new Map<string, PageData>();
  const internal = new Map<string, Set<string>>(); // link → pages linking to it
  const statusOf = new Map<string, number>();

  for (const url of urls) {
    try {
      const r = await checkPage(url, ctx);
      checked.push(r);
      statusOf.set(norm(url), r.status);
      issues.push(...r.issues);
      if (r.data) {
        pages.set(url, r.data);
        for (const l of r.data.links) { if (!internal.has(l)) internal.set(l, new Set()); internal.get(l)!.add(url); }
      }
    } catch (e: any) {
      issues.push({ url, type: 'http_error', severity: 'error', detail: `ulaşılamadı: ${e?.message || e}` });
    }
    progress = { ...progress!, done: progress!.done + 1 };
    await sleep(DELAY_MS);
  }
  await savePages(checked);

  const same = (pick: (d: PageData) => string) => { const m = new Map<string, string[]>(); pages.forEach((d, url) => { const v = pick(d); if (v && !d.noindex) m.set(v, [...(m.get(v) || []), url]); }); return Array.from(m.entries()).filter(([, l]) => l.length > 1); };
  for (const [t, list] of same((d) => d.title)) for (const url of list) issues.push({ url, type: 'title_duplicate', severity: 'warning', detail: `${list.length} sayfada: „${t.slice(0, 80)}“` });
  for (const [m, list] of same((d) => d.meta)) for (const url of list) issues.push({ url, type: 'meta_duplicate', severity: 'notice', detail: `${list.length} sayfada: „${m.slice(0, 80)}“` });

  // Incoming links per sitemap page (links from other pages only; the same page linking itself does not count).
  const inlinks: Array<[string, number]> = [];
  for (const url of urls) {
    const from = internal.get(norm(url));
    const n = from ? Array.from(from).filter((f) => norm(f) !== norm(url)).length : 0;
    inlinks.push([url, n]);
    if (n < 3 && pages.has(url)) issues.push({ url, type: 'weak_inlinks', severity: 'notice', detail: `${n} sayfadan link geliyor` });
  }
  await setAll('inlinks', inlinks);

  // Text that is the same on many pages, compared within one language
  for (const l of ['de', 'en', 'tr']) {
    const texts = new Map<string, string>();
    pages.forEach((d, url) => { if (localeOf(pathOf(url)) === l) texts.set(url, d.text); });
    const share = await uniqueShare(texts);
    await setAll('unique_share', Array.from(share.entries()).map(([url, v]) => [url, Math.round(v * 1000) / 10]));
    for (const [url, s] of Array.from(share.entries())) {
      if (texts.size > 5 && s < 0.2) issues.push({ url, type: 'text_shared', severity: 'notice', detail: `Metnin %${Math.round(s * 100)} kadarı sadece bu sayfada` });
    }
  }

  // Language links must point back
  pages.forEach((d, url) => {
    for (const alt of d.alternates) {
      const other = Array.from(pages.entries()).find(([u]) => norm(u) === norm(alt));
      if (other && norm(alt) !== norm(url) && !other[1].alternates.some((x) => norm(x) === norm(url))) { issues.push({ url, type: 'hreflang_oneway', severity: 'warning', detail: alt }); break; }
    }
  });
  const days = new Set(sitemapDates.map((d) => d.slice(0, 13)));
  if (sitemapDates.length > 20 && days.size === 1) issues.push({ url: SITE, type: 'sitemap_dates', severity: 'notice', detail: `${sitemapDates.length} sayfanın hepsinde ${sitemapDates[0].slice(0, 16).replace('T', ' ')}` });

  // Internal links to pages that are not in the sitemap: check them once.
  let tested = 0;
  for (const [link, from] of Array.from(internal.entries())) {
    let st = statusOf.get(link);
    if (st === undefined) {
      if (tested++ >= 150) continue;
      try { st = (await get(link)).status; } catch { st = 0; }
      await sleep(DELAY_MS ? 300 : 0);
    }
    const bad = st === 404 || st === 410 || st === 0 || st >= 500;
    if (!bad && st !== 301 && st !== 308) continue;
    for (const page of Array.from(from).slice(0, 5)) issues.push({ url: page, type: bad ? 'broken_link' : 'redirect_link', severity: bad ? 'error' : 'notice', detail: bad ? `${link} → ${st || 'ulaşılamadı'}` : link });
  }

  await outside(pages, issues);
  await asGoogle(pages, issues);

  const keys = await store(issues);
  await resolve((await query<any>(`SELECT issue_key FROM seo_audit_issues WHERE resolved_at IS NULL`)).map((o) => o.issue_key).filter((k) => !keys.has(k)));
  await setConfig('checks_done', CHECKS.map((c) => c.type)); // checks added later are shown as "not looked at yet"
  await run(`DELETE FROM seo_page_changes WHERE changed_at < NOW() - INTERVAL 400 DAY`);

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const notices = issues.filter((i) => i.severity === 'notice').length;
  const score = healthScore(urls.length, issues);
  await run(`UPDATE seo_audit_runs SET finished_at = NOW(), pages = ?, errors = ?, warnings = ?, notices = ?, score = ? WHERE id = ?`,
    [urls.length, errors, warnings, notices, score, runId]);
  return { pages: urls.length, errors, warnings, notices, score };
}

/** Links to other websites and the preview images: does the other side still answer? */
async function outside(pages: Map<string, PageData>, issues: Issue[]) {
  const links = new Map<string, string[]>(); const images = new Map<string, string[]>();
  pages.forEach((d, url) => {
    // Wikimedia (photo credits, over 100 addresses) limits automatic requests; WhatsApp and maps links always answer.
    for (const l of Array.from(new Set(d.external))) if (!/wikimedia\.org|wikipedia\.org|wa\.me|whatsapp\.com|google\.[a-z]+\/maps|maps\.|creativecommons/.test(l)) links.set(l, [...(links.get(l) || []), url]);
    if (d.og_image) images.set(d.og_image, [...(images.get(d.og_image) || []), url]);
  });
  for (const [link, from] of Array.from(links.entries()).slice(0, 40)) {
    let bad = '';
    try { const r = await fetch(link, { headers: { 'User-Agent': BROWSER }, signal: AbortSignal.timeout(TIMEOUT_MS) }); if (r.status === 404 || r.status === 410) bad = String(r.status); } catch (e: any) { if (/ENOTFOUND/.test(String(e?.cause?.code || e?.message))) bad = 'adres yok'; }
    if (bad) for (const url of from.slice(0, 5)) issues.push({ url, type: 'broken_external', severity: 'warning', detail: `${link} → ${bad}` });
    await sleep(300);
  }
  for (const [img, from] of Array.from(images.entries()).slice(0, 60)) {
    let bad = '';
    try {
      const r = await fetch(ORIGIN ? img.replace(/^https?:\/\/[^/]+/, ORIGIN) : img, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const size = (await r.arrayBuffer()).byteLength;
      if (r.status !== 200) bad = `HTTP ${r.status}`; else if (size > 600 * 1024) bad = `${Math.round(size / 1024)} KB`;
    } catch { bad = 'ulaşılamadı'; }
    if (bad) for (const url of from.slice(0, 5)) issues.push({ url, type: 'og_image_bad', severity: 'warning', detail: `${img} → ${bad}` });
    await sleep(DELAY_MS ? 200 : 0);
  }
}

/** Hacked sites often look normal to visitors and different to Google. The most seen pages plus a few random ones are fetched as Googlebot. */
async function asGoogle(pages: Map<string, PageData>, issues: Issue[]) {
  const top = (await query<{ page: string }>(`SELECT page FROM seo_gsc_daily WHERE date >= CURDATE() - INTERVAL 30 DAY GROUP BY page ORDER BY SUM(impressions) DESC LIMIT 8`)).map((r) => norm(r.page));
  const all = Array.from(pages.keys());
  const some = Array.from({ length: 8 }, () => all[Math.floor(Math.random() * all.length)]).filter(Boolean);
  for (const url of Array.from(new Set([...all.filter((u) => top.includes(norm(u))), ...some]))) {
    try {
      const r = await getOnce(url, GOOGLEBOT);
      if (!r.html) continue; // blocked or restarting: says nothing about the content
      const g = analyze(url, r.html, { sitemap: new Set(), knownHosts: [], today: '2000-01-01' }).data; const d = pages.get(url)!;
      const diff = stable(g.title) !== stable(d.title) ? `Google'a giden başlık: „${g.title.slice(0, 120)}“` : g.canonical !== d.canonical ? `Google'a giden asıl adres: ${g.canonical}` : g.word_count > d.word_count * 1.5 + 50 ? `Google'a ${g.word_count} kelime, ziyaretçiye ${d.word_count} kelime gidiyor` : '';
      if (diff) issues.push({ url, type: 'cloaking', severity: 'error', detail: diff });
    } catch { /* not reachable: reported by the normal crawl */ }
    await sleep(DELAY_MS ? 500 : 0);
  }
}

// Written in groups: a full audit is about 60 statements instead of a few thousand.
const groups = <T>(l: T[], n: number): T[][] => Array.from({ length: Math.ceil(l.length / n) }, (_, i) => l.slice(i * n, i * n + n));
const marksOf = (l: unknown[], one = '?') => l.map(() => one).join(', ');
async function resolve(keys: string[]) {
  for (const g of groups(keys, 200)) await run(`UPDATE seo_audit_issues SET resolved_at = NOW() WHERE issue_key IN (${marksOf(g)})`, g);
}
async function setAll(col: 'inlinks' | 'unique_share', values: Array<[string, number]>) {
  for (const g of groups(values, 100)) await run(`UPDATE seo_audit_pages SET ${col} = CASE url_hash ${g.map(() => 'WHEN ? THEN ?').join(' ')} END WHERE url_hash IN (${marksOf(g)})`, [...g.flatMap(([u, v]) => [hash(u), v]), ...g.map(([u]) => hash(u))]);
}

/** Open issues stay (last_seen), new ones get first_seen. Returns the keys that are open now. */
async function store(issues: Issue[]): Promise<Set<string>> {
  const rows = new Map<string, Issue>();
  for (const i of issues) {
    const key = hash(i.url, i.type, ['broken_link', 'broken_external', 'redirect_link', 'unknown_host', 'og_image_bad'].includes(i.type) ? i.detail : '');
    if (!rows.has(key)) rows.set(key, i);
  }
  for (const g of groups(Array.from(rows.entries()), 50)) {
    await run(
      `INSERT INTO seo_audit_issues (issue_key, url, type, severity, detail, first_seen, last_seen, resolved_at)
       VALUES ${marksOf(g, '(?, ?, ?, ?, ?, NOW(), NOW(), NULL)')}
       ON DUPLICATE KEY UPDATE severity = VALUES(severity), detail = VALUES(detail), last_seen = NOW(),
         first_seen = IF(resolved_at IS NULL, first_seen, NOW()), resolved_at = NULL`,
      g.flatMap(([key, i]) => [key, i.url.slice(0, 700), i.type, i.severity, i.detail.slice(0, 1000)]));
  }
  return new Set(rows.keys());
}

/** 100 minus weighted share of pages with problems (errors weigh most). */
export function healthScore(pages: number, issues: Array<{ url: string; severity: Severity }>): number {
  if (!pages) return 0;
  const worst = new Map<string, number>();
  const w = { error: 1, warning: 0.35, notice: 0.08 };
  for (const i of issues) worst.set(i.url, Math.max(worst.get(i.url) || 0, w[i.severity]));
  const penalty = Array.from(worst.values()).reduce((a, b) => a + b, 0) / pages;
  return Math.max(0, Math.round(100 - penalty * 100));
}

/** Stores the pages and, where text, heading, title or description changed since the last visit, what changed. */
async function savePages(list: Checked[]) {
  for (const c of list.filter((x) => !x.data)) {
    await run(`INSERT INTO seo_audit_pages (url_hash, url, status, ms, noindex, checked_at) VALUES (?, ?, ?, ?, 0, NOW()) ON DUPLICATE KEY UPDATE status = VALUES(status), ms = VALUES(ms), checked_at = NOW()`, [hash(c.url), c.url.slice(0, 700), c.status, c.ms]);
  }
  const ok = list.filter((x) => x.data);
  if (!ok.length) return;
  const before = new Map((await query<any>(`SELECT url_hash, title, meta, h1, text_hash, word_count FROM seo_audit_pages`)).map((r) => [r.url_hash as string, r]));
  let changed = ok.map((c) => {
    const d = c.data!; const id = hash(c.url); const old = before.get(id);
    const what: Array<{ field: string; from: string; to: string }> = [];
    if (old?.text_hash) {
      for (const [field, from, to] of [['title', old.title, d.title], ['meta', old.meta, d.meta], ['h1', old.h1, d.h1]] as Array<[string, string | null, string]>) if (stable(from || '') !== stable(to)) what.push({ field, from: (from || '').slice(0, 300), to: to.slice(0, 300) });
      if (old.text_hash !== d.text_hash) what.push({ field: 'text', from: String(old.word_count ?? ''), to: String(d.word_count) });
    }
    return { id, path: pathOf(c.url).slice(0, 190), what };
  }).filter((x) => x.what.length);
  // A part all pages share (a banner, a contact box) is not a change of each page: otherwise every sitemap date would be new again.
  if (ok.length > 50 && changed.length > ok.length * 0.4) changed = changed.filter((x) => x.what.some((w) => w.field !== 'text'));

  for (const g of groups(ok, 40)) {
    const rows = g.map((c) => {
      const d = c.data!;
      return {
        url_hash: hash(c.url), url: c.url.slice(0, 700), status: c.status, ms: c.ms, title: d.title.slice(0, 500), meta: d.meta.slice(0, 1000), h1: d.h1.slice(0, 300), h1_count: d.h1_count, canonical: d.canonical.slice(0, 700), noindex: d.noindex ? 1 : 0, hreflang_count: d.hreflang_count,
        schema_types: d.schema_types.slice(0, 500), word_count: d.word_count, alt_ratio: d.alt_ratio, internal_links: d.internal_links, text_hash: d.text_hash, outlinks: JSON.stringify(d.outlinks),
      };
    });
    const cols = Object.keys(rows[0]);
    await run(`INSERT INTO seo_audit_pages (${cols.join(', ')}, checked_at) VALUES ${marksOf(rows, `(${marksOf(cols)}, NOW())`)}
      ON DUPLICATE KEY UPDATE ${cols.slice(1).map((c) => `${c} = VALUES(${c})`).join(', ')}, checked_at = NOW()`, rows.flatMap((r) => Object.values(r)));
  }
  for (const g of groups(changed, 100)) {
    await run(`UPDATE seo_audit_pages SET content_changed_at = NOW() WHERE url_hash IN (${marksOf(g)})`, g.map((x) => x.id));
    await run(`INSERT INTO seo_page_changes (path, changed_at, changes) VALUES ${marksOf(g, '(?, NOW(), ?)')}`, g.flatMap((x) => [x.path, JSON.stringify(x.what)]));
  }
}
