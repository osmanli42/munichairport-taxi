// Replay panosu: seçilen dönemin bütün kayıtları tek yanıtta, kayıt başına küçük bir satır olarak.
// Süzme, sıralama ve sayaçlar tarayıcıda bu satırlardan yapılır; bu yüzden her sayı, tıklanınca açılan
// listeyle birebir aynıdır. Oturum başına alt sorgu yerine tablo başına bir sorgu atılır ve bellekte birleştirilir.
//
// created_at / occurred_at UTC'dir; gün sınırları Berlin saatine göre hesaplanır.

import { query, run } from '../db';
import { berlinEpoch, berlinNowSql } from '../utils/berlinTime';
import { FMT_PATH_PREFIX, PARTNER_HUMAN } from '../utils/partnerSite';
import { smartDecisions } from './rabattAutopilot';
import { classifyField, classifyTech, clickOf, fieldOf, hitsOf, leavePlace, pageName, type Act, type Leave } from './replayLeave';

// ---- Saat ---------------------------------------------------------------------------------

/** Yerelde eski bir veritabanı kopyasını "bugün" gibi göstermek için REPLAY_NOW verilebilir; canlıda etkisizdir. */
export function replayNow(): number {
  const fixed = process.env.NODE_ENV !== 'production' && process.env.REPLAY_NOW ? Date.parse(process.env.REPLAY_NOW) : NaN;
  return Number.isNaN(fixed) ? Date.now() : fixed;
}
const berlinDay = (ms: number) => berlinNowSql(new Date(ms)).slice(0, 10);
const sqlUtc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
/** Berlin takvimine göre bugünden n gün öncesinin başlangıcı (UTC ms) */
function dayStart(n: number): number {
  const [y, m, d] = berlinDay(replayNow()).split('-').map(Number);
  return berlinEpoch(new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10), 0) * 1000;
}
const HUMAN = `is_bot IN (0, ${PARTNER_HUMAN})`;

// ---- Tablolar -----------------------------------------------------------------------------

const DEFAULT_TAGS: Array<[string, string]> = [
  ['Fiyat yüksek geldi', 'amber'], ['Adresi bulamadı', 'orange'], ['Formda zorlandı', 'red'], ['Teknik sorun', 'red'],
  ['Sadece bakıyordu', 'gray'], ['Saat uymadı', 'violet'], ['Takip et', 'blue'], ['Güzel örnek', 'green'],
];
export const TAG_COLORS = ['gray', 'red', 'orange', 'amber', 'green', 'blue', 'violet'];

let ready: Promise<void> | null = null;
export function ensureReplayTables(): Promise<void> {
  if (!ready) ready = createTables().catch((e) => { ready = null; throw e; });
  return ready;
}
async function createTables(): Promise<void> {
  const tail = 'DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';
  await run(`CREATE TABLE IF NOT EXISTS replay_tag_defs (
    id INT NOT NULL AUTO_INCREMENT, label VARCHAR(40) NOT NULL, color VARCHAR(12) NOT NULL DEFAULT 'gray', sort INT NOT NULL DEFAULT 0, PRIMARY KEY (id)) ${tail}`);
  await run(`CREATE TABLE IF NOT EXISTS replay_tags (
    session_id VARCHAR(64) NOT NULL, tag_id INT NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (session_id, tag_id)) ${tail}`);
  await run(`CREATE TABLE IF NOT EXISTS replay_notes (
    id INT NOT NULL AUTO_INCREMENT, session_id VARCHAR(64) NOT NULL, at_ms INT NOT NULL DEFAULT 0, text VARCHAR(500) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (id), INDEX idx_session (session_id)) ${tail}`);
  await run(`CREATE TABLE IF NOT EXISTS replay_issues (
    issue_key VARCHAR(190) NOT NULL, status VARCHAR(10) NOT NULL, changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (issue_key)) ${tail}`);
  // Bizim kendi telefonlarımız ve bilgisayarlarımız: denemeler sayılara karışmasın
  await run(`CREATE TABLE IF NOT EXISTS replay_own (
    visitor_id VARCHAR(64) NOT NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (visitor_id)) ${tail}`);
  // rrweb olaylarından hesaplanan değerler (services/replayAnalysis.ts)
  await run(`CREATE TABLE IF NOT EXISTS replay_insights (
    session_id VARCHAR(64) NOT NULL, last_chunk_id INT NOT NULL DEFAULT 0, rage INT NOT NULL DEFAULT 0, dead INT NOT NULL DEFAULT 0,
    active_s INT DEFAULT NULL, detail TEXT, analysed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (session_id)) ${tail}`);
  const [{ n }] = await query<{ n: number }>('SELECT COUNT(*) AS n FROM replay_tag_defs');
  if (!Number(n)) for (const [i, [label, color]] of DEFAULT_TAGS.entries()) await run('INSERT INTO replay_tag_defs (label, color, sort) VALUES (?, ?, ?)', [label, color, i]);
}

// ---- Yollar ve arama bilgisi ----------------------------------------------------------------

