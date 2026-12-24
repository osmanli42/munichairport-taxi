// Live-Tab, neue Ansicht. Eingehängt unter /api/admin/live, nur Lesen (services/liveBoard.ts).
import { Router, Request, Response } from 'express';
import { authenticateAdmin } from '../middleware/auth';
import { scoreLiveSessions } from '../services/conversionModel';
import { liveStats, liveToday, liveVisit, Range, RANGES } from '../services/liveBoard';
import { liveNow } from '../services/liveSteps';
import { smartDecisions } from '../services/rabattAutopilot';
import { customerHistories } from './tracking';

const router = Router();
router.use(authenticateAdmin);

const send = (work: (req: Request) => Promise<unknown>) => async (req: Request, res: Response): Promise<void> => {
  try {
    const data = await work(req);
    if (data === null) { res.status(404).json({ error: 'Bulunamadı' }); return; }
    if (data === undefined) { res.status(400).json({ error: 'Geçersiz istek' }); return; }
    res.json(data);
  } catch (error) {
    console.error('[admin-live]', req.path, error);
    res.status(500).json({ error: 'Veriler yüklenemedi' });
  }
};

router.get('/today', send(() => liveToday()));
router.get('/now', send(() => liveNow()));

router.get('/stats', send(async (req) => {
  const range = String(req.query.range || 'today');
  return range in RANGES ? liveStats(range as Range) : undefined;
}));

router.get('/visit/:id', send(async (req) => {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(req.params.id)) return undefined;
  const data = await liveVisit(req.params.id);
  if (!data) return null;
  const { visit } = data;
  const [customer, prediction, smart] = await Promise.all([
    visit.past_bookings || visit.booking ? customerHistories([visit.visitor_id]).then((m) => m.get(visit.visitor_id) || null).catch(() => null) : null,
    visit.site ? null : scoreLiveSessions([visit.session_id]).then((m) => m.get(visit.session_id) || null).catch(() => null),
    visit.site ? null : smartDecisions([visit.session_id]).then((m) => m.get(visit.session_id) || null).catch(() => null),
  ]);
  return { ...data, customer, prediction, smart };
}));

export default router;
