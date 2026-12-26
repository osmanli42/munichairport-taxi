// Live-Chat, neue Ansicht: Datentypen, welche fertige Antwort zur Frage passt, Platzhalter und Spracherkennung. Vorgaben: backend/src/services/liveReplies.ts.
import type { Row, Trip, VisitorDiscount } from '../board/model';

export type Lang = 'de' | 'en' | 'tr';
export const LANG_NAME: Record<Lang, string> = { de: 'Almanca', en: 'İngilizce', tr: 'Türkçe' };
export type ReplyStep = 'browse' | 'prices' | 'form' | 'review' | 'error' | 'booked';
export type Reply = { key: string; cat: string; title: string; keywords: string[]; steps: ReplyStep[]; promo: boolean; de: string; en: string; tr: string; custom: boolean; edited: boolean; hidden: boolean; used: number };
export const CATS: Array<[string, string]> = [['greet', 'Karşılama'], ['price', 'Fiyat ve ödeme'], ['luggage', 'Araç ve bagaj'], ['airport', 'Havalimanı'], ['book', 'Rezervasyon'], ['change', 'İptal ve değişiklik'], ['extra', 'Özel istekler'], ['promo', 'İndirim'], ['close', 'Kapanış']];

export type Promo = { code: string; type: 'fixed' | 'percent'; value: number; end_date: string };
/** Fahrtkarte im Chat: der Kunde tippt darauf und sieht die Preise zu dieser Fahrt (gleiche Felder wie backend/src/services/liveQuote.ts) */
export type TripCard = { pickup: string; dropoff: string; date: string; time: string; passengers: number; distance_km: number; duration: number; roundtrip: boolean; return_date: string | null; return_time: string | null; anfahrt_km: number | null };
export type ChatMessage = { id: number; source: 'admin' | 'visitor' | 'auto'; template: string | null; body: string | null; promo_code: string | null; attachment_id: number | null; trip?: TripCard | null; /** Übersetzung, die der Nachtassistent mitliefert */ tr?: string | null; created_at: string; delivered_at: string | null; seen_at: string | null; action: string | null };
export type Chat = {
  session_id: string; started_at: string; last_at: string; last: { from: 'admin' | 'visitor'; ai?: boolean; body: string; image: boolean; promo: string | null; delivered: boolean; seen: boolean };
  waiting_since: string | null; unread: number; visitor_msgs: number; agent_msgs: number; images: number; promo: string | null; online: boolean;
  city: string | null; country: string | null; device: string | null; path: string | null; site: string | null; booking: { id: number; number: string } | null; night?: 'urgent' | 'human' | null;
};
export type ChatDay = { chats: number; answered: number; first_reply: number | null; bookings: number };
export type Context = {
  pickup: string | null; dropoff: string | null; date: string | null; time: string | null; passengers: number | null; trip_type: string | null; return_date: string | null; return_time: string | null; zwischenstopp: string | null;
  vehicle: string | null; distance_km: number | null; duration_min: number | null; prices: Record<string, number>; full_price?: number | null; discount?: VisitorDiscount | null; page: string | null; city: string | null; country: string | null; device: string | null; source: string | null; booking_number: string | null;
};
export type Suggestions = { lang: string; question_tr: string; replies: Array<{ text: string; tr: string }> };
export type AiState = 'ok' | 'untested' | 'no_key' | 'bad_key' | 'no_credit' | 'busy' | 'error';
export const MAX = 500;

// ---- Frage → passende Antwort ------------------------------------------------------------------

/** Gleiche Schreibweise wie plain() im Backend: klein, ohne Umlaute und Satzzeichen */
export const plain = (s: string) => s.toLowerCase().replace(/ı/g, 'i').replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** Mehrere Wörter: ab Wortanfang. Bis 3 Buchstaben nur als ganzes Wort, 4 mit kurzer Endung, längere auch mitten im Wort („Handgepäck“). */
function hit(text: string, word: string): boolean {
  if (word.includes(' ')) return text.includes(` ${word}`);
  if (word.length <= 3) return text.includes(` ${word} `);
  return word.length === 4 ? new RegExp(` ${word}\\w{0,2} `).test(text) : text.includes(word);
}
function scoreOf(r: Reply, text: string): number {
  const found = r.keywords.filter(k => hit(text, k)).map(k => k.length).sort((a, b) => b - a);
  return found.length ? found[0] + found.slice(1).reduce((n, l) => n + l * 0.3, 0) : 0;
}
/** Gruß und Dank stehen oft neben der eigentlichen Frage und zählen nur, wenn sonst nichts passt */
const SMALL_TALK = ['question', 'bye'];

