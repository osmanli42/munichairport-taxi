// SEO autopilot: a set of rules, each Kapalı / Öner / Otomatik.
//   suggest  the rule puts a card into the approval queue, nothing changes until the admin says yes
//   auto     the rule applies it itself, within the limits below; everything can be undone
//
// Limits that always hold, also in auto mode: the main switch, at most N changes a day, protected
// pages are never changed, checkMeta() must pass, paid services stop at their monthly limit. Rules
// can only touch title/description, links between our own pages, redirects of addresses that do not
// exist, the list of followed keywords and notifications to search engines — never prices, written
// text or other websites.

import crypto from 'crypto';
import { query, run } from '../../db';
import { berlinDateSql } from '../../utils/berlinTime';
import { shouldSendAlert } from '../alertCenter';
import { expectedCtr, gscTotals, pathOf } from './analytics';
import { suggestMeta } from './ai';
import { recheckSoon } from './audit';
import { getConfig, setConfig } from './config';
import { indexNowLast, pendingUrls, submitIndexNow } from './indexnow';
import { mail, trackedKeywordList } from './insights';
import { checkHide, checkLinks, checkRedirect, checkSection, cleanPath, getExtra, linkSources, notFoundList, putExtra, putLinks, putRedirect, removeExtra, removeLinks, removeRedirect, weakPages } from './extras';
import { adsTerms, checkSerp, cleanKeyword, groupOf, refreshMetrics, setTracked, variantKey } from './keywords';
import { organicSplit } from './organic';
import { checkMeta, editable, getOverride, localeOf, putOverride, removeOverride, shortenDescription, shortenTitle, toTemplate } from './overrides';
import { Capability, CAPABILITY_LABELS, capabilities, fetchRefDomains } from './providers';

export type Mode = 'off' | 'suggest' | 'auto';
export type RuleId = 'meta_fix' | 'ctr_boost' | 'link_boost' | 'redirect_fix' | 'keyword_watch' | 'index_push' | 'indexnow' | 'effect_guard' | 'rank_check' | 'metrics_refresh' | 'backlink_watch' | 'weekly_report';
type RuleDef = { id: RuleId; name: string; what: string; modes: Mode[]; initial: Mode; needs?: Capability; every: string; group: 'pages' | 'google' | 'data' };

export const RULES: RuleDef[] = [
  { id: 'meta_fix', group: 'pages', name: 'Uzun başlık ve açıklamaları kısalt', what: 'Google\'ın sonunu kestiği başlık ve açıklamalar için kısa bir sürüm hazırlar.', modes: ['off', 'suggest', 'auto'], initial: 'suggest', every: 'Her gün' },
  { id: 'ctr_boost', group: 'pages', name: 'Az tıklanan sayfaya yeni başlık yaz', what: 'İlk 15 sırada olup az tıklanan sayfalar için yeni başlık önerir.', modes: ['off', 'suggest', 'auto'], initial: 'suggest', needs: 'ai', every: 'Her gün' },
  { id: 'effect_guard', group: 'pages', name: 'Zarar eden değişikliği geri al', what: 'Yeni başlıktan 28 gün sonra tıklamalar belirgin düştüyse eski metne döner.', modes: ['off', 'suggest', 'auto'], initial: 'suggest', every: 'Her gün' },
  { id: 'link_boost', group: 'pages', name: 'Yalnız kalan sayfalara link ver', what: 'Üçten az sayfanın link verdiği sayfalara benzer sayfalardan link ekler.', modes: ['off', 'suggest', 'auto'], initial: 'suggest', every: 'Her gün' },
  { id: 'redirect_fix', group: 'pages', name: 'Olmayan adresleri doğru sayfaya gönder', what: 'Ziyaretçilerin veya Google\'ın aradığı eski adresler için uygun sayfayı bulur ve yönlendirir.', modes: ['off', 'suggest', 'auto'], initial: 'suggest', every: 'Her gün' },
  { id: 'index_push', group: 'google', name: 'Google\'a yeniden taratılacak sayfaları seç', what: 'Google\'ın eski hâliyle bildiği sayfalardan her gün en önemli 10 tanesini listeler. Google\'a isteği sen gönderirsin, bunun için otomatik yol yok.', modes: ['off', 'suggest'], initial: 'suggest', every: 'Her gün' },
  { id: 'indexnow', group: 'google', name: 'Değişen sayfaları Bing\'e bildir', what: 'Yeni ve değişen sayfaları Bing, DuckDuckGo, Ecosia ve Yahoo\'ya anında haber verir. Ücretsiz.', modes: ['off', 'suggest', 'auto'], initial: 'suggest', every: 'Her gün' },
  { id: 'keyword_watch', group: 'data', name: 'Değerli yeni kelimeleri takibe al', what: 'Reklamda sipariş getiren veya Google\'da yeni görünen kelimeleri takip listesine ekler.', modes: ['off', 'suggest', 'auto'], initial: 'suggest', every: 'Pazartesi' },
  { id: 'rank_check', group: 'data', name: 'Google sıranı ölç', what: 'Takip ettiğin kelimelerin gerçek Google sırasını ve üstündeki rakipleri kaydeder.', modes: ['off', 'auto'], initial: 'off', needs: 'serp', every: 'Seçilen günlerde' },
  { id: 'metrics_refresh', group: 'data', name: 'Arama hacmi ve zorluğu güncelle', what: 'Kelimelerin ayda kaç kez arandığını ve ne kadar zor olduğunu yeniler.', modes: ['off', 'auto'], initial: 'off', needs: 'metrics', every: 'Ayda bir' },
  { id: 'backlink_watch', group: 'data', name: 'Yeni ve kaybolan backlinkleri bildir', what: 'Siteye link veren alan adlarını kontrol eder, değişiklik olunca haber verir.', modes: ['off', 'suggest'], initial: 'off', needs: 'backlinks', every: 'Pazartesi' },
  { id: 'weekly_report', group: 'data', name: 'Haftalık SEO raporu gönder', what: 'Pazartesi sabahı kısa bir özet e-postası yollar.', modes: ['off', 'auto'], initial: 'off', every: 'Pazartesi' },
];

