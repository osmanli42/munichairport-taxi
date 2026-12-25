// What the admin can change on a page without a deploy, besides title and description
// (overrides.ts): hide it from Google, add a section of text, link to it from similar pages, and
// send old addresses to a page that exists. The website reads all of it from GET /api/seo/overrides
// (cached for a minute); every change goes through seo_actions, so it is logged and can be undone.
// Two switches (pages / redirects) turn everything off at once without deleting it.

import { query, run } from '../../db';
import { getConfig, setConfig } from './config';
import { basePath, claimErrors, editable, localeOf } from './overrides';
import { fold } from './pageChecks';

export type Switches = { extras: boolean; redirects: boolean };
export async function switches(): Promise<Switches> {
  const [extras, redirects] = await Promise.all([getConfig('extras_enabled', true), getConfig('redirects_enabled', true)]);
  return { extras, redirects };
}
export async function setSwitches(p: Partial<Switches>): Promise<Switches> {
  if (typeof p.extras === 'boolean') await setConfig('extras_enabled', p.extras);
  if (typeof p.redirects === 'boolean') { await setConfig('redirects_enabled', p.redirects); redirectCache = null; }
  return switches();
}

const pathOf = (u: string) => { try { return new URL(u).pathname.replace(/\/$/, '') || '/'; } catch { return u; } };
type Page = { path: string; title: string; inlinks: number | null; outlinks: string[] };
/** Pages the last crawl found, with the links in their main text. */
async function pages(): Promise<Page[]> {
  const rows = await query<any>(`SELECT url, title, inlinks, outlinks FROM seo_audit_pages WHERE status = 200`);
  return rows.map((r) => ({ path: pathOf(r.url), title: r.title || '', inlinks: r.inlinks, outlinks: (() => { try { return JSON.parse(r.outlinks) || []; } catch { return []; } })() }));
}

// ---- Hide from Google --------------------------------------------------------------------------------

export function checkHide(path: string) {
  if (!editable(path)) throw new Error('Bu sayfa buradan gizlenemiyor');
  if (basePath(path) === '/') throw new Error('Ana sayfa gizlenemez');
}

// ---- Extra section -----------------------------------------------------------------------------------

export type Section = { heading: string; text: string };
export function checkSection(path: string, s: Section): { errors: string[]; warnings: string[] } {
  const errors: string[] = []; const warnings: string[] = [];
  const h = s.heading.trim(); const t = s.text.trim(); const n = t.split(/\s+/).filter(Boolean).length;
  if (!editable(path)) errors.push('Bu sayfaya bölüm eklenemiyor');
  if (h.length < 5 || h.length > 90) errors.push('Başlık 5 ile 90 karakter arasında olmalı');
  if (t.length > 4000) errors.push('Metin çok uzun (en fazla 4000 karakter)');
  if (n < 30) errors.push(`Metin çok kısa (${n} kelime, en az 30)`);
  else if (n < 80) warnings.push(`${n} kelime. 80 kelimeden sonra daha çok işe yarar.`);
  if (/[<>]/.test(h + t)) errors.push('< ve > kullanılamaz');
  if (/https?:\/\/|www\./i.test(t)) errors.push('Metne adres yazma. Link için „Bu sayfaya link ver“ bölümünü kullan.');
  errors.push(...claimErrors(`${h} ${t}`));
  if (/(€\s?\d|\d\s?(€|euro\b|eur\b))/i.test(`${h} ${t}`)) errors.push('Fiyat yazma, fiyat değişince metin yanlış kalır.');
  return { errors, warnings };
}

export type Kind = 'hidden' | 'section';
export async function getExtra(path: string, kind: Kind): Promise<{ payload: any; action_id: number | null } | null> {
  const [r] = await query<any>(`SELECT payload, action_id FROM seo_page_extras WHERE path = ? AND kind = ?`, [path, kind]);
  return r ? { payload: JSON.parse(r.payload), action_id: r.action_id } : null;
}
export async function putExtra(path: string, kind: Kind, payload: any, actionId: number | null) {
  await run(`INSERT INTO seo_page_extras (path, kind, payload, action_id, updated_at) VALUES (?, ?, ?, ?, NOW()) ON DUPLICATE KEY UPDATE payload = VALUES(payload), action_id = VALUES(action_id), updated_at = NOW()`, [path, kind, JSON.stringify(payload), actionId]);
}
export const removeExtra = (path: string, kind: Kind) => run(`DELETE FROM seo_page_extras WHERE path = ? AND kind = ?`, [path, kind]);

