// Dispo-Tab. Eingehängt unter /api/admin/dispo; jede Antwort ist der neu berechnete Tag.
import { Router, Request, Response } from 'express';
import { authenticateAdmin } from '../middleware/auth';
import { berlinDateSql } from '../utils/berlinTime';
import { dispoDay, lockDay, saveCarNames, saveCarVans, saveTraffic, setLane, unlockDay } from '../services/dispo';
import { PARTNER } from '../services/dispoPlan';

const router = Router();
router.use(authenticateAdmin);

function handle(work: (date: string, req: Request) => Promise<string | void>) {
  return async (req: Request, res: Response): Promise<void> => {
    const date = String(req.query.date || req.body?.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || date < berlinDateSql(-31) || date > berlinDateSql(365)) {
      res.status(400).json({ error: 'Tarih geçersiz' }); return;
    }
    try {
      const error = await work(date, req);
      if (error) { res.status(400).json({ error }); return; }
      res.json(await dispoDay(date));
    } catch (e) {
      console.error('dispo failed:', e);
      res.status(500).json({ error: 'Plan hesaplanamadı' });
    }
  };
}

router.get('/', handle(async () => {}));
router.put('/ride', handle(async (date, req) => {
  const { key, lane } = req.body || {};
  const day = await dispoDay(date);
  if (!day.rides.some(r => r.key === key)) return 'Fahrt bu günde bulunamadı, sayfayı yenile';
  if (lane !== null && lane !== PARTNER && !(Number.isInteger(lane) && lane >= 0 && lane < day.cars.length)) return 'Araç geçersiz';
  await setLane(date, key, lane);
}));
router.post('/lock', handle(date => lockDay(date)));
router.post('/unlock', handle(date => unlockDay(date)));
router.put('/cars', handle(async (_date, req) => {
  const { names, vans } = req.body || {};
  if (names !== undefined && (!Array.isArray(names) || names.length > 50)) return 'İsimler geçersiz';
  if (vans !== undefined && (!Array.isArray(vans) || vans.length > 50 || vans.some(v => typeof v !== 'boolean'))) return 'Araç tipi geçersiz';
  if (names) await saveCarNames(names.map((n: unknown) => String(n ?? '').trim().slice(0, 30)));
  if (vans) await saveCarVans(vans);
}));
router.put('/traffic', handle(async (_date, req) => {
  if (typeof req.body?.on !== 'boolean') return 'Ayar geçersiz';
  await saveTraffic(req.body.on);
}));

export default router;
