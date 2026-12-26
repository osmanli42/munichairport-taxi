// Live-Tab, neue Ansicht: Besucher des Tages, ein Besuch im Detail und Auswertung mit Vorzeitraum. Nur Lesen.
// Die Liste „gerade online“ kommt weiter aus GET /api/admin/live-visitors (routes/tracking.ts).
import { query } from '../db';
import { berlinMidnightUtcSql } from '../utils/berlinTime';
import { FMT_PATH_PREFIX, PARTNER_HUMAN } from '../utils/partnerSite';
import { formPrice, pathDiscount, returnDiscounts, VisitorDiscount } from './liveQuote';
import { Act, kindOf, lastAct } from './liveSteps';

const HUMAN = `s.is_bot IN (0, ${PARTNER_HUMAN})`;
const utc = (col: string, as: string) => `DATE_FORMAT(${col}, '%Y-%m-%dT%H:%i:%sZ') AS ${as}`;
const up50 = (n: number) => Math.ceil(n * 2) / 2; // Preise werden überall auf 50 Cent aufgerundet gezeigt

const BERLIN = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
/** UTC-Zeitpunkt → Berliner Wanduhr 'YYYY-MM-DDTHH:mm' */
const berlin = (iso: string) => BERLIN.format(new Date(iso)).replace(' ', 'T');

// ---- Fahrt aus der Adresszeile ------------------------------------------------------------

export type Trip = {
  pickup: string; dropoff: string; via: string | null; date: string | null; time: string | null;
  roundtrip: boolean; return_date: string | null; return_time: string | null;
  passengers: number | null; km: number | null; minutes: number | null; vehicle: string | null; price: number | null;
};

export function tripOf(path: string | null | undefined, off: Record<string, number>): Trip | null {
  const p = String(path || ''), i = p.indexOf('?');
  if (i < 0 || !/\/(ergebnisse|buchen|anfrage)/.test(p.slice(0, i))) return null;
  const q = new URLSearchParams(p.slice(i + 1));
  const pickup = q.get('pickup') || q.get('from') || '', dropoff = q.get('dropoff') || q.get('to') || '';
  if (!pickup || !dropoff) return null;
  const num = (k: string) => { const n = Number(q.get(k)); return Number.isFinite(n) && n > 0 ? n : null; };
  const date = q.get('date');
  return {
    pickup, dropoff, via: q.get('zwischenstopp_address') || null,
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null, time: q.get('time'),
    roundtrip: q.get('trip_type') === 'roundtrip', return_date: q.get('return_date'), return_time: q.get('return_time'),
    passengers: num('passengers'), km: num('distance_km'), minutes: num('duration'), vehicle: q.get('vehicle'), price: formPrice(q, off),
  };
}

/** price_shown = "preis|km|fahrzeug" */
function shownPrice(target: string | null): { price: number; km: number | null; vehicle: string | null } | null {
  const [p, km, vehicle] = String(target || '').split('|'), n = Number(p);
  return Number.isFinite(n) && n > 0 ? { price: up50(n), km: Number(km) || null, vehicle: vehicle || null } : null;
}

type Origin = { gclid?: string | null; utm_source?: string | null; utm_medium?: string | null; referrer?: string | null };
/** Gleiche Namen wie sourceOf() in frontend/src/components/live/board/model.ts */
export function sourceOf(s: Origin): string {
  if (s.gclid || s.utm_source === 'google_ads' || ['cpc', 'ppc', 'paid'].includes(String(s.utm_medium || '').toLowerCase())) return 'Google Ads';
  if (s.utm_source) return /chatgpt|openai/i.test(s.utm_source) ? 'ChatGPT' : s.utm_source;
  const r = String(s.referrer || '');
  if (!r) return 'Direkt';
  if (/google\./i.test(r)) return 'Google';
  if (/bing\./i.test(r)) return 'Bing';
  if (/duckduckgo\./i.test(r)) return 'DuckDuckGo';
  if (/chatgpt|openai/i.test(r)) return 'ChatGPT';
  if (/facebook|instagram/i.test(r)) return 'Social';
  return 'Diğer site';
}

