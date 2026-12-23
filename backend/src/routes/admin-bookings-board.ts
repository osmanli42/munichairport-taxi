// Buchungen-Tab, neue Ansicht. Eingehängt unter /api/admin/bookings-board, nur Lesen; die Liste selbst kommt aus
// GET /api/admin/bookings, geändert wird über die bestehenden Wege in routes/admin.ts.
import { Router, Request, Response } from 'express';
import { authenticateAdmin } from '../middleware/auth';
import { berlinDateSql } from '../utils/berlinTime';
import { boardCustomerOf, boardCustomerPage, boardDrivers, boardMonth, boardOverview } from '../services/bookingBoard';

const router = Router();
router.use(authenticateAdmin);

const send = (work: (req: Request) => Promise<unknown>) => async (req: Request, res: Response): Promise<void> => {
  try {
    const data = await work(req);
    if (data === null) { res.status(404).json({ error: 'Nicht gefunden' }); return; }
    if (data === undefined) { res.status(400).json({ error: 'Ungültige Angaben' }); return; }
    res.json(data);
  } catch (error) {
    console.error('[bookings-board]', req.path, error);
    res.status(500).json({ error: 'Daten konnten nicht geladen werden' });
  }
};

router.get('/overview', send(async (req) => {
  const from = String(req.query.from || berlinDateSql(-1));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || Number.isNaN(Date.parse(from))) return undefined;
  return boardOverview(from, 14);
}));

router.get('/month', send(async (req) => {
  const month = String(req.query.month || berlinDateSql(0).slice(0, 7));
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? boardMonth(month) : undefined;
}));

router.get('/drivers', send(async (req) => {
  const ids = String(req.query.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
  return boardDrivers(ids);
}));

router.get('/customers', send(async (req) => boardCustomerPage({
  sort: String(req.query.sort || ''), group: String(req.query.group || ''), search: String(req.query.search || '').slice(0, 200), limit: Number(req.query.limit) || 50,
})));

router.get('/customer/:id', send(async (req) => {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 ? boardCustomerOf(id) : undefined;
}));

export default router;