export type AutopilotConfig = { enabled: boolean; maxPerDay: number; protectedPaths: string[]; rankEvery: 'daily' | 'weekly'; rankDepth: 10 | 30 | 50; modes: Record<RuleId, Mode> };
const DEFAULTS: AutopilotConfig = {
  enabled: false, maxPerDay: 3, protectedPaths: ['/', '/en', '/tr'], rankEvery: 'weekly', rankDepth: 30,
  modes: Object.fromEntries(RULES.map((r) => [r.id, r.initial])) as Record<RuleId, Mode>,
};
export async function autopilotConfig(): Promise<AutopilotConfig> {
  const c = await getConfig<Partial<AutopilotConfig>>('autopilot', {});
  return { ...DEFAULTS, ...c, modes: { ...DEFAULTS.modes, ...(c.modes || {}) } };
}
export async function saveAutopilotConfig(p: Partial<AutopilotConfig>): Promise<AutopilotConfig> {
  const c = await autopilotConfig();
  if (typeof p.enabled === 'boolean') c.enabled = p.enabled;
  if (p.maxPerDay != null) c.maxPerDay = Math.min(20, Math.max(0, Math.round(Number(p.maxPerDay) || 0)));
  if (Array.isArray(p.protectedPaths)) c.protectedPaths = Array.from(new Set(p.protectedPaths.map((x) => String(x).trim()).filter((x) => x.startsWith('/')))).slice(0, 100);
  if (p.rankEvery === 'daily' || p.rankEvery === 'weekly') c.rankEvery = p.rankEvery;
  if (p.rankDepth && [10, 30, 50].includes(Number(p.rankDepth))) c.rankDepth = Number(p.rankDepth) as 10 | 30 | 50;
  for (const r of RULES) { const m = p.modes?.[r.id]; if (m && r.modes.includes(m)) c.modes[r.id] = m; }
  await setConfig('autopilot', c);
  return c;
}

// ---- Queue -----------------------------------------------------------------------------------------

type Draft = { rule: RuleId | 'manual'; kind: 'set_meta' | 'add_links' | 'add_section' | 'hide_page' | 'redirect' | 'track_keyword' | 'indexnow' | 'index_request' | 'revert_meta' | 'notice'; target: string; title: string; reason: string; payload: any; key: string };
const sha = (s: string) => crypto.createHash('sha1').update(s).digest('hex');
const parse = (v: string | null) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };
const REJECT_DAYS = 90; // a rejected proposal does not come back for this long

async function insert(d: Draft, source: 'autopilot' | 'admin'): Promise<number | null> {
  const k = sha([d.rule, d.kind, d.key].join('|'));
  if (source === 'autopilot') {
    const [seen] = await query<any>(`SELECT id FROM seo_actions WHERE dedupe_key = ? AND (status IN ('proposed', 'applied', 'reverted') OR (status IN ('rejected', 'failed') AND created_at >= NOW() - INTERVAL ${REJECT_DAYS} DAY)) LIMIT 1`, [k]);
    if (seen) return null;
  }
  const r = await run(`INSERT INTO seo_actions (dedupe_key, rule, kind, target, title, reason, payload, status, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'proposed', ?, NOW())`,
    [k, d.rule, d.kind, d.target.slice(0, 500), d.title.slice(0, 300), d.reason, JSON.stringify(d.payload), source]) as any;
  return r.insertId;
}

const SELECT = `SELECT id, rule, kind, target, title, reason, payload, before_state, status, source, error, DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_at,
  DATE_FORMAT(decided_at, '%Y-%m-%dT%H:%i:%sZ') AS decided_at, DATE_FORMAT(reverted_at, '%Y-%m-%dT%H:%i:%sZ') AS reverted_at FROM seo_actions`;
const toAction = (r: any) => ({ ...r, payload: parse(r.payload), before: parse(r.before_state), before_state: undefined });
const one = async (id: number) => { const [r] = await query<any>(`${SELECT} WHERE id = ?`, [id]); if (!r) throw new Error('Kayıt bulunamadı'); return toAction(r); };