// ---- Links to a page ---------------------------------------------------------------------------------

const MAX_LINKS = 12; // per page, so that no page turns into a list of links
export const labelFor = (title: string) => title.split(/\s[–|·]\s|:\s/)[0].trim().slice(0, 60);

/** Pages that should link to `target`: its neighbours first (pages it links to itself), then pages of the same kind that many others link to. */
export async function linkSources(target: string): Promise<{ label: string; current: Array<{ path: string; label: string }>; suggestions: Array<{ path: string; title: string; near: boolean }> }> {
  const [all, extra] = await Promise.all([pages(), query<any>(`SELECT from_path, to_path, label FROM seo_page_links`)]);
  const me = all.find((p) => p.path === target);
  const near = new Set(me?.outlinks || []);
  const city = (p: string) => p.includes('/blog/');
  const full = new Map<string, number>(); for (const e of extra) full.set(e.from_path, (full.get(e.from_path) || 0) + 1);
  const current = extra.filter((e) => e.to_path === target).map((e) => ({ path: e.from_path, label: e.label }));
  const list = all.filter((p) => p.path !== target && editable(p.path) && localeOf(p.path) === localeOf(target) && !p.outlinks.includes(target) && !current.some((c) => c.path === p.path) && (full.get(p.path) || 0) < MAX_LINKS)
    .sort((a, b) => Number(near.has(b.path)) - Number(near.has(a.path)) || Number(city(b.path) === city(target)) - Number(city(a.path) === city(target)) || (b.inlinks || 0) - (a.inlinks || 0));
  return { label: labelFor(me?.title || target), current, suggestions: list.slice(0, 40).map((p) => ({ path: p.path, title: labelFor(p.title), near: near.has(p.path) })) };
}
export async function checkLinks(target: string, label: string, from: string[]) {
  const known = new Set((await pages()).map((p) => p.path));
  if (!known.has(target)) throw new Error('Link verilecek sayfa bulunamadı');
  if (label.trim().length < 3 || label.length > 80 || /[<>]/.test(label)) throw new Error('Link yazısı 3 ile 80 karakter arasında olmalı');
  if (!from.length || from.length > 10) throw new Error('1 ile 10 arasında sayfa seç');
  for (const f of from) {
    if (f === target || !known.has(f) || !editable(f)) throw new Error(`${f} sayfasından link verilemiyor`);
    if (localeOf(f) !== localeOf(target)) throw new Error('Linkler aynı dildeki sayfalardan olmalı');
    const [n] = await query<any>(`SELECT COUNT(*) AS n FROM seo_page_links WHERE from_path = ? AND to_path <> ?`, [f, target]);
    if (Number(n.n) >= MAX_LINKS) throw new Error(`${f} sayfasında zaten ${MAX_LINKS} ek link var`);
  }
}
export async function putLinks(target: string, label: string, from: string[], actionId: number) {
  for (const f of from) await run(`INSERT INTO seo_page_links (from_path, to_path, label, action_id, created_at) VALUES (?, ?, ?, ?, NOW()) ON DUPLICATE KEY UPDATE label = VALUES(label), action_id = VALUES(action_id)`, [f, target, label.trim(), actionId]);
}
export const removeLinks = (actionId: number) => run(`DELETE FROM seo_page_links WHERE action_id = ?`, [actionId]);

/** Pages with fewer than three incoming links that got no help yet (autopilot rule link_boost). */
export async function weakPages(): Promise<string[]> {
  const helped = new Set((await query<any>(`SELECT DISTINCT to_path FROM seo_page_links`)).map((r) => r.to_path));
  return (await pages()).filter((p) => (p.inlinks ?? 99) < 3 && editable(p.path) && !helped.has(p.path)).sort((a, b) => (a.inlinks || 0) - (b.inlinks || 0)).map((p) => p.path);
}

// ---- Old addresses -----------------------------------------------------------------------------------

