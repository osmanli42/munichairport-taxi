// Live-Chat, neue Ansicht. Eingehängt unter /api/admin/live/chat: Posteingang, Gespräch, fertige Antworten und KI-Vorschläge.
import { Router, Request, Response } from 'express';
import { authenticateAdmin } from '../middleware/auth';
import { getLiveAssistSettings, markAdminOnline } from '../services/liveAssist';
import { AI_TEXT, AiError, aiPaused, aiState, suggestReplies, translateText } from '../services/liveAi';
import { chatThread, chatToday, liveChats } from '../services/liveChat';
import { visitorPrices } from '../services/liveQuote';
import { liveReplies, resetReply, saveReply } from '../services/liveReplies';
import { tripContext } from './liveAssist';

const router = Router();
router.use(authenticateAdmin);
const SESSION = /^[A-Za-z0-9-]{8,64}$/;

class Refused extends Error { constructor(public status: number, message: string) { super(message); } }
const send = (work: (req: Request) => Promise<unknown>) => async (req: Request, res: Response): Promise<void> => {
  try { res.json(await work(req)); } catch (e) {
    if (e instanceof Refused) { res.status(e.status).json({ error: e.message }); return; }
    if (e instanceof AiError) {
      if (e.state !== 'no_key') console.error('[live-ai]', e.state, e.message);
      // 424 statt 502: Cloudflare kann 502-Antworten durch eine eigene Fehlerseite ersetzen
      res.status(424).json({ error: AI_TEXT[e.state as keyof typeof AI_TEXT] || AI_TEXT.error, ai: e.state }); return;
    }
    console.error('[admin-live-chat]', req.path, e);
    res.status(500).json({ error: 'İşlem yapılamadı' });
  }
};
const session = (v: unknown) => { const id = String(v || ''); if (!SESSION.test(id)) throw new Refused(400, 'Geçersiz ziyaretçi'); return id; };

router.get('/inbox', send(async () => { const [chats, today] = await Promise.all([liveChats(1), chatToday()]); return { chats, today }; }));
router.get('/archive', send(async (req) => ({ chats: await liveChats(Math.min(Math.max(parseInt(String(req.query.days || '30'), 10) || 30, 1), 3650), String(req.query.q || '').trim().slice(0, 80)) })));
router.get('/thread/:id', send(async (req) => {
  const id = session(req.params.id);
  markAdminOnline();
  const [messages, context] = await Promise.all([chatThread(id), tripContext(id)]);
  return { messages, context };
}));

// { session_id, pickup, dropoff, distance_km }: Preise so, wie dieser Besucher sie bekommt
router.post('/prices', send(async (req) => {
  const id = session(req.body?.session_id), pickup = String(req.body?.pickup || '').trim().slice(0, 300), dropoff = String(req.body?.dropoff || '').trim().slice(0, 300), km = Number(req.body?.distance_km);
  if (!pickup || !dropoff || !(km > 0) || km > 5000) throw new Refused(400, 'Güzergâh eksik');
  return { cars: await visitorPrices(id, pickup, dropoff, km) };
}));

router.get('/replies', send(async () => ({ replies: await liveReplies() })));
const store = (key: (req: Request) => string | null) => send(async (req) => {
  const saved = await saveReply(key(req), req.body && typeof req.body === 'object' ? req.body : {});
  if ('error' in saved) throw new Refused(400, saved.error);
  return { key: saved.key, replies: await liveReplies() };
});
router.post('/replies', store(() => null));
router.put('/replies/:key', store((req) => req.params.key));
router.delete('/replies/:key', send(async (req) => { await resetReply(req.params.key); return { replies: await liveReplies() }; }));

router.get('/ai', send(async () => ({ state: aiState() })));
// { session_id, doing, auto, fresh }: auto = von selbst beim Eintreffen einer Nachricht, fresh = neue Vorschläge verlangt
router.post('/suggest', send(async (req) => {
  const s = await getLiveAssistSettings(), id = session(req.body?.session_id);
  if (s.ai_draft_enabled !== '1') throw new Refused(409, 'Yapay zekâ önerileri kapalı');
  if (req.body?.auto && aiPaused()) throw new AiError(aiState(), 'pausiert');
  const [thread, trip] = await Promise.all([chatThread(id), tripContext(id)]);
  const siteLang = ['en', 'tr'].includes(String(req.body?.lang)) ? String(req.body.lang) : 'de';
  return suggestReplies(id, thread, { agent: s.agent_name, siteLang, doing: String(req.body?.doing || '').slice(0, 120) || null, trip }, !!req.body?.fresh);
}));
router.post('/translate', send(async (req) => {
  const s = await getLiveAssistSettings(), text = String(req.body?.text || '').trim().slice(0, 1000), to = String(req.body?.to || '').toLowerCase();
  if (s.ai_translate_enabled !== '1') throw new Refused(409, 'Çeviri kapalı');
  if (!text || !/^[a-z]{2}$/.test(to)) throw new Refused(400, 'Metin ve dil gerekli');
  return { text: await translateText(text, to) };
}));

export default router;
