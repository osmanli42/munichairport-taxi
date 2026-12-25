// /api/admin/seo-cockpit — keyword and page boards, title editor, autopilot, rivals and API keys.
// The older endpoints of the tab stay in admin-seo.ts (/api/admin/seo2).

import { Response, Router } from 'express';
import { AuthRequest, authenticateAdmin } from '../middleware/auth';
import { suggestMeta, suggestSection } from '../services/seo/ai';
import { auditOne, auditProgress, pageText } from '../services/seo/audit';
import { checksBoard, trustHost } from '../services/seo/checksBoard';
import { checkSection, cleanPath, ignoreMissing, missing, notFoundList, pageExtras, publicExtras, publicSitemap, setSwitches, switches } from '../services/seo/extras';
import { auditWithAlerts } from '../services/seo/jobs';
import { applyAction, autopilotState, changeByAdmin, rejectAction, reopenAction, revertAction, runAutopilot, saveAutopilotConfig, setMetaByAdmin, staleIndexPages } from '../services/seo/autopilot';
import { cockpit } from '../services/seo/cockpit';
import { setTaskStatus } from '../services/seo/insights';
import { checkSerp, cleanKeyword, keywordBoard, keywordDetail, refreshMetrics, setTracked } from '../services/seo/keywords';
import { checkMeta, overridesEnabled, publicOverrides, setOverridesEnabled } from '../services/seo/overrides';
import { pageMeta, pagesBoard } from '../services/seo/pagesBoard';
import { bingQueries, capabilities, deleteKey, providerCards, ProviderId, providerDef, saveKey, testProvider, updateProvider } from '../services/seo/providers';
import { rivalMatrix } from '../services/seo/rivals';
import { sharedAnswer } from '../services/seo/sharedAnswer';
import { indexNowLast, INDEXNOW_KEY } from '../services/seo/indexnow';
import { query } from '../db';

const router = Router();
router.use(authenticateAdmin);

