// Google title and description per page, editable without a deploy. The website asks
// GET /api/seo/overrides (cached for a minute) and keeps its built-in text for every page that has
// no active row, so switching the feature off restores the original site immediately.
//
// Prices are never typed in by hand: pages that show a price offer the placeholder {preis}, which
// the page fills with the live price.

import { query, run } from '../../db';
import { getConfig, setConfig } from './config';

const ENABLED = 'overrides_enabled';
export const overridesEnabled = () => getConfig<boolean>(ENABLED, true);
export const setOverridesEnabled = (on: boolean) => setConfig(ENABLED, on);

export type Override = { path: string; title: string | null; description: string | null; active: boolean; action_id: number | null; updated_at: string };

// Pages whose generateMetadata goes through withSeoOverride() (frontend/src/lib/seoOverrides.ts).
const FIXED = new Set(['/', '/about', '/contact', '/faq', '/vehicles', '/business', '/leistungen', '/krankenfahrten', '/sightseeing', '/stadion-konzerte', '/oktoberfest',
  '/treffpunkt-flughafen-muenchen', '/messe-muenchen-transfer', '/munich-airport-to-city-centre', '/blog/taxi-flughafen-muenchen']);
const CITY = /^\/blog\/taxi-[a-z0-9-]+-flughafen-muenchen$/;
export const localeOf = (p: string): 'de' | 'en' | 'tr' => (/^\/en(\/|$)/.test(p) ? 'en' : /^\/tr(\/|$)/.test(p) ? 'tr' : 'de');
export const basePath = (p: string) => p.replace(/^\/(en|tr)(?=\/|$)/, '') || '/';
export const editable = (p: string) => FIXED.has(basePath(p)) || CITY.test(basePath(p));

export type Var = { name: string; label: string; sample: string };
const VAR_PRICE: Var = { name: 'preis', label: 'Güncel fiyat', sample: '96,50 €' };
export function varsFor(p: string): Var[] {
  const b = basePath(p);
  if (CITY.test(b)) return [VAR_PRICE, { name: 'km', label: 'Kilometre', sample: '42' }, { name: 'min', label: 'Süre (dakika)', sample: '35' }];
  if (['/messe-muenchen-transfer', '/munich-airport-to-city-centre', '/blog/taxi-flughafen-muenchen'].includes(b)) return [VAR_PRICE];
  return [];
}
/** Same list, but the examples are the numbers this very page shows right now. */
export function varsWithSamples(p: string, text: string): Var[] {
  const found: Record<string, string | undefined> = { preis: PRICE_RE.exec(text)?.[0], km: /(\d+)\s?km\b/i.exec(text)?.[1], min: /(\d+)\s?(?:min|dk|dakika)/i.exec(text)?.[1] };
  return varsFor(p).map((v) => ({ ...v, sample: found[v.name] || v.sample }));
}
const PRICE_RE = /(€\s?\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s?(?:€|Euro\b|EUR\b))/i;
/** The live text with the price turned back into its placeholder — the starting point for editing. */
export const toTemplate = (p: string, text: string) => (varsFor(p).some((v) => v.name === 'preis') ? text.replace(new RegExp(PRICE_RE.source, 'gi'), '{preis}') : text);
const filled = (p: string, text: string) => varsFor(p).reduce((t, v) => t.split(`{${v.name}}`).join(v.sample), text);

