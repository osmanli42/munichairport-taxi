// Nachtassistent: beantwortet Kunden im Live-Chat, während der Betrieb schläft. Die KI schreibt nur den Text. Preis, Fahrtkarte, Eilfahrt,
// Mengen und das Senden entscheidet der Server. Im Probelauf (trial) wird alles berechnet und gespeichert, aber nichts gesendet.
import { query, run } from '../db';
import { berlinDateSql, berlinEpoch, berlinNowSql } from '../utils/berlinTime';
import { tripToll } from '../utils/tripToll';
import { AiError, aiPaused, aiState, askNight, type Meter, type Offer } from './liveAi';
import { createAlert, ensureLiveAssistTables, getLiveAssistSettings, isAdminOnline, sendAlertEmail } from './liveAssist';
import { type ChatMessage, chatThread } from './liveChat';
import { cleanTrip, type LiveTrip, readTrip, visitorPrices } from './liveQuote';
import { chatFacts, type ChatFacts } from './liveWish';

type S = Record<string, string>;
export const PHONE = '+49 151 41620000';
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export function inNight(s: S, now = berlinNowSql().slice(11, 16)): boolean {
  return s.night_from < s.night_to ? now >= s.night_from && now < s.night_to : s.night_from > s.night_to && (now >= s.night_from || now < s.night_to);
}
/** Antwortet der Assistent gerade wirklich? Danach richtet sich, ob der Kunde nachts überhaupt schreiben kann */
export const nightLive = (s: S) => s.enabled === '1' && s.night_mode === 'live' && inNight(s) && aiState() !== 'no_key' && !aiPaused();
/** Ende der laufenden (oder nächsten) Nacht in Unix-Sekunden */
const morning = (s: S) => berlinEpoch(berlinDateSql(berlinNowSql().slice(11, 16) < s.night_to ? 0 : 1), minutes(s.night_to));

// ---- Preis und Karte ---------------------------------------------------------------------------------------
// Dieselben Schritte wie die Ergebnisseite und der Admin-Chat (frontend: live/chat/quote.ts)
const NEAR = ['flughafen münchen', 'munich airport', 'münchen-flughafen', 'munchen-flughafen', '85356', 'oberding', 'hallbergmoos', 'freising'];
const near = (a: string) => NEAR.some((k) => a.toLowerCase().includes(k));

async function drive(from: string, to: string): Promise<{ km: number; min: number } | null> {
  const key = process.env.GOOGLE_MAPS_API_KEY;
  if (!key) return null;
  try {
    const r = await fetch(`https://maps.googleapis.com/maps/api/distancematrix/json?${new URLSearchParams({ origins: from, destinations: to, key, mode: 'driving', units: 'metric', language: 'de' })}`, { signal: AbortSignal.timeout(8000) });
    const e = (await r.json() as any)?.rows?.[0]?.elements?.[0];
    return e?.status === 'OK' ? { km: e.distance.value / 1000, min: Math.ceil(e.duration.value / 60) } : null;
  } catch { return null; }
}

export type NightQuote = { prices: Record<string, number>; card: LiveTrip | null; blocked: boolean };
export async function nightQuote(sessionId: string, f: ChatFacts): Promise<NightQuote | null> {
  const t = f.trip;
  if (!t.pickup || !t.dropoff) return null;
  const airport = near(t.pickup) || near(t.dropoff);
  const [way, extraWay, rows] = await Promise.all([
    drive(t.pickup, t.dropoff), airport ? null : drive('Freising, Germany', t.pickup),
    query<{ setting_key: string; setting_value: string }>("SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('plz_surcharge_enabled', 'anfahrt_price_per_km', 'min_advance_hours', 'stadtfahrt_enabled')"),
  ]);
  if (!way || !(way.km > 0) || (!airport && !extraWay)) return null; // lieber kein Preis als einer ohne Anfahrt
  const s = Object.fromEntries(rows.map((r) => [r.setting_key, r.setting_value])), plz = s.plz_surcharge_enabled === '1' ? t.pickup.match(/\b(\d{5})\b/)?.[1] : undefined;
  const [cars, [zoneRow]] = await Promise.all([visitorPrices(sessionId, t.pickup, t.dropoff, way.km), plz ? query<{ surcharge: number }>('SELECT surcharge FROM plz_surcharges WHERE plz = ?', [plz]) : Promise.resolve([] as Array<{ surcharge: number }>)]);
  const per = tripToll(t.pickup, t.dropoff) + (Number(zoneRow?.surcharge) || 0), extra = (extraWay?.km || 0) * (parseFloat(s.anfahrt_price_per_km) || 1.7);
  const prices: Record<string, number> = {};
  for (const c of [...cars].sort((a, b) => a.exact - b.exact)) {
    if (c.max_passengers !== null && t.passengers > c.max_passengers) continue;
    prices[c.car] = Math.ceil(((c.exact + per) * (t.roundtrip ? 2 * (1 - c.roundtrip_discount / 100) : 1) + extra) * 2 - 1e-9) / 2;
  }
  const soon = !!t.date && !!t.time && berlinEpoch(t.date, minutes(t.time)) < Date.now() / 1000 + (parseFloat(s.min_advance_hours) || 1.5) * 3600;
  const blocked = (!airport && s.stadtfahrt_enabled !== '1') || soon || !Object.keys(prices).length;
  const card = blocked || f.missing.length || !f.exact || f.notFound.length ? null : cleanTrip({ ...t, distance_km: way.km, duration: way.min, anfahrt_km: extraWay?.km || null });
  return { prices, card, blocked };
}