const days = (v: unknown) => ([7, 28, 90].includes(Number(v)) ? Number(v) : 28);
const path = (v: unknown) => { const p = String(v || ''); if (!/^\/[^\s?#]{0,189}$/.test(p)) throw new Error('Geçersiz sayfa'); return p; };
const siteState = sharedAnswer(30_000, async () => {
  const [meta, extras] = await Promise.all([publicOverrides(), publicExtras()]);
  const out: Record<string, unknown> = { ...extras };
  for (const [p, m] of Object.entries(meta)) out[p] = { ...extras[p], ...m };
  return out;
});
const sitemapState = sharedAnswer(60_000, publicSitemap);

const wrap = (fn: (req: AuthRequest) => Promise<unknown>) => async (req: AuthRequest, res: Response) => {
  try {
    const out = await fn(req);
    if (req.method !== 'GET') { siteState.clear(); sitemapState.clear(); }
    res.json(out);
  } catch (e: any) {
    const db = !!(e?.sqlMessage || e?.errno);
    console.error('[seo-cockpit]', req.method, req.path, e?.message || e);
    res.status(db ? 500 : 400).json({ error: db ? 'Veritabanı hatası' : e?.message || 'Beklenmeyen hata' });
  }
};

router.get('/', wrap((req) => cockpit(days(req.query.days))));
router.put('/todo/:key', wrap(async (req) => { await setTaskStatus(String(req.params.key), String(req.body?.status || ''), String(req.body?.title || '')); return { ok: true }; }));

// Keywords
router.get('/keywords', wrap(async (req) => ({ ...(await keywordBoard(days(req.query.days))), caps: await capabilities() })));
router.get('/keyword', wrap(async (req) => { const q = cleanKeyword(req.query.q); if (!q) throw new Error('Kelime boş'); return { ...(await keywordDetail(q)), caps: await capabilities() }; }));
router.put('/keyword/track', wrap(async (req) => ({ tracked: await setTracked(String(req.body?.keyword || ''), !!req.body?.on) })));
router.post('/keyword/check', wrap((req) => checkSerp(String(req.body?.keyword || ''), [10, 30, 50, 100].includes(Number(req.body?.depth)) ? Number(req.body.depth) : 30)));
router.post('/keyword/metrics', wrap((req) => refreshMetrics(Array.isArray(req.body?.keywords) ? req.body.keywords : [])));

// Pages and title editor
router.get('/pages', wrap(async (req) => ({ ...(await pagesBoard(days(req.query.days))), caps: await capabilities(), overrides_enabled: await overridesEnabled() })));
router.get('/page-meta', wrap((req) => pageMeta(path(req.query.path))));
router.post('/page-meta/check', wrap(async (req) => checkMeta(path(req.body?.path), String(req.body?.title || ''), String(req.body?.description || ''))));
router.put('/page-meta', wrap((req) => setMetaByAdmin(path(req.body?.path), String(req.body?.title || '').trim(), String(req.body?.description || '').trim())));
router.post('/page-meta/suggest', wrap(async (req) => {
  const p = path(req.body?.path);
  const m = await pageMeta(p);
  const queries = await query<any>(`SELECT query, SUM(impressions) AS impressions, SUM(position * impressions) / NULLIF(SUM(impressions), 0) AS position
    FROM seo_gsc_daily WHERE page LIKE ? AND date >= CURDATE() - INTERVAL 30 DAY GROUP BY query ORDER BY impressions DESC LIMIT 12`, [`%flughafen-muenchen.taxi${p === '/' ? '/' : p}`]);
  return { ideas: await suggestMeta({ path: p, ...m.live, queries: queries.map((q) => ({ query: q.query, impressions: Number(q.impressions), position: Number(q.position) })), focus: cleanKeyword(req.body?.focus) || undefined }) };
}));
router.put('/overrides-enabled', wrap(async (req) => { await setOverridesEnabled(!!req.body?.on); return { enabled: await overridesEnabled() }; }));

// Everything else that can be changed on a page: links to it, an extra section, hiding it, old addresses
const text = (v: unknown, max: number) => String(v ?? '').slice(0, max);
router.get('/page-extras', wrap((req) => pageExtras(path(req.query.path))));
router.post('/page-extras/links', wrap((req) => changeByAdmin('add_links', path(req.body?.path), { label: text(req.body?.label, 200).trim(), from: Array.isArray(req.body?.from) ? Array.from(new Set(req.body.from.map(path))) : [] })));
router.post('/page-extras/section', wrap((req) => changeByAdmin('add_section', path(req.body?.path), { heading: text(req.body?.heading, 200), text: text(req.body?.text, 6000) })));
router.post('/page-extras/section/check', wrap(async (req) => checkSection(path(req.body?.path), { heading: text(req.body?.heading, 200), text: text(req.body?.text, 6000) })));
router.post('/page-extras/section/suggest', wrap(async (req) => { const p = path(req.body?.path); return suggestSection({ path: p, title: (await pageMeta(p)).live.title, pageText: await pageText(p), notes: text(req.body?.notes, 1000) }); }));
router.post('/page-extras/hide', wrap((req) => changeByAdmin('hide_page', path(req.body?.path), {})));
router.put('/switches', wrap((req) => setSwitches(req.body || {})));

router.get('/checks', wrap(async () => ({ ...(await checksBoard()), running: auditProgress() })));
router.post('/checks/run', wrap(async () => { auditWithAlerts().catch((e) => console.error('[seo-cockpit] audit:', e?.message || e)); return { started: true }; }));
router.post('/checks/page', wrap((req) => auditOne(path(req.body?.path))));
router.post('/checks/host', wrap((req) => trustHost(text(req.body?.host, 100))));

router.get('/not-found', wrap(() => notFoundList()));
router.post('/not-found/redirect', wrap((req) => { const from = cleanPath(req.body?.from); if (!from) throw new Error('Eski adres geçersiz. Örnek: /taxi-freising'); return changeByAdmin('redirect', from, { to: path(req.body?.to) }); }));
router.put('/not-found/ignore', wrap(async (req) => { await ignoreMissing(text(req.body?.path, 190), !!req.body?.on); return { ok: true }; }));

// Autopilot
router.get('/autopilot', wrap(async () => ({ ...(await autopilotState()), stale: (await staleIndexPages()).length, indexnow: { last: await indexNowLast(), key: INDEXNOW_KEY }, overrides_enabled: await overridesEnabled(), switches: await switches() })));
router.put('/autopilot', wrap(async (req) => saveAutopilotConfig(req.body || {})));
router.post('/autopilot/run', wrap(() => runAutopilot('admin')));
router.post('/actions/:id/:what', wrap(async (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) throw new Error('Kayıt bulunamadı');
  switch (req.params.what) {
    case 'apply': return applyAction(id, req.body?.edit && typeof req.body.edit === 'object' ? { title: req.body.edit.title != null ? String(req.body.edit.title) : undefined, description: req.body.edit.description != null ? String(req.body.edit.description) : undefined, label: req.body.edit.label != null ? text(req.body.edit.label, 200) : undefined, from: Array.isArray(req.body.edit.from) ? req.body.edit.from.map(path) : undefined, to: req.body.edit.to != null ? path(req.body.edit.to) : undefined } : undefined);
    case 'reject': return rejectAction(id);
    case 'reopen': return reopenAction(id);
    case 'revert': return revertAction(id);
    default: throw new Error('Bilinmeyen işlem');
  }
}));

// Rivals, linking domains, Bing
router.get('/rivals', wrap(() => rivalMatrix()));
router.get('/ref-domains', wrap(async () => ({ rows: await query<any>(`SELECT domain, rank_score, backlinks, provider, DATE_FORMAT(first_seen, '%Y-%m-%d') AS first_seen, DATE_FORMAT(last_seen, '%Y-%m-%d') AS last_seen, DATE_FORMAT(lost_at, '%Y-%m-%d') AS lost_at FROM seo_ref_domains ORDER BY lost_at IS NOT NULL, rank_score DESC LIMIT 500`), caps: await capabilities() })));
router.get('/bing', wrap(async () => ({ rows: (await capabilities()).bing ? await bingQueries() : null })));

// API keys. Nothing here ever returns a key.
const provider = (req: AuthRequest) => { const d = providerDef(String(req.params.id)); if (!d) throw new Error('Bilinmeyen servis'); return d.id as ProviderId; };
router.get('/connections', wrap(async () => ({ providers: await providerCards(), caps: await capabilities() })));
router.put('/connections/:id/key', wrap(async (req) => { const id = provider(req); await saveKey(id, req.body || {}); return { test: await testProvider(id), providers: await providerCards() }; }));
router.patch('/connections/:id', wrap(async (req) => { await updateProvider(provider(req), { enabled: req.body?.enabled, cap: req.body?.cap }); return { providers: await providerCards() }; }));
router.post('/connections/:id/test', wrap(async (req) => { const test = await testProvider(provider(req)); return { test, providers: await providerCards() }; }));
router.delete('/connections/:id', wrap(async (req) => { await deleteKey(provider(req)); return { providers: await providerCards() }; }));

export default router;

/** Read by the website: titles, descriptions, extra sections and links per page; dates and hidden pages for the
 *  sitemap; and where an address that does not exist should lead. */
export const seoPublicRouter = Router();
seoPublicRouter.get('/overrides', async (_req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=30');
    res.json(await siteState.get());
  } catch { res.status(500).json({ error: 'unavailable' }); }
});
seoPublicRouter.get('/sitemap', async (_req, res) => {
  try { res.set('Cache-Control', 'public, max-age=60'); res.json(await sitemapState.get()); } catch { res.status(500).json({ error: 'unavailable' }); }
});
seoPublicRouter.post('/missing', async (req, res) => {
  const who = req.body?.who === 'visitor' || req.body?.who === 'engine' ? req.body.who : 'other';
  try { res.json({ to: await missing(req.body?.path, who, req.body?.ref) }); } catch { res.json({ to: null }); }
});
