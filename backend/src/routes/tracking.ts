import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { query, run } from '../db';
import { authenticateAdmin, AuthRequest } from '../middleware/auth';
import { geoFromIp, getClientIp, isPrivateIp } from '../utils/ipGeo';
import { berlinMidnightUtcSql } from '../utils/berlinTime';
import { variantString } from '../utils/experiments';
import { partnerSite, partnerPath, PARTNER_HUMAN } from '../utils/partnerSite';
import { scoreLiveSessions, getConversionModel, trainConversionModel, modelSummary } from '../services/conversionModel';
import { pathDiscount } from '../services/liveQuote';
import { smartDecisions } from '../services/rabattAutopilot';

const router = Router();

// Lazy table initialization — runs once on first request, no-op afterwards.
let tablesReady = false;
async function ensureTables(): Promise<void> {
  if (tablesReady) return;
  await run(`
    CREATE TABLE IF NOT EXISTS visitor_sessions (
      id INT NOT NULL AUTO_INCREMENT,
      session_id VARCHAR(64) UNIQUE NOT NULL,
      visitor_id VARCHAR(64) NOT NULL,
      ip_hash VARCHAR(64),
      country VARCHAR(8),
      city VARCHAR(100),
      ua_browser VARCHAR(50),
      ua_os VARCHAR(50),
      ua_device VARCHAR(20),
      screen_w SMALLINT DEFAULT NULL,
      screen_h SMALLINT DEFAULT NULL,
      lang VARCHAR(20) DEFAULT NULL,
      is_bot TINYINT(1) NOT NULL DEFAULT 0,
      referrer VARCHAR(500),
      utm_source VARCHAR(100),
      utm_medium VARCHAR(100),
      utm_campaign VARCHAR(255),
      gclid VARCHAR(255),
      landing_page VARCHAR(500),
      first_seen DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      pageview_count INT NOT NULL DEFAULT 1,
      PRIMARY KEY (id),
      INDEX idx_last_seen (last_seen),
      INDEX idx_first_seen (first_seen),
      INDEX idx_visitor_id (visitor_id),
      INDEX idx_is_bot (is_bot)
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS visitor_pageviews (
      id INT NOT NULL AUTO_INCREMENT,
      session_id VARCHAR(64) NOT NULL,
      path VARCHAR(500) NOT NULL,
      title VARCHAR(255),
      viewed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      duration_sec INT DEFAULT NULL,
      PRIMARY KEY (id),
      INDEX idx_session_id (session_id),
      INDEX idx_viewed_at (viewed_at)
    )
  `);
  await run(`
    CREATE TABLE IF NOT EXISTS visitor_events (
      id INT NOT NULL AUTO_INCREMENT,
      session_id VARCHAR(64) NOT NULL,
      type VARCHAR(20) NOT NULL,
      path VARCHAR(500) NOT NULL,
      x_pct DECIMAL(6,3) DEFAULT NULL,
      y_pct DECIMAL(6,3) DEFAULT NULL,
      scroll_depth INT DEFAULT NULL,
      target VARCHAR(255) DEFAULT NULL,
      viewport_w INT DEFAULT NULL,
      viewport_h INT DEFAULT NULL,
      device VARCHAR(20) DEFAULT NULL,
      occurred_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      INDEX idx_path_type (path(100), type),
      INDEX idx_occurred_at (occurred_at),
      INDEX idx_session_id (session_id)
    )
  `);
  // Yarım kalan rezervasyonlar: müşterinin girdiği güzergâh + gördüğü fiyat.
  // KİŞİSEL VERİ YAZILMAZ (ad/telefon/e-posta yok) — amaç admin'in "hangi güzergâhlarda
  // kaybediyoruz" sorusunu görebilmesi. Oturum başına tek satır (session_id UNIQUE).
  await run(`
    CREATE TABLE IF NOT EXISTS booking_drafts (
      id INT NOT NULL AUTO_INCREMENT,
      session_id VARCHAR(64) NOT NULL UNIQUE,
      visitor_id VARCHAR(64) DEFAULT NULL,
      path VARCHAR(500) NOT NULL,
      pickup VARCHAR(255) NOT NULL,
      dropoff VARCHAR(255) NOT NULL,
      price DECIMAL(10,2) DEFAULT NULL,
      distance_km DECIMAL(10,2) DEFAULT NULL,
      vehicle VARCHAR(40) DEFAULT NULL,
      last_stage VARCHAR(20) DEFAULT NULL,
      saved_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      INDEX idx_saved_at (saved_at),
      INDEX idx_visitor_id (visitor_id)
    ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  // Collation'ı açıkça veriyoruz: bu proje tabloları utf8mb4_unicode_ci, ama MySQL 8'de
  // veritabanı varsayılanı utf8mb4_0900_ai_ci. Aksi halde session_id/visitor_id üzerinden
  // bookings/visitor_sessions ile JOIN "Illegal mix of collations" hatası verir.
  // (Tablo yanlış collation ile oluşmuşsa düzeltilir — idempotent.)
  try {
    await run(`ALTER TABLE booking_drafts CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } catch { /* yetki yok ya da zaten doğru */ }

  // Add columns if they don't exist yet (safe for existing installs)
  try { await run(`ALTER TABLE visitor_sessions ADD COLUMN city VARCHAR(100) AFTER country`); } catch {}
  try { await run(`ALTER TABLE visitor_sessions ADD COLUMN screen_w SMALLINT DEFAULT NULL AFTER ua_device`); } catch {}
  try { await run(`ALTER TABLE visitor_sessions ADD COLUMN screen_h SMALLINT DEFAULT NULL AFTER screen_w`); } catch {}
  try { await run(`ALTER TABLE visitor_sessions ADD COLUMN lang VARCHAR(20) DEFAULT NULL AFTER screen_h`); } catch {}
  try { await run(`ALTER TABLE visitor_sessions ADD COLUMN lat DECIMAL(9,6) DEFAULT NULL`); } catch {}
  try { await run(`ALTER TABLE visitor_sessions ADD COLUMN lng DECIMAL(9,6) DEFAULT NULL`); } catch {}
  try { await run(`ALTER TABLE visitor_pageviews ADD COLUMN load_time_ms INT DEFAULT NULL`); } catch {}
  // A/B variant assignment, frozen at session creation (INSERT-only, see /track/pageview
  // below) so a later change to the rollout percentage doesn't reshuffle an in-progress visit.
  try { await run(`ALTER TABLE visitor_sessions ADD COLUMN exp_variants VARCHAR(80) DEFAULT NULL`); } catch {}
  // Google Ads ValueTrack params from the account's Final-URL-Suffix (kw/mt/adg/net/cr) —
  // which keyword brought the click, so bookings can be attributed per keyword.
  for (const col of ['ads_keyword VARCHAR(255)', 'ads_matchtype VARCHAR(10)', 'ads_adgroup VARCHAR(40)', 'ads_network VARCHAR(10)', 'ads_creative VARCHAR(40)']) {
    try { await run(`ALTER TABLE visitor_sessions ADD COLUMN ${col} DEFAULT NULL`); } catch {}
  }
  // Partner site of the session (NULL = flughafen-muenchen.taxi itself) — see utils/partnerSite.ts
  try { await run(`ALTER TABLE visitor_sessions ADD COLUMN site VARCHAR(10) DEFAULT NULL`); } catch {}
  tablesReady = true;
}