// ---- Antwort schreiben -------------------------------------------------------------------------------------
type Lang = 'de' | 'en' | 'tr';
type Said = Record<Lang, string>;
const SORRY: Said = {
  de: `Das kann ich Ihnen gerade nicht zuverlässig beantworten. Schreiben Sie mir bitte Ihre Telefonnummer oder E-Mail, dann meldet sich unser Team am Morgen. Wenn es eilt, rufen Sie uns an: ${PHONE}.`,
  en: `I can't answer that reliably right now. Please leave your phone number or email and our team will get back to you in the morning. If it's urgent, please call us: ${PHONE}.`,
  tr: `Buna şu an güvenilir bir cevap veremiyorum. Telefon numaranızı ya da e-postanızı yazarsanız ekibimiz sabah size döner. Aceleniz varsa lütfen bizi arayın: ${PHONE}.`,
};
const CARD: Said = {
  de: 'Ich habe Ihre Fahrt vorbereitet. Ein Tipp auf die Karte zeigt die Preise, dort können Sie direkt anfragen. Bitte prüfen Sie kurz alle Angaben.',
  en: 'I have prepared your trip. Tap the card to see the prices and book. Please check all details.',
  tr: 'Yolculuğunuzu hazırladım. Karta dokunun: fiyatlar açılır, oradan rezervasyon yapabilirsiniz. Lütfen bilgileri kontrol edin.',
};
const CALL: Said = { de: `Bitte rufen Sie uns dafür direkt an: ${PHONE}`, en: `Please call us directly: ${PHONE}`, tr: `Lütfen bizi doğrudan arayın: ${PHONE}` };
const say = (t: Said, l: string) => t[(l in t ? l : l === 'de' ? 'de' : 'en') as Lang];

/** Alle Euro-Beträge in einem Text, auf Cent */
export function amounts(text: string): number[] {
  const out: number[] = [], num = String.raw`(\d{1,3}(?:[.\s]\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)`, unit = String.raw`(?:€|eur(?:os?)?\b|avro\b|евро)`;
  const add = (n: string) => out.push(Math.round(Number(/[.\s]\d{3}(?:,|$)/.test(n) ? n.replace(/[.\s]/g, '').replace(',', '.') : n.replace(',', '.')) * 100));
  for (const m of text.matchAll(new RegExp(`${num}\\s*${unit}`, 'gi'))) add(m[1]);
  for (const m of text.matchAll(new RegExp(`${unit}\\s*${num}`, 'gi'))) add(m[1]);
  return out;
}

export type NightKind = 'answer' | 'urgent' | 'human' | 'error' | 'limit';
export type NightReply = { kind: NightKind; body: string; tr: string; note: string; trip: LiveTrip | null; usd: number };
const same = (a: LiveTrip | null, b: LiveTrip | null) => !!a && !!b && (['pickup', 'dropoff', 'date', 'time', 'passengers', 'roundtrip', 'return_date', 'return_time'] as const).every((k) => a[k] === b[k]);

