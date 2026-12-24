// Keyword board (SEO → Kelimeler): every search term we know about in one list — Search Console,
// our own Google Ads search terms, followed keywords and, if a service is connected, volume,
// difficulty and the live Google result list.
//
// "What is this keyword worth?" is answered with our own money: the latest Ads report says how often
// the term was searched while we advertised, what a click costs and how often it became a booking.

import { query, run } from '../../db';
import { berlinDateSql } from '../../utils/berlinTime';
import { expectedCtr, pathOf } from './analytics';
import { trackedKeywordList } from './insights';
import { fetchMetrics, fetchSerp, OWN, SISTERS } from './providers';

export type KwGroup = 'main' | 'city' | 'english' | 'other';
const TARGET_RANK = 3;
export const fold = (s: string) => s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
/** People type „münchen“, „munchen“ and „muenchen“ — one keyword for us. */
export const variantKey = (s: string) => fold(s).replace(/\bmunchen(er|s)?\b/g, 'muenchen$1');
export const cleanKeyword = (s: unknown) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 180);

type Ads = { impressions: number; clicks: number; cost: number; conversions: number };

const addAds = (a: Ads | undefined, b: Ads): Ads => (a ? { impressions: a.impressions + b.impressions, clicks: a.clicks + b.clicks, cost: a.cost + b.cost, conversions: a.conversions + b.conversions } : { ...b });

let adsCache: { at: number; id: number; value: { from: string | null; to: string | null; days: number; terms: Map<string, Ads>; avgConv: number } } | null = null;
/** Latest search-term report only: the weekly imports overlap (rolling 30 days), adding them up would count twice. */
export async function adsTerms() {
  const [imp] = await query<any>(`SELECT id, DATE_FORMAT(period_from, '%Y-%m-%d') AS f, DATE_FORMAT(period_to, '%Y-%m-%d') AS t, DATEDIFF(period_to, period_from) + 1 AS days
    FROM ads_imports WHERE kind = 'search_terms' ORDER BY period_to DESC, id DESC LIMIT 1`);
  if (!imp) return { from: null, to: null, days: 30, terms: new Map<string, Ads>(), avgConv: 0.1 };
  if (adsCache && adsCache.id === imp.id && Date.now() - adsCache.at < 600_000) return adsCache.value;
  const rows = await query<any>(`SELECT LOWER(term) AS term, SUM(impressions) AS i, SUM(clicks) AS c, SUM(cost) AS cost, SUM(conversions) AS conv
    FROM ads_search_terms WHERE import_id = ? GROUP BY LOWER(term)`, [imp.id]);
  const terms = new Map<string, Ads>(rows.map((r) => [cleanKeyword(r.term), { impressions: +r.i || 0, clicks: +r.c || 0, cost: +r.cost || 0, conversions: +r.conv || 0 }]));
  let clicks = 0; let conv = 0;
  terms.forEach((t) => { clicks += t.clicks; conv += t.conversions; });
  const value = { from: imp.f, to: imp.t, days: Number(imp.days) || 30, terms, avgConv: clicks ? conv / clicks : 0.1 };
  adsCache = { at: Date.now(), id: imp.id, value };
  return value;
}

/** Monthly effect of standing at `rank`: clicks, bookings, and what the same clicks cost in Ads. */
export function worthAt(rank: number, demand: number, ads: Ads | null, avgConv: number, avgCpc: number) {
  const clicks = demand * expectedCtr(rank);
  // Few clicks say little about the booking rate → pulled towards the average of all terms.
  const conv = ads ? (ads.conversions + 20 * avgConv) / (ads.clicks + 20) : avgConv;
  const cpc = ads && ads.clicks >= 3 ? ads.cost / ads.clicks : avgCpc;
  return { clicks, bookings: clicks * conv, adsCost: clicks * cpc };
}

let placeCache: { at: number; list: string[] } | null = null;
async function places(): Promise<string[]> {
  if (placeCache && Date.now() - placeCache.at < 3600_000) return placeCache.list;
  const rows = await query<{ url: string }>(`SELECT url FROM seo_index_pages WHERE url LIKE '%.taxi/blog/taxi-%-flughafen-muenchen'`);
  const list = rows.map((r) => /\/blog\/taxi-(.+)-flughafen-muenchen$/.exec(r.url)?.[1].replace(/-/g, ' ') || '').filter((x) => x.length >= 4 && x !== 'muenchen').sort((a, b) => b.length - a.length);
  placeCache = { at: Date.now(), list };
  return list;
}
export function groupOf(kw: string, placeList: string[]): { group: KwGroup; place: string | null } {
  const f = ` ${variantKey(kw).replace(/-/g, ' ')} `;
  const place = placeList.find((p) => f.includes(` ${p} `)) || null;
  if (place) return { group: 'city', place };
  if (/\b(airport|munich|cab|shuttle to|transfer to|from|city centre|city center)\b/.test(f)) return { group: 'english', place: null };
  if (/taxi|transfer|shuttle|fahrdienst/.test(f) && /flughafen|\bmuc\b|muenchen|airport/.test(f)) return { group: 'main', place: null };
  return { group: 'other', place: null };
}