export function stepOf(r: Row | null): ReplyStep {
  if (!r) return 'browse';
  const kind = r.act?.kind || '';
  if (r.stage === 4) return 'booked';
  if (kind.startsWith('error:') && kind !== 'error:search') return 'error';
  if (kind === 'review' || kind === 'send') return 'review';
  return /\/(buchen|anfrage)(\?|$|\/)/.test(r.last_path || '') ? 'form' : r.stage >= 2 ? 'prices' : 'browse';
}

export type Pick = { reply: Reply; why: string };
/** Bis zu drei Vorschläge: nach den offenen Fragen des Kunden, ohne Frage nach seinem Schritt auf der Seite */
export function suggestFor(replies: Reply[], o: { question: string; step: ReplyStep; used: string[]; price: boolean; talked: boolean }): Pick[] {
  const list = replies.filter(r => !r.hidden && !r.promo), by = (key: string) => list.find(r => r.key === key), text = ` ${plain(o.question)} `;
  if (text.trim()) {
    const found = list.map(reply => ({ reply, n: scoreOf(reply, text) })).filter(x => x.n > 0), real = found.filter(x => !SMALL_TALK.includes(x.reply.key));
    const best = (real.length ? real : found).sort((a, b) => b.n - a.n || b.reply.used - a.reply.used).slice(0, 3)
      // Der Preis steht schon fest: nennen statt nach der Strecke fragen
      .map(x => (x.reply.key === 'ask_route' && o.price && by('price') ? by('price')! : x.reply));
    if (best.length) return best.map(reply => ({ reply, why: 'Sorusuna uyuyor' }));
    return ['check', 'callback'].map(by).filter((r): r is Reply => !!r).map(reply => ({ reply, why: 'Zaman kazandırır' }));
  }
  if (o.talked) return ['anything_else', 'howto', 'callback'].map(by).filter((r): r is Reply => !!r && !o.used.includes(r.key)).map(reply => ({ reply, why: 'Konuşmayı sürdürür' }));
  return list.filter(r => r.steps.includes(o.step) && !o.used.includes(r.key)).sort((a, b) => Number(b.cat === 'greet') - Number(a.cat === 'greet')).slice(0, 3).map(reply => ({ reply, why: 'Bulunduğu adıma uyuyor' }));
}

/** Suche in der Bibliothek: Titel zuerst, dann Text und Stichwörter */
export function searchReplies(replies: Reply[], q: string): Reply[] {
  const words = plain(q).split(' ').filter(Boolean);
  if (!words.length) return replies;
  const rank = (r: Reply) => { const title = plain(r.title), rest = plain(`${r.de} ${r.en} ${r.tr}`) + ' ' + r.keywords.join(' '); return words.every(w => title.includes(w)) ? 2 : words.every(w => title.includes(w) || rest.includes(w)) ? 1 : 0; };
  return replies.map(r => ({ r, n: rank(r) })).filter(x => x.n).sort((a, b) => b.n - a.n).map(x => x.r);
}

// ---- Sprache -------------------------------------------------------------------------------------

const WORDS: Record<Lang, RegExp> = {
  de: /\b(der|die|das|ist|sind|ich|wir|und|oder|kann|konnen|haben|habe|mit|fur|vom|zum|bitte|danke|hallo|wie|was|wo|wann|nicht|noch|auch|ein|eine|preis|koffer|guten|gibt|geht)\b/g,
  en: /\b(the|is|are|i|we|and|or|can|could|have|with|for|from|to|please|thanks|hello|hi|how|what|where|when|not|you|your|do|does|price|suitcases?|my|it)\b/g,
  tr: /\b(ve|bir|mi|mu|var|yok|icin|merhaba|selam|tesekkur\w*|lutfen|ne|nasil|nerede|kac|fiyat\w*|bavul\w*|kisi\w*|biz|ben|siz|olur|musunuz|misiniz|havaliman\w*|evet|hayir|kadar)\b/g,
};
/** Sprache der Nachricht; null, wenn sie nicht erkennbar ist („ok“, „LH 1234“) */
export function detectLang(text: string): Lang | null {
  if (/[ğşıİ]/.test(text)) return 'tr';
  if (/ß/.test(text)) return 'de';
  const p = plain(text), n = (Object.keys(WORDS) as Lang[]).map(l => [l, (p.match(WORDS[l]) || []).length] as const).sort((a, b) => b[1] - a[1]);
  return n[0][1] > 0 && n[0][1] > n[1][1] ? n[0][0] : null;
}