/** Antwort auf den Stand des Gesprächs; sendet und speichert nichts (auch für „Dene“ im Admin) */
export async function composeNight(sessionId: string, thread: ChatMessage[], trip: any, siteLang: Lang, s: S): Promise<NightReply> {
  const meter: Meter = { usd: 0 }, msgs = thread.filter((m) => m.source !== 'auto' && m.template !== 'close').slice(-30);
  const sorry = (note: string): NightReply => ({ kind: 'human', body: say(SORRY, siteLang), tr: SORRY.tr, note, trip: null, usd: meter.usd });
  const wish = await chatFacts(sessionId, thread, trip, meter).catch((e) => { if (e instanceof AiError && e.state !== 'error') throw e; return null; });
  // Zwischenstopp aus seiner Suche kennt die Rechnung hier nicht: dann gilt nur der Preis, den die Seite ihm schon zeigt
  const shown = Object.keys(trip?.prices || {}).length > 0; // unveränderte Suche: es gilt der Preis, den er schon sieht (samt automatischem Rabatt)
  const quote = wish && (wish.fresh || !shown) && !(trip?.zwischenstopp && !wish.route) ? await nightQuote(sessionId, wish).catch((e) => { console.error('[live-night] Preis:', e?.message); return null; }) : null;
  const t = wish?.trip, at = t?.date && t.time ? berlinEpoch(t.date, minutes(t.time)) : null, end = morning(s);
  const rush = at !== null && at < end + 1.5 * 3600 && !trip?.booking_number;
  let card = rush ? null : quote?.card || null;
  if (card && msgs.some((m) => m.source === 'admin' && same(m.trip, card))) card = null; // hat er schon
  const offer: Offer | null = quote && { prices: quote.prices, card: !!card, blocked: quote.blocked && !rush };
  const extra = [`Jetzt: ${berlinNowSql().slice(0, 16)} (München). Das Team ist ab ${s.night_to} Uhr wieder da.`, `Telefon und WhatsApp: ${PHONE}`];
  if (rush) extra.push(`Eilfahrt: Die gewünschte Abholung (${t!.date} ${t!.time}) liegt noch in dieser Nacht oder am frühen Morgen`);
  if (card) extra.push('An deine Antwort hängt das System eine Karte mit dieser Fahrt: dort sieht der Kunde die Preise und fragt die Fahrt selbst an. Weise kurz darauf hin und bitte ihn, die Angaben zu prüfen');
  const last = msgs[msgs.length - 1];
  if (last?.attachment_id) extra.push('Der Kunde hat ein Bild geschickt. Du kannst Bilder nicht sehen: sage das und bitte ihn, den Inhalt kurz zu schreiben');
  const a = await askNight(msgs, { agent: '', siteLang, doing: null, trip }, wish, offer, extra, meter);
  if (!a.text) return sorry(a.note_tr || 'Cevap boş geldi');

  // Jeder genannte Betrag muss aus unserer Rechnung, seiner Preisseite oder den fertigen Antworten stammen
  const known = await knownAmounts(), ok = new Set([...Object.values(quote?.prices || {}), ...(Object.keys(quote?.prices || {}).length || wish?.route ? [] : Object.values(trip?.prices || {}))].map((n) => Math.round(Number(n) * 100)));
  let body = a.text, tr = a.tr, urgent = a.urgent || rush;
  if (amounts(body).some((n) => !ok.has(n) && !known.has(n))) {
    if (!card) return { ...sorry(`${a.note_tr || ''} (Yapay zekâ tanımadığım bir fiyat yazdı, gönderilmedi)`.trim()), kind: urgent ? 'urgent' : 'human' };
    body = say(CARD, a.lang); tr = CARD.tr;
  }
  if (urgent) {
    card = null;
    if (!body.replace(/\D/g, '').includes('15141620000')) { body += `\n${say(CALL, a.lang)}`; tr += `\n${CALL.tr}`; }
  }
  const full = !!wish?.plan?.some((p) => p.state === 'full');
  return { kind: urgent ? 'urgent' : a.human ? 'human' : 'answer', body, tr, note: `${a.note_tr}${full && !urgent ? ' O saatte araçlar dolu görünüyor.' : ''}`.trim().slice(0, 300), trip: card, usd: meter.usd };
}
let texts: { at: number; set: Set<number> } | null = null;
async function knownAmounts(): Promise<Set<number>> {
  if (texts && Date.now() - texts.at < 60_000) return texts.set;
  const { liveReplies } = await import('./liveReplies');
  const set = new Set((await liveReplies()).filter((r) => !r.hidden && !r.promo).flatMap((r) => amounts(`${r.de}\n${r.en}\n${r.tr}`)));
  texts = { at: Date.now(), set };
  return set;
}

