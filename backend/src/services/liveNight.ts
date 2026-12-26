// Assistent: beantwortet Kunden im Live-Chat, während der Betrieb schläft (night) oder tagsüber niemand frei ist (day). Die KI schreibt nur den Text. Preis, Fahrtkarte, Eilfahrt,
// Mengen und das Senden entscheidet der Server. Im Probelauf (trial) wird alles berechnet und gespeichert, aber nichts gesendet.
import { query, run } from '../db';
import { berlinDateSql, berlinEpoch, berlinMidnightUtcSql, berlinNowSql } from '../utils/berlinTime';
import { tripToll } from '../utils/tripToll';
import { AiError, aiPaused, aiState, askNight, type Meter, type Offer } from './liveAi';
import { createAlert, ensureLiveAssistTables, getLiveAssistSettings, isAdminOnline, sendAlertEmail, sendAlertWhatsApp } from './liveAssist';
import { type ChatMessage, chatThread } from './liveChat';
import { cleanTrip, type LiveTrip, readTrip, visitorPrices } from './liveQuote';
import { chatFacts, type ChatFacts } from './liveWish';

type S = Record<string, string>;
export const PHONE = '+49 151 41620000';
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export function inNight(s: S, now = berlinNowSql().slice(11, 16)): boolean {
  return s.night_from < s.night_to ? now >= s.night_from && now < s.night_to : s.night_from > s.night_to && (now >= s.night_from || now < s.night_to);
}
export const isBusy = (s: S) => s.busy_until === 'on' || Number(s.busy_until) > Date.now() / 1000;
/** instant = antwortet auf jede Nachricht; sonst erst, wenn `wait` Sekunden lang kein Mensch geantwortet hat. since = ab wann ein Mensch im Gespräch zählt (ms) */
export type Duty = { shift: 'night' | 'day'; mode: 'trial' | 'live'; instant: boolean; wait: number; since: number };
export function duty(s: S): Duty | null {
  if (s.enabled !== '1') return null;
  const night = inNight(s), busy = isBusy(s), since = busy ? Number(s.busy_since) * 1000 || 0 : 0;
  if (night && s.night_mode !== 'off') return { shift: 'night', mode: s.night_mode as Duty['mode'], instant: true, wait: isAdminOnline() && !busy ? 45 : 4, since };
  if (s.day_mode === 'off') return null;
  if (busy) return { shift: 'day', mode: s.day_mode as Duty['mode'], instant: true, wait: 4, since };
  return night || !(Number(s.day_wait) > 0) ? null : { shift: 'day', mode: s.day_mode as Duty['mode'], instant: false, wait: Number(s.day_wait) * 60, since };
}
/** Antwortet der Assistent gerade wirklich sofort? Danach richtet sich, ob der Kunde ohne Mensch überhaupt schreiben kann */
export function assistantLive(s: S): boolean { const d = duty(s); return !!d && d.instant && d.mode === 'live' && aiState() !== 'no_key' && !aiPaused(); }
/** Dasselbe für ein Gespräch: hat er dort schon übernommen, bleibt er dran, bis ein Mensch schreibt */
export async function assistantFor(sessionId: string, s: S): Promise<boolean> {
  const d = duty(s);
  if (!d || d.instant || d.mode !== 'live' || aiState() === 'no_key' || aiPaused()) return assistantLive(s);
  const [m] = await query<{ template: string | null }>("SELECT template FROM live_messages WHERE session_id = ? AND source = 'admin' AND COALESCE(template, '') <> 'close' AND created_at >= NOW() - INTERVAL 6 HOUR ORDER BY id DESC LIMIT 1", [sessionId]);
  return m?.template === 'ai';
}
/** Kümmert er sich um die eben eingegangene Nachricht? Dann melden seine eigenen Schalter, nicht die des Chats */
export async function assistantTakes(sessionId: string): Promise<boolean> {
  const s = await getLiveAssistSettings(), d = duty(s);
  return !!d && d.mode === 'live' && await assistantFor(sessionId, s) && !!open(await chatThread(sessionId, false), d);
}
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
const SORRY_DAY: Said = {
  de: `Das kann ich Ihnen gerade nicht zuverlässig beantworten. Schreiben Sie mir bitte Ihre Telefonnummer oder E-Mail, dann meldet sich unser Team so bald wie möglich. Wenn es eilt, rufen Sie uns an: ${PHONE}.`,
  en: `I can't answer that reliably right now. Please leave your phone number or email and our team will get back to you as soon as possible. If it's urgent, please call us: ${PHONE}.`,
  tr: `Buna şu an güvenilir bir cevap veremiyorum. Telefon numaranızı ya da e-postanızı yazarsanız ekibimiz en kısa sürede size döner. Aceleniz varsa lütfen bizi arayın: ${PHONE}.`,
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
export async function composeNight(sessionId: string, thread: ChatMessage[], trip: any, siteLang: Lang, s: S, day = false): Promise<NightReply> {
  const pardon = day ? SORRY_DAY : SORRY, meter: Meter = { usd: 0 }, msgs = thread.filter((m) => m.source !== 'auto' && m.template !== 'close').slice(-30);
  const sorry = (note: string): NightReply => ({ kind: 'human', body: say(pardon, siteLang), tr: pardon.tr, note, trip: null, usd: meter.usd });
  const wish = await chatFacts(sessionId, thread, trip, meter).catch((e) => { if (e instanceof AiError && e.state !== 'error') throw e; return null; });
  // Zwischenstopp aus seiner Suche kennt die Rechnung hier nicht: dann gilt nur der Preis, den die Seite ihm schon zeigt
  const shown = Object.keys(trip?.prices || {}).length > 0; // unveränderte Suche: es gilt der Preis, den er schon sieht (samt automatischem Rabatt)
  const quote = wish && (wish.fresh || !shown) && !(trip?.zwischenstopp && !wish.route) ? await nightQuote(sessionId, wish).catch((e) => { console.error('[live-night] Preis:', e?.message); return null; }) : null;
  const t = wish?.trip, at = t?.date && t.time ? berlinEpoch(t.date, minutes(t.time)) : null, limit = day ? Date.now() / 1000 + Number(s.day_rush_hours) * 3600 : morning(s) + 1.5 * 3600;
  const rush = at !== null && at < limit && !trip?.booking_number;
  let card = rush ? null : quote?.card || null;
  if (card && msgs.some((m) => m.source === 'admin' && same(m.trip, card))) card = null; // hat er schon
  const offer: Offer | null = quote && { prices: quote.prices, card: !!card, blocked: quote.blocked && !rush };
  const extra = [`Jetzt: ${berlinNowSql().slice(0, 16)} (München). ${day ? 'Das Team ist gerade beschäftigt.' : `Das Team ist ab ${s.night_to} Uhr wieder da.`}`, `Telefon und WhatsApp: ${PHONE}`];
  if (rush) extra.push(`Eilfahrt: Die gewünschte Abholung (${t!.date} ${t!.time}) liegt ${day ? `in weniger als ${s.day_rush_hours} Stunden` : 'noch in dieser Nacht oder am frühen Morgen'}`);
  if (card) extra.push('An deine Antwort hängt das System eine Karte mit dieser Fahrt: dort sieht der Kunde die Preise und fragt die Fahrt selbst an. Weise kurz darauf hin und bitte ihn, die Angaben zu prüfen');
  const last = msgs[msgs.length - 1];
  if (last?.attachment_id) extra.push('Der Kunde hat ein Bild geschickt. Du kannst Bilder nicht sehen: sage das und bitte ihn, den Inhalt kurz zu schreiben');
  const a = await askNight(msgs, { agent: '', siteLang, doing: null, trip }, wish, offer, extra, meter, day);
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
/** Nach jeder Kundennachricht (und wenn sich der Dienst ändert): plant die Antwort. Kurz warten, falls er noch weiterschreibt */
export function nightIncoming(sessionId: string): void { void plan(sessionId).catch((e) => console.error('[live-night]', e?.message || e)); }
async function plan(sessionId: string): Promise<void> {
  const d = duty(await getLiveAssistSettings());
  let wait = d?.wait || 0;
  if (d && !d.instant) { const thread = await chatThread(sessionId, false); wait = open(thread, d) ? Math.max(4, patience(thread, d)) : 0; }
  clearTimeout(timers.get(sessionId)); timers.delete(sessionId);
  if (!d || !wait || aiState() === 'no_key') return;
  timers.set(sessionId, setTimeout(() => {
    timers.delete(sessionId);
    void answerNight(sessionId).catch((e) => console.error('[live-night]', e?.message || e));
  }, wait * 1000));
}
/** „Meşgulüm“ gedrückt, Modus geändert oder Server neu gestartet: wer noch wartet, wird jetzt eingeplant */
export async function wakeWaiting(): Promise<void> {
  if (!duty(await getLiveAssistSettings())) return;
  for (const r of await query<{ session_id: string }>("SELECT DISTINCT session_id FROM live_messages WHERE source = 'visitor' AND created_at >= NOW() - INTERVAL 10 MINUTE LIMIT 50")) nightIncoming(r.session_id);
}

const byHuman = (m: ChatMessage) => m.source === 'admin' && m.template !== 'ai' && m.template !== 'close';
/** Letzte Kundennachricht, auf die der Assistent antworten darf. Was ein Mensch vor „Meşgulüm“ schrieb, hält ihn nicht auf */
function open(thread: ChatMessage[], d: Duty): ChatMessage | null {
  const real = thread.filter((m) => m.source !== 'auto'), last = real[real.length - 1];
  if (!last || last.source !== 'visitor') return null;
  return real.some((m) => byHuman(m) && Date.parse(m.created_at) >= Math.max(d.since, Date.now() - 60 * 60_000)) ? null : last; // ein Mensch hat übernommen
}
/** Sekunden, die ein Mensch noch Zeit hat, gerechnet ab der ersten unbeantworteten Nachricht. Führt der Assistent das Gespräch schon, nur 15 */
function patience(thread: ChatMessage[], d: Duty): number {
  const real = thread.filter((m) => m.source !== 'auto' && m.template !== 'close'), at = real.map((m) => m.source).lastIndexOf('admin');
  if (real[at]?.template === 'ai') return 15;
  return real[at + 1] ? d.wait - (Date.now() - Date.parse(real[at + 1].created_at)) / 1000 : 0;
}

export async function answerNight(sessionId: string): Promise<void> {
  const s = await getLiveAssistSettings(), d = duty(s);
  if (!d || aiState() === 'no_key') return;
  if (busy.has(sessionId)) { nightIncoming(sessionId); return; }
  busy.add(sessionId);
  try {
    const thread = await chatThread(sessionId, false), last = open(thread, d), day = d.shift === 'day', pardon = day ? SORRY_DAY : SORRY;
    if (!last) return;
    if (!d.instant) { const left = patience(thread, d); if (left > 15) { nightIncoming(sessionId); return; } } // inzwischen wieder da
    const [[used], claim] = await Promise.all([
      query<{ total: number; mine: number }>("SELECT COALESCE(SUM(shift = ? AND (? = 0 OR created_at >= ?)), 0) AS total, COALESCE(SUM(session_id = ?), 0) AS mine FROM live_night_log WHERE kind NOT IN ('error', 'limit') AND created_at >= NOW() - INTERVAL ? HOUR", [d.shift, day ? 1 : 0, berlinMidnightUtcSql(0), sessionId, day ? 25 : 14]),
      run('INSERT IGNORE INTO live_night_log (session_id, message_id, mode, shift) VALUES (?, ?, ?, ?)', [sessionId, last.id, d.mode, d.shift]),
    ]);
    if (!claim.affectedRows) return; // schon beantwortet
    const row = claim.insertId, { tripContext } = await import('../routes/liveAssist'); // dynamisch: kein Import-Zyklus
    const [trip, siteLang] = await Promise.all([tripContext(sessionId), langOf(sessionId)]);
    let r: NightReply;
    if (Number(used?.mine) >= Number(s.night_max_chat) || Number(used?.total) >= Number(day ? s.day_max_total : s.night_max_total)) r = { kind: 'limit', body: say(pardon, siteLang), tr: pardon.tr, note: 'Mesaj sınırına ulaşıldı', trip: null, usd: 0 };
    else try { r = await composeNight(sessionId, thread, trip, siteLang, s, day); } catch (e) {
      console.error('[live-night] KI:', e instanceof AiError ? `${e.state} ${e.message}` : e);
      r = { kind: 'error', body: say(pardon, siteLang), tr: pardon.tr, note: 'Yapay zekâ cevap veremedi', trip: null, usd: 0 };
    }

    // Zwischenzeitlich weitergeschrieben, übernommen oder abgeschaltet? Dann nichts senden; die Nachricht wird wieder frei und neu eingeplant
    const s2 = await getLiveAssistSettings(), d2 = duty(s2), now = await chatThread(sessionId, false);
    if (!d2 || d2.mode !== d.mode || (d.instant && !d2.instant) || open(now, d2)?.id !== last.id) { await run("UPDATE live_night_log SET kind = 'dropped', message_id = -id, usd = ? WHERE id = ?", [r.usd, row]); nightIncoming(sessionId); return; }
    // Denselben Ersatztext nicht zweimal hintereinander
    const before = [...thread].reverse().find((m) => m.source === 'admin'), again = r.kind !== 'answer' && before?.template === 'ai' && before.body === r.body;
    let sent: number | null = null;
    if (d.mode === 'live' && !again) sent = (await run("INSERT INTO live_messages (session_id, source, template, body, trip) VALUES (?, 'admin', 'ai', ?, ?)", [sessionId, r.body, r.trip ? JSON.stringify(r.trip) : null])).insertId;
    await run('UPDATE live_night_log SET kind = ?, body = ?, tr = ?, note = ?, trip = ?, usd = ?, sent_id = ? WHERE id = ?', [r.kind, r.body, r.tr, r.note.slice(0, 300) || null, r.trip ? JSON.stringify(r.trip) : null, r.usd, sent, row]);
    await alertTeam(sessionId, r, s2, day, last, sent !== null);
  } finally { busy.delete(sessionId); }
}

async function langOf(sessionId: string): Promise<Lang> {
  const [p] = await query<{ path: string }>('SELECT path FROM visitor_pageviews WHERE session_id = ? ORDER BY id DESC LIMIT 1', [sessionId]);
  return (p?.path?.match(/^\/(en|tr)(?:[/?]|$)/)?.[1] as Lang) || 'de';
}

/** Eilig oder ungelöst: einmal je Gespräch und Anlass. Alles andere, was er wirklich beantwortet hat, nur auf Wunsch */
async function alertTeam(sessionId: string, r: NightReply, s: S, day: boolean, asked: ChatMessage, sent: boolean): Promise<void> {
  const urgent = r.kind === 'urgent', on = (k: string) => s[k] === '1', talk = [`Müşteri: ${(asked.body || '📷 Resim').slice(0, 400)}`, sent && `Asistan: ${(r.tr || r.body).slice(0, 500)}`].filter(Boolean) as string[];
  const mail = (id: number, kind: 'night' | 'answered', text: string) => sendAlertEmail(id, kind, text, s).catch((e) => console.error('[live-night] Mail:', e?.message));
  const whatsapp = (id: number, lines: string[], rush = false) => sendAlertWhatsApp(id, lines, rush).catch((e) => console.error('[live-night] WhatsApp:', e?.message));
  let mailed = false, texted = false;
  if (r.kind !== 'answer') {
    const text = `${urgent ? 'ACİL yolculuk' : day ? 'Seni bekliyor' : 'Sabah ilgilen'} · ${r.note || 'Müşteri yardım istiyor'}`;
    const id = await createAlert(sessionId, 'chat', text, { skipEmail: true, skipWhatsApp: true, key: `${day ? 'day' : 'night'}:${urgent ? 'urgent' : 'human'}` });
    if (id) {
      if ((mailed = on(urgent ? 'night_alert_email' : 'night_human_email'))) await mail(id, 'night', text);
      if ((texted = on(urgent ? 'night_alert_whatsapp' : 'night_human_whatsapp'))) await whatsapp(id, [`🤖 ${text}`, ...talk], urgent);
    }
  }
  const m = sent && !mailed && on('night_answer_email'), w = sent && !texted && on('night_answer_whatsapp');
  if (!m && !w) return;
  const [a] = await query<{ id: number }>('SELECT id FROM live_assist_alerts WHERE session_id = ? AND kind = ? LIMIT 1', [sessionId, `chat:${asked.id}`]);
  if (!a) return;
  if (m) await mail(a.id, 'answered', talk.join(' · '));
  if (w) await whatsapp(a.id, ['🤖 Asistan müşteriye cevap verdi', ...talk]);
}

// ---- Übersicht für den Admin -------------------------------------------------------------------------------
export async function nightReport(days: number) {
  await ensureLiveAssistTables();
  const d = duty(await getLiveAssistSettings());
  const rows = await query<any>(
    `SELECT l.id, l.session_id, l.shift, l.mode, l.kind, l.body, l.tr, l.note, l.trip, l.usd, l.sent_id, DATE_FORMAT(l.created_at, '%Y-%m-%dT%H:%i:%sZ') AS at, m.body AS question, v.city, v.country,
       (SELECT b.booking_number FROM bookings b WHERE b.session_id = l.session_id AND b.created_at >= l.created_at ORDER BY b.id LIMIT 1) AS booking
     FROM live_night_log l LEFT JOIN live_messages m ON m.id = l.message_id LEFT JOIN visitor_sessions v ON v.session_id = l.session_id
     WHERE l.created_at >= NOW() - INTERVAL ? DAY AND l.kind NOT IN ('pending', 'dropped') ORDER BY l.id DESC LIMIT 300`, [days]);
  const [cost] = await query<{ usd: number }>('SELECT COALESCE(SUM(usd), 0) AS usd FROM live_night_log WHERE created_at >= NOW() - INTERVAL ? DAY', [days]);
  return { duty: d && { shift: d.shift, mode: d.mode, instant: d.instant }, usd: Number(cost?.usd || 0), rows: rows.map((r) => ({ ...r, usd: Number(r.usd), trip: readTrip(r.trip) })) };
}
/** Gespräche, in denen der Assistent das Team braucht und die noch kein Mensch geöffnet hat (antworten geht nur, solange der Kunde da ist) */
export async function nightFlags(ids: string[]): Promise<Map<string, 'urgent' | 'human'>> {
  if (!ids.length) return new Map();
  const rows = await query<{ session_id: string; urgent: number }>(
    `SELECT l.session_id, MAX(l.kind = 'urgent') AS urgent FROM live_night_log l JOIN live_messages q ON q.id = l.message_id AND q.seen_at IS NULL WHERE l.session_id IN (${ids.map(() => '?').join(',')}) AND l.kind IN ('urgent', 'human', 'error', 'limit') AND l.created_at >= NOW() - INTERVAL 2 DAY GROUP BY l.session_id`, ids);
  return new Map(rows.map((r) => [r.session_id, Number(r.urgent) ? 'urgent' : 'human']));
}