// Daily-rotating salt for IP hashing — same IP gets same hash within a day,
// but changes daily. Prevents cross-day tracking. GDPR-friendly.
function getDailySalt(): string {
  const today = new Date().toISOString().slice(0, 10);
  return crypto.createHash('sha256').update(`muctaxi-${today}-salt`).digest('hex').slice(0, 16);
}

function hashIp(ip: string | undefined): string {
  if (!ip) return '';
  return crypto.createHash('sha256').update(ip + getDailySalt()).digest('hex').slice(0, 32);
}


const BOT_PATTERNS = /bot|crawler|spider|scanner|crawling|curl|wget|python-|java\/|go-http|ruby|axios|postman|headlesschrome|lighthouse|pagespeed|gtmetrix|slackbot|twitterbot|facebookexternalhit|whatsapp|telegrambot|linkedinbot|discordbot|preview|monitor|uptime|pingdom|statuscake|prerender|googlebot|bingbot|yandexbot|duckduckbot|baiduspider|applebot|metabot|meta-externalagent/i;

function detectBot(ua: string): boolean {
  if (!ua) return true;
  return BOT_PATTERNS.test(ua);
}

function parseUa(ua: string): { browser: string; os: string; device: string } {
  const u = ua.toLowerCase();
  let browser = 'other';
  if (u.includes('edg/')) browser = 'Edge';
  else if (u.includes('chrome/') && !u.includes('chromium')) browser = 'Chrome';
  else if (u.includes('safari/') && !u.includes('chrome')) browser = 'Safari';
  else if (u.includes('firefox/')) browser = 'Firefox';
  else if (u.includes('opera') || u.includes('opr/')) browser = 'Opera';

  let os = 'other';
  if (u.includes('windows')) os = 'Windows';
  else if (u.includes('android')) os = 'Android';
  else if (u.includes('iphone') || u.includes('ipad') || u.includes('ipod')) os = 'iOS';
  else if (u.includes('mac os')) os = 'macOS';
  else if (u.includes('linux')) os = 'Linux';

  let device = 'desktop';
  if (u.includes('mobile') || u.includes('iphone') || u.includes('android')) device = 'mobile';
  if (u.includes('tablet') || u.includes('ipad')) device = 'tablet';

  return { browser, os, device };
}

// Truncate strings to fit DB columns safely
function trunc(s: string | undefined | null, max: number): string | null {
  if (!s) return null;
  return s.length > max ? s.slice(0, max) : s;
}

/** ValueTrack params of the Final-URL-Suffix `kw={keyword}&mt={matchtype}&adg={adgroupid}&net={network}&cr={creative}`. */
export function adsParams(path: string) {
  let sp: URLSearchParams;
  try { sp = new URL(path, 'https://x').searchParams; } catch { sp = new URLSearchParams(); }
  const v = (k: string, max: number) => {
    const x = (sp.get(k) || '').trim();
    // An unfilled ValueTrack placeholder ("{keyword}") means the suffix is set but Google sent nothing.
    return x && !/^\{.*\}$/.test(x) ? x.slice(0, max) : null;
  };
  return { keyword: v('kw', 255)?.toLowerCase() ?? null, matchtype: v('mt', 10), adgroup: v('adg', 40), network: v('net', 10), creative: v('cr', 40) };
}