// ---- Ablauf ------------------------------------------------------------------------------------------------
const timers = new Map<string, NodeJS.Timeout>(), busy = new Set<string>();
/** Nach jeder Kundennachricht. Kurz warten, falls er noch weiterschreibt; ist der Live-Tab offen, hat erst der Mensch Zeit */
export function nightIncoming(sessionId: string): void {
  clearTimeout(timers.get(sessionId));
  timers.set(sessionId, setTimeout(() => {
    timers.delete(sessionId);
    void answerNight(sessionId).catch((e) => console.error('[live-night]', e?.message || e));
  }, isAdminOnline() ? 45_000 : 4_000));
}

const byHuman = (m: ChatMessage) => m.source === 'admin' && m.template !== 'ai' && m.template !== 'close';
/** Letzte Kundennachricht, auf die der Assistent antworten darf */
function open(thread: ChatMessage[]): ChatMessage | null {
  const real = thread.filter((m) => m.source !== 'auto'), last = real[real.length - 1];
  if (!last || last.source !== 'visitor') return null;
  return real.some((m) => byHuman(m) && Date.now() - Date.parse(m.created_at) < 60 * 60_000) ? null : last; // ein Mensch hat übernommen
}

export async function answerNight(sessionId: string): Promise<void> {
  let s = await getLiveAssistSettings();
  if (s.enabled !== '1' || s.night_mode === 'off' || !inNight(s) || aiState() === 'no_key') return;
  if (busy.has(sessionId)) { nightIncoming(sessionId); return; }
  busy.add(sessionId);
  try {
    const thread = await chatThread(sessionId, false), last = open(thread), mode = s.night_mode;
    if (!last) return;
    const [[used], claim] = await Promise.all([
      query<{ total: number; mine: number }>("SELECT COUNT(*) AS total, COALESCE(SUM(session_id = ?), 0) AS mine FROM live_night_log WHERE kind NOT IN ('error', 'limit') AND created_at >= NOW() - INTERVAL 14 HOUR", [sessionId]),
      run('INSERT IGNORE INTO live_night_log (session_id, message_id, mode) VALUES (?, ?, ?)', [sessionId, last.id, mode]),
    ]);
    if (!claim.affectedRows) return; // schon beantwortet
    const row = claim.insertId, { tripContext } = await import('../routes/liveAssist'); // dynamisch: kein Import-Zyklus
    const [trip, siteLang] = await Promise.all([tripContext(sessionId), langOf(sessionId)]);
    let r: NightReply;
    if (Number(used?.mine) >= Number(s.night_max_chat) || Number(used?.total) >= Number(s.night_max_total)) r = { kind: 'limit', body: say(SORRY, siteLang), tr: SORRY.tr, note: 'Gece mesaj sınırına ulaşıldı', trip: null, usd: 0 };
    else try { r = await composeNight(sessionId, thread, trip, siteLang, s); } catch (e) {
      console.error('[live-night] KI:', e instanceof AiError ? `${e.state} ${e.message}` : e);
      r = { kind: 'error', body: say(SORRY, siteLang), tr: SORRY.tr, note: 'Yapay zekâ cevap veremedi', trip: null, usd: 0 };
    }

    // Zwischenzeitlich weitergeschrieben, übernommen oder abgeschaltet? Dann nichts senden
    s = await getLiveAssistSettings();
    const now = open(await chatThread(sessionId, false));
    if (now?.id !== last.id || s.enabled !== '1' || s.night_mode !== mode) { await run("UPDATE live_night_log SET kind = 'dropped', usd = ? WHERE id = ?", [r.usd, row]); if (now && now.id !== last.id) nightIncoming(sessionId); return; }
    // Denselben Ersatztext nicht zweimal hintereinander
    const before = [...thread].reverse().find((m) => m.source === 'admin'), again = before?.template === 'ai' && before.body === r.body && !r.trip;
    let sent: number | null = null;
    if (mode === 'live' && !again) sent = (await run("INSERT INTO live_messages (session_id, source, template, body, trip) VALUES (?, 'admin', 'ai', ?, ?)", [sessionId, r.body, r.trip ? JSON.stringify(r.trip) : null])).insertId;
    await run('UPDATE live_night_log SET kind = ?, body = ?, tr = ?, note = ?, trip = ?, usd = ?, sent_id = ? WHERE id = ?', [r.kind, r.body, r.tr, r.note.slice(0, 300) || null, r.trip ? JSON.stringify(r.trip) : null, r.usd, sent, row]);
    if (r.kind !== 'answer') await alertTeam(sessionId, r, s);
  } finally { busy.delete(sessionId); }
}