// ---- Besuche ---------------------------------------------------------------------------------

const SIGNALS = ['click', 'price_shown', 'form_focus', 'field_focus', 'field_error', 'js_error', 'api_error', 'call_click', 'tab_away', 'price_copy'];

export type Visit = {
  session_id: string; visitor_id: string; device: string | null; browser: string | null; country: string | null; city: string | null; lat: number | null; lng: number | null;
  source: string; keyword: string | null; campaign: string | null; site: string | null; landing: string | null;
  started: string; ended: string; seconds: number; idle: number; pages: number; last_path: string | null;
  /** 1 angesehen · 2 Preise · 3 Formular · 4 gebucht */
  stage: 1 | 2 | 3 | 4; trip: Trip | null; price: number | null;
  form_errors: number; tech_errors: number; calls: number; compare: number; fields: number; chat: number;
  prev_visits: number; past_bookings: number; recorded: boolean;
  /** letzte Tätigkeit auf der letzten Seite */
  act: Act | null;
  booking: { id: number; number: string; price: number; status: string; created: string } | null;
};
type Scope = { since: string } | { id: string };

async function loadVisits(scope: Scope): Promise<Visit[]> {
  const one = 'id' in scope, arg = [one ? scope.id : scope.since];
  const where = one ? 's.session_id = ?' : `${HUMAN} AND s.first_seen >= ?`;
  const sessions = await query<any>(
    `SELECT s.session_id, s.visitor_id, s.ua_device, s.ua_browser, s.country, s.city, s.lat, s.lng, s.referrer, s.utm_source, s.utm_medium, s.utm_campaign, s.gclid,
            s.ads_keyword, s.site, s.landing_page, s.pageview_count, ${utc('s.first_seen', 'started')}, ${utc('s.last_seen', 'ended')},
            TIMESTAMPDIFF(SECOND, s.first_seen, s.last_seen) AS seconds, TIMESTAMPDIFF(SECOND, s.last_seen, NOW()) AS idle,
            (SELECT COUNT(*) FROM visitor_sessions p WHERE p.visitor_id = s.visitor_id AND p.first_seen < s.first_seen) AS prev_visits,
            (SELECT COUNT(*) FROM bookings b WHERE b.visitor_id = s.visitor_id AND b.created_at < s.first_seen AND b.status <> 'cancelled') AS past_bookings
       FROM visitor_sessions s WHERE ${where} ORDER BY s.first_seen DESC LIMIT 600`, arg);
  if (!sessions.length) return [];
  const ids = sessions.map((s) => s.session_id), ph = ids.map(() => '?').join(','), visitors = Array.from(new Set(sessions.map((s) => s.visitor_id).filter(Boolean)));

  const [off, views, events, bookings, chats, records] = await Promise.all([
    returnDiscounts(),
    query<any>(`SELECT session_id, path, ${utc('viewed_at', 'ts')} FROM visitor_pageviews WHERE session_id IN (${ph}) ORDER BY id`, ids),
    query<any>(`SELECT session_id, type, target, path, ${utc('occurred_at', 'ts')} FROM visitor_events WHERE session_id IN (${ph}) AND type IN (${SIGNALS.map((t) => `'${t}'`).join(',')}) ORDER BY id`, ids),
    query<any>(
      `SELECT id, booking_number, session_id, visitor_id, price, status, ${utc('created_at', 'created')} FROM bookings
        WHERE session_id IN (${ph})${visitors.length ? ` OR visitor_id IN (${visitors.map(() => '?').join(',')})` : ''} ORDER BY id`, [...ids, ...visitors]),
    optional(() => query<any>(`SELECT session_id, COUNT(*) AS n FROM live_messages WHERE source = 'visitor' AND session_id IN (${ph}) GROUP BY session_id`, ids)),
    optional(() => query<any>(`SELECT DISTINCT session_id FROM session_recordings WHERE session_id IN (${ph})`, ids)),
  ]);

  const group = (rows: any[]) => { const m = new Map<string, any[]>(); for (const r of rows) { const l = m.get(r.session_id); if (l) l.push(r); else m.set(r.session_id, [r]); } return m; };
  const viewsOf = group(views), eventsOf = group(events), chatOf = new Map(chats.map((c) => [c.session_id, Number(c.n)])), recorded = new Set(records.map((r) => r.session_id));

  return sessions.map((s): Visit => {
    const views = viewsOf.get(s.session_id) || [], paths: string[] = views.map((v) => v.path), ev = eventsOf.get(s.session_id) || [];
    const count = (...types: string[]) => ev.filter((e) => types.includes(e.type)).length;
    // Buchung aus genau diesem Besuch: gleiche Sitzung, sonst gleiches Gerät während des Besuchs (wie in /admin/live-visitors)
    const until = Date.parse(s.ended) + 10 * 60_000;
    const booked = bookings.filter((b) => b.session_id === s.session_id || (b.visitor_id && b.visitor_id === s.visitor_id && b.created >= s.started && Date.parse(b.created) <= until)).pop();
    const last = [...paths].reverse();
    const trip = last.map((p) => tripOf(p, off)).find(Boolean) || null, shown = [...ev].reverse().map((e) => (e.type === 'price_shown' ? shownPrice(e.target) : null)).find(Boolean) || null;
    const form = paths.some((p) => /\/buchen/.test(p) || (s.site === 'fmt' && /\/anfrage/.test(p))), prices = paths.some((p) => /\/ergebnisse/.test(p));
    return {
      session_id: s.session_id, visitor_id: s.visitor_id, device: s.ua_device, browser: s.ua_browser, country: s.country, city: s.city,
      lat: s.lat != null ? Number(s.lat) : null, lng: s.lng != null ? Number(s.lng) : null,
      source: sourceOf(s), keyword: s.ads_keyword || null, campaign: s.utm_campaign || null, site: s.site || null, landing: s.landing_page,
      started: s.started, ended: s.ended, seconds: Math.max(0, Number(s.seconds) || 0), idle: Math.max(0, Number(s.idle) || 0), pages: Number(s.pageview_count) || paths.length, last_path: last[0] || s.landing_page || null,
      stage: booked ? 4 : form ? 3 : prices ? 2 : 1, trip: trip ? { ...trip, km: trip.km ?? shown?.km ?? null, vehicle: trip.vehicle ?? null } : null, price: trip?.price ?? (trip?.km && shown?.km && Math.abs(trip.km - shown.km) > 0.05 ? null : shown?.price) ?? null, // nie der Preis der vorigen Strecke neben der neuen
      form_errors: count('field_error'), tech_errors: count('js_error', 'api_error'), calls: count('call_click'), compare: count('tab_away', 'price_copy'),
      fields: formFields(ev), act: lastAct(ev, views[views.length - 1] || null),
      chat: chatOf.get(s.session_id) || 0, prev_visits: Number(s.prev_visits) || 0, past_bookings: Number(s.past_bookings) || 0, recorded: recorded.has(s.session_id),
      booking: booked ? { id: booked.id, number: booked.booking_number, price: Number(booked.price) || 0, status: booked.status, created: booked.created } : null,
    };
  });
}
/** Felder im Buchungsformular; die Adresssuche auf den anderen Seiten zählt nicht. Dasselbe Feld meldet sich als field_focus (Name) und form_focus (Platzhalter). */
function formFields(events: any[]): number {
  const inForm = events.filter((e) => /\/(buchen|anfrage)/.test(e.path || '')), of = (type: string) => new Set(inForm.filter((e) => e.type === type).map((e) => e.target)).size;
  return of('field_focus') || of('form_focus');
}
/** Chat und Aufzeichnung sind Beiwerk: fehlt die Tabelle noch, bleibt die Liste trotzdem ganz. */
async function optional(load: () => Promise<any[]>): Promise<any[]> {
  try { return await load(); } catch (e: any) { console.error('[live-board]', e.message); return []; }
}