/** Carries out one proposal. `edit` = text the admin changed before approving. */
const PAGE_CHANGES = ['set_meta', 'add_section', 'hide_page']; // seen on the page itself, so its check is repeated
export async function applyAction(id: number, edit?: { title?: string; description?: string; label?: string; from?: string[]; to?: string }) {
  const a = await one(id);
  if (a.status !== 'proposed' && a.status !== 'failed') throw new Error('Bu öneri zaten işlendi');
  let before: any = null;
  let payload = a.payload;
  try {
    if (a.kind === 'set_meta') {
      payload = { ...payload, title: edit?.title ?? payload.title, description: edit?.description ?? payload.description };
      const c = checkMeta(a.target, payload.title || '', payload.description || '');
      if (c.errors.length) throw new Error(c.errors[0]);
      const o = await getOverride(a.target);
      before = o ? { title: o.title, description: o.description, action_id: o.action_id } : null;
      await putOverride(a.target, payload.title, payload.description, id);
    } else if (a.kind === 'add_links') {
      payload = { ...payload, label: edit?.label ?? payload.label, from: edit?.from ?? payload.from };
      await checkLinks(a.target, payload.label, payload.from);
      await putLinks(a.target, payload.label, payload.from, id);
    } else if (a.kind === 'add_section') {
      const c = checkSection(a.target, payload);
      if (c.errors.length) throw new Error(c.errors[0]);
      before = await getExtra(a.target, 'section');
      await putExtra(a.target, 'section', { heading: payload.heading.trim(), text: payload.text.trim() }, id);
    } else if (a.kind === 'hide_page') {
      checkHide(a.target);
      if (await getExtra(a.target, 'hidden')) throw new Error('Bu sayfa zaten gizli');
      await putExtra(a.target, 'hidden', {}, id);
    } else if (a.kind === 'redirect') {
      payload = { ...payload, to: edit?.to ?? payload.to };
      const from = await checkRedirect(cleanPath(a.target), payload.to);
      const [old] = await query<any>(`SELECT to_path, action_id FROM seo_redirects WHERE from_path = ?`, [from]);
      before = old || null;
      await putRedirect(from, payload.to, id);
    } else if (a.kind === 'track_keyword') {
      for (const k of payload.keywords) await setTracked(k, true);
    } else if (a.kind === 'indexnow') {
      payload = { ...payload, result: await submitIndexNow(await pendingUrls()) };
    } else if (a.kind === 'index_request') {
      const map = await getConfig<Record<string, string>>('index_requests', {});
      for (const p of payload.paths) map[p] = new Date().toISOString().slice(0, 10);
      await setConfig('index_requests', map);
    } else if (a.kind === 'revert_meta') {
      await revertAction(payload.action_id);
    }
  } catch (e: any) {
    await run(`UPDATE seo_actions SET status = 'failed', error = ?, decided_at = NOW() WHERE id = ?`, [String(e?.message || e).slice(0, 400), id]);
    throw e;
  }
  await run(`UPDATE seo_actions SET status = 'applied', error = NULL, payload = ?, before_state = ?, decided_at = NOW() WHERE id = ?`, [JSON.stringify(payload), JSON.stringify(before), id]);
  if (PAGE_CHANGES.includes(a.kind)) recheckSoon(a.target);
  return one(id);
}

export async function rejectAction(id: number) {
  await run(`UPDATE seo_actions SET status = 'rejected', decided_at = NOW() WHERE id = ? AND status IN ('proposed', 'failed')`, [id]);
  return one(id);
}
/** Puts a rejected proposal back into the queue (undo in the toast). */
export async function reopenAction(id: number) {
  await run(`UPDATE seo_actions SET status = 'proposed', decided_at = NULL WHERE id = ? AND status = 'rejected'`, [id]);
  return one(id);
}

export async function revertAction(id: number) {
  const a = await one(id);
  if (a.status !== 'applied') throw new Error('Geri alınacak bir değişiklik yok');
  if (a.kind === 'set_meta') {
    const o = await getOverride(a.target);
    if (o && o.action_id !== id) throw new Error('Bu sayfa sonradan yeniden değiştirildi. Önce en son değişikliği geri al.');
    if (a.before) await putOverride(a.target, a.before.title, a.before.description, a.before.action_id ?? null);
    else await removeOverride(a.target);
  } else if (a.kind === 'add_links') {
    await removeLinks(id);
  } else if (a.kind === 'add_section') {
    const x = await getExtra(a.target, 'section');
    if (x && x.action_id !== id) throw new Error('Bu bölüm sonradan yeniden değiştirildi. Önce en son değişikliği geri al.');
    if (a.before) await putExtra(a.target, 'section', a.before.payload, a.before.action_id ?? null);
    else await removeExtra(a.target, 'section');
  } else if (a.kind === 'hide_page') {
    const x = await getExtra(a.target, 'hidden');
    if (x && x.action_id !== id) throw new Error('Bu sayfa sonradan yeniden gizlendi. Önce en son değişikliği geri al.');
    await removeExtra(a.target, 'hidden');
  } else if (a.kind === 'redirect') {
    const from = cleanPath(a.target)!;
    const [x] = await query<any>(`SELECT action_id FROM seo_redirects WHERE from_path = ?`, [from]);
    if (x && x.action_id !== id) throw new Error('Bu yönlendirme sonradan değiştirildi. Önce en son değişikliği geri al.');
    if (a.before) await putRedirect(from, a.before.to_path, a.before.action_id);
    else await removeRedirect(from);
  } else if (a.kind === 'track_keyword') {
    for (const k of a.payload.keywords) await setTracked(k, false);
  } else if (a.kind === 'index_request') {
    const map = await getConfig<Record<string, string>>('index_requests', {});
    for (const p of a.payload.paths) delete map[p];
    await setConfig('index_requests', map);
  } else throw new Error('Bu işlem geri alınamaz');
  await run(`UPDATE seo_actions SET status = 'reverted', reverted_at = NOW() WHERE id = ?`, [id]);
  if (PAGE_CHANGES.includes(a.kind)) recheckSoon(a.target);
  return one(id);
}

