// Dispo-Tab. Eingehängt unter /api/admin/dispo; jede Antwort ist der neu berechnete Tag.
import { Router, Request, Response } from 'express';
import { authenticateAdmin } from '../middleware/auth';
import { berlinDateSql } from '../utils/berlinTime';
import { answerShift, dispoDay, lockDay, readDay, rereadCalendar, ridesPerDay, saveCalendarConnected, saveCalendarDrivers, saveCarNames, saveCarVans, saveShiftMax, saveTraffic, setLane, unlockDay, writeDrivers, writeShift } from '../services/dispo';
import { PARTNER } from '../services/dispoPlan';
import { SHIFT_CHOICES } from '../services/dispoShift';
import { saveFlightApi } from '../services/flightLanding';
import { saveSlotSettings, slotDays, SLOT_MAX, SLOT_MODES, slotSettings, slotStats } from '../services/slotOffer';

const router = Router();
router.use(authenticateAdmin);

/** work meldet einen Fehler als Text oder einen Hinweis für den Admin als { note }. */
function handle(work: (date: string, req: Request) => Promise<string | { note: string } | void>) {
  return async (req: Request, res: Response): Promise<void> => {
    const date = String(req.query.date || req.body?.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || date < berlinDateSql(-31) || date > berlinDateSql(365)) {
      res.status(400).json({ error: 'Tarih geçersiz' }); return;
    }
    try {
      const done = await work(date, req);
      if (typeof done === 'string') { res.status(400).json({ error: done }); return; }
      const [day, slots, stats] = await Promise.all([dispoDay(date), slotSettings(), slotStats()]);
      res.json({ ...day, slots: { ...slots, stats }, ...done });
    } catch (e) {
      console.error('dispo failed:', e);
      res.status(500).json({ error: 'Plan hesaplanamadı' });
    }
  };
}

router.get('/', handle(async (date, req) => { if (req.query.fresh === '1') await rereadCalendar(date); }));
router.get('/week', async (req: Request, res: Response): Promise<void> => {
  const from = Date.parse(`${req.query.from}T12:00:00Z`);
  if (Number.isNaN(from)) { res.status(400).json({ error: 'Tarih geçersiz' }); return; }
  try {
    res.json(await ridesPerDay(Array.from({ length: 7 }, (_, i) => new Date(from + i * 86_400_000).toISOString().slice(0, 10))));
  } catch (e) {
    console.error('dispo week failed:', e);
    res.status(500).json({ error: 'Hafta yüklenemedi' });
  }
});
router.put('/ride', handle(async (date, req) => {
  const moves: { key?: unknown; lane?: unknown }[] = Array.isArray(req.body?.moves) ? req.body.moves : [];
  const { rides, day } = await readDay(date);
  if (!moves.length || moves.some(m => !rides.some(r => r.info.key === m?.key))) return 'Fahrt bu günde bulunamadı, sayfayı yenile';
  if (moves.some(({ lane }) => lane !== null && lane !== PARTNER && !(Number.isInteger(lane) && Number(lane) >= 0 && Number(lane) < day.vanCar.length))) return 'Araç geçersiz';
  for (const { key, lane } of moves) await setLane(date, rides.find(r => r.info.key === key)!, lane as number | null);
}));
// Von Hand geplante Fahrer in den Kalender eintragen; name = null nimmt den Eintrag zurück
router.put('/driver', handle(async (date, req) => {
  const writes: { key?: unknown; name?: unknown }[] = Array.isArray(req.body?.writes) ? req.body.writes : [];
  if (!writes.length || writes.length > 100 || writes.some(w => typeof w?.key !== 'string' || !(w.name === null || typeof w.name === 'string')) || new Set(writes.map(w => w.key)).size < writes.length) return 'Şoför geçersiz';
  const done = await writeDrivers(date, writes as { key: string; name: string | null }[]);
  return 'error' in done ? done.error : done;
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
router.put('/flights', handle(async (_date, req) => {
  if (typeof req.body?.on !== 'boolean') return 'Ayar geçersiz';
  await saveFlightApi(req.body.on);
}));
router.put('/calendar-drivers', handle(async (_date, req) => {
  if (typeof req.body?.on !== 'boolean') return 'Ayar geçersiz';
  await saveCalendarDrivers(req.body.on);
}));
router.put('/calendar', handle(async (_date, req) => {
  if (typeof req.body?.on !== 'boolean') return 'Ayar geçersiz';
  await saveCalendarConnected(req.body.on);
}));
// Freie Zeit auf der Ergebnisseite vorschlagen: aus, Probe (nur zählen) oder an; immer oder nur an ausgewählten Tagen
router.put('/slots', handle(async (_date, req) => {
  const { mode, max, always, days } = req.body || {}, list = days === undefined ? undefined : slotDays(days);
  if ([mode, max, always, days].every(v => v === undefined) || (mode !== undefined && !SLOT_MODES.includes(mode)) || (max !== undefined && !SLOT_MAX.includes(max))
    || (always !== undefined && typeof always !== 'boolean') || list === null) return 'Ayar geçersiz';
  await saveSlotSettings({ ...(mode !== undefined && { mode }), ...(max !== undefined && { max }), ...(always !== undefined && { always }), ...(list && { days: list }) });
}));
// Antwort des Gasts auf eine andere Abholzeit; mit Kalender verbunden ändert die Zusage auch Buchung und Kalender, to = null nimmt sie zurück
router.put('/shift', handle(async (date, req) => {
  const { key, from, to } = req.body || {};
  const minute = (m: unknown): m is number => typeof m === 'number' && Number.isInteger(m) && m >= 0 && m < 1440;
  if (typeof key !== 'string' || date < berlinDateSql(0) || !(to === null || (minute(from) && minute(to) && Math.abs(to - from) <= 60))) return 'Saat geçersiz';
  const done = await answerShift(date, key, from, to);
  return 'error' in done ? done.error : done;
}));
router.put('/shift/write', handle(async (date, req) => {
  if (typeof req.body?.key !== 'string' || date < berlinDateSql(0)) return 'Saat geçersiz';
  const done = await writeShift(date, req.body.key);
  return 'error' in done ? done.error : done;
}));
router.put('/shift-max', handle(async (_date, req) => {
  if (!SHIFT_CHOICES.includes(req.body?.minutes)) return 'Ayar geçersiz';
  await saveShiftMax(req.body.minutes);
}));

export default router;
