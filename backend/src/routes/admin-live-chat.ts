// Live-Chat, neue Ansicht. Eingehängt unter /api/admin/live/chat: Posteingang, Gespräch, fertige Antworten und KI-Vorschläge.
import { createHash } from 'crypto';
import { Router, Request, Response } from 'express';
import { authenticateAdmin } from '../middleware/auth';
import { getLiveAssistSettings, markAdminOnline } from '../services/liveAssist';
import { AI_TEXT, AiError, aiPaused, aiState, type Offer, suggestReplies, translateText } from '../services/liveAi';
import { chatFacts } from '../services/liveWish';
import { composeNight, nightReport } from '../services/liveNight';
import { type ChatMessage, chatThread, chatToday, liveChats } from '../services/liveChat';
import { cleanTrip, visitorPrices } from '../services/liveQuote';
import { greetings, resetGreeting, saveGreeting } from '../services/liveGreet';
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

// Erste Zeile im Chatfenster; welche gilt, steht in der Einstellung greet_key
router.get('/greetings', send(async () => ({ greetings: await greetings() })));
const storeGreeting = (key: (req: Request) => string | null) => send(async (req) => {
  const saved = await saveGreeting(key(req), req.body && typeof req.body === 'object' ? req.body : {});
  if ('error' in saved) throw new Refused(400, saved.error);
  return { key: saved.key, greetings: await greetings() };
});
router.post('/greetings', storeGreeting(() => null));
router.put('/greetings/:key', storeGreeting((req) => req.params.key));
router.delete('/greetings/:key', send(async (req) => {
  const key = req.params.key;
  if (key.startsWith('own_') && (await getLiveAssistSettings()).greet_key === key) throw new Refused(409, 'Bu yazı şu an kullanılıyor, önce başka birini seç');
  await resetGreeting(key);
  return { greetings: await greetings() };
}));

// Nachtassistent: was er getan hat, und „Dene“: ein erfundenes Gespräch, ohne etwas zu senden oder zu speichern
router.get('/night', send((req) => nightReport(Math.min(Math.max(parseInt(String(req.query.days || '1'), 10) || 1, 1), 90))));
router.post('/night/try', send(async (req) => {
  const list = (Array.isArray(req.body?.messages) ? req.body.messages : []).slice(-20).map((m: any): ChatMessage => ({ id: 0, source: m?.from === 'visitor' ? 'visitor' : 'admin', template: m?.from === 'visitor' ? 'chat' : 'ai', body: String(m?.text || '').trim().slice(0, 1000), promo_code: null, attachment_id: null, trip: cleanTrip(m?.trip), created_at: new Date().toISOString(), delivered_at: null, seen_at: null, action: null }));
  if (!list.length || list[list.length - 1].source !== 'visitor' || !list[list.length - 1].body) throw new Refused(400, 'Müşteri mesajı yaz');
  // Schlüssel aus dem Inhalt: der Zwischenspeicher für den Fahrtwunsch darf zwei Versuche nicht verwechseln
  const key = createHash('sha1').update(JSON.stringify(list.map((m: ChatMessage) => [m.source, m.body]))).digest('hex').slice(0, 20);
  return composeNight(`try-${key}`, list, null, 'de', await getLiveAssistSettings(), req.body?.shift === 'day');
}));

router.get('/ai', send(async () => ({ state: aiState() })));
// Wunsch aus dem Chat mit geprüfter Adresse und Fahrtenplan; Preise rechnet danach die Seite und gibt sie bei /suggest als `offer` mit
router.post('/facts', send(async (req) => {
  const s = await getLiveAssistSettings(), id = session(req.body?.session_id);
  if (s.ai_draft_enabled !== '1' || s.ai_facts_enabled !== '1') return { facts: null };
  if (req.body?.auto && aiPaused()) throw new AiError(aiState(), 'pausiert');
  const [thread, trip] = await Promise.all([chatThread(id), tripContext(id)]);
  return { facts: await chatFacts(id, thread, trip) };
}));
function offerOf(v: any): Offer | null {
  if (!v || typeof v !== 'object') return null;
  const prices = Object.fromEntries(Object.entries(v.prices || {}).filter(([car, n]) => /^[a-z]{2,20}$/.test(car) && Number(n) > 0 && Number(n) < 10_000).slice(0, 5).map(([car, n]) => [car, Number(n)]));
  return { prices, card: v.card === true, blocked: v.blocked === true };
}
// { session_id, doing, auto, fresh, facts, offer }: auto = von selbst beim Eintreffen einer Nachricht, fresh = neue Vorschläge verlangt
router.post('/suggest', send(async (req) => {
  const s = await getLiveAssistSettings(), id = session(req.body?.session_id);
  if (s.ai_draft_enabled !== '1') throw new Refused(409, 'Yapay zekâ önerileri kapalı');
  if (req.body?.auto && aiPaused()) throw new AiError(aiState(), 'pausiert');
  const [thread, trip] = await Promise.all([chatThread(id), tripContext(id)]);
  const siteLang = ['en', 'tr'].includes(String(req.body?.lang)) ? String(req.body.lang) : 'de';
  // facts = die Seite hat /facts schon gefragt; der Wunsch liegt dann im Speicher und kostet keine zweite KI-Anfrage
  const wish = req.body?.facts && s.ai_facts_enabled === '1' ? await chatFacts(id, thread, trip).catch(() => null) : null;
  return suggestReplies(id, thread, { agent: s.agent_name, siteLang, doing: String(req.body?.doing || '').slice(0, 120) || null, trip }, !!req.body?.fresh, wish, wish ? offerOf(req.body?.offer) : null);
}));
router.post('/translate', send(async (req) => {
  const s = await getLiveAssistSettings(), text = String(req.body?.text || '').trim().slice(0, 1000), to = String(req.body?.to || '').toLowerCase();
  if (s.ai_translate_enabled !== '1') throw new Refused(409, 'Çeviri kapalı');
  if (!text || !/^[a-z]{2}$/.test(to)) throw new Refused(400, 'Metin ve dil gerekli');
  return { text: await translateText(text, to) };
}));

export default router;
