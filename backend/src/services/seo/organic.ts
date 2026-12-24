// How many visits and bookings really come from unpaid search?
//
// A visit with a search engine as referrer is not automatically SEO: somebody who clicked an ad
// last week and now types the name into Google was won by the ad. The overview therefore splits
// every such visit into one of four groups; only `organic` counts as a result of SEO:
//   organic  first contact through an unpaid result
//   ad       the same visitor had clicked an ad in the 30 days before
//   deep     landed on the results / booking / booking-management page — these are noindex, so
//            it is a saved link or an open tab, not a search result
//   mail     opened from a Gmail link (the referrer contains "google" too)

import { query } from '../../db';
import { berlinDateSql, berlinMidnightUtcSql } from '../../utils/berlinTime';

export type OrganicGroup = 'organic' | 'ad' | 'deep' | 'mail';
const AD_WINDOW_DAYS = 30;

export function referrerHost(ref: string | null): string {
  return String(ref || '').toLowerCase().split('://').pop()!.split(/[/?#]/)[0];
}

export function engineOf(host: string): string | null {
  if (/(^|\.)google\.|googlequicksearchbox/.test(host)) return 'Google';
  if (/(^|\.)bing\./.test(host)) return 'Bing';
  if (/duckduckgo/.test(host)) return 'DuckDuckGo';
  if (/(^|\.)ecosia\./.test(host)) return 'Ecosia';
  if (/(^|\.)yahoo\./.test(host)) return 'Yahoo';
  if (/(^|\.)(qwant|startpage|yandex|brave)\./.test(host)) return 'Diğer';
  return null;
}

export const landingPath = (l: string | null) => (String(l || '/').replace(/^https?:\/\/[^/]+/, '').split(/[?#]/)[0].replace(/\/$/, '') || '/');

export function classify(v: { referrer: string | null; landing_page: string | null; ad_before: number | boolean }): { group: OrganicGroup; engine: string } | null {
  const host = referrerHost(v.referrer);
  if (/^com\.google\.android\.gm$|^mail\.|\.mail\./.test(host)) return { group: 'mail', engine: 'E-posta' };
  const engine = engineOf(host);
  if (!engine) return null;
  if (Number(v.ad_before)) return { group: 'ad', engine };
  if (/^(\/(en|tr))?\/(ergebnisse|buchen|buchung)/.test(landingPath(v.landing_page))) return { group: 'deep', engine };
  return { group: 'organic', engine };
}

type Sum = { sessions: number; bookings: number; revenue: number };
const zero = (): Sum => ({ sessions: 0, bookings: 0, revenue: 0 });

export async function organicSplit(days: number) {
  const since = berlinMidnightUtcSql(-(days - 1));
  const from = berlinMidnightUtcSql(-(2 * days - 1));
  const rows = await query<any>(`
    SELECT s.referrer, s.landing_page, DATE_FORMAT(s.first_seen, '%Y-%m-%d') AS d, s.first_seen >= ? AS cur,
           EXISTS (SELECT 1 FROM visitor_sessions a WHERE a.visitor_id = s.visitor_id AND a.id <> s.id
                     AND a.first_seen < s.first_seen AND a.first_seen >= s.first_seen - INTERVAL ${AD_WINDOW_DAYS} DAY
                     AND (a.gclid IS NOT NULL OR a.utm_medium = 'cpc')) AS ad_before,
           (SELECT COUNT(*) FROM bookings b WHERE b.session_id = s.session_id AND b.status <> 'cancelled') AS bookings,
           (SELECT COALESCE(SUM(b.price), 0) FROM bookings b WHERE b.session_id = s.session_id AND b.status <> 'cancelled') AS revenue
      FROM visitor_sessions s
     WHERE s.is_bot = 0 AND s.gclid IS NULL AND COALESCE(s.utm_medium, '') <> 'cpc' AND s.first_seen >= ?
       AND (s.referrer LIKE '%google%' OR s.referrer LIKE '%bing.%' OR s.referrer LIKE '%duckduckgo%' OR s.referrer LIKE '%ecosia.%'
         OR s.referrer LIKE '%yahoo.%' OR s.referrer LIKE '%yandex.%' OR s.referrer LIKE '%qwant.%' OR s.referrer LIKE '%startpage.%' OR s.referrer LIKE '%brave.%')`,
  [since, from]);
  const groups = { organic: zero(), ad: zero(), deep: zero(), mail: zero() } as Record<OrganicGroup, Sum>;
  const previous = { organic: zero(), ad: zero(), deep: zero(), mail: zero() } as Record<OrganicGroup, Sum>;
  const engines = new Map<string, Sum>();
  const landings = new Map<string, Sum>();
  const daily = new Map<string, number>();
  const add = (s: Sum, r: any) => { s.sessions++; s.bookings += Number(r.bookings) || 0; s.revenue += Number(r.revenue) || 0; };
  for (const r of rows) {
    const c = classify(r);
    if (!c) continue;
    add((Number(r.cur) ? groups : previous)[c.group], r);
    if (!Number(r.cur) || c.group !== 'organic') continue;
    if (!engines.has(c.engine)) engines.set(c.engine, zero());
    add(engines.get(c.engine)!, r);
    const p = landingPath(r.landing_page);
    if (!landings.has(p)) landings.set(p, zero());
    add(landings.get(p)!, r);
    daily.set(r.d, (daily.get(r.d) || 0) + 1);
  }
  return {
    current: groups, previous,
    engines: Array.from(engines, ([engine, s]) => ({ engine, ...s })).sort((a, b) => b.sessions - a.sessions),
    landings: Array.from(landings, ([path, s]) => ({ path, ...s })).sort((a, b) => b.sessions - a.sessions),
    daily: Array.from({ length: days }, (_, i) => { const d = berlinDateSql(-(days - 1) + i); return { date: d, sessions: daily.get(d) || 0 }; }),
  };
}