/** One spelling for an address: lower case, no trailing slash. null = nothing we want to keep (scanners, files, nonsense). */
export function cleanPath(v: unknown): string | null {
  let p = String(v || '');
  try { p = decodeURIComponent(p); } catch { return null; }
  p = p.replace(/^https?:\/\/[^/]+/i, '').replace(/[?#].*$/, '').toLowerCase().replace(/\/+/g, '/').replace(/\/$/, '');
  if (!/^\/[\p{L}\p{N}][\p{L}\p{N}/_-]{0,180}$/u.test(p)) return null;
  return p;
}
const RESERVED = /^\/(admin|api|portal|_next|(en\/|tr\/)?(buchen|ergebnisse|buchung-verwalten|track|fahrer|agb|impressum|datenschutz))(\/|$)/;
const TARGETS = ['/buchen', '/en/buchen', '/tr/buchen', '/impressum', '/agb', '/datenschutz'];

let redirectCache: { at: number; map: Map<string, string> } | null = null;
async function loadRedirects() {
  const map = (await switches()).redirects ? new Map((await query<any>(`SELECT from_path, to_path FROM seo_redirects`)).map((r) => [r.from_path, r.to_path] as [string, string])) : new Map<string, string>();
  redirectCache = { at: Date.now(), map };
  return map;
}
/** Refreshed every 30 s in the background, so no visitor waits for the database. */
async function redirectMap(): Promise<Map<string, string>> {
  if (!redirectCache) return loadRedirects();
  if (Date.now() - redirectCache.at > 30_000) { redirectCache.at = Date.now(); void loadRedirects().catch(() => undefined); }
  return redirectCache.map;
}
export async function checkRedirect(from: string | null, to: string): Promise<string> {
  if (!from) throw new Error('Eski adres geçersiz. Örnek: /taxi-freising');
  if (RESERVED.test(from)) throw new Error('Bu adres site tarafından kullanılıyor');
  const known = new Set((await pages()).map((p) => p.path));
  if (known.has(from) || editable(from)) throw new Error('Bu adreste zaten çalışan bir sayfa var');
  if (!known.has(to) && !TARGETS.includes(to)) throw new Error('Yeni adres sitede yok');
  return from;
}
export async function putRedirect(from: string, to: string, actionId: number) {
  await run(`INSERT INTO seo_redirects (from_path, to_path, action_id, created_at) VALUES (?, ?, ?, NOW()) ON DUPLICATE KEY UPDATE to_path = VALUES(to_path), action_id = VALUES(action_id)`, [from, to, actionId]);
  redirectCache = null;
}
export async function removeRedirect(from: string) { await run(`DELETE FROM seo_redirects WHERE from_path = ?`, [from]); redirectCache = null; }

const MAX_ROWS = 400; const PER_MINUTE = 60;
let minute = { at: 0, n: 0 };
/** Called by the website when an address does not exist. Answers where to go, otherwise counts the address. */
export async function missing(raw: unknown, who: 'visitor' | 'engine' | 'other', ref: unknown): Promise<string | null> {
  const path = cleanPath(raw);
  if (!path) return null;
  const to = (await redirectMap()).get(path);
  // The endpoint is public: writing is limited per minute and by the number of rows.
  if (Date.now() - minute.at > 60_000) minute = { at: Date.now(), n: 0 };
  if (who !== 'other' && ++minute.n <= PER_MINUTE) void count(path, to || null, who, ref).catch((e) => console.error('[seo] missing address:', e?.message || e)); // the visitor does not wait for the counter
  return to || null;
}
async function count(path: string, to: string | null, who: 'visitor' | 'engine', ref: unknown) {
  if (to) { await run(`UPDATE seo_redirects SET hits = hits + 1, last_hit = NOW() WHERE from_path = ?`, [path]); return; }
  if (!RESERVED.test(path) && !JUNK.test(path)) {
    const col = who === 'engine' ? 'engines' : 'visitors';
    let referrer: string | null = null;
    try { const u = new URL(String(ref)); referrer = `${u.host}${u.pathname}`.slice(0, 200); } catch { /* none */ }
    const r = await run(`UPDATE seo_not_found SET ${col} = ${col} + 1, last_seen = NOW(), referrer = COALESCE(?, referrer) WHERE path = ?`, [referrer, path]) as any;
    if (!r.affectedRows) {
      const [n] = await query<any>(`SELECT COUNT(*) AS n FROM seo_not_found`);
      if (Number(n.n) >= MAX_ROWS) await run(`DELETE FROM seo_not_found WHERE ignored = 0 AND visitors + engines < 2 ORDER BY last_seen LIMIT 50`);
      if (Number(n.n) < MAX_ROWS + 50) await run(`INSERT INTO seo_not_found (path, ${col}, referrer, first_seen, last_seen) VALUES (?, 1, ?, NOW(), NOW()) ON DUPLICATE KEY UPDATE ${col} = ${col} + 1, last_seen = NOW()`, [path, referrer]);
    }
  }
}
// What scanners try on every website
const JUNK = /(^|\/)(wp|wp-.*|wordpress|cgi-bin|vendor|actuator|env|config.*|backup.*|administrator|phpmyadmin|pma|mysql|sql|shell|console|debug|telescope|solr|jenkins|manager|server-status|owa|ecp|autodiscover|boaform|hnap1|sdk|geoserver|nuclei|graphql|swagger.*|v\d+|id_rsa|storage|logs?|tmp|temp|old|test|dev|staging|laravel|symfony|drupal|joomla|magento|shop|store|cart|xmlrpc|feed|_.*|login|signin|user|users|account|dashboard)(\/|$)/;

// Words people use for our pages
const ALIAS: Array<[RegExp, string]> = [
  [/kontakt|contact|iletisim/, '/contact'], [/ueber-?uns|uber-?uns|about|hakkimizda/, '/about'], [/fahrzeug|flotte|vehicle|fleet|arac/, '/vehicles'], [/buchen|buchung|booking|book|reservier|rezervasyon/, '/buchen'],
  [/faq|fragen|hilfe|sorular/, '/faq'], [/firma|business|geschaeft|corporate|kurumsal/, '/business'], [/leistung|service|hizmet/, '/leistungen'], [/preis|tarif|price|kosten|cost|fiyat/, '/blog/taxi-flughafen-muenchen'],
  [/treffpunkt|abholung|meeting|pickup|bulusma/, '/treffpunkt-flughafen-muenchen'], [/oktoberfest|wiesn/, '/oktoberfest'], [/messe/, '/messe-muenchen-transfer'], [/kranken|patient|hasta/, '/krankenfahrten'],
  [/sightseeing|ausflug|tour|gezi/, '/sightseeing'], [/stadion|arena|konzert|stadium/, '/stadion-konzerte'], [/innenstadt|zentrum|city-?cent/, '/munich-airport-to-city-centre'],
];
const NOISE = new Set(['taxi', 'taxis', 'flughafen', 'munchen', 'munich', 'airport', 'transfer', 'muc', 'blog', 'von', 'nach', 'zum', 'bei', 'der', 'en', 'tr', 'de', 'am', 'an', 'im', 'in', 'und', 'to', 'from', 'the', 'html', 'index', 'havalimani', 'taksi', 'munih']);
const tokens = (p: string) => fold(p).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !NOISE.has(w));
/** Best page for an old address, or null. `sure` = every meaningful word of the old address is in the new one. */
export function matchPage(from: string, paths: string[]): { to: string; sure: boolean } | null {
  const loc = localeOf(from); const pre = loc === 'de' ? '' : `/${loc}`;
  const t = tokens(from);
  let best: { to: string; score: number } | null = null;
  if (t.length) for (const p of paths) {
    if (localeOf(p) !== loc) continue;
    const w = tokens(p); if (!w.length) continue;
    const hit = t.filter((x) => w.some((y) => y === x || (x.length > 5 && y.startsWith(x)))).length;
    const score = hit / t.length + hit / w.length;
    if (hit && (!best || score > best.score)) best = { to: p, score };
  }
  if (best && best.score >= 1.3) return { to: best.to, sure: best.score >= 1.95 };
  const f = fold(from);
  for (const [re, to] of ALIAS) if (re.test(f) || re.test(from)) return { to: to !== '/blog/taxi-flughafen-muenchen' ? `${pre}${to}` : pre || to, sure: t.length <= 1 }; // the price guide exists in German only
  if (best) return { to: best.to, sure: false };
  return /taxi|taksi|flughafen|airport|transfer|havalimani/.test(f) ? { to: pre || '/', sure: false } : null;
}
export async function notFoundList() {
  const [rows, red, all, sw] = await Promise.all([
    query<any>(`SELECT path, visitors, engines, referrer, DATE_FORMAT(first_seen, '%Y-%m-%d') AS first_seen, DATE_FORMAT(last_seen, '%Y-%m-%d') AS last_seen, ignored FROM seo_not_found ORDER BY engines * 3 + visitors DESC, last_seen DESC`),
    query<any>(`SELECT from_path, to_path, hits, action_id, DATE_FORMAT(last_hit, '%Y-%m-%d') AS last_hit, DATE_FORMAT(created_at, '%Y-%m-%d') AS created_at FROM seo_redirects ORDER BY created_at DESC`),
    pages(), switches(),
  ]);
  const paths = all.map((p) => p.path); const done = new Set(red.map((r) => r.from_path));
  return { enabled: sw.redirects, redirects: red, paths: [...paths, ...TARGETS].sort(), missing: rows.filter((r) => !done.has(r.path)).map((r) => ({ ...r, ignored: !!r.ignored, match: matchPage(r.path, paths) })) };
}
export const ignoreMissing = (path: string, on: boolean) => run(`UPDATE seo_not_found SET ignored = ? WHERE path = ?`, [on ? 1 : 0, path]);

// ---- For the website ---------------------------------------------------------------------------------

export type PublicExtras = { n?: 1; s?: { h: string; p: string[] }; l?: Array<[string, string]> };
export async function publicExtras(): Promise<Record<string, PublicExtras>> {
  if (!(await switches()).extras) return {};
  const [extras, links] = await Promise.all([query<any>(`SELECT path, kind, payload FROM seo_page_extras`), query<any>(`SELECT from_path, to_path, label FROM seo_page_links ORDER BY created_at, label`)]);
  const hidden = new Set(extras.filter((e) => e.kind === 'hidden').map((e) => e.path));
  const out: Record<string, PublicExtras> = {};
  const get = (p: string) => (out[p] = out[p] || {});
  for (const e of extras) {
    if (e.kind === 'hidden') get(e.path).n = 1;
    else { const s = JSON.parse(e.payload) as Section; get(e.path).s = { h: s.heading, p: s.text.split(/\n\s*\n|\n/).map((x) => x.trim()).filter(Boolean) }; }
  }
  for (const l of links) if (!hidden.has(l.to_path)) (get(l.from_path).l = get(l.from_path).l || []).push([l.to_path, l.label]);
  return out;
}
/** For the sitemap: pages to leave out and the day each page's text really changed last. */
export async function publicSitemap(): Promise<{ hidden: string[]; changed: Record<string, string> }> {
  const [on, hidden, audit, meta, extra] = await Promise.all([
    switches(), query<any>(`SELECT path FROM seo_page_extras WHERE kind = 'hidden'`),
    query<any>(`SELECT url, DATE_FORMAT(content_changed_at, '%Y-%m-%d') AS d FROM seo_audit_pages WHERE content_changed_at IS NOT NULL`),
    query<any>(`SELECT path, DATE_FORMAT(updated_at, '%Y-%m-%d') AS d FROM seo_overrides`),
    query<any>(`SELECT path, DATE_FORMAT(updated_at, '%Y-%m-%d') AS d FROM seo_page_extras WHERE kind = 'section'`),
  ]);
  const changed: Record<string, string> = {};
  for (const r of [...audit.map((a) => ({ path: pathOf(a.url), d: a.d })), ...meta, ...extra]) if (!changed[r.path] || changed[r.path] < r.d) changed[r.path] = r.d;
  return { hidden: on.extras ? hidden.map((h) => h.path) : [], changed };
}

/** Everything added to one page, for the page drawer. */
export async function pageExtras(path: string) {
  const [hidden, section, links, changes, info, sw] = await Promise.all([
    getExtra(path, 'hidden'), getExtra(path, 'section'), linkSources(path),
    query<any>(`SELECT changes, DATE_FORMAT(changed_at, '%Y-%m-%dT%H:%i:%sZ') AS at FROM seo_page_changes WHERE path = ? ORDER BY id DESC LIMIT 10`, [path]),
    query<any>(`SELECT unique_share, DATE_FORMAT(checked_at, '%Y-%m-%dT%H:%i:%sZ') AS checked_at FROM seo_audit_pages WHERE url IN (?, ?) LIMIT 1`, [`https://flughafen-muenchen.taxi${path === '/' ? '' : path}`, `https://flughafen-muenchen.taxi${path}`]),
    switches(),
  ]);
  return {
    path, can: { section: editable(path), hide: editable(path) && basePath(path) !== '/', links: editable(path) }, enabled: sw.extras,
    hidden: hidden ? { action_id: hidden.action_id } : null, section: section ? { ...section.payload, action_id: section.action_id } : null, links,
    changes: changes.map((c) => ({ at: c.at, changes: JSON.parse(c.changes) })), unique_share: info[0]?.unique_share == null ? null : Number(info[0].unique_share), checked_at: info[0]?.checked_at || null,
  };
}
