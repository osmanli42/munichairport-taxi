/**
 * Replay panosu — /api/admin/replay/*
 * recording.ts içinden bağlanır; ham kayıtlar (rrweb), ayarlar ve silme orada kalır.
 */
import { Router, Response } from 'express';
import { promisify } from 'util';
import zlib from 'zlib';
import { authenticateAdmin, AuthRequest } from '../middleware/auth';
import { addNote, dropNote, replayBoard, replayCompare, replaySession, saveTagDefs, setIssue, setMarks, setOwn, setTag } from '../services/replayBoard';
import { analysisState } from '../services/replayAnalysis';

const gzip = promisify(zlib.gzip);
const router = Router();
router.use(authenticateAdmin);

type Handler = (req: AuthRequest) => Promise<unknown>;
/** { error } dönen istek 400, atılan hata 500 olur; büyük yanıtlar sıkıştırılır */
const handle = (fn: Handler) => async (req: AuthRequest, res: Response) => {
  try {
    const out: any = await fn(req), body = Buffer.from(JSON.stringify(out ?? { ok: true }));
    res.status(out?.error ? 400 : 200).setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (body.length > 16_000 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) { res.setHeader('Content-Encoding', 'gzip'); res.end(await gzip(body)); } else res.end(body);
  } catch (err: any) {
    console.error('[replay]', req.method, req.path, err.message);
    res.status(500).json({ error: 'Sunucu hatası, tekrar deneyin' });
  }
};
const daysOf = (v: unknown, max: number, fallback: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 0 ? Math.min(max, n) : fallback; };
const idsOf = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).slice(0, 64)).filter(Boolean))].slice(0, 1000) : []);

router.get('/board', handle(async (req) => ({ ...(await replayBoard(daysOf(req.query.days, 365, 30))), analysis: analysisState() })));
router.get('/compare', handle((req) => replayCompare(Math.max(1, daysOf(req.query.days, 180, 30)))));
router.get('/session/:id', handle((req) => replaySession(req.params.id.slice(0, 64))));

router.post('/session/:id/notes', handle(async (req) => {
  const text = String(req.body?.text || '').trim().slice(0, 500), at = Math.max(0, Math.min(86_400_000, Math.round(Number(req.body?.at) || 0)));
  return text ? addNote(req.params.id.slice(0, 64), at, text) : { error: 'Not boş' };
}));
router.delete('/notes/:id', handle(async (req) => { await dropNote(Number(req.params.id) || 0); }));

router.put('/marks', handle(async (req) => {
  const ids = idsOf(req.body?.ids);
  if (!ids.length) return { error: 'Kayıt seçilmedi' };
  await setMarks(ids, { starred: req.body.starred, watched: req.body.watched });
}));
router.put('/own', handle(async (req) => {
  const visitor = String(req.body?.visitor || '').slice(0, 64);
  if (!visitor) return { error: 'Cihaz bilinmiyor' };
  await setOwn(visitor, req.body.on !== false);
}));
router.put('/tags', handle(async (req) => {
  const ids = idsOf(req.body?.ids), tag = Number(req.body?.tag);
  if (!ids.length || !Number.isInteger(tag) || tag < 1) return { error: 'Kayıt veya etiket eksik' };
  await setTag(ids, tag, req.body.on !== false);
}));
router.put('/tag-defs', handle(async (req) => (Array.isArray(req.body?.tags) ? { tags: await saveTagDefs(req.body.tags) } : { error: 'Etiket listesi eksik' })));
router.put('/issues', handle(async (req) => {
  const key = String(req.body?.key || '').slice(0, 190), status = req.body?.status;
  if (!key || !['open', 'done', 'ignored'].includes(status)) return { error: 'Geçersiz durum' };
  return { state: await setIssue(key, status) };
}));

export default router;
