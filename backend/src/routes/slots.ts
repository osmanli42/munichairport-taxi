// Freie Abholzeit für die Ergebnisseite (services/slotOffer.ts). Öffentlich; antwortet nur, wenn der Admin es
// angeschaltet hat. Ein angemeldeter Admin sieht den Vorschlag schon in der Probe (preview) und wird nicht gezählt.
import { Router, Request, Response } from 'express';
import { isAdminRequest } from '../middleware/auth';
import { berlinDateSql } from '../utils/berlinTime';
import { getClientIp } from '../utils/ipGeo';
import { isRateLimited, registerFailure } from '../utils/rateLimit';
import { answerSlot, DAYS_AHEAD, offersFor, SlotLeg } from '../services/slotOffer';

const router = Router();
const PER_HOUR = 60;

const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);
const dateOf = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= berlinDateSql(0) && v <= berlinDateSql(DAYS_AHEAD) ? v : null);
const minuteOf = (v: unknown) => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v ?? '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const positive = (v: unknown, max: number) => { const n = Number(v); return n > 0 && n <= max ? n : null; };
const visitorOf = (v: unknown) => (typeof v === 'string' && /^[\w-]{8,64}$/.test(v) ? v : null);

function legOf(leg: 'out' | 'back', b: any): SlotLeg | null {
  const date = dateOf(b?.date), minute = minuteOf(b?.time), from = text(b?.from, 300), to = text(b?.to, 300);
  return date && minute !== null && from && to ? { leg, date, minute, from, to, minutes: positive(b.minutes, 1440), km: positive(b.km, 2000) } : null;
}

router.post('/', async (req: Request, res: Response): Promise<void> => {
  const admin = await isAdminRequest(req), visitor = admin ? null : visitorOf(req.body?.visitor_id), key = `slots:${getClientIp(req)}`;
  const legs = [legOf('out', req.body?.out), legOf('back', req.body?.back)].filter((l): l is SlotLeg => !!l);
  if ((!visitor && !admin) || !legs.length || isRateLimited(key, PER_HOUR)) { res.json({ offers: [] }); return; }
  registerFailure(key, 3_600_000); // zählt jede Anfrage
  try {
    res.json(await offersFor(visitor, legs, Number(req.body?.passengers) > 4));
  } catch (e: any) {
    console.error('[slots]', e?.message || e);
    res.json({ offers: [] });
  }
});

router.post('/answer', async (req: Request, res: Response): Promise<void> => {
  const { visitor_id, date, leg, time, answer } = req.body || {}, visitor = visitorOf(visitor_id), day = dateOf(date), minute = minuteOf(time);
  if (!visitor || !day || minute === null || !['out', 'back'].includes(leg) || !['moved', 'kept'].includes(answer)) { res.status(400).json({ error: 'invalid' }); return; }
  await answerSlot(visitor, day, leg, minute, answer).catch(e => console.error('[slots]', e?.message || e));
  res.json({ ok: true });
});

export default router;
