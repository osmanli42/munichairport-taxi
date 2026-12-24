// Who stands above us? Built from the weekly result lists that frontend/scripts/seo-tracker saves on
// Mondays (deepsearch-*.json) plus our own live checks (seo_serp).

import fs from 'fs';
import path from 'path';
import { query } from '../../db';
import { SEO_TRACKER_DIR } from './insights';
import { domainOf, OWN, SISTERS } from './providers';

export type RivalKind = 'own' | 'sister' | 'directory' | 'platform' | 'airport' | 'taxi';
const DIRECTORY = /(^|\.)(cylex|11880|gelbeseiten|dasoertliche|das-oertliche|stadtbranchenbuch|yelp|golocal|branchenbuch|meinestadt|tripadvisor|rome2rio|wikivoyage|wikipedia|reddit|gutefrage|muenchen|merkur|sueddeutsche|facebook|instagram|youtube)\./;
const PLATFORM = /(^|\.)(uber|sixt|bolt|free-now|freenow|taxi|mytaxi|getyourguide|viator|booking|welcomepickups|hoppa|suntransfers|mozio|blacklane|getransfer|kiwitaxi|jayride|checkmybus|flixbus|busliniensuche|taxi-rechner|taxi-calculator|bettertaxi|talixo|holidaytaxis|daytrip)\./;
export function rivalKind(d: string): RivalKind {
  if (OWN.test(d)) return 'own';
  if (SISTERS.test(d)) return 'sister';
  if (/munich-airport\.(de|com)$/.test(d)) return 'airport';
  if (PLATFORM.test(d)) return 'platform';
  return DIRECTORY.test(d) ? 'directory' : 'taxi';
}

type Week = { date: string; keywords: Record<string, Array<{ position: number; domain: string; url: string; title: string }>> };
let cache: { key: string; weeks: Week[] } | null = null;
function weeklyFiles(): Week[] {
  let files: string[] = [];
  try { files = fs.readdirSync(SEO_TRACKER_DIR).filter((f) => /^deepsearch-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().slice(-26); } catch { return []; }
  const key = files.join();
  if (cache?.key === key) return cache.weeks;
  const weeks: Week[] = [];
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(SEO_TRACKER_DIR, f), 'utf8'));
      const keywords: Week['keywords'] = {};
      for (const [k, v] of Object.entries<any>(j.competitors?.keywords || {})) {
        const rows = (v?.top10 || []).map((r: any) => ({ position: Number(r.position), domain: domainOf(r.link), url: r.link, title: String(r.title || '') })).filter((r: any) => r.domain);
        if (rows.length) keywords[k.toLowerCase()] = rows;
      }
      if (Object.keys(keywords).length) weeks.push({ date: f.slice(11, 21), keywords });
    } catch { /* a broken file only costs that week */ }
  }
  cache = { key, weeks };
  return weeks;
}

export async function rivalMatrix() {
  const weeks: Week[] = weeklyFiles().map((w) => ({ date: w.date, keywords: { ...w.keywords } }));
  // Live checks count for the day they were made (latest per keyword and day).
  const live = await query<any>(`SELECT keyword, DATE_FORMAT(checked_at, '%Y-%m-%d') AS d, results FROM seo_serp WHERE checked_at >= NOW() - INTERVAL 180 DAY ORDER BY id`);
  for (const s of live) {
    let w = weeks.find((x) => x.date === s.d);
    if (!w) { w = { date: s.d, keywords: {} }; weeks.push(w); }
    w.keywords[s.keyword] = JSON.parse(s.results).filter((r: any) => r.position <= 10).map((r: any) => ({ position: r.position, domain: r.domain, url: r.url, title: r.title }));
  }
  weeks.sort((a, b) => a.date.localeCompare(b.date));
  if (!weeks.length) return { available: false as const };
  // Every keyword keeps its own latest and previous list: live checks may cover only some keywords.
  const kws = Array.from(new Set(weeks.flatMap((w) => Object.keys(w.keywords))));
  const latest = new Map<string, { date: string; rows: Week['keywords'][string]; before: Week['keywords'][string]; dates: string[] }>();
  for (const k of kws) {
    const seen = weeks.filter((w) => w.keywords[k]);
    const last = seen[seen.length - 1]; const older = seen.slice(0, -1).reverse().find((w) => Date.parse(last.date) - Date.parse(w.date) >= 20 * 86400_000) || seen[seen.length - 2];
    latest.set(k, { date: last.date, rows: last.keywords[k], before: older?.keywords[k] || [], dates: seen.map((w) => w.date) });
  }
  const best = (rows: Week['keywords'][string], d: string) => { const p = rows.filter((r) => r.domain === d).map((r) => r.position); return p.length ? Math.min(...p) : null; };
  const domains = new Set<string>(); latest.forEach((l) => l.rows.forEach((r) => domains.add(r.domain)));
  const rows = Array.from(domains).map((domain) => {
    const cells = kws.map((k) => {
      const l = latest.get(k)!; const now = best(l.rows, domain); const before = l.before.length ? best(l.before, domain) : null;
      const hit = l.rows.find((r) => r.domain === domain);
      return { keyword: k, now, before, url: hit?.url || null, title: hit?.title || null };
    });
    const weeksIn = weeks.filter((w) => Object.values(w.keywords).some((l) => l.some((r) => r.domain === domain))).length;
    return { domain, kind: rivalKind(domain), cells, keywords_in: cells.filter((c) => c.now != null).length, avg: avg(cells.map((c) => c.now)), weeks_in: weeksIn, weeks_total: weeks.length };
  }).sort((a, b) => b.keywords_in - a.keywords_in || (a.avg || 99) - (b.avg || 99));
  const changes = kws.flatMap((k) => {
    const l = latest.get(k)!; if (!l.before.length) return [];
    const now = new Set(l.rows.map((r) => r.domain)); const old = new Set(l.before.map((r) => r.domain));
    return [...Array.from(now).filter((d) => !old.has(d)).map((d) => ({ keyword: k, domain: d, kind: rivalKind(d), type: 'in' as const, position: best(l.rows, d) })),
      ...Array.from(old).filter((d) => !now.has(d)).map((d) => ({ keyword: k, domain: d, kind: rivalKind(d), type: 'out' as const, position: best(l.before, d) }))];
  });
  return { available: true as const, keywords: kws.map((k) => ({ keyword: k, date: latest.get(k)!.date })), weeks: weeks.length, first: weeks[0].date, last: weeks[weeks.length - 1].date, rows, changes };
}
const avg = (l: Array<number | null>) => { const v = l.filter((x): x is number => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