/** Title changed by hand in the page drawer: same log, same undo, same effect measurement. */
export async function setMetaByAdmin(path: string, title: string, description: string) {
  const c = checkMeta(path, title, description);
  if (c.errors.length) throw new Error(c.errors[0]);
  const id = await insert({ rule: 'manual', kind: 'set_meta', target: path, title: 'Başlık elle değiştirildi', reason: '', payload: { title, description }, key: `${path}|${Date.now()}` }, 'admin');
  return applyAction(id!);
}

/** Changes made by hand on a page: same log and undo as the autopilot's. */
export async function changeByAdmin(kind: 'add_links' | 'add_section' | 'hide_page' | 'redirect', target: string, payload: any) {
  const title = { add_links: 'Sayfaya iç link verildi', add_section: 'Sayfaya bölüm eklendi', hide_page: 'Sayfa Google\'dan gizlendi', redirect: 'Eski adres yönlendirildi' }[kind];
  const id = await insert({ rule: 'manual', kind, target, title, reason: '', payload, key: `${target}|${Date.now()}` }, 'admin');
  try { return await applyAction(id!); } catch (e) { await run(`DELETE FROM seo_actions WHERE id = ? AND status = 'failed'`, [id]); throw e; } // a refused form is not a failed job
}

// ---- Effect before / after ---------------------------------------------------------------------------

export type Effect = { days: number; ready: boolean; enough: boolean; before: { clicks: number; impressions: number; position: number }; after: { clicks: number; impressions: number; position: number }; verdict: 'better' | 'worse' | 'same' | 'unknown' };
const MIN_IMPRESSIONS = 100;

/** Compares the page's Search Console numbers for up to 28 days after a change with as many days before it. */
export async function effectOf(path: string, appliedAt: string): Promise<Effect> {
  const day = appliedAt.slice(0, 10);
  const lastData = berlinDateSql(-2);
  const elapsed = Math.round((Date.parse(lastData) - Date.parse(day)) / 86400_000);
  const days = Math.min(28, Math.max(0, elapsed));
  const zero = { clicks: 0, impressions: 0, position: 0 };
  if (days < 7) return { days, ready: false, enough: false, before: zero, after: zero, verdict: 'unknown' };
  const rows = await query<any>(`SELECT page, date > ? AS aft, clicks, impressions, position FROM seo_gsc_daily WHERE page LIKE ? AND date BETWEEN ? - INTERVAL ? DAY AND ? + INTERVAL ? DAY AND date <> ?`,
    [day, `%flughafen-muenchen.taxi${path === '/' ? '/' : path}%`, day, days, day, days, day]);
  const sum = (aft: number) => {
    const l = rows.filter((r) => Number(r.aft) === aft && pathOf(r.page) === path);
    const imp = l.reduce((n, r) => n + Number(r.impressions), 0);
    return { clicks: l.reduce((n, r) => n + Number(r.clicks), 0), impressions: imp, position: imp ? l.reduce((n, r) => n + Number(r.position) * Number(r.impressions), 0) / imp : 0 };
  };
  const before = sum(0); const after = sum(1);
  const enough = before.impressions >= MIN_IMPRESSIONS && after.impressions >= MIN_IMPRESSIONS;
  let verdict: Effect['verdict'] = 'unknown';
  if (enough) {
    // Difference of two click rates: only called better / worse when it is clearly more than chance (z ≥ 1.96).
    const p1 = before.clicks / before.impressions; const p2 = after.clicks / after.impressions;
    const p = (before.clicks + after.clicks) / (before.impressions + after.impressions);
    const se = Math.sqrt(p * (1 - p) * (1 / before.impressions + 1 / after.impressions));
    const z = se ? (p2 - p1) / se : 0;
    verdict = z >= 1.96 ? 'better' : z <= -1.96 ? 'worse' : 'same';
  }
  return { days, ready: days >= 28, enough, before, after, verdict };
}

// ---- Rules -------------------------------------------------------------------------------------------

type Ctx = { cfg: AutopilotConfig; monday: boolean; manual: boolean };
const isProtected = (cfg: AutopilotConfig, p: string) => cfg.protectedPaths.includes(p);