export type Step = 'home' | 'prices' | 'form' | 'done' | 'manage' | 'page';
export function stepOf(path: string): Step {
  const p = path.split('?')[0].replace(/^\/(en|tr|de)(?=\/|$)/, '') || '/';
  if (p.startsWith(FMT_PATH_PREFIX)) return /\/anfrage/.test(p) ? 'form' : /\/(danke|bestaetig)/.test(p) ? 'done' : /^[^/]+\/?(index\.html)?$/.test(p) ? 'home' : 'page';
  if (p === '/') return 'home';
  if (p.startsWith('/ergebnisse')) return 'prices';
  if (p.startsWith('/buchen')) return 'form';
  if (/^\/(bestaetigung|danke|buchung-erfolgreich|confirmation)/.test(p)) return 'done';
  if (p.startsWith('/buchung')) return 'manage';
  return 'page';
}

export interface Trip { from: string; to: string; price: number | null; km: number | null; vehicle: string | null; date: string | null; time: string | null; pax: number | null; round: boolean }
export function tripOf(path: string): Trip | null {
  const at = path.indexOf('?');
  if (at < 0) return null;
  const q = new URLSearchParams(path.slice(at + 1)), from = q.get('pickup') || q.get('from'), to = q.get('dropoff') || q.get('to');
  if (!from || !to) return null;
  const num = (k: string) => { const n = Number(q.get(k)); return Number.isFinite(n) && n > 0 ? n : null; };
  return { from, to, price: num('price'), km: num('distance_km'), vehicle: q.get('vehicle'), date: q.get('date'), time: q.get('time'), pax: num('passengers'), round: q.get('trip_type') === 'roundtrip' };
}

// Müşterinin işini bozmayan arka plan istekleri: hata sayılır ama "teknik sorundan gitti" denmez
const MINOR_API = /\/(visitor|track|live-assist|popular-routes|auto-discounts|settings|social)/;

// ---- Pano ---------------------------------------------------------------------------------

export type Stage = 'booked' | 'called' | 'form' | 'prices' | 'landing';
/** t: field = formda takıldı · address = adresi listeden seçmedi · rule = site kuralı (hata değil) · js/api = teknik · rage/dead = tıklama tepki vermedi */
type ErrorHit = { t: 'field' | 'address' | 'rule' | 'js' | 'api' | 'dead' | 'rage'; key: string; label: string; at: number; step: Step; raw?: string; minor?: boolean };
type BookingRef = { id: number; no: string; price: number; name: string; at: number };

const MAX_ROWS = 8000;
/** Olayın sayfa adresi, soru işaretinden önceki kısım */
const PATH = "LEFT(SUBSTRING_INDEX(path, '?', 1), 120)";
const many = <T>(list: T[], key: (x: T) => string | null) => { const m = new Map<string, T[]>(); for (const x of list) { const k = key(x); if (!k) continue; const l = m.get(k); if (l) l.push(x); else m.set(k, [x]); } return m; };
const secs = (ms: number) => Math.max(0, Math.round(ms / 1000));