const agg = `COALESCE(SUM(clicks), 0) AS clicks, COALESCE(SUM(impressions), 0) AS impressions, COALESCE(SUM(position * impressions) / NULLIF(SUM(impressions), 0), 0) AS position`;
const nums = (r: any) => ({ clicks: Number(r.clicks) || 0, impressions: Number(r.impressions) || 0, position: Number(r.position) || 0 });

export async function keywordBoard(days: number) {
  const end = berlinDateSql(-2); const start = berlinDateSql(-(days + 1));
  const pEnd = berlinDateSql(-(days + 2)); const pStart = berlinDateSql(-(2 * days + 1));
  const [cur, prev, pages, weekly, tracked, ads, metrics, serps, placeList] = await Promise.all([
    query<any>(`SELECT query, ${agg} FROM seo_gsc_daily WHERE date BETWEEN ? AND ? GROUP BY query`, [start, end]),
    query<any>(`SELECT query, ${agg} FROM seo_gsc_daily WHERE date BETWEEN ? AND ? GROUP BY query`, [pStart, pEnd]),
    query<any>(`SELECT query, page, SUM(impressions) AS imp FROM seo_gsc_daily WHERE date BETWEEN ? AND ? GROUP BY query, page`, [start, end]),
    query<any>(`SELECT query, YEARWEEK(date, 3) AS wk, SUM(position * impressions) / NULLIF(SUM(impressions), 0) AS pos FROM seo_gsc_daily WHERE date >= ? GROUP BY query, wk ORDER BY wk`, [berlinDateSql(-84)]),
    trackedKeywordList(), adsTerms(),
    query<any>(`SELECT keyword, volume, cpc_usd, difficulty, provider FROM seo_keyword_metrics`),
    query<any>(`SELECT s.keyword, s.our_position, s.depth, DATE_FORMAT(s.checked_at, '%Y-%m-%dT%H:%i:%sZ') AS checked_at FROM seo_serp s
      JOIN (SELECT keyword, MAX(id) AS id FROM seo_serp GROUP BY keyword) l ON l.id = s.id`),
    places(),
  ]);
  // One row per keyword: spelling variants are added up under the most common spelling.
  const label = new Map<string, { text: string; weight: number }>();
  const vk = (raw: unknown, weight = 0) => {
    const text = cleanKeyword(raw); const k = variantKey(text); const l = label.get(k);
    // A spelling with umlauts wins, then the one seen most.
    const w = weight + (/[äöüß]/.test(text) ? 1e9 : 0);
    if (!l || w > l.weight) label.set(k, { text, weight: w });
    return k;
  };
  const sumGsc = (rows: any[]) => {
    const m = new Map<string, { clicks: number; impressions: number; position: number }>();
    for (const r of rows) {
      const n = nums(r); const k = vk(r.query, n.impressions); const o = m.get(k);
      const imp = (o?.impressions || 0) + n.impressions;
      m.set(k, { clicks: (o?.clicks || 0) + n.clicks, impressions: imp, position: imp ? ((o ? o.position * o.impressions : 0) + n.position * n.impressions) / imp : 0 });
    }
    return m;
  };
  const byKey = <T>(rows: any[], f: (r: any) => T) => new Map<string, T>(rows.map((r) => [vk(r.keyword), f(r)]));
  const curM = sumGsc(cur); const prevM = sumGsc(prev);
  const metM = byKey(metrics, (r) => ({ volume: r.volume as number | null, cpc: r.cpc_usd == null ? null : Number(r.cpc_usd), difficulty: r.difficulty as number | null, provider: r.provider as string }));
  const serpM = byKey(serps, (r) => ({ position: r.our_position as number | null, depth: r.depth as number, checked_at: r.checked_at as string }));
  const pageM = new Map<string, Array<{ page: string; imp: number }>>();
  for (const r of pages) {
    const k = vk(r.query); const page = pathOf(r.page); const l = pageM.get(k) || []; const hit = l.find((x) => x.page === page);
    if (hit) hit.imp += Number(r.imp); else l.push({ page, imp: Number(r.imp) });
    pageM.set(k, l);
  }
  const sparkM = new Map<string, number[]>();
  for (const r of weekly) if (r.pos != null) { const k = vk(r.query); sparkM.set(k, [...(sparkM.get(k) || []), Number(r.pos)]); }
  const trackedSet = new Set(tracked.map((t) => vk(t, 1e6)));
  const adsM = new Map<string, Ads>();
  ads.terms.forEach((t, term) => { const k = vk(term, t.impressions); adsM.set(k, addAds(adsM.get(k), t)); });
  const all = new Set<string>([...Array.from(curM.keys()), ...Array.from(trackedSet), ...Array.from(serpM.keys())]);
  adsM.forEach((t, k) => { if (t.clicks >= 2 || t.conversions > 0 || t.impressions >= 40) all.add(k); });

  let cost = 0; let clicks = 0;
  ads.terms.forEach((t) => { cost += t.cost; clicks += t.clicks; });
  const avgCpc = clicks ? cost / clicks : 1.3;
  const rows = Array.from(all).filter(Boolean).map((k) => {
    const text = label.get(k)?.text || k; const g = curM.get(k) || null; const a = adsM.get(k) || null; const m = metM.get(k) || null; const s = serpM.get(k) || null;
    const pg = (pageM.get(k) || []).sort((x, y) => y.imp - x.imp); const total = pg.reduce((n, x) => n + x.imp, 0);
    const demand = m?.volume ?? (a ? Math.round((a.impressions / ads.days) * 30) : g ? Math.round((g.impressions / days) * 30) : 0);
    const position = s?.position ?? (g?.position || null);
    const w = worthAt(TARGET_RANK, demand, a, ads.avgConv, avgCpc);
    return {
      keyword: text, ...groupOf(text, placeList), tracked: trackedSet.has(k),
      gsc: g, prev: prevM.get(k) || null, page: pg[0]?.page || null,
      competing: total >= 20 ? pg.filter((x) => x.imp / total >= 0.15).length : pg.length ? 1 : 0,
      spark: sparkM.get(k) || [], ads: a, metrics: m, serp: s, position, demand, demand_source: m?.volume != null ? 'volume' : a ? 'ads' : g ? 'gsc' : null,
      worth: { clicks: w.clicks, bookings: w.bookings, adsCost: w.adsCost },
      priority: priority(position, w.adsCost, trackedSet.has(k)),
    };
  }).sort((a, b) => b.priority - a.priority);
  return { days, period: { start, end }, ads: { from: ads.from, to: ads.to, avgConv: ads.avgConv, avgCpc, cost }, rows: rows.slice(0, 1500), total: rows.length, tracked };
}

