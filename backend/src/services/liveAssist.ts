/**
 * "Canlı Asistan" — Nachrichten an Besucher, die gerade auf der Seite sind.
 *
 * Warum: ~1 Besucher pro 10 Minuten sieht Preise, die meisten springen zwischen
 * Preisseite und Buchungsformular ab. Der Admin kann einem solchen Besucher aus dem
 * Live-Tab eine kurze Nachricht schicken (Sprechblase auf der Seite), die Antwort
 * läuft über WhatsApp. Es werden KEINE eingetippten, nicht abgeschickten Formulardaten
 * verwendet — das wäre UWG §7 / DSGVO.
 *
 * Hier liegen Tabellen, Einstellungen und Admin-Alarme (Ton im Live-Tab + E-Mail),
 * damit Route und Hintergrundjob dieselbe Logik benutzen.
 */
import { GREET_DEFAULT, greetings } from './liveGreet';
import { Resend } from 'resend';
import { query, run } from '../db';

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const FROM_EMAIL = 'info@flughafen-muenchen.taxi';
export const ADMIN_EMAIL_DEFAULT = process.env.ADMIN_EMAIL || FROM_EMAIL;
const SITE_URL = (process.env.SITE_URL || 'https://flughafen-muenchen.taxi').replace(/\/$/, '');

export type AlertKind = 'chat' | 'reaction' | 'price_view' | 'hesitating';
export const ALERT_KINDS: AlertKind[] = ['chat', 'reaction', 'price_view', 'hesitating'];

// Alle Schalter als Strings — gleiche Konvention wie die `settings`-Tabelle ('0'/'1').
export const SETTING_DEFAULTS: Record<string, string> = {
  enabled: '1',
  auto_enabled: '1',
  auto_delay_sec: '40',
  wa_prefill_enabled: '1',
  agent_name: 'Osman',
  ai_draft_enabled: '1',
  ai_auto_enabled: '0', // Vorschläge bei jeder Kundennachricht von selbst; aus = nur auf Knopfdruck (jede Anfrage kostet)
  ai_facts_enabled: '1', // Fahrtwunsch aus dem Chat lesen, Preis und Fahrtenplan dazu (liveWish.ts)
  ai_translate_enabled: '1',
  quick_replies_enabled: '1', // passende fertige Antworten von selbst vorschlagen (neue Ansicht)
  // Nachtassistent (liveNight.ts): off | trial (schreibt nur mit, sendet nichts) | live
  night_mode: 'trial',
  night_from: '23:00',
  night_to: '07:00',
  night_max_chat: '15',
  night_max_total: '60',
  night_alert_email: '1',
  night_alert_whatsapp: '0',
  // Asistan devrede: acil (night_alert_*), çözemediği (human) ve kendi cevapladığı (answer) sorular, kanal başına
  night_human_email: '1', // ohne eigene Zeile gilt night_alert_email (siehe getLiveAssistSettings)
  night_human_whatsapp: '0',
  night_answer_email: '0',
  night_answer_whatsapp: '0',
  // Tagsüber: sofort, solange „Meşgulüm“ läuft, sonst erst nach day_wait Minuten ohne Antwort (0 = nie von selbst)
  day_mode: 'trial',
  day_wait: '2',
  day_rush_hours: '2',
  day_max_total: '40',
  busy_until: '0', // '0' | 'on' | Unix-Sekunden
  busy_since: '0', // setzt der Server
  greet_key: GREET_DEFAULT, // erste Zeile im Chatfenster, Texte in liveGreet.ts
  voice_new_visitor: '1',
  returning_greet_enabled: '1', // greet visitors who booked before by name
  hesitate_min: '2',
  email_to: '',            // leer = ADMIN_EMAIL
  email_max_per_hour: '10',
  notify_chat_sound: '1',
  notify_chat_email: '1',
  notify_reaction_sound: '1',
  notify_reaction_email: '1',
  notify_price_view_sound: '1',
  notify_price_view_email: '0',
  notify_hesitating_sound: '1',
  notify_hesitating_email: '0',
  notify_chat_whatsapp: '1',
  notify_reaction_whatsapp: '0',
  notify_price_view_whatsapp: '0',
  notify_hesitating_whatsapp: '0',
  whatsapp_max_per_hour: '20',
};