// ---- Platzhalter -----------------------------------------------------------------------------------

const eur = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const PEOPLE: Record<Lang, [string, string]> = { de: ['Person', 'Personen'], en: ['person', 'people'], tr: ['kişi', 'kişi'] };
export type Values = Record<'name' | 'route' | 'price' | 'date' | 'time' | 'pax' | 'code' | 'discount', string>;
export const priceOf = (c: Context | null): number | null => { const all = Object.values(c?.prices || {}); return (c?.vehicle && c.prices[c.vehicle]) || (all.length ? Math.min(...all) : null); };
export function valuesFor(lang: Lang, name: string, c: Context | null, promo: Promo | null): Values {
  const short = (a: string | null | undefined) => (a || '').split(',')[0].trim(), price = priceOf(c);
  return {
    name, route: c?.pickup && c.dropoff ? `${short(c.pickup)} → ${short(c.dropoff)}` : '', price: price ? eur(price) : '', date: c?.date ? c.date.split('-').reverse().join('.') : '', time: c?.time?.slice(0, 5) || '',
    pax: c?.passengers ? `${c.passengers} ${PEOPLE[lang][c.passengers === 1 ? 0 : 1]}` : '', code: promo?.code || '', discount: promo ? (promo.type === 'percent' ? `${promo.value} %` : eur(promo.value)) : '',
  };
}
/** Teile in [ … ] fallen weg, wenn darin eine Angabe fehlt; außerhalb bleibt der Platzhalter stehen und sperrt das Senden */
export function fill(text: string, v: Values): string {
  const get = (key: string) => (v as Record<string, string>)[key] || '';
  return text.replace(/\[([^[\]]*)\]/g, (_, part: string) => (Array.from(part.matchAll(/\{(\w+)\}/g)).every(m => get(m[1])) ? part : ''))
    .replace(/\{(\w+)\}/g, (all, key: string) => get(key) || all).replace(/ {2,}/g, ' ').trim();
}
export const openPlaceholder = (text: string) => /\{(name|route|price|date|time|pax|code|discount)\}/.exec(text)?.[0] || null;

export const promoLabel = (p: Promo) => `${p.code} (${p.type === 'percent' ? `−${p.value} %` : `−${eur(p.value)}`})`;
export const siteLang = (path: string | null | undefined): Lang => (/^\/en(\/|\?|$)/.test(path || '') ? 'en' : /^\/tr(\/|\?|$)/.test(path || '') ? 'tr' : 'de');
export function tripFrom(c: Context | null): Trip | null {
  if (!c?.pickup || !c.dropoff) return null;
  return { pickup: c.pickup, dropoff: c.dropoff, via: c.zwischenstopp, date: c.date, time: c.time, roundtrip: c.trip_type === 'roundtrip', return_date: c.return_date, return_time: c.return_time, passengers: c.passengers, km: c.distance_km, minutes: c.duration_min, vehicle: c.vehicle, price: c.vehicle ? c.full_price || c.prices[c.vehicle] || null : null };
}

/** Offene Nachrichten des Kunden seit der letzten Antwort */
export const openQuestion = (msgs: ChatMessage[]) => { const real = msgs.filter(m => m.source !== 'auto' && m.template !== 'close'); let i = real.length; while (i > 0 && real[i - 1].source === 'visitor') i--; return real.slice(i); };
export const waited = (sec: number) => (sec < 60 ? 'az önce' : sec < 3600 ? `${Math.floor(sec / 60)} dk` : sec < 86400 ? `${Math.floor(sec / 3600)} sa` : `${Math.floor(sec / 86400)} gün`);