/** Worth of rank 3 × how close we are. Rank 60 is not hopeless, but rank 12 pays off much sooner. */
export function priority(position: number | null, adsCost: number, tracked: boolean) {
  const near = position == null ? 0.25 : position <= 3 ? 0.2 : position <= 10 ? 1 : position <= 20 ? 0.9 : position <= 50 ? 0.5 : 0.3;
  return adsCost * near + (tracked ? 0.5 : 0);
}

export async function keywordDetail(raw: string) {
  const kw = cleanKeyword(raw);
  const key = variantKey(kw);
  const ads = await adsTerms();
  const known = await query<{ query: string }>(`SELECT DISTINCT BINARY query AS query FROM seo_gsc_daily WHERE date >= ?`, [berlinDateSql(-180)]);
  const spellings = Array.from(new Set([kw, ...known.map((k) => String(k.query)).filter((q) => variantKey(cleanKeyword(q)) === key)])).slice(0, 12);
  const IN = spellings.map(() => '?').join(',');
  const [history, pageRows, metric, serps, tracked, placeList] = await Promise.all([
    query<any>(`SELECT DATE_FORMAT(date, '%Y-%m-%d') AS date, ${agg} FROM seo_gsc_daily WHERE query IN (${IN}) AND date >= ? GROUP BY date ORDER BY date`, [...spellings, berlinDateSql(-180)]),
    query<any>(`SELECT page, ${agg} FROM seo_gsc_daily WHERE query IN (${IN}) AND date >= ? GROUP BY page ORDER BY impressions DESC LIMIT 8`, [...spellings, berlinDateSql(-90)]),
    query<any>(`SELECT volume, cpc_usd, competition, difficulty, trend, provider, DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%sZ') AS updated_at FROM seo_keyword_metrics WHERE keyword = ?`, [kw]),
    query<any>(`SELECT id, provider, DATE_FORMAT(checked_at, '%Y-%m-%dT%H:%i:%sZ') AS checked_at, depth, our_position, our_url, features, results FROM seo_serp WHERE keyword = ? ORDER BY id DESC LIMIT 60`, [kw]),
    trackedKeywordList(), places(),
  ]);
  let a: Ads | null = null;
  ads.terms.forEach((t, term) => { if (variantKey(term) === key) a = addAds(a || undefined, t); });
  let cost = 0; let clicks = 0; ads.terms.forEach((t) => { cost += t.cost; clicks += t.clicks; });
  const avgCpc = clicks ? cost / clicks : 1.3;
  const m = metric[0] || null;
  const gscMonth = history.filter((h) => h.date >= berlinDateSql(-32)).reduce((n, h) => n + Number(h.impressions), 0);
  const demand = m?.volume ?? (a ? Math.round(((a as Ads).impressions / ads.days) * 30) : gscMonth);
  const words = kw.split(' ').filter((w) => w.length > 3);
  const related = Array.from(ads.terms.entries())
    .filter(([t]) => variantKey(t) !== key && words.filter((w) => t.includes(w)).length >= Math.min(2, words.length))
    .sort((x, y) => y[1].conversions - x[1].conversions || y[1].clicks - x[1].clicks).slice(0, 8).map(([keyword, v]) => ({ keyword, ...v }));
  const last = serps[0];
  return {
    keyword: kw, ...groupOf(kw, placeList), tracked: tracked.some((t) => variantKey(cleanKeyword(t)) === key), spellings,
    history: history.map((h) => ({ date: h.date, ...nums(h) })),
    pages: pageRows.map((p) => ({ page: pathOf(p.page), ...nums(p) })),
    ads: a, ads_period: { from: ads.from, to: ads.to }, metrics: m ? { ...m, cpc_usd: m.cpc_usd == null ? null : Number(m.cpc_usd), trend: m.trend ? JSON.parse(m.trend) : null } : null,
    demand, demand_source: m?.volume != null ? 'volume' : a ? 'ads' : 'gsc',
    simulator: [1, 2, 3, 5, 8, 10, 15].map((rank) => ({ rank, ...worthAt(rank, demand, a, ads.avgConv, avgCpc) })),
    serp: last ? { provider: last.provider, checked_at: last.checked_at, depth: last.depth, our_position: last.our_position, our_url: last.our_url, features: JSON.parse(last.features || '{}'), results: JSON.parse(last.results).slice(0, 20) } : null,
    serp_history: serps.map((s) => ({ date: s.checked_at, position: s.our_position })).reverse(),
    related,
  };
}

