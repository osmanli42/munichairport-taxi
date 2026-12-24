// /api/admin/seo-cockpit — keyword and page boards, title editor, autopilot, rivals and API keys.
// The older endpoints of the tab stay in admin-seo.ts (/api/admin/seo2).

import { Response, Router } from 'express';
import { AuthRequest, authenticateAdmin } from '../middleware/auth';
import { suggestMeta } from '../services/seo/ai';
import { applyAction, autopilotState, rejectAction, reopenAction, revertAction, runAutopilot, saveAutopilotConfig, setMetaByAdmin, staleIndexPages } from '../services/seo/autopilot';
import { cockpit } from '../services/seo/cockpit';
import { setTaskStatus } from '../services/seo/insights';
import { checkSerp, cleanKeyword, keywordBoard, keywordDetail, refreshMetrics, setTracked } from '../services/seo/keywords';
import { checkMeta, overridesEnabled, publicOverrides, setOverridesEnabled } from '../services/seo/overrides';
import { pageMeta, pagesBoard } from '../services/seo/pagesBoard';
import { bingQueries, capabilities, deleteKey, providerCards, ProviderId, providerDef, saveKey, testProvider, updateProvider } from '../services/seo/providers';
import { rivalMatrix } from '../services/seo/rivals';
import { indexNowLast, INDEXNOW_KEY } from '../services/seo/indexnow';
import { query } from '../db';

const router = Router();
router.use(authenticateAdmin);

const days = (v: unknown) => ([7, 28, 90].includes(Number(v)) ? Number(v) : 28);
const path = (v: unknown) => { const p = String(v || ''); if (!/^\/[^\s?#]{0,189}$/.test(p)) throw new Error('Geçersiz sayfa'); return p; };
const wrap = (fn: (req: AuthRequest) => Promise<unknown>) => async (req: AuthRequest, res: Response) => {
  try { res.json(await fn(req)); } catch (e: any) {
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

// Autopilot
router.get('/autopilot', wrap(async () => ({ ...(await autopilotState()), stale: (await staleIndexPages()).length, indexnow: { last: await indexNowLast(), key: INDEXNOW_KEY }, overrides_enabled: await overridesEnabled() })));
router.put('/autopilot', wrap(async (req) => saveAutopilotConfig(req.body || {})));
router.post('/autopilot/run', wrap(() => runAutopilot('admin')));
router.post('/actions/:id/:what', wrap(async (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) throw new Error('Kayıt bulunamadı');
  switch (req.params.what) {
    case 'apply': return applyAction(id, req.body?.edit && typeof req.body.edit === 'object' ? { title: req.body.edit.title != null ? String(req.body.edit.title) : undefined, description: req.body.edit.description != null ? String(req.body.edit.description) : undefined } : undefined);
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

/** GET /api/seo/overrides — read by the website for its <title> and description. */
export const seoPublicRouter = Router();
seoPublicRouter.get('/overrides', async (_req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=30');
    res.json(await publicOverrides());
  } catch { res.status(500).json({ error: 'unavailable' }); }
});