// ---- Heute, mit gestern zur selben Uhrzeit --------------------------------------------------

type Count = { visitors: number; prices: number; form: number; bookings: number; revenue: number };
async function countUntilNow(day: number): Promise<Count> {
  const range = [berlinMidnightUtcSql(day)];
  const [v] = await query<any>(
    `SELECT COUNT(*) AS visitors, SUM(x.prices) AS prices, SUM(x.form) AS form FROM (
       SELECT s.session_id, COALESCE(MAX(pv.path LIKE '%/ergebnisse%'), 0) AS prices, COALESCE(MAX(pv.path LIKE '%/buchen%'), 0) AS form
         FROM visitor_sessions s LEFT JOIN visitor_pageviews pv ON pv.session_id = s.session_id
        WHERE ${HUMAN} AND s.first_seen >= ? AND s.first_seen < NOW() - INTERVAL ${-day} DAY GROUP BY s.session_id) x`, range);
  const [b] = await query<any>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(price), 0) AS revenue FROM bookings
      WHERE source = 'web' AND status <> 'cancelled' AND created_at >= ? AND created_at < NOW() - INTERVAL ${-day} DAY`, range);
  return { visitors: Number(v?.visitors) || 0, prices: Number(v?.prices) || 0, form: Number(v?.form) || 0, bookings: Number(b?.n) || 0, revenue: Number(b?.revenue) || 0 };
}

let typicalCache: { day: string; hours: number[]; days: number } | null = null;
/** Besucher je Stunde an einem gewöhnlichen Tag: Schnitt der letzten 28 Tage */
async function typicalHours(): Promise<{ hours: number[]; days: number }> {
  const today = berlinMidnightUtcSql(0);
  if (typicalCache?.day === today) return typicalCache;
  const rows = await query<any>(
    `SELECT DATE_FORMAT(s.first_seen, '%Y-%m-%dT%H:00:00Z') AS h, COUNT(*) AS n FROM visitor_sessions s WHERE ${HUMAN} AND s.first_seen >= ? AND s.first_seen < ? GROUP BY h`, [berlinMidnightUtcSql(-28), today]);
  const hours = Array<number>(24).fill(0), days = new Set<string>();
  for (const r of rows) { const w = berlin(r.h); days.add(w.slice(0, 10)); hours[Number(w.slice(11, 13))] += Number(r.n); }
  typicalCache = { day: today, hours: hours.map((n) => Math.round((n / Math.max(1, days.size)) * 10) / 10), days: days.size };
  return typicalCache;
}

export async function liveToday() {
  const [visits, web, yesterday, typical, off] = await Promise.all([loadVisits({ since: berlinMidnightUtcSql(0) }), countUntilNow(0), countUntilNow(-1), typicalHours(), returnDiscounts()]);
  const hours = Array.from({ length: 24 }, () => ({ visitors: 0, bookings: 0 }));
  for (const v of visits) {
    hours[Number(berlin(v.started).slice(11, 13))].visitors++;
    if (v.booking && v.booking.status !== 'cancelled') hours[Number(berlin(v.booking.created).slice(11, 13))].bookings++;
  }
  return { visits, today: web, yesterday, hours, typical: typical.hours, typical_days: typical.days, return_discount: off };
}

// ---- Ein Besuch im Detail ---------------------------------------------------------------------

export async function liveVisit(id: string) {
  const [visit] = await loadVisits({ id });
  if (!visit) return null;
  const [[extra], views, events, [scroll], earlier, callbacks] = await Promise.all([
    query<any>(`SELECT ua_os, lang, screen_w, screen_h, referrer, ads_matchtype FROM visitor_sessions WHERE session_id = ?`, [id]),
    query<any>(`SELECT path, title, load_time_ms, ${utc('viewed_at', 'ts')} FROM visitor_pageviews WHERE session_id = ? ORDER BY id LIMIT 200`, [id]),
    query<any>(`SELECT type, target, path, ${utc('occurred_at', 'ts')} FROM visitor_events WHERE session_id = ? AND type <> 'scroll' ORDER BY id LIMIT 600`, [id]),
    query<any>(`SELECT MAX(scroll_depth) AS depth FROM visitor_events WHERE session_id = ? AND type = 'scroll'`, [id]),
    query<any>(
      `SELECT s.session_id, s.city, s.gclid, s.utm_source, s.utm_medium, s.referrer, ${utc('s.first_seen', 'started')}, TIMESTAMPDIFF(SECOND, s.first_seen, s.last_seen) AS seconds,
              EXISTS (SELECT 1 FROM visitor_pageviews p WHERE p.session_id = s.session_id AND p.path LIKE '%/ergebnisse%') AS prices,
              EXISTS (SELECT 1 FROM visitor_pageviews p WHERE p.session_id = s.session_id AND p.path LIKE '%/buchen%') AS form,
              (SELECT b.booking_number FROM bookings b WHERE b.session_id = s.session_id ORDER BY b.id DESC LIMIT 1) AS booking_number
         FROM visitor_sessions s WHERE s.visitor_id = ? AND s.session_id <> ? ORDER BY s.first_seen DESC LIMIT 12`, [visit.visitor_id || '-', id]),
    optional(() => query<any>(
      `SELECT id, phone, name, status, ${utc('created_at', 'created')} FROM callback_requests WHERE session_id = ? OR visitor_id = ? ORDER BY id DESC LIMIT 5`, [id, visit.visitor_id || '-'])),
  ]);

  // Preise je Fahrzeug, nur aus der letzten Suche (sie stehen neben der letzten Strecke), und jede Strecke, die in diesem Besuch gesucht wurde
  const off = await returnDiscounts();
  let prices: Record<string, number> = {}, formPath = '', discount: VisitorDiscount | null = null;
  const since = views.filter((v) => /\/ergebnisse/.test(v.path || '')).pop()?.ts || '';
  for (const e of events) { const p = e.type === 'price_shown' && e.ts >= since ? shownPrice(e.target) : null; if (p?.vehicle) prices[p.vehicle] = p.price; }
  const searches = new Map<string, Trip>();
  for (const v of views) {
    const t = tripOf(v.path, off);
    if (!t) continue;
    if (t.vehicle && t.price && v.ts >= since) { prices = { [t.vehicle]: t.price }; formPath = v.path; } // im Formular zählt nur noch das gewählte Fahrzeug
    const key = [t.pickup, t.dropoff, t.date, t.time, t.roundtrip].join('|');
    searches.delete(key); searches.set(key, t);
  }
  if (formPath && !visit.site) { // das Formular zieht den automatischen Rabatt erst selbst ab
    const q = new URLSearchParams(formPath.slice(formPath.indexOf('?') + 1));
    discount = await pathDiscount(id, q);
    if (discount) prices = { [q.get('vehicle')!]: formPrice(q, off, discount)! };
  }
  const loads = views.map((v) => Number(v.load_time_ms)).filter((n) => n > 0);
  return {
    visit, prices, discount, searches: Array.from(searches.values()).reverse().slice(0, 8),
    os: extra?.ua_os || null, lang: extra?.lang || null, screen: extra?.screen_w ? `${extra.screen_w}×${extra.screen_h}` : null, referrer: extra?.referrer || null, matchtype: extra?.ads_matchtype || null,
    scroll: scroll?.depth != null ? Number(scroll.depth) : null, load_ms: loads.length ? Math.round(loads.reduce((a, b) => a + b, 0) / loads.length) : null,
    timeline: [...views.map((v) => ({ ts: v.ts, type: 'page', target: v.title, path: v.path })), ...events.map((e) => ({ ts: e.ts, type: e.type, target: e.target, path: e.path, act: kindOf(e) }))]
      .sort((a, b) => a.ts.localeCompare(b.ts) || (a.type === 'page' ? -1 : 0) - (b.type === 'page' ? -1 : 0)),
    earlier: earlier.map((e) => ({ session_id: e.session_id, started: e.started, seconds: Math.max(0, Number(e.seconds) || 0), city: e.city, source: sourceOf(e), stage: e.booking_number ? 4 : Number(e.form) ? 3 : Number(e.prices) ? 2 : 1, booking_number: e.booking_number })),
    callbacks,
  };
}

// ---- Auswertung ----------------------------------------------------------------------------------

export const RANGES = { today: 1, '7d': 7, '30d': 30 } as const;
export type Range = keyof typeof RANGES;

/** „85435 Erding“ statt Straße und Hausnummer; Terminal und Modul egal */
function area(address: string): string {
  if (/flughafen m(ü|ue?)nchen|munich airport|m(ü|u)nchen[- ]flughafen|\bMUC\b/i.test(address)) return 'Flughafen München';
  const m = address.match(/\b(\d{5})\s+([^,]+)/);
  return m ? `${m[1]} ${m[2].trim()}` : address.split(',')[0].trim();
}
function cleanPath(path: string): string {
  const p = path.replace(/^\/(de|en|tr)(?=\/|$)/, '').replace(/\/+$/, '');
  return p || '/';
}

type Row = { session: string; start: string; visitor: string; pages: number; country: string; device: string; source: string; keyword: string; prices: boolean; form: boolean; booked: number; revenue: number };
type Slice = { key: string; sessions: number; prices: number; booked: number; revenue: number; before: number };

const statsCache = new Map<string, { at: number; data: any }>();
export async function liveStats(range: Range) {
  const hit = statsCache.get(range);
  if (hit && Date.now() - hit.at < 60_000) return hit.data;
  const n = RANGES[range], from = berlinMidnightUtcSql(1 - n), before = berlinMidnightUtcSql(1 - 2 * n);
  const cut = `${from.replace(' ', 'T')}Z`, beforeEnd = new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 19) + 'Z';

  const [raw, flags, sold, [all], pages, searched] = await Promise.all([
    query<any>(
    `SELECT s.session_id, s.visitor_id, s.pageview_count, s.country, s.ua_device, s.gclid, s.utm_source, s.utm_medium, s.referrer, s.ads_keyword, ${utc('s.first_seen', 'start')}
       FROM visitor_sessions s WHERE s.is_bot = 0 AND s.first_seen >= ?`, [before]),
    query<any>(
    `SELECT pv.session_id, MAX(pv.path LIKE '%/ergebnisse%') AS prices, MAX(pv.path LIKE '%/buchen%') AS form FROM visitor_pageviews pv
       JOIN visitor_sessions s ON s.session_id = pv.session_id WHERE s.is_bot = 0 AND s.first_seen >= ? GROUP BY pv.session_id`, [before]),
    query<any>(`SELECT session_id, COUNT(*) AS n, SUM(price) AS revenue FROM bookings WHERE source = 'web' AND status <> 'cancelled' AND created_at >= ? AND session_id IS NOT NULL AND session_id <> '' GROUP BY session_id`, [before]),
    query<any>(`SELECT COUNT(*) AS n FROM bookings WHERE status <> 'cancelled' AND created_at >= ?`, [from]),
    query<any>(
    `SELECT SUBSTRING_INDEX(pv.path, '?', 1) AS path, COUNT(*) AS views FROM visitor_pageviews pv JOIN visitor_sessions s ON s.session_id = pv.session_id
      WHERE s.is_bot = 0 AND s.first_seen >= ? GROUP BY SUBSTRING_INDEX(pv.path, '?', 1)`, [from]),
    query<any>(
    `SELECT DISTINCT pv.session_id, pv.path FROM visitor_pageviews pv JOIN visitor_sessions s ON s.session_id = pv.session_id
      WHERE s.is_bot = 0 AND s.first_seen >= ? AND pv.path LIKE '%/ergebnisse?%'`, [from]),
  ]);

  const flagOf = new Map(flags.map((f) => [f.session_id, f])), soldOf = new Map(sold.map((b) => [b.session_id, b]));
  const rows: Row[] = raw.map((s) => ({
    session: s.session_id, start: s.start, visitor: s.visitor_id, pages: Number(s.pageview_count) || 0, country: String(s.country || '??').toUpperCase(), device: s.ua_device || 'desktop', source: sourceOf(s),
    keyword: s.ads_keyword || '', prices: Number(flagOf.get(s.session_id)?.prices) > 0, form: Number(flagOf.get(s.session_id)?.form) > 0, booked: Number(soldOf.get(s.session_id)?.n) || 0, revenue: Number(soldOf.get(s.session_id)?.revenue) || 0,
  }));
  // Vorzeitraum gleich lang und bis zur selben Uhrzeit, sonst sieht „heute“ morgens immer schlecht aus
  const now = rows.filter((r) => r.start >= cut), prev = rows.filter((r) => r.start < cut && r.start < beforeEnd);
  const totals = (list: Row[]) => ({
    sessions: list.length, visitors: new Set(list.map((r) => r.visitor)).size, pages: list.reduce((a, r) => a + r.pages, 0), bounces: list.filter((r) => r.pages <= 1).length,
    prices: list.filter((r) => r.prices).length, form: list.filter((r) => r.form).length, bookings: list.reduce((a, r) => a + r.booked, 0), revenue: list.reduce((a, r) => a + r.revenue, 0),
  });
  const slices = (key: (r: Row) => string, max: number): Slice[] => {
    const m = new Map<string, Slice>();
    const get = (k: string) => { let s = m.get(k); if (!s) m.set(k, (s = { key: k, sessions: 0, prices: 0, booked: 0, revenue: 0, before: 0 })); return s; };
    for (const r of now) { const k = key(r); if (!k) continue; const s = get(k); s.sessions++; s.prices += r.prices ? 1 : 0; s.booked += r.booked; s.revenue += r.revenue; }
    for (const r of prev) { const k = key(r); if (k) get(k).before++; }
    return Array.from(m.values()).filter((s) => s.sessions > 0).sort((a, b) => b.sessions - a.sessions).slice(0, max);
  };

  const hours = Array.from({ length: 24 }, () => ({ sessions: 0, booked: 0 })), week = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const days = new Map<string, { sessions: number; booked: number }>();
  for (let i = 0; i < n; i++) days.set(new Date(Date.parse(`${berlin(cut).slice(0, 10)}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10), { sessions: 0, booked: 0 });
  for (const r of now) {
    const w = berlin(r.start), h = Number(w.slice(11, 13)), d = days.get(w.slice(0, 10));
    hours[h].sessions++; hours[h].booked += r.booked;
    week[(new Date(`${w.slice(0, 10)}T12:00:00Z`).getUTCDay() + 6) % 7][h]++;
    if (d) { d.sessions++; d.booked += r.booked; }
  }

  const pageViews = new Map<string, number>();
  for (const p of pages) { const k = cleanPath(String(p.path)); if (!k.startsWith(FMT_PATH_PREFIX)) pageViews.set(k, (pageViews.get(k) || 0) + Number(p.views)); }
  const routes = new Map<string, { from: string; to: string; ids: Set<string> }>();
  for (const s of searched) {
    const t = tripOf(s.path, {}); // nur die Strecke
    if (!t) continue;
    const a = area(t.pickup), b = area(t.dropoff), k = `${a}|${b}`, r = routes.get(k) || { from: a, to: b, ids: new Set<string>() };
    r.ids.add(s.session_id); routes.set(k, r);
  }
  const data = {
    range, from: berlin(cut).slice(0, 10), totals: totals(now), before: totals(prev), all_bookings: Number(all?.n) || 0,
    hours, days: Array.from(days, ([date, d]) => ({ date, ...d })), week,
    pages: Array.from(pageViews, ([path, views]) => ({ path, views })).sort((a, b) => b.views - a.views).slice(0, 12),
    routes: Array.from(routes.values()).map((r) => ({ from: r.from, to: r.to, sessions: r.ids.size, booked: Array.from(r.ids).filter((id) => soldOf.has(id)).length })).sort((a, b) => b.sessions - a.sessions).slice(0, 10),
    sources: slices((r) => r.source, 10), keywords: slices((r) => r.keyword, 12), devices: slices((r) => r.device, 4), countries: slices((r) => r.country, 12),
  };
  statsCache.set(range, { at: Date.now(), data });
  return data;
}