export async function setTracked(keyword: string, on: boolean): Promise<string[]> {
  const kw = cleanKeyword(keyword);
  const list = (await trackedKeywordList()).map(cleanKeyword).filter((k) => variantKey(k) !== variantKey(kw));
  if (on && kw) list.push(kw);
  if (list.length > 60) throw new Error('En fazla 60 kelime takip edilebilir');
  const v = JSON.stringify(list);
  await run(`INSERT INTO settings (setting_key, setting_value) VALUES ('seo_tracked_keywords', ?) ON DUPLICATE KEY UPDATE setting_value = ?, updated_at = NOW()`, [v, v]);
  return list;
}

/** Live Google check of one keyword, stored as a snapshot. */
export async function checkSerp(keyword: string, depth = 30) {
  const kw = cleanKeyword(keyword);
  const r = await fetchSerp(kw, depth);
  const ours = r.rows.find((x) => OWN.test(x.domain));
  await run(`INSERT INTO seo_serp (keyword, provider, checked_at, depth, our_position, our_url, features, results) VALUES (?, ?, NOW(), ?, ?, ?, ?, ?)`,
    [kw, r.provider, depth, ours?.position ?? null, ours?.url?.slice(0, 700) ?? null, JSON.stringify(r.features), JSON.stringify(r.rows.map((x) => ({ ...x, own: OWN.test(x.domain), sister: SISTERS.test(x.domain) })))]);
  return { keyword: kw, position: ours?.position ?? null, provider: r.provider };
}

export async function refreshMetrics(keywords: string[]) {
  const list = Array.from(new Set(keywords.map(cleanKeyword).filter(Boolean))).slice(0, 500);
  if (!list.length) return { updated: 0 };
  const { provider, rows } = await fetchMetrics(list);
  for (const m of rows) {
    const v = [m.volume, m.cpc, m.competition, m.difficulty, m.trend ? JSON.stringify(m.trend) : null, provider];
    await run(`INSERT INTO seo_keyword_metrics (keyword, volume, cpc_usd, competition, difficulty, trend, provider, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())
      ON DUPLICATE KEY UPDATE volume = ?, cpc_usd = ?, competition = ?, difficulty = ?, trend = ?, provider = ?, updated_at = NOW()`, [cleanKeyword(m.keyword), ...v, ...v]);
  }
  return { updated: rows.length, provider };
}
