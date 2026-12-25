// Erste Zeile im Chatfenster des Kunden. Mehrere fertige Texte, der Admin wählt einen aus (Einstellung greet_key), ändert ihn oder schreibt eigene.
// Geänderte und eigene Texte liegen in `live_greetings`; Zeile löschen = wieder die Vorgabe. Der KI-Assistent und Stammkunden haben eine eigene Begrüßung.
import { query, run } from '../db';

export type Greeting = { key: string; title: string; de: string; en: string; tr: string; custom: boolean; edited: boolean };
type Texts = { de: string; en: string; tr: string };
const LANGS = ['de', 'en', 'tr'] as const;
export const GREET_MAX = 300;

const DEFS: Array<[key: string, title: string, de: string, en: string, tr: string]> = [
  ['route', 'Nereye götürelim?',
    'Herzlich willkommen! 👋\nWohin dürfen wir Sie bringen?\n\nNennen Sie uns Abholort, Ziel und Uhrzeit, und Sie erhalten hier Ihren Festpreis. Auch bei Fragen helfen wir Ihnen gern.',
    'Welcome! 👋\nWhere may we take you?\n\nTell us your pickup, destination and time, and you will get your fixed price right here. We are happy to answer any questions, too.',
    'Hoş geldiniz! 👋\nSizi nereye götürelim?\n\nAlınacağınız yeri, varış yerinizi ve saati yazın, sabit fiyatınızı buradan iletelim. Sorularınızı da memnuniyetle cevaplarız.'],
  ['short', 'Kısa ve sade',
    'Guten Tag! 👋\nWie können wir Ihnen helfen?',
    'Hello! 👋\nHow can we help you?',
    'Merhaba! 👋\nSize nasıl yardımcı olabiliriz?'],
  ['price', 'Fiyat soranlar için',
    'Guten Tag! 👋\nMöchten Sie wissen, was Ihre Fahrt kostet?\n\nSchreiben Sie uns Start und Ziel. Sie erhalten einen Festpreis für das ganze Fahrzeug, inklusive Gepäck.',
    'Hello! 👋\nWould you like to know the price of your ride?\n\nSend us your pickup and destination. You will get a fixed price for the whole vehicle, luggage included.',
    'Merhaba! 👋\nYolculuğunuzun fiyatını öğrenmek ister misiniz?\n\nNereden nereye gideceğinizi yazın. Tüm araç için, bagaj dahil sabit fiyatınızı iletelim.'],
  ['flight', 'Uçuşu olanlar için',
    'Willkommen! ✈️\nWann geht Ihr Flug, oder wann landen Sie?\n\nNennen Sie uns Uhrzeit und Adresse, wir planen die Fahrt passend dazu.',
    'Welcome! ✈️\nWhen does your flight leave, or when do you land?\n\nTell us the time and your address, and we will plan the ride around it.',
    'Hoş geldiniz! ✈️\nUçağınız ne zaman kalkıyor ya da ne zaman iniyorsunuz?\n\nSaati ve adresinizi yazın, yolculuğu ona göre planlayalım.'],
  ['group', 'Aile, grup ve çok bagaj',
    'Herzlich willkommen! 👋\nReisen Sie mit Familie, in der Gruppe oder mit viel Gepäck?\n\nSchreiben Sie uns, wie viele Personen und Koffer es sind. Wir empfehlen Ihnen das passende Fahrzeug.',
    'Welcome! 👋\nTravelling with family, in a group or with a lot of luggage?\n\nTell us how many people and suitcases there are, and we will suggest the right vehicle.',
    'Hoş geldiniz! 👋\nAilenizle, grupla ya da çok bagajla mı yolculuk ediyorsunuz?\n\nKaç kişi ve kaç bavul olduğunu yazın, size uygun aracı önerelim.'],
  ['booking', 'Rezervasyona yardım',
    'Guten Tag! 👋\nBrauchen Sie Hilfe bei der Buchung?\n\nSchreiben Sie uns einfach, wo Sie nicht weiterkommen. Wir helfen Ihnen Schritt für Schritt.',
    'Hello! 👋\nDo you need help with your booking?\n\nJust tell us where you are stuck. We will help you step by step.',
    'Merhaba! 👋\nRezervasyonda yardıma ihtiyacınız var mı?\n\nNerede takıldığınızı yazmanız yeterli. Adım adım yardımcı oluruz.'],
  ['holiday', 'Bayram ve tatil günleri',
    'Frohe Festtage! ✨\nAuch an den Feiertagen bringen wir Sie gern zum Flughafen und nach Hause.\n\nWohin dürfen wir Sie bringen?',
    'Happy holidays! ✨\nWe are happy to take you to the airport and back home during the holidays, too.\n\nWhere may we take you?',
    'Mutlu bayramlar! ✨\nTatil günlerinde de sizi havalimanına ve evinize memnuniyetle götürürüz.\n\nSizi nereye götürelim?'],
];
export const GREET_DEFAULT = DEFS[0][0];