const RUNNERS: Record<RuleId, (c: Ctx) => Promise<Draft[] | void>> = {
  async meta_fix({ cfg }) {
    const rows = await query<any>(`SELECT i.url, i.type, p.title, p.meta FROM seo_audit_issues i JOIN seo_audit_pages p ON p.url = i.url
      WHERE i.resolved_at IS NULL AND i.type IN ('title_long', 'meta_long')`);
    const by = new Map<string, { title: string; meta: string }>();
    for (const r of rows) by.set(pathOf(r.url), { title: r.title || '', meta: r.meta || '' });
    const out: Draft[] = [];
    for (const [path, cur] of Array.from(by.entries())) {
      if (!editable(path) || isProtected(cfg, path) || (await getOverride(path))) continue;
      const title = toTemplate(path, shortenTitle(cur.title)); const description = toTemplate(path, shortenDescription(cur.meta));
      if (checkMeta(path, title, description).errors.length) continue;
      const t2 = shortenTitle(cur.title); const d2 = shortenDescription(cur.meta);
      const parts = [t2.length < cur.title.length ? `başlık ${cur.title.length} → ${t2.length}` : '', d2.length < cur.meta.length ? `açıklama ${cur.meta.length} → ${d2.length}` : ''].filter(Boolean);
      if (!parts.length) continue;
      out.push({ rule: 'meta_fix', kind: 'set_meta', target: path, title: 'Google sonunu kesiyor, kısalt', reason: `${parts.join(', ')} karakter`, payload: { title, description, old: { title: cur.title, description: cur.meta } }, key: `${path}|${sha(cur.title + cur.meta)}` });
    }
    return out.slice(0, 20);
  },

  async ctr_boost({ cfg }) {
    const rows = await query<any>(`SELECT page, query, SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(position * impressions) / NULLIF(SUM(impressions), 0) AS position
      FROM seo_gsc_daily WHERE date >= ? GROUP BY page, query`, [berlinDateSql(-30)]);
    const pages = new Map<string, { clicks: number; impressions: number; expected: number; queries: any[] }>();
    for (const r of rows) {
      const p = pathOf(r.page); const pos = Number(r.position); const imp = Number(r.impressions);
      const x = pages.get(p) || { clicks: 0, impressions: 0, expected: 0, queries: [] };
      x.queries.push({ query: r.query, impressions: imp, position: pos });
      if (pos <= 15) { x.clicks += Number(r.clicks); x.impressions += imp; x.expected += imp * expectedCtr(pos); }
      pages.set(p, x);
    }
    const weak = Array.from(pages.entries()).filter(([p, x]) => x.impressions >= 40 && x.expected >= 1 && x.clicks < x.expected * 0.5 && editable(p) && !isProtected(cfg, p))
      .sort((a, b) => (b[1].expected - b[1].clicks) - (a[1].expected - a[1].clicks));
    const out: Draft[] = [];
    for (const [path, x] of weak) {
      if (out.length >= 2) break; // each one is a paid request
      const [recent] = await query<any>(`SELECT id FROM seo_actions WHERE target = ? AND kind = 'set_meta' AND created_at >= NOW() - INTERVAL 60 DAY LIMIT 1`, [path]);
      if (recent) continue;
      const [a] = await query<any>(`SELECT title, meta FROM seo_audit_pages WHERE url LIKE ? ORDER BY checked_at DESC LIMIT 1`, [`%flughafen-muenchen.taxi${path === '/' ? '' : path}`]);
      const queries = x.queries.sort((m, n) => n.impressions - m.impressions);
      const [idea] = await suggestMeta({ path, title: a?.title || '', description: a?.meta || '', queries, focus: queries[0]?.query });
      out.push({ rule: 'ctr_boost', kind: 'set_meta', target: path, title: 'Az tıklanıyor, yeni başlık dene', reason: `İlk 15 sırada ${x.impressions} gösterim, ${x.clicks} tıklama. Bu sıralarda yaklaşık ${Math.round(x.expected)} beklenir. ${idea.why}`,
        payload: { title: idea.title, description: idea.description, old: { title: a?.title || '', description: a?.meta || '' } }, key: `${path}|${berlinDateSql(0).slice(0, 7)}` });
    }
    return out;
  },

  async effect_guard() {
    const rows = await query<any>(`${SELECT} WHERE kind = 'set_meta' AND status = 'applied' AND decided_at BETWEEN NOW() - INTERVAL 75 DAY AND NOW() - INTERVAL 30 DAY`);
    const out: Draft[] = [];
    for (const a of rows.map(toAction)) {
      const o = await getOverride(a.target);
      if (o?.action_id !== a.id) continue;
      const e = await effectOf(a.target, a.decided_at);
      if (e.verdict !== 'worse') continue;
      out.push({ rule: 'effect_guard', kind: 'revert_meta', target: a.target, title: 'Yeni başlık daha az tıklanıyor, eskisine dön', reason: `Önce ${e.before.clicks} tıklama / ${e.before.impressions} gösterim, sonra ${e.after.clicks} / ${e.after.impressions} (${e.days} gün).`, payload: { action_id: a.id, title: a.before?.title || null, old: a.payload }, key: `revert|${a.id}` });
    }
    return out;
  },

  async link_boost({ cfg }) {
    const out: Draft[] = [];
    for (const path of await weakPages()) {
      if (out.length >= 10) break;
      if (isProtected(cfg, path)) continue;
      const s = await linkSources(path);
      const from = s.suggestions.filter((x) => !isProtected(cfg, x.path)).slice(0, 3).map((x) => x.path);
      if (from.length < 2) continue;
      out.push({ rule: 'link_boost', kind: 'add_links', target: path, title: 'Bu sayfaya benzer sayfalardan link ver', reason: 'Sitede bu sayfaya üçten az sayfa link veriyor. Google böyle sayfaları önemsiz sayar ve seyrek tarar.', payload: { label: s.label, from }, key: path });
    }
    return out;
  },

  async redirect_fix() {
    const { missing } = await notFoundList();
    return missing.filter((m) => !m.ignored && m.match?.sure && (m.engines >= 1 || m.visitors >= 3)).slice(0, 10).map((m) => ({
      rule: 'redirect_fix' as const, kind: 'redirect' as const, target: m.path, title: 'Olmayan adresi doğru sayfaya gönder', reason: `${m.visitors} ziyaretçi ve ${m.engines} arama motoru isteği geldi, sayfa yok.${m.referrer ? ` Link veren: ${m.referrer}` : ''}`, payload: { to: m.match!.to }, key: m.path,
    }));
  },

  async index_push() {
    const [open] = await query<any>(`SELECT id FROM seo_actions WHERE kind = 'index_request' AND status = 'proposed' LIMIT 1`);
    const [today] = await query<any>(`SELECT id FROM seo_actions WHERE kind = 'index_request' AND decided_at >= ? LIMIT 1`, [`${berlinDateSql(0)} 00:00:00`]);
    if (open || today) return [];
    const paths = (await staleIndexPages()).slice(0, 10);
    if (!paths.length) return [];
    return [{ rule: 'index_push', kind: 'index_request', target: `${paths.length} sayfa`, title: `Google'dan ${paths.length} sayfayı yeniden taramasını iste`, reason: 'Google bu sayfaların eski hâlini biliyor veya henüz almadı. Son haftalarda yeniden taranan sayfaların çoğu indekse girdi.', payload: { paths: paths.map((p) => p.path), info: paths }, key: `push|${berlinDateSql(0)}` }];
  },

  async indexnow() {
    const [open] = await query<any>(`SELECT id FROM seo_actions WHERE kind = 'indexnow' AND status = 'proposed' LIMIT 1`);
    if (open) return [];
    const urls = await pendingUrls();
    if (!urls.length) return [];
    const first = !(await indexNowLast());
    return [{ rule: 'indexnow', kind: 'indexnow', target: `${urls.length} sayfa`, title: `${urls.length} sayfayı Bing ve ortaklarına bildir`, reason: first ? 'İlk gönderim: sitemap\'teki bütün sayfalar.' : 'Son gönderimden sonra yeni veya değişmiş sayfalar.', payload: { count: urls.length, sample: urls.slice(0, 5).map(pathOf) }, key: `indexnow|${berlinDateSql(0)}` }];
  },

  async keyword_watch({ monday, manual }) {
    if (!monday && !manual) return [];
    const tracked = new Set((await trackedKeywordList()).map((k) => variantKey(cleanKeyword(k))));
    const room = 30 - tracked.size;
    if (room <= 0) return [];
    const ads = await adsTerms();
    const found: Array<{ keyword: string; why: string; score: number }> = [];
    ads.terms.forEach((t, k) => {
      if (tracked.has(variantKey(k)) || t.conversions < 1.5 || !/taxi|transfer|shuttle|fahrdienst/.test(k)) return;
      found.push({ keyword: k, why: `reklamda ${t.conversions.toLocaleString('de-DE', { maximumFractionDigits: 1 })} sipariş, ${Math.round(t.cost)} €`, score: t.conversions });
    });
    const gsc = await query<any>(`SELECT query, SUM(impressions) AS i, SUM(position * impressions) / SUM(impressions) AS pos FROM seo_gsc_daily WHERE date >= ? GROUP BY query HAVING i >= 15 AND pos <= 30`, [berlinDateSql(-30)]);
    for (const g of gsc) {
      const k = cleanKeyword(g.query);
      if (tracked.has(variantKey(k)) || found.some((f) => variantKey(f.keyword) === variantKey(k)) || groupOf(k, []).group === 'other') continue;
      found.push({ keyword: k, why: `Google'da ${Number(g.pos).toFixed(0)}. sırada, ${g.i} gösterim`, score: Number(g.i) / 50 });
    }
    const top = found.sort((a, b) => b.score - a.score).filter((f, i, l) => l.findIndex((x) => variantKey(x.keyword) === variantKey(f.keyword)) === i).slice(0, Math.min(5, room));
    if (!top.length) return [];
    return [{ rule: 'keyword_watch', kind: 'track_keyword', target: top.map((t) => t.keyword).join(', '), title: `${top.length} değerli kelimeyi takibe al`, reason: top.map((t) => `„${t.keyword}“: ${t.why}`).join('\n'), payload: { keywords: top.map((t) => t.keyword) }, key: top.map((t) => t.keyword).sort().join('|') }];
  },

  async rank_check({ cfg, monday }) {
    if (cfg.rankEvery === 'weekly' && !monday) return;
    for (const k of await trackedKeywordList()) {
      const [today] = await query<any>(`SELECT id FROM seo_serp WHERE keyword = ? AND checked_at >= NOW() - INTERVAL 20 HOUR LIMIT 1`, [cleanKeyword(k)]);
      if (!today) await checkSerp(k, cfg.rankDepth);
    }
  },

  async metrics_refresh() {
    const kws = (await trackedKeywordList()).map(cleanKeyword);
    (await adsTerms()).terms.forEach((t, k) => { if (t.clicks >= 3 || t.conversions > 0) kws.push(k); });
    const have = new Set((await query<any>(`SELECT keyword FROM seo_keyword_metrics WHERE updated_at >= NOW() - INTERVAL 28 DAY`)).map((r) => r.keyword));
    const todo = Array.from(new Set(kws)).filter((k) => !have.has(k)).slice(0, 200);
    if (todo.length) await refreshMetrics(todo);
  },

  async backlink_watch({ monday, manual }) {
    if (!monday && !manual) return [];
    const { provider, rows } = await fetchRefDomains('flughafen-muenchen.taxi');
    const known = await query<any>(`SELECT domain, lost_at FROM seo_ref_domains`);
    const knownSet = new Set(known.map((k) => k.domain)); const nowSet = new Set(rows.map((r) => r.domain));
    for (const r of rows) {
      await run(`INSERT INTO seo_ref_domains (domain, rank_score, backlinks, provider, first_seen, last_seen) VALUES (?, ?, ?, ?, NOW(), NOW())
        ON DUPLICATE KEY UPDATE rank_score = ?, backlinks = ?, provider = ?, last_seen = NOW(), lost_at = NULL`, [r.domain.slice(0, 190), r.rank, r.backlinks, provider, r.rank, r.backlinks, provider]);
    }
    const lost = known.filter((k) => !k.lost_at && !nowSet.has(k.domain)).map((k) => k.domain);
    for (const d of lost) await run(`UPDATE seo_ref_domains SET lost_at = NOW() WHERE domain = ?`, [d]);
    if (!known.length) return []; // first run = starting point
    const added = rows.filter((r) => !knownSet.has(r.domain)).map((r) => r.domain);
    if (!added.length && !lost.length) return [];
    return [{ rule: 'backlink_watch', kind: 'notice', target: `${added.length} yeni, ${lost.length} kayıp`, title: 'Siteye link veren alan adları değişti', reason: [added.length ? `Yeni: ${added.slice(0, 10).join(', ')}` : '', lost.length ? `Kaybolan: ${lost.slice(0, 10).join(', ')}` : ''].filter(Boolean).join('\n'), payload: { added, lost }, key: `bl|${berlinDateSql(0)}` }];
  },

  async weekly_report({ monday, manual }) {
    if (!monday || manual || !(await shouldSendAlert('seo', `seo:weekly:${berlinDateSql(0)}`, 24 * 5))) return;
    const [t, o] = await Promise.all([gscTotals(7), organicSplit(7)]);
    const [q] = await query<any>(`SELECT SUM(status = 'proposed') AS open, SUM(status = 'applied' AND decided_at >= NOW() - INTERVAL 7 DAY) AS done FROM seo_actions`);
    const [ix] = await query<any>(`SELECT indexed, total FROM seo_index_daily ORDER BY date DESC LIMIT 1`);
    await mail('SEO: haftalık özet', [
      `Google: ${t.current.impressions} gösterim (önceki hafta ${t.previous.impressions}), ${t.current.clicks} tıklama (${t.previous.clicks})`,
      `Reklamsız arama ziyareti: ${o.current.organic.sessions} (${o.previous.organic.sessions}), sipariş: ${o.current.organic.bookings}`,
      ix ? `İndeksteki sayfalar: ${ix.indexed} / ${ix.total}` : '',
      `Onay bekleyen öneri: ${Number(q?.open) || 0}, bu hafta yapılan: ${Number(q?.done) || 0}`,
    ].filter(Boolean));
  },
};