const BOOL_KEYS = new Set([
  'night_alert_email', 'night_alert_whatsapp', 'night_human_email', 'night_human_whatsapp', 'night_answer_email', 'night_answer_whatsapp', 'enabled', 'auto_enabled', 'wa_prefill_enabled', 'ai_draft_enabled', 'ai_auto_enabled', 'ai_facts_enabled', 'ai_translate_enabled', 'quick_replies_enabled', 'voice_new_visitor', 'returning_greet_enabled',
  ...ALERT_KINDS.flatMap((k) => [`notify_${k}_sound`, `notify_${k}_email`, `notify_${k}_whatsapp`]),
]);
const INT_RANGES: Record<string, [number, number]> = {
  night_max_chat: [3, 50],
  night_max_total: [10, 500],
  day_wait: [0, 30],
  day_rush_hours: [1, 12],
  day_max_total: [5, 500],
  auto_delay_sec: [10, 600],
  hesitate_min: [1, 30],
  email_max_per_hour: [0, 60],
  whatsapp_max_per_hour: [1, 60],
};

let tablesReady = false;
export async function ensureLiveAssistTables(): Promise<void> {
  if (tablesReady) return;
  // Kollation explizit — die DB-Voreinstellung ist utf8mb4_0900_ai_ci, die übrigen
  // Tabellen aber utf8mb4_unicode_ci. Ohne das scheitern JOINs über session_id.
  await run(`
    CREATE TABLE IF NOT EXISTS live_messages (
      id INT NOT NULL AUTO_INCREMENT,
      session_id VARCHAR(64) NOT NULL,
      source VARCHAR(10) NOT NULL DEFAULT 'admin',
      template VARCHAR(40) DEFAULT NULL,
      body TEXT,
      promo_code VARCHAR(50) DEFAULT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      delivered_at DATETIME DEFAULT NULL,
      seen_at DATETIME DEFAULT NULL,
      action VARCHAR(20) DEFAULT NULL,
      action_at DATETIME DEFAULT NULL,
      PRIMARY KEY (id),
      INDEX idx_session (session_id),
      INDEX idx_created (created_at)
    ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS live_assist_settings (
      setting_key VARCHAR(64) NOT NULL,
      setting_value VARCHAR(500) NOT NULL,
      PRIMARY KEY (setting_key)
    ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS live_assist_alerts (
      id INT NOT NULL AUTO_INCREMENT,
      session_id VARCHAR(64) NOT NULL,
      kind VARCHAR(20) NOT NULL,
      detail VARCHAR(500) DEFAULT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      emailed_at DATETIME DEFAULT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_session_kind (session_id, kind),
      INDEX idx_created (created_at)
    ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  try { await run(`ALTER TABLE live_assist_alerts ADD COLUMN whatsapp_at DATETIME DEFAULT NULL`); } catch { /* existiert */ }
  // Bilder im Chat (beide Richtungen). In der DB statt auf der Platte: überlebt Deploys,
  // und der Chatverlauf bleibt samt Anhängen als Nachweis vollständig.
  await run(`
    CREATE TABLE IF NOT EXISTS live_chat_files (
      id INT NOT NULL AUTO_INCREMENT,
      session_id VARCHAR(64) NOT NULL,
      mime VARCHAR(50) NOT NULL,
      bytes INT NOT NULL,
      data MEDIUMBLOB NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      INDEX idx_session (session_id)
    ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  try { await run(`ALTER TABLE live_messages ADD COLUMN attachment_id INT DEFAULT NULL`); } catch { /* existiert */ }
  // Fahrtkarte (JSON, services/liveQuote.ts): der Kunde tippt darauf und sieht seine Fahrt fertig ausgefüllt
  try { await run(`ALTER TABLE live_messages ADD COLUMN trip TEXT DEFAULT NULL`); } catch { /* existiert */ }
  // Nachtassistent: je Kundennachricht höchstens eine Zeile (UNIQUE), auch im Probelauf. sent_id = gesendete Nachricht
  await run(`
    CREATE TABLE IF NOT EXISTS live_night_log (
      id INT NOT NULL AUTO_INCREMENT,
      session_id VARCHAR(64) NOT NULL,
      message_id INT NOT NULL,
      mode VARCHAR(10) NOT NULL,
      kind VARCHAR(12) NOT NULL DEFAULT 'pending',
      body TEXT,
      tr TEXT,
      note VARCHAR(300) DEFAULT NULL,
      trip TEXT,
      usd DECIMAL(8,5) NOT NULL DEFAULT 0,
      sent_id INT DEFAULT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_message (message_id),
      INDEX idx_session (session_id),
      INDEX idx_sent (sent_id),
      INDEX idx_created (created_at)
    ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  try { await run(`ALTER TABLE live_night_log ADD COLUMN shift VARCHAR(5) NOT NULL DEFAULT 'night'`); } catch { /* existiert */ }
  tablesReady = true;
}

export const CHAT_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
export const CHAT_MAX_BYTES = 4 * 1024 * 1024;

/** data:image/...;base64,... speichern → Datei-ID oder Fehlertext */
export async function saveChatImage(sessionId: string, dataUrl: unknown): Promise<number | string> {
  const m = /^data:([a-z/+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m || !CHAT_MIME.has(m[1])) return 'Nur Bilder (JPG, PNG, WebP, GIF)';
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > CHAT_MAX_BYTES) return 'Bild zu groß (max. 4 MB)';
  await ensureLiveAssistTables();
  const r = await run(`INSERT INTO live_chat_files (session_id, mime, bytes, data) VALUES (?, ?, ?, ?)`, [sessionId, m[1], buf.length, buf]);
  return r.insertId;
}

// Öffentliche Endpunkte (config/inbox) lesen die Einstellungen bei jedem Aufruf —
// kurz zwischenspeichern, damit nicht jeder Besucher alle 8 s eine DB-Abfrage auslöst.
let cache: { at: number; values: Record<string, string> } | null = null;
const CACHE_MS = 10_000;

export async function getLiveAssistSettings(): Promise<Record<string, string>> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.values;
  await ensureLiveAssistTables();
  const rows = await query<{ setting_key: string; setting_value: string }>(
    'SELECT setting_key, setting_value FROM live_assist_settings'
  );
  const values = { ...SETTING_DEFAULTS };
  for (const r of rows) {
    if (r.setting_key in SETTING_DEFAULTS) values[r.setting_key] = r.setting_value;
  }
  if (!rows.some((r) => r.setting_key === 'night_human_email')) values.night_human_email = values.night_alert_email; // bisher ein gemeinsamer Schalter
  cache = { at: Date.now(), values };
  return values;
}

/** Prüft und speichert Änderungen. Gibt eine Fehlermeldung zurück oder null. */
export async function saveLiveAssistSettings(updates: Record<string, unknown>): Promise<string | null> {
  const clean: [string, string][] = [];
  for (const [key, raw] of Object.entries(updates || {})) {
    if (!(key in SETTING_DEFAULTS)) continue;
    const value = String(raw ?? '').trim();
    if (BOOL_KEYS.has(key)) {
      if (value !== '0' && value !== '1') return `${key} must be 0 or 1`;
    } else if (key in INT_RANGES) {
      const n = parseInt(value, 10);
      const [min, max] = INT_RANGES[key];
      if (!Number.isFinite(n) || n < min || n > max) return `${key} must be between ${min} and ${max}`;
      clean.push([key, String(n)]);
      continue;
    } else if (key === 'busy_since') {
      continue;
    } else if (key === 'greet_key') {
      if (!(await greetings()).some((g) => g.key === value)) return 'Bu yazı bulunamadı';
    } else if (key === 'busy_until') {
      if (!/^(on|\d{1,11})$/.test(value)) return 'Geçersiz süre';
      if (value !== (await getLiveAssistSettings()).busy_until) clean.push(['busy_since', String(Math.floor(Date.now() / 1000))]);
    } else if (key === 'night_mode' || key === 'day_mode') {
      if (!['off', 'trial', 'live'].includes(value)) return 'Geçersiz mod';
    } else if (key === 'night_from' || key === 'night_to') {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return 'Saat 23:00 biçiminde olmalı';
      if (value === String(updates[key === 'night_from' ? 'night_to' : 'night_from'] ?? (await getLiveAssistSettings())[key === 'night_from' ? 'night_to' : 'night_from'])) return 'Başlangıç ve bitiş aynı olamaz';
    } else if (key === 'email_to') {
      if (value && !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(value)) return 'email_to is not a valid address';
    } else if (key === 'agent_name') {
      if (!value || value.length > 40) return 'agent_name must be 1-40 characters';
    }
    clean.push([key, value]);
  }
  await ensureLiveAssistTables();
  for (const [key, value] of clean) {
    await run(
      `INSERT INTO live_assist_settings (setting_key, setting_value) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
      [key, value]
    );
  }
  cache = null;
  return null;
}

/**
 * Aktuell einlösbare Aktionscodes — dieselben Bedingungen wie /promotions/has-active.
 * `apply_mode` fehlt in älteren DB-Kopien (z. B. munich_draft_test), daher der Fallback.
 */
export async function validCodePromos(code?: string): Promise<any[]> {
  const today = new Date().toISOString().split('T')[0];
  // kombinierbar = 0: Chat-Rabatte kommen nie zusätzlich zum Hin-/Rückfahrt-Rabatt
  // ("kein Rabatt auf Rabatt"); gegen Auto-Rabatte gilt serverseitig ohnehin der größere.
  const base = `SELECT id, code, type, value, end_date FROM promotions
     WHERE active = 1 AND start_date <= ? AND end_date >= ?
       AND (max_uses IS NULL OR used_count < max_uses)
       AND (kombinierbar IS NULL OR kombinierbar = 0)
       AND (personal IS NULL OR personal = 0)`;
  const codeFilter = code ? ' AND code = ?' : '';
  const params = code ? [today, today, code] : [today, today];
  try {
    return await query<any>(`${base} AND (apply_mode IS NULL OR apply_mode = 'code')${codeFilter} ORDER BY end_date ASC`, params);
  } catch (err: any) {
    if (!/Unknown column 'apply_mode'/.test(err.message || '')) throw err;
    return query<any>(`${base}${codeFilter} ORDER BY end_date ASC`, params);
  }
}

/** "Flughafen München → Freising · 86 € · 📱 · München" aus Pfad und price_shown. */
export function describeVisit(v: {
  path?: string | null; price_shown?: string | null; ua_device?: string | null;
  city?: string | null; country?: string | null; utm_source?: string | null; gclid?: string | null;
}): string {
  const parts: string[] = [];
  try {
    if (v.path) {
      const qs = new URLSearchParams(v.path.includes('?') ? v.path.slice(v.path.indexOf('?') + 1) : '');
      const short = (s: string | null) => (s || '').split(',')[0].trim();
      const pickup = short(qs.get('pickup'));
      const dropoff = short(qs.get('dropoff'));
      if (pickup || dropoff) parts.push(`${pickup || '?'} → ${dropoff || '?'}`);
      const date = qs.get('date');
      if (date) parts.push(`${date.split('-').reverse().join('.')}${qs.get('time') ? ` ${qs.get('time')}` : ''}`);
    }
  } catch { /* unlesbarer Pfad — ohne Strecke weiter */ }
  if (v.price_shown) {
    const [price, , vehicle] = v.price_shown.split('|');
    const p = Number(price);
    if (Number.isFinite(p) && p > 0) parts.push(`${(Math.ceil(p * 2) / 2).toFixed(2).replace('.', ',')} €${vehicle ? ` (${vehicle})` : ''}`);
  }
  if (v.ua_device) parts.push(v.ua_device === 'mobile' ? '📱 mobil' : v.ua_device === 'tablet' ? 'tablet' : '💻 masaüstü');
  if (v.city || v.country) parts.push(v.city || v.country || '');
  if (v.gclid || v.utm_source === 'google_ads') parts.push('Google Ads');
  return parts.filter(Boolean).join(' · ').slice(0, 500);
}

const KIND_SUBJECT: Record<AlertKind | 'night' | 'answered', string> = {
  answered: '🤖 Asistan müşteriye cevap verdi',
  night: '🤖 Asistan: müşterinin sana ihtiyacı var',
  chat: '💬 Ziyaretçi chat\'e yazdı',
  reaction: '💬 Ziyaretçi mesajına tepki verdi',
  price_view: '👀 Yeni ziyaretçi fiyat gördü',
  hesitating: '⏳ Ziyaretçi fiyat sayfasında kararsız',
};

const ACTION_LABEL: Record<string, string> = {
  whatsapp: "WhatsApp'a tıkladı",
  callback: 'geri arama istedi',
  book: "rezervasyona geçti",
};

/**
 * Alarm anlegen (einmal pro Besuch und Art) und ggf. E-Mail senden.
 * Gibt die neue ID zurück oder null, wenn es den Alarm schon gab.
 */
export async function createAlert(sessionId: string, kind: AlertKind, detail: string, opts: { skipEmail?: boolean; skipWhatsApp?: boolean; key?: string; quote?: string; visit?: string } = {}): Promise<number | null> {
  await ensureLiveAssistTables();
  // Chat-Alarme gibt es pro Nachricht: der Schlüssel "chat:<id>" umgeht das UNIQUE(session, kind).
  const result = await run(
    `INSERT IGNORE INTO live_assist_alerts (session_id, kind, detail) VALUES (?, ?, ?)`,
    [sessionId, opts.key || kind, detail.slice(0, 500)]
  );
  if (!result.affectedRows) return null;
  const id = result.insertId;

  const s = await getLiveAssistSettings();
  if (!opts.skipEmail && s[`notify_${kind}_email`] === '1') {
    sendAlertEmail(id, kind, detail, s).catch((err) => console.error('[live-assist] alert mail failed:', err.message));
  }
  if (!opts.skipWhatsApp && s[`notify_${kind}_whatsapp`] === '1') {
    const job = kind === 'chat' ? queueChatWhatsApp(sessionId, id, opts.quote || detail, opts.visit || '') : sendAlertWhatsApp(id, [KIND_SUBJECT[kind], detail]);
    job.catch((err) => console.error('[live-assist] alert WhatsApp failed:', err.message));
  }
  return id;
}

/** An die eigene Nummer (CallMeBot). Eilfahrten zählen nicht gegen die Stundengrenze */
export async function sendAlertWhatsApp(id: number | null, lines: string[], urgent = false): Promise<void> {
  if (!urgent) {
    const max = parseInt((await getLiveAssistSettings()).whatsapp_max_per_hour, 10) || 20;
    const [sent] = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM live_assist_alerts WHERE whatsapp_at >= NOW() - INTERVAL 1 HOUR`);
    if (Number(sent?.n || 0) >= max) { console.log(`[live-assist] WhatsApp-Limit (${max}/h) erreicht — Alarm ${id}`); return; }
  }
  if (id) await run(`UPDATE live_assist_alerts SET whatsapp_at = NOW() WHERE id = ?`, [id]);
  const { sendAdminWhatsApp } = await import('./notifications');
  const ok = await sendAdminWhatsApp(encodeURIComponent([...lines.filter(Boolean), `${SITE_URL}/admin?tab=live`].join('\n')));
  if (!ok) console.error('[live-assist] WhatsApp nicht angenommen, Alarm', id);
}

// Mehrere kurze Nachrichten hintereinander werden eine WhatsApp. Schreibt gerade ein Mensch mit dem Kunden,
// geht sie erst nach einer Minute ohne Antwort raus; ist schon geantwortet, gar nicht.
const waiting = new Map<string, { timer?: NodeJS.Timeout; since: number; quotes: string[] }>();
async function queueChatWhatsApp(sessionId: string, id: number, quote: string, visit: string): Promise<void> {
  const w = waiting.get(sessionId) || { since: Date.now(), quotes: [] };
  waiting.set(sessionId, w);
  w.quotes.push(quote);
  const [h] = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM live_messages WHERE session_id = ? AND source = 'admin' AND COALESCE(template, '') NOT IN ('ai', 'close') AND created_at >= NOW() - INTERVAL 5 MINUTE`, [sessionId]);
  if (waiting.get(sessionId) !== w) return; // inzwischen mitgeschickt
  clearTimeout(w.timer);
  w.timer = setTimeout(() => {
    waiting.delete(sessionId);
    void (async () => {
      const s = await getLiveAssistSettings();
      if (s.enabled !== '1' || s.notify_chat_whatsapp !== '1') return;
      const [last] = await query<{ source: string }>(
        `SELECT source FROM live_messages WHERE session_id = ? AND source IN ('admin', 'visitor') AND COALESCE(template, '') <> 'close' ORDER BY id DESC LIMIT 1`, [sessionId]);
      if (last?.source !== 'visitor') return;
      await sendAlertWhatsApp(id, ['💬 Müşteri canlı destekte yazdı', ...w.quotes.slice(-6), visit]);
    })().catch((err) => console.error('[live-assist] chat WhatsApp failed:', err.message));
  }, Math.max(1000, Math.min(Number(h?.n) ? 60_000 : 15_000, w.since + 90_000 - Date.now())));
}

export async function sendAlertEmail(id: number, kind: AlertKind | 'night' | 'answered', detail: string, s: Record<string, string>): Promise<void> {
  const max = parseInt(s.email_max_per_hour, 10) || 0;
  const [sent] = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM live_assist_alerts WHERE emailed_at >= NOW() - INTERVAL 1 HOUR`
  );
  if (Number(sent?.n || 0) >= max) {
    console.log(`[live-assist] Mail-Limit (${max}/h) erreicht — Alarm ${id} nur im Live-Tab`);
    return;
  }
  const to = s.email_to || ADMIN_EMAIL_DEFAULT;
  const subject = `${KIND_SUBJECT[kind]}${detail ? ` — ${detail.split(' · ')[0]}` : ''}`.slice(0, 180);
  if (!RESEND_API_KEY) {
    console.log(`[live-assist] RESEND_API_KEY fehlt — Mail an ${to} übersprungen: ${subject}`);
    return;
  }
  // Vor dem Senden markieren, damit ein paralleler Tick das Limit nicht überschreitet.
  await run(`UPDATE live_assist_alerts SET emailed_at = NOW() WHERE id = ?`, [id]);
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  await new Resend(RESEND_API_KEY).emails.send({
    from: `Flughafen-muenchen.TAXI <${FROM_EMAIL}>`,
    to,
    subject,
    html: `
      <div style="font-family:-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:20px;background:#f9fafb;">
        <div style="background:#fff;border-radius:12px;padding:20px;border-left:6px solid #16a34a;">
          <h1 style="margin:0 0 8px;font-size:18px;color:#111;">${KIND_SUBJECT[kind]}</h1>
          <p style="margin:0 0 16px;color:#374151;font-size:14px;">${esc(detail || '—')}</p>
          <a href="${SITE_URL}/admin" style="display:inline-block;background:#0c2d48;color:#fff;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:8px;">
            Live sekmesini aç →
          </a>
          <p style="margin:14px 0 0;font-size:11px;color:#9ca3af;">Bu bildirimleri Admin → Live → Canlı Asistan ayarlarından kapatabilirsin.</p>
        </div>
      </div>`,
  });
}

export function reactionDetail(action: string, visit: string): string {
  return [ACTION_LABEL[action] || action, visit].filter(Boolean).join(' · ');
}

// ── Anwesenheit: Admin "online", solange der Live-Tab offen ist ──────────────
// Nur im Speicher — ein Prozess, und nach einem Neustart meldet sich der Tab in 5 s wieder.
let adminSeenAt = 0;
export function markAdminOnline(): void { adminSeenAt = Date.now(); }
// 3 Min.: Chrome drosselt den Live-Tab im Hintergrund auf ~1 Abfrage/Minute
export function isAdminOnline(): boolean { return Date.now() - adminSeenAt < 180_000; }