// POST /api/track/pageview
// Body: { session_id, visitor_id, path, title?, referrer?, utm_source?, utm_medium?, utm_campaign?, gclid? }
router.post('/track/pageview', async (req: Request, res: Response) => {
  try {
    await ensureTables();
    const site = partnerSite(req);
    const {
      session_id, visitor_id, title,
      referrer, utm_source, utm_medium, utm_campaign, gclid,
      screen_w, screen_h, lang, load_time_ms,
    } = req.body || {};
    const path = partnerPath(site, req.body?.path);

    if (!session_id || !visitor_id || !path) {
      res.status(400).json({ error: 'missing fields' });
      return;
    }

    const ua = (req.headers['user-agent'] as string) || '';
    const isBot = detectBot(ua) ? 1 : site ? PARTNER_HUMAN : 0;
    const { browser, os, device } = parseUa(ua);
    const ip = getClientIp(req);
    const ipHash = hashIp(ip);

    // Upsert session
    const existing = await query<{ id: number }>(
      `SELECT id FROM visitor_sessions WHERE session_id = ? LIMIT 1`,
      [session_id]
    );

    if (existing.length === 0) {
      const geo = isPrivateIp(ip) ? { country: '', city: '', lat: null, lng: null } : await geoFromIp(ip!);
      // Accept-Language header fallback if client didn't send
      const acceptLang = (req.headers['accept-language'] as string || '').split(',')[0].trim().slice(0, 20);
      const clientLang = lang ? trunc(lang, 20) : (acceptLang || null);

      // A/B variant, assigned once at session creation and frozen for the visit's
      // lifetime — never recomputed on later pageviews, so a mid-visit rollout change
      // can't reshuffle someone already in variant B. Server-computed only: trusting a
      // client-sent variant would let a visitor pick which checkout they see.
      const expRows = await query<{ setting_key: string; setting_value: string }>(
        "SELECT setting_key, setting_value FROM settings WHERE setting_key LIKE 'experiment_%'"
      );
      const expSettings: Record<string, string> = {};
      for (const row of expRows) expSettings[row.setting_key] = row.setting_value;
      const expVariants = variantString(visitor_id, expSettings) || null;

      const ads = adsParams(String(path));
      await run(
        `INSERT INTO visitor_sessions
          (session_id, visitor_id, ip_hash, country, city, lat, lng, ua_browser, ua_os, ua_device,
           screen_w, screen_h, lang, is_bot,
           referrer, utm_source, utm_medium, utm_campaign, gclid, landing_page, pageview_count, exp_variants,
           ads_keyword, ads_matchtype, ads_adgroup, ads_network, ads_creative, site)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
        [
          trunc(session_id, 64), trunc(visitor_id, 64), ipHash,
          geo.country, geo.city, geo.lat ?? null, geo.lng ?? null,
          browser, os, device,
          screen_w ? Number(screen_w) : null,
          screen_h ? Number(screen_h) : null,
          clientLang,
          isBot,
          trunc(referrer, 500), trunc(utm_source, 100), trunc(utm_medium, 100),
          trunc(utm_campaign, 255), trunc(gclid, 255), trunc(path, 500),
          expVariants,
          ads.keyword, ads.matchtype, ads.adgroup, ads.network, ads.creative,
          site,
        ]
      );
    } else {
      await run(
        `UPDATE visitor_sessions SET last_seen = NOW(), pageview_count = pageview_count + 1 WHERE session_id = ?`,
        [session_id]
      );
    }

    const loadMs = load_time_ms != null && Number.isFinite(Number(load_time_ms)) ? Number(load_time_ms) : null;
    await run(
      `INSERT INTO visitor_pageviews (session_id, path, title, load_time_ms) VALUES (?, ?, ?, ?)`,
      [trunc(session_id, 64), trunc(path, 500), trunc(title, 255), loadMs]
    );

    res.json({ ok: true });
  } catch (err: any) {
    console.error('pageview error:', err.message);
    res.status(500).json({ error: 'failed' });
  }
});

// POST /api/track/heartbeat — keeps session "alive" + measures page duration
// Body: { session_id, path }
router.post('/track/heartbeat', async (req: Request, res: Response) => {
  try {
    await ensureTables();
    const { session_id } = req.body || {};
    const path = partnerPath(partnerSite(req), req.body?.path);
    if (!session_id) {
      res.status(400).json({ error: 'missing session_id' });
      return;
    }

    await run(`UPDATE visitor_sessions SET last_seen = NOW() WHERE session_id = ?`, [session_id]);

    if (path) {
      // Update duration of the latest pageview for this session+path
      await run(
        `UPDATE visitor_pageviews
         SET duration_sec = TIMESTAMPDIFF(SECOND, viewed_at, NOW())
         WHERE session_id = ? AND path = ?
         ORDER BY id DESC LIMIT 1`,
        [session_id, path]
      );
    }

    res.json({ ok: true });
  } catch (err: any) {
    console.error('heartbeat error:', err.message);
    res.status(500).json({ error: 'failed' });
  }
});

// POST /api/track/event — clicks + scroll events (batched array)
// Body: { session_id, path, events: [{type, x_pct, y_pct, scroll_depth, target, viewport_w, viewport_h, device}] }
// Kabul edilen olay tipleri. Liste dışındakiler 'other' olarak yazılır — böylece
// visitor_events.type üzerinden yapılan huni/terk sorguları rastgele değerlerle kirlenmez.
const ALLOWED_EVENT_TYPES = new Set([
  // mevcut (VisitorTracker)
  'click', 'scroll', 'form_focus',
  // vazgeçme analizi (BookingFunnelTracker)
  'field_focus', 'field_error', 'js_error', 'api_error',
  'price_shown', 'call_click', 'tab_away', 'price_copy', 'address_unverified',
  // Rabatte → Arama talebi: araç kartında gösterilen otomatik indirim (tutar|kural)
  'discount_shown',
  // Smart Rabatt: Maus verlässt die Preisseite nach oben (Tab/Zurück)
  'exit_intent',
  // Cookie-Banner (CookieBanner): gezeigt (target = popup|bottom) und Wahl (target = all|necessary|custom|<style>)
  'consent_shown', 'consent',
]);

router.post('/track/event', async (req: Request, res: Response) => {
  try {
    await ensureTables();
    const { session_id, events } = req.body || {};
    const path = partnerPath(partnerSite(req), req.body?.path);
    if (!session_id || !path || !Array.isArray(events) || events.length === 0) {
      res.status(400).json({ error: 'missing fields' });
      return;
    }
    // Cap batch size to prevent abuse
    const batch = events.slice(0, 50);
    const values: any[] = [];
    const placeholders: string[] = [];
    for (const e of batch) {
      placeholders.push('(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      values.push(
        trunc(session_id, 64),
        ALLOWED_EVENT_TYPES.has(e.type) ? e.type : (e.type ? 'other' : 'click'),
        trunc(path, 500),
        e.x_pct != null ? Number(e.x_pct) : null,
        e.y_pct != null ? Number(e.y_pct) : null,
        e.scroll_depth != null ? Number(e.scroll_depth) : null,
        trunc(e.target, 255),
        e.viewport_w != null ? Number(e.viewport_w) : null,
        e.viewport_h != null ? Number(e.viewport_h) : null,
        trunc(e.device, 20),
      );
    }
    await run(
      `INSERT INTO visitor_events
        (session_id, type, path, x_pct, y_pct, scroll_depth, target, viewport_w, viewport_h, device)
       VALUES ${placeholders.join(', ')}`,
      values
    );
    // Also keep the session alive
    await run(`UPDATE visitor_sessions SET last_seen = NOW() WHERE session_id = ?`, [session_id]);
    res.json({ ok: true, count: batch.length });
  } catch (err: any) {
    console.error('track/event error:', err.message);
    res.status(500).json({ error: 'failed' });
  }
});

// POST /api/track/draft — yarım kalan rezervasyon taslağı (kişisel veri içermez)
router.post('/track/draft', async (req: Request, res: Response) => {
  try {
    await ensureTables();
    const { session_id, visitor_id, path, pickup, dropoff, price, distance_km, vehicle, last_stage } = req.body || {};
    if (!session_id || !pickup || !dropoff) {
      res.status(400).json({ error: 'missing fields' });
      return;
    }
    const num = (v: any) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    await run(
      `INSERT INTO booking_drafts
         (session_id, visitor_id, path, pickup, dropoff, price, distance_km, vehicle, last_stage)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         path = VALUES(path), pickup = VALUES(pickup), dropoff = VALUES(dropoff),
         price = COALESCE(VALUES(price), price),
         distance_km = COALESCE(VALUES(distance_km), distance_km),
         vehicle = COALESCE(VALUES(vehicle), vehicle),
         last_stage = VALUES(last_stage)`,
      [
        trunc(session_id, 64), trunc(visitor_id, 64) || null, trunc(path, 500) || '/',
        trunc(pickup, 255), trunc(dropoff, 255),
        num(price), num(distance_km), trunc(vehicle, 40) || null, trunc(last_stage, 20) || null,
      ]
    );
    res.json({ ok: true });
  } catch (err: any) {
    console.error('track/draft error:', err.message);
    res.status(500).json({ error: 'failed' });
  }
});

// GET /api/admin/booking-drafts — tamamlanmamış taslaklar
// Not: Bu listeye pazarlama e-postası göndermek için değil, admin görünürlüğü ve
// (telefon varsa) manuel geri arama için vardır — Almanya'da izinsiz e-posta riskli.
router.get('/admin/booking-drafts', authenticateAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureTables();
    const days = Math.min(Math.max(parseInt((req.query.days as string) || '7', 10) || 7, 1), 90);
    const rows = await query<any>(
      `SELECT d.*,
              TIMESTAMPDIFF(MINUTE, d.updated_at, NOW()) AS minutes_ago,
              s.ua_device, s.city, s.gclid, s.utm_campaign
         FROM booking_drafts d
         LEFT JOIN visitor_sessions s ON s.session_id = d.session_id
        WHERE d.saved_at >= NOW() - INTERVAL ${days} DAY
          AND NOT EXISTS (SELECT 1 FROM bookings b
                           WHERE b.status <> 'cancelled'
                             AND (b.session_id = d.session_id
                                  OR (d.visitor_id IS NOT NULL AND b.visitor_id = d.visitor_id
                                      AND b.created_at >= d.saved_at)))
        ORDER BY d.updated_at DESC
        LIMIT 200`
    );
    res.json({ days, drafts: rows });
  } catch (err: any) {
    console.error('booking-drafts error:', err.message);
    res.status(500).json({ error: 'failed', detail: err.message });
  }
});

// GET /api/visitor/context?visitor_id=... — öffentlich, für die Startseite.
//
// Liefert, wievielter Besuch das ist und ob dieses Gerät schon einmal gebucht hat.
// Serverseitig gezählt, damit die Anzeige (und später ein Rabatt) nicht über
// localStorage manipulierbar ist. Keine personenbezogenen Daten in der Antwort.
router.get('/visitor/context', async (req: Request, res: Response) => {
  try {
    await ensureTables();
    const visitorId = String(req.query.visitor_id || '').slice(0, 64);
    if (!visitorId) {
      res.json({ visit_no: null, has_booking: false });
      return;
    }
    const [row] = await query<{ visits: number; booked: number }>(
      `SELECT
         (SELECT COUNT(*) FROM visitor_sessions WHERE visitor_id = ? AND is_bot = 0) AS visits,
         (SELECT COUNT(*) FROM bookings WHERE visitor_id = ? AND status <> 'cancelled') AS booked`,
      [visitorId, visitorId]
    );
    res.json({
      visit_no: Number(row?.visits || 0),
      has_booking: Number(row?.booked || 0) > 0,
    });
  } catch (err: any) {
    // Nie blockieren: im Zweifel wie ein Erstbesucher behandeln
    res.json({ visit_no: null, has_booking: false });
  }
});

// GET /api/admin/heatmap-pages — pages with most click data
router.get('/admin/heatmap-pages', authenticateAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureTables();
    const range = (req.query.range as string) || '7d';
    const since = range === 'today' ? `'${berlinMidnightUtcSql(0)}'` :
                  range === '30d' ? `NOW() - INTERVAL 30 DAY` :
                  `NOW() - INTERVAL 7 DAY`;
    const pages = await query<any>(
      `SELECT
         SUBSTRING_INDEX(path, '?', 1) AS path,
         COUNT(*) AS clicks,
         COUNT(DISTINCT session_id) AS visitors
       FROM visitor_events
       WHERE type = 'click' AND occurred_at >= ${since}
       GROUP BY SUBSTRING_INDEX(path, '?', 1)
       ORDER BY clicks DESC
       LIMIT 30`
    );
    res.json({ range, pages });
  } catch (err: any) {
    res.status(500).json({ error: 'failed', detail: err.message });
  }
});

// GET /api/admin/heatmap?path=X&range=7d&device=all|mobile|desktop
router.get('/admin/heatmap', authenticateAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureTables();
    const path = (req.query.path as string) || '';
    const range = (req.query.range as string) || '7d';
    const device = (req.query.device as string) || 'all';
    if (!path) {
      res.status(400).json({ error: 'path required' });
      return;
    }
    const since = range === 'today' ? `'${berlinMidnightUtcSql(0)}'` :
                  range === '30d' ? `NOW() - INTERVAL 30 DAY` :
                  `NOW() - INTERVAL 7 DAY`;
    const params: any[] = [path];
    let deviceSql = '';
    if (device === 'mobile' || device === 'desktop' || device === 'tablet') {
      deviceSql = `AND device = ?`;
      params.push(device);
    }

    // Match both exact path and path with query params (e.g. / matches /?gclid=...)
    const clicks = await query<any>(
      `SELECT x_pct, y_pct, target, viewport_w, viewport_h, device, occurred_at
       FROM visitor_events
       WHERE type = 'click'
         AND SUBSTRING_INDEX(path, '?', 1) = ?
         AND occurred_at >= ${since} ${deviceSql}
       ORDER BY occurred_at DESC
       LIMIT 5000`,
      params
    );

    // Most clicked elements (target attribute)
    const topTargets = await query<any>(
      `SELECT target, COUNT(*) AS clicks
       FROM visitor_events
       WHERE type = 'click'
         AND SUBSTRING_INDEX(path, '?', 1) = ?
         AND target IS NOT NULL AND target != ''
         AND occurred_at >= ${since} ${deviceSql}
       GROUP BY target
       ORDER BY clicks DESC
       LIMIT 20`,
      params
    );

    // Scroll depth distribution
    const scrollBuckets = await query<any>(
      `SELECT
         CASE
           WHEN scroll_depth >= 100 THEN 100
           WHEN scroll_depth >= 75 THEN 75
           WHEN scroll_depth >= 50 THEN 50
           WHEN scroll_depth >= 25 THEN 25
           ELSE 0
         END AS bucket,
         COUNT(DISTINCT session_id) AS sessions
       FROM visitor_events
       WHERE type = 'scroll'
         AND SUBSTRING_INDEX(path, '?', 1) = ?
         AND occurred_at >= ${since} ${deviceSql}
       GROUP BY bucket
       ORDER BY bucket ASC`,
      params
    );

    res.json({ path, range, device, clicks, topTargets, scrollBuckets });
  } catch (err: any) {
    console.error('heatmap error:', err.message);
    res.status(500).json({ error: 'failed', detail: err.message });
  }
});

// GET /api/admin/live-visitors — returns sessions active in last 60s
router.get('/admin/live-visitors', authenticateAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureTables();
    const includeBots = req.query.bots === '1';
    // is_bot 2 = human on a partner site (fmt) — shown in Live, reported to the UI as 0 + site
    const botFilter = includeBots ? '' : `AND s.is_bot IN (0, ${PARTNER_HUMAN})`;

    const sessions = await query<any>(
      `SELECT
         s.session_id, s.visitor_id, s.ua_browser, s.ua_os, s.ua_device,
         s.screen_w, s.screen_h, s.lang,
         s.referrer, s.utm_source, s.utm_medium, s.utm_campaign, s.gclid,
         s.landing_page, s.first_seen, s.last_seen, s.pageview_count,
         IF(s.is_bot = ${PARTNER_HUMAN}, 0, s.is_bot) AS is_bot, s.site,
         s.country, s.city, s.lat, s.lng,
         TIMESTAMPDIFF(SECOND, s.first_seen, NOW()) AS session_seconds,
         TIMESTAMPDIFF(SECOND, s.last_seen, NOW()) AS idle_seconds,
         (SELECT path FROM visitor_pageviews
           WHERE session_id = s.session_id ORDER BY id DESC LIMIT 1) AS current_path,
         (SELECT title FROM visitor_pageviews
           WHERE session_id = s.session_id ORDER BY id DESC LIMIT 1) AS current_title,
         (SELECT COUNT(*) FROM visitor_sessions s2
           WHERE s2.visitor_id = s.visitor_id
             AND s2.first_seen < s.first_seen) AS prev_visits,
         (SELECT MAX(scroll_depth) FROM visitor_events
           WHERE session_id = s.session_id AND type = 'scroll') AS max_scroll,
         (SELECT GROUP_CONCAT(path ORDER BY id DESC SEPARATOR '|||') FROM (
           SELECT path, id FROM visitor_pageviews
           WHERE session_id = s.session_id ORDER BY id DESC LIMIT 5
         ) AS recent_pages) AS page_history,
         (SELECT COUNT(*) FROM visitor_events
           WHERE session_id = s.session_id AND type = 'click'
             AND (target LIKE '%buchen%' OR target LIKE '%Buchen%' OR target LIKE '%booking%')) AS booking_clicks,
         (SELECT COUNT(*) FROM visitor_events
           WHERE session_id = s.session_id AND type = 'click'
             AND (target LIKE '%preis%' OR target LIKE '%Preis%' OR target LIKE '%price%')) AS price_clicks,
         (SELECT COUNT(DISTINCT target) FROM visitor_events
           WHERE session_id = s.session_id AND type = 'form_focus') AS form_fields_touched,
         (SELECT GROUP_CONCAT(DISTINCT target ORDER BY target SEPARATOR ', ') FROM visitor_events
           WHERE session_id = s.session_id AND type = 'form_focus') AS form_fields_list,
         (SELECT COUNT(*) FROM visitor_events
           WHERE session_id = s.session_id AND type = 'click'
             AND (target LIKE '%Jetzt buchen%' OR target LIKE '%Weiter%' OR target LIKE '%submit%' OR target LIKE '%Anfrage%')) AS form_submit_clicks,
         (SELECT COUNT(*) FROM bookings b
           WHERE b.visitor_id = s.visitor_id) AS past_bookings_count,
         -- Booked during this visit (not just some time before): same session, or the same
         -- visitor after this session started. Drives the "Rezervasyon Yaptı" badge.
         (SELECT COUNT(*) FROM bookings b
           WHERE b.session_id = s.session_id
              OR (b.visitor_id = s.visitor_id AND b.created_at >= s.first_seen
                  AND b.created_at <= s.last_seen + INTERVAL 10 MINUTE)) AS session_bookings_count,
         (SELECT MAX(b.created_at) FROM bookings b
           WHERE b.visitor_id = s.visitor_id) AS last_booking_date,
         (SELECT b.pickup_address FROM bookings b
           WHERE b.visitor_id = s.visitor_id
           ORDER BY b.created_at DESC LIMIT 1) AS last_booking_pickup_address,
         (SELECT b.dropoff_address FROM bookings b
           WHERE b.visitor_id = s.visitor_id
           ORDER BY b.created_at DESC LIMIT 1) AS last_booking_dropoff_address,
         (SELECT b.pickup_datetime FROM bookings b
           WHERE b.visitor_id = s.visitor_id
           ORDER BY b.created_at DESC LIMIT 1) AS last_booking_datetime,
         (SELECT b.trip_type FROM bookings b
           WHERE b.visitor_id = s.visitor_id
           ORDER BY b.created_at DESC LIMIT 1) AS last_booking_trip_type,
         (SELECT b.return_datetime FROM bookings b
           WHERE b.visitor_id = s.visitor_id
           ORDER BY b.created_at DESC LIMIT 1) AS last_booking_return_datetime,
         (SELECT ROUND(AVG(load_time_ms)) FROM visitor_pageviews
           WHERE session_id = s.session_id AND load_time_ms IS NOT NULL) AS avg_load_ms
       FROM visitor_sessions s
       WHERE s.last_seen >= NOW() - INTERVAL 60 SECOND
         AND s.first_seen >= NOW() - INTERVAL 4 HOUR ${botFilter}
       ORDER BY s.last_seen DESC
       LIMIT 100`
    );

    // Returning customers: their earlier bookings, also those made from another device
    // (matched by e-mail / phone of the bookings this browser made).
    const histories = await customerHistories(
      sessions.filter((x: any) => Number(x.past_bookings_count) > 0).map((x: any) => x.visitor_id));
    for (const x of sessions as any[]) x.customer = histories.get(x.visitor_id) || null;

    // Kaufwahrscheinlichkeit je Besucher (services/conversionModel.ts). Fehler hier dürfen die
    // Live-Liste nie blockieren — dann eben ohne Prognose.
    try {
      // The model is trained on flughafen-muenchen.taxi visits only — no score for partner sites.
      const preds = await scoreLiveSessions(sessions.filter((x: any) => !x.is_bot && !x.site).map((x: any) => x.session_id));
      for (const x of sessions as any[]) x.prediction = preds.get(x.session_id) || null;
    } catch (e: any) {
      console.error('live prediction error:', e.message);
    }
    // Smart Rabatt: letzte Entscheidung je Sitzung
    try {
      const smart = await smartDecisions(sessions.filter((x: any) => !x.site).map((x: any) => x.session_id));
      for (const x of sessions as any[]) x.smart = smart.get(x.session_id) || null;
    } catch (e: any) {
      console.error('live smart decision error:', e.message);
    }
    // Automatischer Rabatt auf dem Formular: in der Adresse steht nur der volle Preis
    await Promise.all((sessions as any[]).filter((x) => !x.site && !x.is_bot && /\/buchen[^?]*\?/.test(x.current_path || '')).map(async (x) => {
      x.discount = await pathDiscount(x.session_id, new URLSearchParams(String(x.current_path).split('?')[1]));
    }));

    res.json({ count: sessions.length, sessions });
  } catch (err: any) {
    console.error('live-visitors error:', err.message);
    res.status(500).json({ error: 'failed' });
  }
});

// GET /api/admin/conversion-model — Modell-Info für die Live-Ansicht (Güte, Gewichte)
router.get('/admin/conversion-model', authenticateAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    const m = await getConversionModel();
    res.json({ model: m ? modelSummary(m) : null });
  } catch (err: any) {
    res.status(500).json({ error: 'failed', detail: err.message });
  }
});

// POST /api/admin/conversion-model/train — sofort neu trainieren (sonst nächtlich)
let training = false;
router.post('/admin/conversion-model/train', authenticateAdmin, async (_req: AuthRequest, res: Response) => {
  if (training) { res.status(409).json({ error: 'Training läuft bereits' }); return; }
  training = true;
  try {
    const m = await trainConversionModel();
    res.json({ model: modelSummary(m) });
  } catch (err: any) {
    res.status(500).json({ error: 'failed', detail: err.message });
  } finally {
    training = false;
  }
});

const HISTORY_COLS = `id, booking_number, visitor_id, name, phone, email, phone_e164, pickup_address, dropoff_address,
  pickup_datetime, return_datetime, trip_type, vehicle_type, passengers, price, payment_method, status, company_id,
  language, DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_utc`;

export async function customerHistories(visitorIds: string[]): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  const ids = Array.from(new Set(visitorIds.filter(Boolean)));
  if (!ids.length) return out;
  const own = await query<any>(`SELECT ${HISTORY_COLS} FROM bookings WHERE visitor_id IN (${ids.map(() => '?').join(',')})`, ids);
  const emails = Array.from(new Set(own.map((b) => String(b.email || '').trim().toLowerCase()).filter((e) => e.includes('@'))));
  const phones = Array.from(new Set(own.map((b) => b.phone_e164).filter(Boolean)));
  const related = emails.length || phones.length
    ? await query<any>(`SELECT ${HISTORY_COLS} FROM bookings WHERE ${[
        emails.length ? `LOWER(TRIM(email)) IN (${emails.map(() => '?').join(',')})` : '',
        phones.length ? `phone_e164 IN (${phones.map(() => '?').join(',')})` : '',
      ].filter(Boolean).join(' OR ')}`, [...emails, ...phones])
    : [];
  for (const vid of ids) {
    const mine = own.filter((b) => b.visitor_id === vid);
    const myEmails = new Set(mine.map((b) => String(b.email || '').trim().toLowerCase()).filter(Boolean));
    const myPhones = new Set(mine.map((b) => b.phone_e164).filter(Boolean));
    const all = new Map<number, any>();
    for (const b of [...mine, ...related.filter((r) => myEmails.has(String(r.email || '').trim().toLowerCase()) || (r.phone_e164 && myPhones.has(r.phone_e164)))]) {
      all.set(b.id, b);
    }
    const list = Array.from(all.values()).sort((a, b) => String(b.created_utc).localeCompare(String(a.created_utc)));
    if (!list.length) continue;
    const valid = list.filter((b) => b.status !== 'cancelled');
    const latest = list[0];
    out.set(vid, {
      name: latest.name,
      phone: latest.phone,
      email: latest.email,
      language: latest.language,
      count: valid.length,
      cancelled: list.length - valid.length,
      revenue: valid.reduce((sum, b) => sum + (Number(b.price) || 0), 0),
      first_booking: list[list.length - 1].created_utc,
      other_devices: list.length - mine.length,
      bookings: list.slice(0, 15).map((b) => ({
        id: b.id, booking_number: b.booking_number, created_utc: b.created_utc,
        pickup_address: b.pickup_address, dropoff_address: b.dropoff_address,
        pickup_datetime: b.pickup_datetime, return_datetime: b.return_datetime, trip_type: b.trip_type,
        vehicle_type: b.vehicle_type, passengers: b.passengers, price: Number(b.price) || 0,
        payment_method: b.payment_method, status: b.status, company: !!b.company_id,
      })),
    });
  }
  return out;
}

// GET /api/admin/activity-events — the "Canlı Olay Akışı" panel's history, for the
// current Berlin day. Deliberately NOT a write-time log (no cron writing rows as
// things happen): every event type here already has a natural timestamp on an
// existing table (first_seen, viewed_at, occurred_at, created_at), so the whole
// day's timeline is derived fresh on each read. That means it can't miss events
// from periods when no admin had the tab open, and there's nothing to keep running
// or to reset at midnight — "today" is just the WHERE clause.
// GET /api/admin/consent-stats?days=14 — Cookie-Banner je Darstellung (popup/bottom):
// wie viele haben was gewählt, wer ging ohne jeden Klick (<30 s), wer hat gebucht.
// Nur Sitzungen, in denen der Banner gezeigt wurde (Erstbesuch ohne gespeicherte Wahl).
router.get('/admin/consent-stats', authenticateAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureTables();
    const days = Math.min(90, Math.max(1, parseInt(String(req.query.days || '14'), 10) || 14));
    const rows = await query<any>(`
      SELECT x.style,
             COUNT(*) AS shown,
             SUM(x.choice = 'all') AS chose_all,
             SUM(x.choice = 'necessary') AS chose_necessary,
             SUM(x.choice = 'custom') AS chose_custom,
             SUM(x.choice IS NULL) AS no_choice,
             SUM(x.ads) AS ads,
             SUM(x.ads AND NOT x.clicked AND x.dur < 30) AS ads_left_fast,
             SUM(x.booked) AS booked
        FROM (
          SELECT
            (SELECT e.target FROM visitor_events e WHERE e.session_id = s.session_id AND e.type = 'consent_shown' ORDER BY e.id LIMIT 1) AS style,
            (SELECT SUBSTRING_INDEX(e.target, '|', 1) FROM visitor_events e WHERE e.session_id = s.session_id AND e.type = 'consent' ORDER BY e.id LIMIT 1) AS choice,
            ((s.gclid IS NOT NULL AND s.gclid <> '') OR s.utm_source = 'google_ads') AS ads,
            EXISTS (SELECT 1 FROM visitor_events e WHERE e.session_id = s.session_id AND e.type = 'click') AS clicked,
            TIMESTAMPDIFF(SECOND, s.first_seen, s.last_seen) AS dur,
            EXISTS (SELECT 1 FROM bookings b WHERE b.session_id = s.session_id) AS booked
          FROM visitor_sessions s
          WHERE s.first_seen >= NOW() - INTERVAL ? DAY AND s.is_bot = 0
            AND EXISTS (SELECT 1 FROM visitor_events e WHERE e.session_id = s.session_id AND e.type = 'consent_shown')
        ) x
       GROUP BY x.style`, [days]);
    const n = (v: unknown) => Number(v) || 0;
    res.json({
      days,
      styles: rows.filter((r) => r.style === 'popup' || r.style === 'bottom').map((r) => ({
        style: r.style, shown: n(r.shown), all: n(r.chose_all), necessary: n(r.chose_necessary), custom: n(r.chose_custom),
        none: n(r.no_choice), ads: n(r.ads), ads_left_fast: n(r.ads_left_fast), booked: n(r.booked),
      })),
    });
  } catch (err: any) {
    console.error('consent-stats error:', err.message);
    res.status(500).json({ error: 'failed' });
  }
});

router.get('/admin/activity-events', authenticateAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureTables();
    const today = berlinMidnightUtcSql(0);

    const newVisitors = await query<any>(
      `SELECT session_id, first_seen AS ts, city, country, referrer, utm_source, gclid, site
       FROM visitor_sessions
       WHERE is_bot IN (0, ${PARTNER_HUMAN}) AND first_seen >= ?`,
      [today]
    );

    // First time this session hit /ergebnisse or /buchen today — one row per
    // session (not one per pageview), matching what the live diff used to show.
    const priceViewed = await query<any>(
      `SELECT pv.session_id, MIN(pv.viewed_at) AS ts, s.city, s.country, s.referrer, s.utm_source, s.gclid
       FROM visitor_pageviews pv
       JOIN visitor_sessions s ON s.session_id = pv.session_id
       WHERE s.is_bot = 0 AND pv.viewed_at >= ? AND pv.path LIKE '%/ergebnisse%'
       GROUP BY pv.session_id`,
      [today]
    );

    const bookingStarted = await query<any>(
      `SELECT pv.session_id, MIN(pv.viewed_at) AS ts, s.city, s.country, s.referrer, s.utm_source, s.gclid
       FROM visitor_pageviews pv
       JOIN visitor_sessions s ON s.session_id = pv.session_id
       WHERE s.is_bot = 0 AND pv.viewed_at >= ? AND pv.path LIKE '%/buchen%'
       GROUP BY pv.session_id`,
      [today]
    );

    // Same click-target patterns as booking_clicks/form_submit_clicks in
    // /admin/live-visitors above — first submit-attempt click per session.
    const formSubmit = await query<any>(
      `SELECT ve.session_id, MIN(ve.occurred_at) AS ts, s.city, s.country, s.referrer, s.utm_source, s.gclid
       FROM visitor_events ve
       JOIN visitor_sessions s ON s.session_id = ve.session_id
       WHERE s.is_bot = 0 AND ve.occurred_at >= ? AND ve.type = 'click'
         AND (ve.target LIKE '%Jetzt buchen%' OR ve.target LIKE '%Weiter%' OR ve.target LIKE '%submit%' OR ve.target LIKE '%Anfrage%')
       GROUP BY ve.session_id`,
      [today]
    );

    // No table records "session ended" — a session only counts as left once it has
    // dropped out of the live 60s window, so a currently-active session (however
    // long it's been open) never shows here yet.
    const visitorLeft = await query<any>(
      `SELECT session_id, last_seen AS ts, city, country, referrer, utm_source, gclid, site,
         TIMESTAMPDIFF(SECOND, first_seen, last_seen) AS session_seconds
       FROM visitor_sessions
       WHERE is_bot IN (0, ${PARTNER_HUMAN}) AND last_seen >= ? AND TIMESTAMPDIFF(SECOND, last_seen, NOW()) > 60`,
      [today]
    );

    // City/country for a booking comes from the visitor's most recent tracked
    // session — bookings.visitor_id has no direct session_id of its own.
    const bookingsToday = await query<any>(
      `SELECT b.id, b.created_at AS ts, b.price,
         (SELECT s.city FROM visitor_sessions s WHERE s.visitor_id = b.visitor_id ORDER BY s.first_seen DESC LIMIT 1) AS city,
         (SELECT s.country FROM visitor_sessions s WHERE s.visitor_id = b.visitor_id ORDER BY s.first_seen DESC LIMIT 1) AS country
       FROM bookings b
       WHERE b.created_at >= ? AND b.status != 'cancelled' AND b.visitor_id IS NOT NULL AND b.visitor_id != ''
       ORDER BY b.created_at ASC`,
      [today]
    );

    const events: any[] = [];
    newVisitors.forEach((r: any) => events.push({ type: 'new_visitor', ...r }));
    priceViewed.forEach((r: any) => events.push({ type: 'price_viewed', ...r }));
    bookingStarted.forEach((r: any) => events.push({ type: 'booking_started', ...r }));
    formSubmit.forEach((r: any) => events.push({ type: 'form_submit', ...r }));
    visitorLeft.forEach((r: any) => events.push({ type: 'visitor_left', ...r }));

    // Milestone crossings (1st, 2nd, 5th, ... booking of the day) fall out of the
    // same chronological pass — same numbers the KPI-strip celebration uses.
    const MILESTONES = [1, 2, 5, 10, 15, 20, 25, 30, 50];
    let runningRevenue = 0;
    bookingsToday.forEach((b: any, idx: number) => {
      const position = idx + 1;
      runningRevenue += Number(b.price) || 0;
      events.push({ type: 'booking_completed', ts: b.ts, city: b.city, country: b.country });
      if (MILESTONES.includes(position)) {
        events.push({ type: 'milestone', ts: b.ts, milestone: position, revenue: runningRevenue });
      }
    });

    events.sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime());

    res.json({ events: events.slice(0, 500) });
  } catch (err: any) {
    console.error('activity-events error:', err.message);
    res.status(500).json({ error: 'failed', detail: err.message });
  }
});

// GET /api/admin/visitor-stats?range=today|7d|30d
router.get('/admin/visitor-stats', authenticateAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureTables();
    const range = (req.query.range as string) || 'today';
    let intervalSql = '1 DAY';
    if (range === '7d') intervalSql = '7 DAY';
    else if (range === '30d') intervalSql = '30 DAY';

    const since = range === 'today'
      ? `'${berlinMidnightUtcSql(0)}'`
      : `NOW() - INTERVAL ${intervalSql}`;

    const [totals] = await query<any>(
      `SELECT
         COUNT(*) AS total_sessions,
         COUNT(DISTINCT visitor_id) AS unique_visitors,
         SUM(pageview_count) AS total_pageviews,
         SUM(CASE WHEN pageview_count = 1 THEN 1 ELSE 0 END) AS bounces
       FROM visitor_sessions
       WHERE is_bot = 0 AND first_seen >= ${since}`
    );

    const topPages = await query<any>(
      `SELECT path, COUNT(*) AS views
       FROM visitor_pageviews pv
       JOIN visitor_sessions s ON s.session_id = pv.session_id
       WHERE s.is_bot = 0 AND pv.viewed_at >= ${since}
       GROUP BY path
       ORDER BY views DESC
       LIMIT 15`
    );

    const sources = await query<any>(
      `SELECT
         CASE
           WHEN gclid IS NOT NULL AND gclid != '' THEN 'Google Ads'
           WHEN utm_source IS NOT NULL AND utm_source != '' THEN utm_source
           WHEN referrer LIKE '%google.%' THEN 'Google (organic)'
           WHEN referrer LIKE '%bing.%' THEN 'Bing'
           WHEN referrer LIKE '%duckduckgo.%' THEN 'DuckDuckGo'
           WHEN referrer LIKE '%facebook.%' OR referrer LIKE '%instagram.%' THEN 'Social'
           WHEN referrer IS NULL OR referrer = '' THEN 'Direct'
           ELSE 'Referral'
         END AS source,
         COUNT(*) AS sessions
       FROM visitor_sessions
       WHERE is_bot = 0 AND first_seen >= ${since}
       GROUP BY source
       ORDER BY sessions DESC`
    );

    const devices = await query<any>(
      `SELECT ua_device AS device, COUNT(*) AS sessions
       FROM visitor_sessions
       WHERE is_bot = 0 AND first_seen >= ${since}
       GROUP BY ua_device
       ORDER BY sessions DESC`
    );

    // Länderverteilung: Besucher + Web-Buchungen je Land. Buchungen laufen wie im Funnel
    // über bookings.session_id (source='web'), damit die Zahlen zusammenpassen.
    const countries = await query<any>(
      `SELECT v.country, v.visitors, v.sessions, COALESCE(bk.bookings, 0) AS bookings
       FROM (
         SELECT COALESCE(NULLIF(country, ''), '??') AS country,
                COUNT(DISTINCT visitor_id) AS visitors, COUNT(*) AS sessions
         FROM visitor_sessions
         WHERE is_bot = 0 AND first_seen >= ${since}
         GROUP BY COALESCE(NULLIF(country, ''), '??')
       ) v
       LEFT JOIN (
         SELECT COALESCE(NULLIF(s2.country, ''), '??') AS country, COUNT(*) AS bookings
         FROM bookings b
         JOIN visitor_sessions s2 ON s2.session_id = b.session_id
         WHERE b.status != 'cancelled' AND b.source = 'web'
           AND s2.is_bot = 0 AND s2.first_seen >= ${since}
         GROUP BY COALESCE(NULLIF(s2.country, ''), '??')
       ) bk ON bk.country = v.country
       ORDER BY v.visitors DESC
       LIMIT 20`
    );

    const hourly = await query<any>(
      `SELECT
         DATE_FORMAT(first_seen, '%Y-%m-%d %H:00') AS hour,
         COUNT(*) AS sessions
       FROM visitor_sessions
       WHERE is_bot = 0 AND first_seen >= ${since}
       GROUP BY hour
       ORDER BY hour ASC`
    );

    // Conversion funnel
    const [funnel] = await query<any>(
      `SELECT
         COUNT(DISTINCT s.session_id) AS visited,
         COUNT(DISTINCT CASE WHEN pv.path LIKE '%/ergebnisse%' THEN s.session_id END) AS saw_prices,
         COUNT(DISTINCT CASE WHEN pv.path LIKE '%/buchen%' THEN s.session_id END) AS started_booking
       FROM visitor_sessions s
       LEFT JOIN visitor_pageviews pv ON pv.session_id = s.session_id
       WHERE s.is_bot = 0 AND s.first_seen >= ${since}`
    );

    // Last funnel step, done as an EXISTS correlated subquery rather than joining
    // bookings onto the pageview LEFT JOIN above — that join would multiply pageview
    // rows per session and inflate saw_prices/started_booking too.
    //
    // `web_bookings` counts only bookings created through the public site with a
    // session_id that matches a session in this range (source='web') — this is the
    // real funnel conversion. `all_bookings` is the previous plain COUNT(*), kept
    // alongside it so the admin can see how much of the old number was inflated by
    // admin-created, B2B-portal and calendar-imported bookings. Both exclude
    // cancelled bookings to match the Dashboard's "Heute"/"Diese Woche" counters.
    const [bookingCounts] = await query<any>(
      `SELECT
         SUM(CASE WHEN b.status != 'cancelled' THEN 1 ELSE 0 END) AS all_bookings,
         SUM(CASE WHEN b.status != 'cancelled' AND b.source = 'web'
                    AND EXISTS (
                      SELECT 1 FROM visitor_sessions s
                      WHERE s.session_id = b.session_id AND s.is_bot = 0 AND s.first_seen >= ${since}
                    )
                  THEN 1 ELSE 0 END) AS web_bookings
       FROM bookings b
       WHERE b.created_at >= ${since}`
    );

    res.json({
      range,
      totals: totals || { total_sessions: 0, unique_visitors: 0, total_pageviews: 0, bounces: 0 },
      topPages,
      sources,
      devices,
      countries,
      hourly,
      funnel: {
        ...(funnel || {}),
        bookings: bookingCounts?.web_bookings || 0,
        all_bookings: bookingCounts?.all_bookings || 0,
      },
    });
  } catch (err: any) {
    console.error('visitor-stats error:', err.message);
    res.status(500).json({ error: 'failed', detail: err.message });
  }
});

// GET /api/admin/session/:id — details for a single session (timeline)
router.get('/admin/session/:id', authenticateAdmin, async (req: AuthRequest, res: Response) => {
  try {
    await ensureTables();
    const sessionId = req.params.id;
    const [session] = await query<any>(
      `SELECT * FROM visitor_sessions WHERE session_id = ? LIMIT 1`,
      [sessionId]
    );
    if (!session) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    if (Number(session.is_bot) === PARTNER_HUMAN) session.is_bot = 0; // partner-site human, see utils/partnerSite.ts
    const pageviews = await query<any>(
      `SELECT path, title, viewed_at, duration_sec FROM visitor_pageviews
       WHERE session_id = ? ORDER BY id ASC`,
      [sessionId]
    );
    res.json({ session, pageviews });
  } catch (err: any) {
    res.status(500).json({ error: 'failed' });
  }
});

export default router;