/** Sitemap pages Google has not indexed or knows from an old crawl, most useful first; asked again after 21 days. */
export async function staleIndexPages(): Promise<Array<{ path: string; reason: string; last_crawl: string | null }>> {
  const asked = await getConfig<Record<string, string>>('index_requests', {});
  const recent = berlinDateSql(-21); const old = berlinDateSql(-45);
  const rows = await query<any>(`SELECT url, verdict, coverage, google_canonical, DATE_FORMAT(last_crawl, '%Y-%m-%d') AS last_crawl FROM seo_index_pages WHERE in_sitemap = 1 AND checked_at IS NOT NULL AND error IS NULL`);
  return rows.map((r) => {
    const path = pathOf(r.url);
    const foreign = !!r.google_canonical && !/^https?:\/\/(www\.)?flughafen-muenchen\.taxi(\/|$)/.test(r.google_canonical);
    const out = r.verdict !== 'PASS';
    const lang = localeOf(path) === 'de' ? 0 : localeOf(path) === 'en' ? 1 : 2;
    const score = foreign ? -10 : lang * 2 + (r.last_crawl && r.last_crawl < old ? 0 : 1);
    return { path, reason: foreign ? 'Google yabancı bir adres kaydetmiş' : r.last_crawl ? 'İndekste değil' : 'Henüz taranmadı', last_crawl: r.last_crawl as string | null, use: (foreign || out) && !(asked[path] > recent), score };
  }).filter((r) => r.use).sort((a, b) => a.score - b.score || String(a.last_crawl || '').localeCompare(String(b.last_crawl || ''))).map(({ path, reason, last_crawl }) => ({ path, reason, last_crawl }));
}