async function langOf(sessionId: string): Promise<Lang> {
  const [p] = await query<{ path: string }>('SELECT path FROM visitor_pageviews WHERE session_id = ? ORDER BY id DESC LIMIT 1', [sessionId]);
  return (p?.path?.match(/^\/(en|tr)(?:[/?]|$)/)?.[1] as Lang) || 'de';
}

/** Einmal je Gespräch und Anlass; eilig geht vor */
async function alertTeam(sessionId: string, r: NightReply, s: S): Promise<void> {
  const urgent = r.kind === 'urgent', text = `${urgent ? 'ACİL yolculuk' : 'Sabah ilgilen'} · ${r.note || 'Müşteri yardım istiyor'}`;
  const id = await createAlert(sessionId, 'chat', text, { skipEmail: true, key: urgent ? 'night:urgent' : 'night:human' });
  if (!id) return;
  if (s.night_alert_email === '1') await sendAlertEmail(id, 'night', text, s).catch((e) => console.error('[live-night] Mail:', e?.message));
  if (urgent && s.night_alert_whatsapp === '1') {
    const { sendAdminWhatsApp } = await import('./notifications');
    await sendAdminWhatsApp(encodeURIComponent(`🌙 ${text}`)).catch((e) => console.error('[live-night] WhatsApp:', e?.message));
  }
}

// ---- Übersicht für den Admin -------------------------------------------------------------------------------
export async function nightReport(days: number) {
  await ensureLiveAssistTables();
  const s = await getLiveAssistSettings();
  const rows = await query<any>(
    `SELECT l.id, l.session_id, l.mode, l.kind, l.body, l.tr, l.note, l.trip, l.usd, l.sent_id, DATE_FORMAT(l.created_at, '%Y-%m-%dT%H:%i:%sZ') AS at, m.body AS question, v.city, v.country,
       (SELECT b.booking_number FROM bookings b WHERE b.session_id = l.session_id AND b.created_at >= l.created_at ORDER BY b.id LIMIT 1) AS booking
     FROM live_night_log l LEFT JOIN live_messages m ON m.id = l.message_id LEFT JOIN visitor_sessions v ON v.session_id = l.session_id
     WHERE l.created_at >= NOW() - INTERVAL ? DAY AND l.kind NOT IN ('pending', 'dropped') ORDER BY l.id DESC LIMIT 300`, [days]);
  const [cost] = await query<{ usd: number }>('SELECT COALESCE(SUM(usd), 0) AS usd FROM live_night_log WHERE created_at >= NOW() - INTERVAL ? DAY', [days]);
  return { active: s.enabled === '1' && s.night_mode !== 'off' && inNight(s), usd: Number(cost?.usd || 0), rows: rows.map((r) => ({ ...r, usd: Number(r.usd), trip: readTrip(r.trip) })) };
}
/** Gespräche, in denen der Assistent das Team braucht und die noch kein Mensch geöffnet hat (antworten geht nur, solange der Kunde da ist) */
export async function nightFlags(ids: string[]): Promise<Map<string, 'urgent' | 'human'>> {
  if (!ids.length) return new Map();
  const rows = await query<{ session_id: string; urgent: number }>(
    `SELECT l.session_id, MAX(l.kind = 'urgent') AS urgent FROM live_night_log l JOIN live_messages q ON q.id = l.message_id AND q.seen_at IS NULL WHERE l.session_id IN (${ids.map(() => '?').join(',')}) AND l.kind IN ('urgent', 'human', 'error', 'limit') AND l.created_at >= NOW() - INTERVAL 2 DAY GROUP BY l.session_id`, ids);
  return new Map(rows.map((r) => [r.session_id, Number(r.urgent) ? 'urgent' : 'human']));
}