export const TITLE_MAX = 60;
export const DESC_MAX = 160;
// Claims we must not make (competition law, transport tariff) — also for AI texts.
const FORBIDDEN: Array<[RegExp, string]> = [
  [/\d+\s?(%|prozent|percent|yüzde)|(%|yüzde)\s?\d+/i, 'Yüzde indirim iddiası yazma'],
  [/günstigste|billigste|cheapest|en ucuz|best(er|en)? preis|best price/i, '„En ucuz / en iyi fiyat“ iddiası yazma'],
  [/ohne taxameter|no (taxi)?meter|taksimetresiz/i, '„Taksimetresiz“ ifadesi yazma'],
  [/sofort(ige)?\s?(buchungs)?best[äa]tig|instant confirm|anında onay/i, 'Anında onay sözü verme, onay ayrıca gönderiliyor'],
  [/nr\.?\s?1|nummer 1|#1|number one|1 numara/i, '„1 numara“ iddiası yazma'],
];

/** Claims that must not appear in any text of the site. */
export const claimErrors = (text: string) => FORBIDDEN.filter(([re]) => re.test(text)).map(([, msg]) => msg);

export function checkMeta(path: string, title: string, description: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const t = filled(path, title);
  const d = filled(path, description);
  if (!editable(path)) errors.push('Bu sayfanın başlığı buradan değiştirilemiyor');
  if (!title.trim() && !description.trim()) errors.push('Başlık ve açıklama boş');
  const names = varsFor(path).map((v) => v.name);
  const unknown = Array.from(`${title} ${description}`.matchAll(/\{([^}]*)\}/g)).map((m) => m[1]).filter((n) => !names.includes(n));
  if (unknown.length) errors.push(`Bu sayfada olmayan alan: {${unknown[0]}}`);
  if (/[<>]/.test(title + description)) errors.push('< ve > kullanılamaz');
  if (PRICE_RE.test(`${title} ${description}`)) errors.push(names.includes('preis') ? 'Fiyatı elle yazma, {preis} kullan. Fiyat değişince başlık da değişir.' : 'Fiyat yazma, fiyat değişince başlık yanlış kalır.');
  errors.push(...claimErrors(`${title} ${description}`));
  if (t.length > 70) errors.push(`Başlık çok uzun (${t.length}/${TITLE_MAX})`);
  else if (t.length > TITLE_MAX) warnings.push(`Başlık ${t.length} karakter, Google sonunu kesebilir`);
  if (title.trim() && t.length < 25) warnings.push('Başlık kısa, yer boş kalıyor');
  if (d.length > 200) errors.push(`Açıklama çok uzun (${d.length}/${DESC_MAX})`);
  else if (d.length > DESC_MAX) warnings.push(`Açıklama ${d.length} karakter, Google sonunu kesebilir`);
  return { errors: Array.from(new Set(errors)), warnings };
}

const SELECT = `SELECT path, title, description, active, action_id, DATE_FORMAT(updated_at, '%Y-%m-%dT%H:%i:%sZ') AS updated_at FROM seo_overrides`;
const toRow = (r: any): Override => ({ ...r, active: !!r.active });
export async function listOverrides(): Promise<Override[]> { return (await query<any>(`${SELECT} ORDER BY updated_at DESC`)).map(toRow); }
export async function getOverride(path: string): Promise<Override | null> {
  const [r] = await query<any>(`${SELECT} WHERE path = ? AND active = 1`, [path]);
  return r ? toRow(r) : null;
}
export async function putOverride(path: string, title: string | null, description: string | null, actionId: number | null) {
  const v = [title?.trim() || null, description?.trim() || null, actionId];
  await run(`INSERT INTO seo_overrides (path, title, description, active, action_id, updated_at) VALUES (?, ?, ?, 1, ?, NOW())
    ON DUPLICATE KEY UPDATE title = ?, description = ?, active = 1, action_id = ?, updated_at = NOW()`, [path, ...v, ...v]);
}
export const removeOverride = (path: string) => run(`UPDATE seo_overrides SET active = 0, updated_at = NOW() WHERE path = ?`, [path]);

/** What the website reads. */
export async function publicOverrides(): Promise<Record<string, { t?: string; d?: string }>> {
  if (!(await overridesEnabled())) return {};
  const rows = await query<any>(`SELECT path, title, description FROM seo_overrides WHERE active = 1`);
  return Object.fromEntries(rows.map((r) => [r.path, { ...(r.title ? { t: r.title } : {}), ...(r.description ? { d: r.description } : {}) }]));
}

// ---- Shortening without AI --------------------------------------------------------------------------

// Only whole parts are dropped (a subtitle, a sentence, the end of a list). When that is not enough,
// the text stays as it is — a half sentence in Google would be worse than a cut-off one.

export function shortenTitle(title: string, max = TITLE_MAX): string {
  let t = title.trim();
  while (t.length > max) {
    const cut = Math.max(t.lastIndexOf(' | '), t.lastIndexOf(' – '), t.lastIndexOf(' - '), t.lastIndexOf(' · '), t.lastIndexOf(': '));
    if (cut < 25) return title.trim();
    t = t.slice(0, cut).trim();
  }
  return t;
}
export function shortenDescription(text: string, max = DESC_MAX): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  const sentence = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
  if (sentence >= 80) return head.slice(0, sentence + 1);
  // A comma or dash inside an enumeration: everything before it still reads as a sentence.
  const clause = Math.max(head.lastIndexOf(', '), head.lastIndexOf(' – '));
  return clause >= 90 ? `${head.slice(0, clause).replace(/[,;:–\s]+$/, '')}.` : t;
}