// ---- Run ---------------------------------------------------------------------------------------------

export type RunSummary = { at: string; trigger: 'cron' | 'admin'; proposed: number; applied: number; rules: Array<{ rule: RuleId; proposed: number; applied: number; skipped?: string; error?: string }> };
let running: Promise<RunSummary> | null = null;
export const autopilotRunning = () => !!running;

/** cron: only when the main switch is on. admin ("Şimdi tara"): always, but with the switch off nothing is applied. */
export function runAutopilot(trigger: 'cron' | 'admin'): Promise<RunSummary> {
  if (running) return running;
  running = doRun(trigger).finally(() => { running = null; });
  return running;
}

async function doRun(trigger: 'cron' | 'admin'): Promise<RunSummary> {
  const cfg = await autopilotConfig();
  const sum: RunSummary = { at: new Date().toISOString(), trigger, proposed: 0, applied: 0, rules: [] };
  if (trigger === 'cron' && !cfg.enabled) return sum;
  const caps = await capabilities();
  const monday = new Date(`${berlinDateSql(0)}T12:00:00Z`).getUTCDay() === 1;
  const [d] = await query<any>(`SELECT COUNT(*) AS n FROM seo_actions WHERE source = 'autopilot' AND rule <> 'index_push' AND status = 'applied' AND payload LIKE '%"auto":true%' AND decided_at >= ?`, [`${berlinDateSql(0)} 00:00:00`]);
  let left = cfg.maxPerDay - (Number(d?.n) || 0);
  for (const r of RULES) {
    const mode = cfg.modes[r.id];
    const e: RunSummary['rules'][number] = { rule: r.id, proposed: 0, applied: 0 };
    if (mode === 'off') continue;
    sum.rules.push(e);
    if (r.needs && !caps[r.needs]) { e.skipped = `${CAPABILITY_LABELS[r.needs]} için servis bağlı değil`; continue; }
    try {
      const drafts = (await RUNNERS[r.id]({ cfg, monday, manual: trigger === 'admin' })) || [];
      for (const draft of drafts) {
        const auto = mode === 'auto' && cfg.enabled && left > 0 && draft.kind !== 'notice';
        const id = await insert({ ...draft, payload: auto ? { ...draft.payload, auto: true } : draft.payload }, 'autopilot');
        if (!id) continue;
        if (auto) { await applyAction(id); e.applied++; left--; } else e.proposed++;
      }
    } catch (err: any) { e.error = String(err?.message || err).slice(0, 300); }
    sum.proposed += e.proposed; sum.applied += e.applied;
  }
  await setConfig('autopilot_last_run', sum);
  return sum;
}