let ready = false;
async function ensureTable(): Promise<void> {
  if (ready) return;
  await run(`
    CREATE TABLE IF NOT EXISTS live_greetings (
      greet_key VARCHAR(40) NOT NULL,
      title VARCHAR(80) DEFAULT NULL,
      text_de VARCHAR(500) DEFAULT NULL,
      text_en VARCHAR(500) DEFAULT NULL,
      text_tr VARCHAR(500) DEFAULT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (greet_key)
    ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  ready = true;
}

type Saved = { greet_key: string; title: string | null; text_de: string | null; text_en: string | null; text_tr: string | null };
export async function greetings(): Promise<Greeting[]> {
  await ensureTable();
  const saved = new Map((await query<Saved>('SELECT greet_key, title, text_de, text_en, text_tr FROM live_greetings ORDER BY created_at, greet_key')).map((r) => [r.greet_key, r]));
  const merged = DEFS.map(([key, title, de, en, tr]): Greeting => {
    const s = saved.get(key);
    return { key, title: s?.title || title, de: s?.text_de || de, en: s?.text_en || en, tr: s?.text_tr || tr, custom: false, edited: !!s && !!(s.title || s.text_de || s.text_en || s.text_tr) };
  });
  const own = Array.from(saved.values()).filter((s) => s.greet_key.startsWith('own_')).map((s): Greeting => ({ key: s.greet_key, title: s.title || '', de: s.text_de || '', en: s.text_en || '', tr: s.text_tr || '', custom: true, edited: false }));
  return [...merged, ...own];
}

const clean = (v: unknown, max: number) => String(v ?? '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
export async function saveGreeting(key: string | null, input: Record<string, unknown>): Promise<{ key: string } | { error: string }> {
  await ensureTable();
  const base = key ? DEFS.find((d) => d[0] === key) : undefined;
  if (key && !base && !(await greetings()).some((g) => g.key === key)) return { error: 'Bilinmeyen yazı' };
  const title = clean(input.title, 80), de = clean(input.de, GREET_MAX), en = clean(input.en, GREET_MAX), tr = clean(input.tr, GREET_MAX);
  if (!title) return { error: 'Başlık gerekli' };
  if (!de) return { error: 'Almanca metin gerekli, müşterilerin çoğu onu görür' };
  const id = key || `own_${Date.now().toString(36)}`, own = (v: string, def?: string) => (!v || v === def ? null : v);
  await run(
    `INSERT INTO live_greetings (greet_key, title, text_de, text_en, text_tr) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE title = VALUES(title), text_de = VALUES(text_de), text_en = VALUES(text_en), text_tr = VALUES(text_tr)`,
    [id, own(title, base?.[1]), own(de, base?.[2]), own(en, base?.[3]), own(tr, base?.[4])],
  );
  cache = null;
  return { key: id };
}
/** Eigenen Text löschen, geänderte Vorgabe zurücksetzen */
export async function resetGreeting(key: string): Promise<void> {
  await ensureTable();
  await run('DELETE FROM live_greetings WHERE greet_key = ?', [key]);
  cache = null;
}

let cache: { at: number; key: string; texts: Texts } | null = null;
/** Der gewählte Text für die Website; fehlt eine Sprache, gilt dort die Vorgabe */
export async function activeGreeting(key: string): Promise<Texts | null> {
  if (cache && cache.key === key && Date.now() - cache.at < 15_000) return cache.texts;
  try {
    const list = await greetings(), g = list.find((x) => x.key === key) || list[0], def = list[0];
    const texts = Object.fromEntries(LANGS.map((l) => [l, g[l] || def[l]])) as Texts;
    cache = { at: Date.now(), key, texts };
    return texts;
  } catch (e) { console.error('[live-greet]', e instanceof Error ? e.message : e); return null; }
}