export async function replayBoard(days: number) {
  await ensureReplayTables();
  const now = replayNow(), from = days > 0 ? dayStart(days - 1) : 0, a = sqlUtc(from), z = sqlUtc(now + 60_000);

  const [recs, sessions, events, acts, scrolls, views, bookings, visits, marks, tags, notes, insights, callbacks, drafts, defs, issues, ours, names] = await Promise.all([
    // at = kaydın sunucu saatiyle başlangıcı: ilk parçanın geliş anı − o parçanın uzunluğu (ziyaretçinin cihaz saati yanlış olabilir)
    query<any>(`SELECT r.session_id, r.visitor_id, r.t0, r.t1, r.bytes, UNIX_TIMESTAMP(f.created_at) - GREATEST(0, LEAST(120, (f.last_event_ts - f.first_event_ts) / 1000)) AS at
                  FROM (SELECT session_id, MIN(id) AS first_id, MIN(visitor_id) AS visitor_id, MIN(first_event_ts) AS t0, MAX(last_event_ts) AS t1, SUM(bytes) AS bytes
                          FROM session_recordings WHERE created_at >= ? AND created_at < ? GROUP BY session_id) r JOIN session_recordings f ON f.id = r.first_id`, [a, z]),
    query<any>(`SELECT session_id, visitor_id, country, city, ua_browser, ua_os, ua_device, lang, referrer, utm_source, utm_medium, utm_campaign, gclid, ads_keyword, landing_page, site, exp_variants, is_bot,
                  UNIX_TIMESTAMP(first_seen) AS seen0, UNIX_TIMESTAMP(last_seen) AS seen1 FROM visitor_sessions WHERE last_seen >= ? AND first_seen < ?`, [a, z]),
    query<any>(`SELECT session_id, type, target, ${PATH} AS path, UNIX_TIMESTAMP(occurred_at) AS at FROM visitor_events
                  WHERE occurred_at >= ? AND occurred_at < ? AND type IN ('field_focus','field_error','js_error','api_error','call_click','price_shown','tab_away','price_copy') ORDER BY id`, [a, z]),
    // "Nerede bıraktı" için oturum başına son 40 dokunuş yeter
    query<any>(`SELECT session_id, type, target, path, at FROM (SELECT id, session_id, type, LEFT(target, 160) AS target, ${PATH} AS path, UNIX_TIMESTAMP(occurred_at) AS at,
                  ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY id DESC) AS nth FROM visitor_events WHERE occurred_at >= ? AND occurred_at < ? AND type IN ('click','form_focus')) t WHERE nth <= 40 ORDER BY id`, [a, z]),
    query<any>(`SELECT session_id, ${PATH} AS path, MAX(scroll_depth) AS depth FROM visitor_events WHERE occurred_at >= ? AND occurred_at < ? AND type = 'scroll' GROUP BY session_id, ${PATH}`, [a, z]),
    query<any>('SELECT session_id, path, load_time_ms, UNIX_TIMESTAMP(viewed_at) AS at FROM visitor_pageviews WHERE viewed_at >= ? AND viewed_at < ? ORDER BY id', [a, z]),
    query<any>(`SELECT id, booking_number, name, price, session_id, visitor_id, source, UNIX_TIMESTAMP(created_at) AS at FROM bookings
                  WHERE status <> 'cancelled' AND (session_id IS NOT NULL OR visitor_id IS NOT NULL) AND created_at < ? ORDER BY created_at`, [z]),
    query<any>(`SELECT visitor_id, COUNT(*) AS n FROM visitor_sessions WHERE ${HUMAN} AND first_seen < ? GROUP BY visitor_id HAVING n > 1`, [z]),
    query<any>('SELECT session_id, starred, watched_at IS NOT NULL AS watched, note FROM session_recording_marks'),
    query<any>('SELECT session_id, tag_id FROM replay_tags'),
    query<any>('SELECT session_id, COUNT(*) AS n FROM replay_notes GROUP BY session_id'),
    query<any>('SELECT session_id, rage, dead, active_s, detail FROM replay_insights'),
    query<any>('SELECT DISTINCT session_id FROM callback_requests WHERE session_id IS NOT NULL AND created_at >= ?', [a]).catch(() => []),
    query<any>('SELECT session_id, pickup, dropoff, price, distance_km, vehicle FROM booking_drafts WHERE updated_at >= ?', [a]).catch(() => []),
    tagDefs(),
    query<any>('SELECT issue_key, status, UNIX_TIMESTAMP(changed_at) * 1000 AS at FROM replay_issues'),
    query<any>('SELECT visitor_id FROM replay_own'),
    query<any>('SELECT campaign_id, name FROM ads_campaign_names').catch(() => []),
  ]);

  const byId = <T extends { session_id: string }>(list: T[]) => new Map(list.map((x) => [x.session_id, x]));
  const info = byId<any>(sessions), mark = byId<any>(marks), noteCount = byId<any>(notes), insight = byId<any>(insights), draft = byId<any>(drafts);
  const eventsOf = many<any>(events, (e) => e.session_id), actsOf = many<any>(acts, (e) => e.session_id), scrollOf = many<any>(scrolls, (e) => e.session_id), viewsOf = many<any>(views, (v) => v.session_id), tagsOf = many<any>(tags, (t) => t.session_id);
  const bySession = many<any>(bookings, (b) => b.session_id), byVisitor = many<any>(bookings, (b) => b.visitor_id);
  const visitCount = new Map(visits.map((v: any) => [v.visitor_id, Number(v.n)])), called = new Set(callbacks.map((c: any) => c.session_id));
  const ref = (b: any): BookingRef => ({ id: b.id, no: b.booking_number, price: Number(b.price) || 0, name: b.name, at: Number(b.at) * 1000 });

  const isOurs = new Set(ours.map((o: any) => o.visitor_id)), campaign = new Map<string, string>(names.map((n: any) => [String(n.campaign_id), n.name]));
  const rows = [];
  for (const r of recs.sort((x: any, y: any) => Number(y.at) - Number(x.at))) {
    const s = info.get(r.session_id);
    if (s && Number(s.is_bot) !== 0 && Number(s.is_bot) !== PARTNER_HUMAN) continue;
    if (rows.length >= MAX_ROWS) break;
    const at = Math.round(Number(r.at) * 1000), evs = eventsOf.get(r.session_id) || [], pvs = viewsOf.get(r.session_id) || [], ins = insight.get(r.session_id), rel = (sec: unknown) => secs(Number(sec) * 1000 - at);
    // rrweb saati ziyaretçinin cihazından gelir, uzunluk için yeterli
    const dur = Number(r.t1) >= Number(r.t0) ? secs(Number(r.t1) - Number(r.t0)) : 0;

    // Film şeridi: art arda aynı adım tek parça
    const steps: Array<[Step, number]> = [];
    let trip: Trip | null = null, slow = 0;
    const routes = new Set<string>();
    for (const v of pvs) {
      const step = stepOf(v.path), last = steps[steps.length - 1];
      if (!last || last[0] !== step) steps.push([step, rel(v.at)]);
      const t = tripOf(v.path);
      if (t) { routes.add(`${t.from}|${t.to}`); trip = trip && !t.price && trip.price && trip.from === t.from && trip.to === t.to ? { ...t, price: trip.price, vehicle: trip.vehicle } : t; }
      slow = Math.max(slow, Number(v.load_time_ms) || 0);
    }
    const errors: ErrorHit[] = [], dots: Array<[string, number]> = [], touched: Act[] = [];
    let calls = 0, away = 0, copies = 0, seen: number | null = null, seenAt: number | null = null, hints = 0;
    for (const e of actsOf.get(r.session_id) || []) touched.push({ type: e.type === 'click' ? 'click' : 'focus', raw: String(e.target || ''), at: rel(e.at), step: stepOf(e.path || '/') });
    const found = hitsOf(ins?.detail), numbers = found.filter((d) => d.k === 'number').map((d) => secs(d.at));
    for (const e of evs) {
      const sec = rel(e.at), target = String(e.target || '').trim(), step = stepOf(e.path || '/');
      if (e.type === 'field_focus') touched.push({ type: 'focus', raw: target, at: sec, step });
      else if (e.type === 'field_error') {
        const c = classifyField(target);
        // Ev numarası eksikse site «listeden seçin» der: bu da eksik numaradır, hata sayılmaz
        if (c.cls === 'hint' || (c.cls === 'address' && c.key.endsWith(':list') && numbers.some((n) => n <= sec + 5))) { hints++; continue; }
        errors.push({ t: c.cls, key: c.key, label: c.label, at: sec, step }); dots.push([c.cls === 'rule' ? 'rule' : 'error', sec]); touched.push({ type: 'error', raw: target, at: sec, step });
      } else if (e.type === 'js_error' || e.type === 'api_error') {
        const minor = e.type === 'api_error' && MINOR_API.test(target);
        errors.push({ t: e.type === 'js_error' ? 'js' : 'api', ...classifyTech(e.type, target), raw: target.slice(0, 180), at: sec, step, ...(minor ? { minor } : {}) }); if (!minor) dots.push(['tech', sec]);
      } else if (e.type === 'call_click') { calls++; dots.push(['call', sec]); }
      else if (e.type === 'tab_away') { away++; dots.push(['away', sec]); }
      else if (e.type === 'price_copy') copies++;
      else if (e.type === 'price_shown') {
        const [p, km, vehicle] = target.split('|'), n = Number(p);
        if (n > 0) { seen = n; if (seenAt === null) { seenAt = sec; dots.push(['price', sec]); } if (trip && !trip.price) { trip.price = n; trip.vehicle = trip.vehicle || vehicle || null; trip.km = trip.km || Number(km) || null; } }
      }
    }
    // call_click 18 Eylül 2026'dan beri yazılıyor; önceki kayıtlarda telefon / WhatsApp bağlantısına tıklama sayılır
    if (!calls) for (const t of touched) if (t.type === 'click' && clickOf(t.raw)?.kind === 'phone') { calls++; dots.push(['call', t.at]); }
    const stepAt = (sec: number) => [...steps].reverse().find((x) => x[1] <= sec + 1)?.[0] || steps[0]?.[0] || 'page';
    for (const d of found) { const sec = secs(d.at), step = stepAt(sec); if (d.k === 'number') { touched.push({ type: 'number', raw: '', at: sec, step }); continue; } errors.push({ t: d.k, key: `${d.k}:${step}:${d.label}`.slice(0, 180), label: d.k === 'rage' ? `${d.label}: üst üste tıkladı, tepki yok` : `${d.label}: tıkladı, tepki yok`, at: sec, step }); dots.push([d.k, sec]); }
    const dr = draft.get(r.session_id);
    if (dr && (!trip || !trip.price)) trip = { from: trip?.from || dr.pickup, to: trip?.to || dr.dropoff, price: Number(dr.price) || trip?.price || null, km: Number(dr.distance_km) || trip?.km || null, vehicle: dr.vehicle || trip?.vehicle || null, date: trip?.date || null, time: trip?.time || null, pax: trip?.pax || null, round: !!trip?.round };

    // Rezervasyon: bu oturumdan (kesin) → aynı cihazdan oturum sırasında (olası) → aynı cihazdan sonra
    const visitor = r.visitor_id || s?.visitor_id || null, own = bySession.get(r.session_id)?.[0], mine = visitor ? byVisitor.get(visitor) || [] : [];
    const start = s ? Math.min(Number(s.seen0), Number(r.at)) : Number(r.at), end = Math.max(s ? Number(s.seen1) : 0, Number(r.at) + dur);
    const during = own ? null : mine.find((b: any) => b.source === 'web' && Number(b.at) >= start && Number(b.at) <= end + 1800);
    const later = own || during ? null : mine.find((b: any) => Number(b.at) > end && Number(b.at) < end + 30 * 86_400), before = mine.some((b: any) => Number(b.at) < start);
    const sawPrices = steps.some((x) => x[0] === 'prices') || seen !== null, openedForm = steps.some((x) => x[0] === 'form');
    // price_shown 18 Eylül 2026'dan beri var; daha eski kayıtlarda fiyat sayfasının açılışı esas alınır
    if (seenAt === null) seenAt = steps.find((x) => x[0] === 'prices')?.[1] ?? null;
    const lastView = pvs[pvs.length - 1], lastPath = lastView ? String(lastView.path) : s?.landing_page ? String(s.landing_page) : '/', lastStep = stepOf(lastPath), since = lastView ? rel(lastView.at) : 0;
    touched.sort((x, y) => x.at - y.at);
    const phoned = calls > 0 || called.has(r.session_id);
    const stage: Stage = own || during ? 'booked' : phoned ? 'called' : openedForm ? 'form' : sawPrices ? 'prices' : 'landing';

    const left: Leave | null = stage === 'booked' ? null : leavePlace({ path: lastPath, step: lastStep, since, acts: touched, dur: Math.max(dur, since), seenAt, scroll: Number(scrollOf.get(r.session_id)?.find((x: any) => x.path === lastPath.split('?')[0].slice(0, 120))?.depth) || 0 });
    // Formu açıp fiyat sayfasına dönen: etiket «Formda bıraktı», yer «Fiyat sayfası» olur; arası burada açıklanır
    if (left && stage === 'form' && lastStep === 'prices') { left.key += '-back'; left.spot = `formdan geri döndü, ${left.spot.replace(/^fiyatı gördü, /, '')}`; }
    const lastField = [...touched].reverse().find((t) => t.type === 'focus' && fieldOf(t.raw)), shown = errors.sort((x, y) => x.at - y.at);
    rows.push({
      id: r.session_id, visitor, at, day: berlinDay(at), hour: Number(berlinNowSql(new Date(at)).slice(11, 13)), dur, active: ins?.active_s != null ? Number(ins.active_s) : null, bytes: Number(r.bytes) || 0,
      site: s?.site || null, device: s?.ua_device || null, browser: s?.ua_browser || null, os: s?.ua_os || null, country: s?.country || null, city: s?.city || null, lang: s?.lang || null, variant: s?.exp_variants || null,
      ...sourceOf(s, campaign), landing: s?.landing_page ? String(s.landing_page).split('?')[0] : pvs[0] ? String(pvs[0].path).split('?')[0] : null,
      steps, dots: dots.slice(0, 24), errors: shown.slice(0, 12), hints, left, stage, match: own ? 'session' : during ? 'visitor' : null, booking: own ? ref(own) : during ? ref(during) : null, later: later ? ref(later) : null, before,
      trip, routes: routes.size, price: trip?.price ?? seen, calls, callback: called.has(r.session_id), away: away + copies, lastField: lastField ? fieldOf(lastField.raw)!.label : null, slow: slow > 6000 ? slow : 0,
      rage: Number(ins?.rage) || 0, dead: Number(ins?.dead) || 0, visits: (visitor && visitCount.get(visitor)) || 1,
      why: whyLeft({ stage, errors: errors.filter((e) => e.at >= since - 3), away: away + copies, slow: Number(lastView?.load_time_ms) || 0, dur, seenAt, routes: routes.size }),
      own: !!visitor && isOurs.has(visitor), star: Number(mark.get(r.session_id)?.starred || 0) === 1, watched: Number(mark.get(r.session_id)?.watched || 0) === 1, note: mark.get(r.session_id)?.note || null, notes: Number(noteCount.get(r.session_id)?.n) || 0,
      tags: (tagsOf.get(r.session_id) || []).map((t: any) => Number(t.tag_id)),
    });
  }
  const online = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM visitor_sessions WHERE ${HUMAN} AND last_seen >= ? AND last_seen < ?`, [sqlUtc(now - 120_000), z]);
  return { now, today: berlinDay(now), days, truncated: rows.length >= MAX_ROWS, online: Number(online[0]?.n) || 0, tags: defs, issues: Object.fromEntries(issues.map((i: any) => [i.issue_key, { status: i.status, at: Number(i.at) }])), rows };
}

/** Kaynak: Ads tanımı İçgörüler ve Statistik ile aynı (gclid veya cpc/ppc/paid) */
function sourceOf(s: any, names?: Map<string, string>): { src: 'ads' | 'search' | 'ai' | 'direct' | 'other'; from: string; campaign: string | null; keyword: string | null } {
  const paid = !!s && (!!s.gclid || /^(cpc|ppc|paid)$/i.test(s.utm_medium || '')), extra = { campaign: names?.get(String(s?.utm_campaign)) || s?.utm_campaign || null, keyword: s?.ads_keyword || null };
  if (paid) return { src: 'ads', from: 'Google Ads', ...extra };
  let host = '';
  try { host = s?.referrer ? new URL(s.referrer).hostname.replace(/^www\./, '') : ''; } catch { /* geçersiz adres */ }
  if (/(^|\.)flughafen-muenchen(\.taxi|-taxi\.de)$|^localhost$/.test(host)) host = '';
  const name = String(s?.utm_source || host || '');
  if (/chatgpt|openai|perplexity|gemini|copilot|claude/i.test(name)) return { src: 'ai', from: name, ...extra };
  if (/google|bing|duckduckgo|ecosia|yahoo|qwant|startpage/i.test(name)) return { src: 'search', from: name, ...extra };
  return name ? { src: 'other', from: name, ...extra } : { src: 'direct', from: 'Direkt', ...extra };
}

/** Büyük olasılıkla neden gitti: güçlü kanıttan zayıfa doğru ilk uyan. Yalnızca SON sayfadaki hata ve yavaşlık sayılır; aşıp devam ettiği sorun neden değildir. */
export type Why = 'tech' | 'soon' | 'area' | 'address' | 'field' | 'rage' | 'slow' | 'compare' | 'price' | 'explore' | 'form' | 'think' | 'bounce' | 'nolook';
function whyLeft(x: { stage: Stage; errors: ErrorHit[]; away: number; slow: number; dur: number; seenAt: number | null; routes: number }): Why | null {
  if (x.stage === 'booked' || x.stage === 'called') return null;
  if (x.errors.some((e) => (e.t === 'js' || e.t === 'api') && !e.minor)) return 'tech';
  if (x.errors.some((e) => e.key === 'rule:soon')) return 'soon';
  if (x.errors.some((e) => e.key === 'rule:area')) return 'area';
  if (x.errors.some((e) => e.t === 'address')) return 'address';
  if (x.errors.some((e) => e.t === 'field')) return 'field';
  if (x.errors.some((e) => e.t === 'rage')) return 'rage';
  if (x.slow > 6000) return 'slow';
  if (x.away > 0) return 'compare';
  if (x.stage === 'form') return 'form';
  if (x.stage === 'prices') return x.routes > 1 ? 'explore' : x.seenAt !== null && x.dur - x.seenAt < 20 ? 'price' : 'think';
  return x.dur < 15 ? 'bounce' : 'nolook';
}

// ---- Bir kayıt: olay akışı, aynı kişinin diğer ziyaretleri, rezervasyonları, saniyeli notlar ----

/** Oynatıcının zaman çizelgesindeki bir an; at = kaydın başından itibaren ms */
export type Moment = { at: number; k: 'page' | 'price' | 'discount' | 'click' | 'field' | 'error' | 'rule' | 'hint' | 'tech' | 'call' | 'away' | 'copy' | 'rage' | 'dead' | 'read'; label: string; detail?: string; step?: Step; n?: number };

const eur = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })} €`;
function momentsOf(start: number, views: any[], events: any[], detail: string | null): Moment[] {
  const found = hitsOf(detail);
  const out: Moment[] = [], rel = (sec: unknown) => Math.max(0, Number(sec) * 1000 - start), phoneTracked = events.some((e) => e.type === 'call_click');
  for (const v of views) {
    const step = stepOf(v.path), trip = tripOf(v.path), slow = Number(v.load_time_ms) || 0;
    out.push({ at: rel(v.at), k: 'page', step, label: pageName(v.path, step), detail: [trip && `${trip.from.split(',')[0]} → ${trip.to.split(',')[0]}`, slow > 6000 && `${(slow / 1000).toFixed(1).replace('.', ',')} sn'de açıldı`].filter(Boolean).join(' · ') || undefined });
  }
  let field = '', fieldAt = -1;
  const push = (m: Moment) => {
    // Takvimde veya +/− düğmesinde art arda basışlar tek satır
    const last = [...out].reverse().find((x) => x.k !== 'page' && x.k !== 'read');
    if (m.k === 'click' && last?.k === 'click' && last.label === m.label && m.at - last.at < 20_000) { last.n = (last.n || 1) + 1; return; }
    out.push(m);
  };
  const bare = (p: unknown) => String(p || '').split('?')[0];
  // Tıklama 5 sn'ye kadar gecikmeyle gelir: önceki sayfaya ait bir olay, yeni sayfanın açılışından hemen öncesine alınır
  const timed = events.map((e) => {
    const at = rel(e.at), i = views.reduce((n: number, v: any, k: number) => (rel(v.at) <= at ? k : n), -1);
    return i > 0 && bare(views[i].path) !== bare(e.path) && bare(views[i - 1].path) === bare(e.path) ? { ...e, ms: Math.max(0, rel(views[i].at) - 300) } : { ...e, ms: at };
  }).sort((x, y) => x.ms - y.ms);
  for (const e of timed) {
    const at = e.ms, raw = String(e.target || '').trim();
    if (e.type === 'click') {
      const c = clickOf(raw);
      if (c && !(c.kind === 'phone' && phoneTracked)) push({ at, k: c.kind === 'phone' ? 'call' : 'click', label: c.kind === 'phone' ? `${c.label} bağlantısına bastı` : c.label });
    } else if (e.type === 'form_focus' || e.type === 'field_focus') {
      const f = fieldOf(raw);
      if (!f || (f.label === field && at - fieldAt < 60_000)) continue;
      field = f.label; fieldAt = at; push({ at, k: 'field', label: f.label });
    } else if (e.type === 'field_error') { const c = classifyField(raw), at0 = raw.indexOf(':'); const hint = c.cls === 'hint' || (c.key.endsWith(':list') && found.some((d) => d.k === 'number' && d.at <= at + 5000)); push({ at, k: hint ? 'hint' : c.cls === 'rule' ? 'rule' : 'error', label: c.label, detail: `Gördüğü yazı: „${(at0 > 0 ? raw.slice(at0 + 1) : raw).trim().slice(0, 160)}“` }); }
    else if (e.type === 'js_error' || e.type === 'api_error') push({ at, k: 'tech', label: classifyTech(e.type, raw).label, detail: raw.slice(0, 200) });
    else if (e.type === 'call_click') push({ at, k: 'call', label: raw.startsWith('tel') ? 'Telefon numarasına bastı' : 'WhatsApp’a bastı' });
    else if (e.type === 'price_shown') { const [p, km, v] = raw.split('|'), n = Number(p); if (n > 0) push({ at, k: 'price', label: `${eur(n)} gördü`, detail: [Number(km) > 0 && `${Math.round(Number(km))} km`, v].filter(Boolean).join(' · ') || undefined }); }
    else if (e.type === 'discount_shown') { const [n, why] = raw.split('|'); push({ at, k: 'discount', label: `İndirim gösterildi: ${Number(n) > 0 ? eur(Number(n)) : n}${why ? ` (${why.slice(0, 40)})` : ''}` }); }
    else if (e.type === 'tab_away') push({ at, k: 'away', label: `Sekmeden çıktı, ${raw.replace(/s$/, ' sn')} sonra döndü` });
    else if (e.type === 'price_copy') push({ at, k: 'copy', label: `Kopyaladı: ${raw.slice(0, 60)}` });
    else if (e.type === 'scroll' && Number(e.depth) >= 50) push({ at, k: 'read', label: Number(e.depth) >= 100 ? 'Sayfanın sonuna indi' : `Sayfanın %${e.depth}'ine indi` });
  }
  for (const d of found) out.push(d.k === 'number' ? { at: d.at, k: 'hint', label: 'Adreste ev numarası eksikti, site numara istedi' } : { at: d.at, k: d.k, label: `${d.label} ${d.k === 'rage' ? 'üst üste tıkladı, site tepki vermedi' : 'tıkladı, site tepki vermedi'}` });
  return out.sort((x, y) => x.at - y.at);
}

export async function replaySession(sessionId: string) {
  await ensureReplayTables();
  const [[me], [first], views, events, [ins], notes, smart] = await Promise.all([
    query<any>('SELECT visitor_id FROM visitor_sessions WHERE session_id = ? LIMIT 1', [sessionId]),
    query<any>(`SELECT UNIX_TIMESTAMP(created_at) - GREATEST(0, LEAST(120, (last_event_ts - first_event_ts) / 1000)) AS at FROM session_recordings WHERE session_id = ? ORDER BY id LIMIT 1`, [sessionId]),
    query<any>('SELECT path, load_time_ms, UNIX_TIMESTAMP(viewed_at) AS at FROM visitor_pageviews WHERE session_id = ? ORDER BY id LIMIT 300', [sessionId]),
    query<any>(`SELECT type, target, path, scroll_depth AS depth, UNIX_TIMESTAMP(occurred_at) AS at FROM visitor_events WHERE session_id = ? ORDER BY id LIMIT 2000`, [sessionId]),
    query<any>('SELECT detail FROM replay_insights WHERE session_id = ?', [sessionId]),
    query<any>('SELECT id, at_ms AS at, text, UNIX_TIMESTAMP(created_at) * 1000 AS created FROM replay_notes WHERE session_id = ? ORDER BY at_ms, id', [sessionId]),
    smartDecisions([sessionId]).catch(() => new Map()),
  ]);
  const moments = first ? momentsOf(Math.round(Number(first.at) * 1000), views, events, ins?.detail || null) : [];
  // Müşterinin son araması: sitede aynı aramayı açmak için
  const search = [...views].reverse().map((v: any) => String(v.path)).find((p) => tripOf(p) && !p.startsWith(FMT_PATH_PREFIX)) || null;
  const base = { moments, search: search?.replace(/\/buchen\?/, '/ergebnisse?') || null, notes, smart: smart.get(sessionId) || null }, visitor = me?.visitor_id || null;
  if (!visitor) return { ...base, visits: [], bookings: [] };
  const [list, bookings] = await Promise.all([
    query<any>(`SELECT session_id, UNIX_TIMESTAMP(first_seen) * 1000 AS at, UNIX_TIMESTAMP(last_seen) * 1000 AS until, utm_source, utm_medium, utm_campaign, gclid, referrer, ua_device,
      EXISTS (SELECT 1 FROM session_recordings r WHERE r.session_id = s.session_id) AS recorded FROM visitor_sessions s WHERE visitor_id = ? AND ${HUMAN} ORDER BY first_seen DESC LIMIT 30`, [visitor]),
    query<any>(`SELECT id, booking_number AS no, name, price, status, pickup_address AS pickup, dropoff_address AS dropoff, pickup_datetime AS ride, session_id, UNIX_TIMESTAMP(created_at) * 1000 AS at
      FROM bookings WHERE visitor_id = ? OR session_id = ? ORDER BY created_at DESC LIMIT 20`, [visitor, sessionId]),
  ]);
  const ids = list.map((v: any) => v.session_id), paths = many<any>(ids.length ? await query<any>(`SELECT session_id, path FROM visitor_pageviews WHERE session_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`, ids) : [], (p) => p.session_id);
  const visits = list.map((v: any) => {
    const own = paths.get(v.session_id) || [], trips = own.map((p: any) => tripOf(p.path)).filter((t): t is Trip => !!t);
    return { id: v.session_id, at: Number(v.at), dur: secs(Number(v.until) - Number(v.at)), device: v.ua_device, ...sourceOf(v), recorded: !!Number(v.recorded), steps: own.map((p: any) => stepOf(p.path)).filter((x: Step, i: number, l: Step[]) => x !== l[i - 1]), trip: trips.reverse().find((t) => t.price) || trips[0] || null };
  });
  return { ...base, visits, bookings: bookings.map((b: any) => ({ ...b, price: Number(b.price) || 0, at: Number(b.at) })) };
}

// ---- Dönem karşılaştırması (bütün ziyaretler, sadece kaydı duranlar değil) -----------------------

export async function replayCompare(days: number) {
  await ensureReplayTables();
  const now = replayNow(), start = dayStart(days - 1), span = now - start;
  const theirs = 'NOT EXISTS (SELECT 1 FROM replay_own o WHERE o.visitor_id = s.visitor_id)'; // "Bizim" cihazlar sayılmaz
  const count = async (from: number, to: number) => {
    const range = [sqlUtc(from), sqlUtc(to)];
    const [[v], [b]] = await Promise.all([
      query<any>(`SELECT COUNT(DISTINCT s.session_id) AS visits, COUNT(DISTINCT CASE WHEN pv.path LIKE '%/ergebnisse%' THEN s.session_id END) AS prices, COUNT(DISTINCT CASE WHEN pv.path LIKE '%/buchen%' THEN s.session_id END) AS forms
          FROM visitor_sessions s LEFT JOIN visitor_pageviews pv ON pv.session_id = s.session_id WHERE s.is_bot = 0 AND ${theirs} AND s.first_seen >= ? AND s.first_seen < ?`, range),
      query<any>(`SELECT COUNT(DISTINCT b.session_id) AS n FROM bookings b JOIN visitor_sessions s ON s.session_id = b.session_id WHERE b.status <> 'cancelled' AND s.is_bot = 0 AND ${theirs} AND s.first_seen >= ? AND s.first_seen < ?`, range),
    ]);
    return { visits: Number(v?.visits) || 0, prices: Number(v?.prices) || 0, forms: Number(v?.forms) || 0, booked: Number(b?.n) || 0 };
  };
  const [current, previous] = await Promise.all([count(start, now), count(start - days * 86_400_000, start - days * 86_400_000 + span)]);
  return { days, current, previous };
}

// ---- Etiketler, notlar, sorun durumu -----------------------------------------------------------

export type TagDef = { id: number; label: string; color: string };
export const tagDefs = () => query<TagDef>('SELECT id, label, color FROM replay_tag_defs ORDER BY sort, id');

/** Etiket listesini kaydeder. Listeden çıkan etiket, kayıtlardan da silinir. */
export async function saveTagDefs(list: Array<{ id?: unknown; label?: unknown; color?: unknown }>): Promise<TagDef[]> {
  await ensureReplayTables();
  const clean = list.map((t) => ({ id: Number(t.id) || 0, label: String(t.label || '').trim().slice(0, 40), color: TAG_COLORS.includes(String(t.color)) ? String(t.color) : 'gray' })).filter((t) => t.label).slice(0, 9);
  const keep = clean.filter((t) => t.id > 0).map((t) => t.id), gone = (await tagDefs()).filter((t) => !keep.includes(t.id));
  for (const t of gone) { await run('DELETE FROM replay_tags WHERE tag_id = ?', [t.id]); await run('DELETE FROM replay_tag_defs WHERE id = ?', [t.id]); }
  for (const [i, t] of clean.entries()) {
    if (t.id) await run('UPDATE replay_tag_defs SET label = ?, color = ?, sort = ? WHERE id = ?', [t.label, t.color, i, t.id]);
    else await run('INSERT INTO replay_tag_defs (label, color, sort) VALUES (?, ?, ?)', [t.label, t.color, i]);
  }
  return tagDefs();
}

export async function setTag(ids: string[], tag: number, on: boolean): Promise<void> {
  await ensureReplayTables();
  if (on) await run(`INSERT IGNORE INTO replay_tags (session_id, tag_id) VALUES ${ids.map(() => '(?, ?)').join(',')}`, ids.flatMap((id) => [id, tag]));
  else await run(`DELETE FROM replay_tags WHERE tag_id = ? AND session_id IN (${ids.map(() => '?').join(',')})`, [tag, ...ids]);
}

export async function setMarks(ids: string[], m: { starred?: boolean; watched?: boolean }): Promise<void> {
  const sets = [typeof m.starred === 'boolean' && `starred = ${m.starred ? 1 : 0}`, m.watched === true && 'watched_at = COALESCE(watched_at, NOW())', m.watched === false && 'watched_at = NULL'].filter(Boolean);
  if (!sets.length) return;
  await run(`INSERT IGNORE INTO session_recording_marks (session_id) VALUES ${ids.map(() => '(?)').join(',')}`, ids);
  await run(`UPDATE session_recording_marks SET ${sets.join(', ')} WHERE session_id IN (${ids.map(() => '?').join(',')})`, ids);
}

export async function addNote(sessionId: string, at: number, text: string) {
  await ensureReplayTables();
  const r = await run('INSERT INTO replay_notes (session_id, at_ms, text) VALUES (?, ?, ?)', [sessionId, at, text]);
  return { id: r.insertId, at, text, created: Date.now() };
}
export const dropNote = (id: number) => run('DELETE FROM replay_notes WHERE id = ?', [id]);

export async function setIssue(key: string, status: 'open' | 'done' | 'ignored') {
  await ensureReplayTables();
  if (status === 'open') { await run('DELETE FROM replay_issues WHERE issue_key = ?', [key]); return null; }
  const at = sqlUtc(replayNow());
  await run('INSERT INTO replay_issues (issue_key, status, changed_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE status = VALUES(status), changed_at = VALUES(changed_at)', [key, status, at]);
  return { status, at: replayNow() };
}

/** "Bu bizim cihazımız": pano bu cihazın kayıtlarını saymaz ve göstermez */
export async function setOwn(visitor: string, on: boolean): Promise<void> {
  await ensureReplayTables();
  await run(on ? 'INSERT IGNORE INTO replay_own (visitor_id) VALUES (?)' : 'DELETE FROM replay_own WHERE visitor_id = ?', [visitor]);
}

/** Kaydı silinmiş oturumların analizini, etiketini ve notunu temizler (günde bir) */
export async function dropOrphans(): Promise<void> {
  for (const t of ['replay_insights', 'replay_tags', 'replay_notes']) {
    await run(`DELETE FROM ${t} WHERE session_id NOT IN (SELECT session_id FROM session_recordings)`);
  }
}