export async function autopilotState() {
  const [cfg, last, open, done, caps] = await Promise.all([
    autopilotConfig(), getConfig<RunSummary | null>('autopilot_last_run', null),
    query<any>(`${SELECT} WHERE status IN ('proposed', 'failed') ORDER BY created_at DESC, id DESC LIMIT 100`),
    query<any>(`${SELECT} WHERE status IN ('applied', 'reverted', 'rejected') ORDER BY COALESCE(decided_at, created_at) DESC, id DESC LIMIT 100`),
    capabilities(),
  ]);
  const log = await Promise.all(done.map(toAction).map(async (a) => ({ ...a, effect: a.kind === 'set_meta' && a.status === 'applied' ? await effectOf(a.target, a.decided_at) : null, index_effect: a.kind === 'index_request' && a.status === 'applied' ? await indexEffect(a) : null })));
  return { config: cfg, rules: RULES.map((r) => ({ ...r, mode: cfg.modes[r.id], ready: !r.needs || !!caps[r.needs], needs_label: r.needs ? CAPABILITY_LABELS[r.needs] : null })), queue: open.map(toAction), log, last_run: last, running: autopilotRunning() };
}

/** Of the pages we asked Google to crawl again: how many were crawled since, how many are indexed now? */
async function indexEffect(a: any) {
  const paths: string[] = a.payload?.paths || [];
  if (!paths.length) return null;
  const urls = paths.map((p) => `https://flughafen-muenchen.taxi${p === '/' ? '' : p}`);
  const rows = await query<any>(`SELECT verdict, last_crawl >= ? AS fresh FROM seo_index_pages WHERE url IN (${urls.map(() => '?').join(',')})`, [a.decided_at.replace('T', ' ').slice(0, 19), ...urls]);
  return { total: paths.length, crawled: rows.filter((r) => Number(r.fresh)).length, indexed: rows.filter((r) => r.verdict === 'PASS').length };
}
export const proposedCount = async () => Number((await query<any>(`SELECT COUNT(*) AS n FROM seo_actions WHERE status = 'proposed'`))[0]?.n) || 0;
