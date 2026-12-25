// What the site audit looks at, in one place: the list of checks (shown in SEO → Site sağlığı →
// Kontroller, also the ones that pass) and the analysis of a single page. No database access here;
// audit.ts crawls the site and stores the result.

import crypto from 'crypto';
import * as cheerio from 'cheerio';
import { localeOf } from './overrides';

export const HOST = 'flughafen-muenchen.taxi';
export const SITE = `https://${HOST}`;

export type Severity = 'error' | 'warning' | 'notice';
export type Issue = { url: string; type: string; severity: Severity; detail: string };
export type Group = 'google' | 'text' | 'links' | 'data' | 'safety';
/** Where the admin can fix it: page drawer parts, or `code` = needs a change in the website's code. */
export type Fix = 'meta' | 'section' | 'links' | 'hide' | 'host' | 'code';
export type CheckDef = { type: string; group: Group; /** shown when nothing was found */ ok: string; label: string; fix: string; by: Fix; scope: 'page' | 'site' };

export const GROUPS: Array<[Group, string]> = [['google', 'Google sayfayı alabiliyor mu?'], ['text', 'Başlık ve metin'], ['links', 'Linkler'], ['data', 'Paylaşım ve ek bilgiler'], ['safety', 'Saldırı izi']];

// scope "page": can be judged from the page alone, so one page can be checked again right after a change.
export const CHECKS: CheckDef[] = [
  { type: 'http_error', group: 'google', scope: 'page', by: 'code', ok: 'Bütün sayfalar açılıyor', label: 'Sayfa hata veriyor (4xx/5xx)', fix: 'Sayfa açılmıyor. Önce kendin aç ve bak, sürüyorsa kodda düzeltilmesi gerekir.' },
  { type: 'redirect', group: 'google', scope: 'page', by: 'code', ok: 'Sitemap adresleri doğrudan açılıyor', label: 'Sitemap\'teki adres yönlendiriyor', fix: 'Sitemap\'e son adresin yazılması gerekir.' },
  { type: 'slow', group: 'google', scope: 'page', by: 'code', ok: 'Sayfalar hızlı yanıt veriyor', label: 'Yavaş yanıt (>2,5 sn)', fix: 'Tek seferlik olabilir. Aynı sayfa üst üste çıkarsa sunucuya bakmak gerekir.' },
  { type: 'noindex', group: 'google', scope: 'page', by: 'hide', ok: 'Hiçbir sayfa Google\'a kapalı değil', label: 'Sayfa Google\'a kapalı (noindex)', fix: 'Sayfa Google\'a kapalı. Buradan gizlediysen aynı yerden açabilirsin.' },
  { type: 'canonical_missing', group: 'google', scope: 'page', by: 'code', ok: 'Her sayfada asıl adres (canonical) yazıyor', label: 'Canonical yok', fix: 'Sayfanın asıl adresini Google\'a söyleyen satır eksik.' },
  { type: 'canonical_other', group: 'google', scope: 'page', by: 'code', ok: 'Asıl adresler doğru sayfayı gösteriyor', label: 'Canonical başka adrese işaret ediyor', fix: 'Google bu sayfa yerine diğer adresi gösterir. Bilerek değilse düzeltilmeli.' },
  { type: 'hreflang_missing', group: 'google', scope: 'page', by: 'code', ok: 'Her sayfada diğer dillerin adresi var', label: 'hreflang (de/en) yok', fix: 'Sayfanın diğer dildeki adresleri yazılmalı.' },
  { type: 'hreflang_oneway', group: 'google', scope: 'site', by: 'code', ok: 'Dil bağlantıları karşılıklı', label: 'Dil bağlantısı tek yönlü', fix: 'Diğer dildeki sayfa geri işaret etmiyor. Google bu bağlantıyı o zaman saymaz.' },
  { type: 'sitemap_dates', group: 'google', scope: 'site', by: 'code', ok: 'Sitemap tarihleri gerçek', label: 'Sitemap tarihleri gerçek değil', fix: 'Bütün sayfalar aynı anda değişmiş görünüyor. Google böyle tarihleri dikkate almaz.' },

  { type: 'title_missing', group: 'text', scope: 'page', by: 'meta', ok: 'Her sayfanın Google başlığı var', label: 'Title yok', fix: 'Sayfaya bir Google başlığı yaz.' },
  { type: 'title_long', group: 'text', scope: 'page', by: 'meta', ok: 'Google başlıkları kesilmeden sığıyor', label: 'Title çok uzun (Google ~60 karakter gösterir)', fix: 'Başlığı 60 karakterin altına indir.' },
  { type: 'title_short', group: 'text', scope: 'page', by: 'meta', ok: 'Google başlıkları yeterince uzun', label: 'Title çok kısa (<30)', fix: 'Başlığa aranan kelimeyi ve bir fayda ekle.' },
  { type: 'title_duplicate', group: 'text', scope: 'site', by: 'meta', ok: 'Her sayfanın başlığı farklı', label: 'Aynı title başka sayfada da var', fix: 'Her sayfaya kendi başlığını ver.' },
  { type: 'meta_missing', group: 'text', scope: 'page', by: 'meta', ok: 'Her sayfanın Google açıklaması var', label: 'Meta açıklama yok', fix: '120–160 karakterlik bir açıklama yaz.' },
  { type: 'meta_long', group: 'text', scope: 'page', by: 'meta', ok: 'Google açıklamaları kesilmeden sığıyor', label: 'Meta açıklama çok uzun (>160)', fix: 'Açıklamayı 160 karakterin altına indir.' },
  { type: 'meta_short', group: 'text', scope: 'page', by: 'meta', ok: 'Google açıklamaları yeterince uzun', label: 'Meta açıklama çok kısa (<70)', fix: 'Açıklamayı 120–160 karaktere çıkar.' },
  { type: 'meta_duplicate', group: 'text', scope: 'site', by: 'meta', ok: 'Her sayfanın açıklaması farklı', label: 'Aynı meta açıklama başka sayfada da var', fix: 'Her sayfaya kendi açıklamasını ver.' },
  { type: 'h1_missing', group: 'text', scope: 'page', by: 'code', ok: 'Her sayfanın ana başlığı (H1) var', label: 'H1 yok', fix: 'Sayfanın ana başlığı eksik.' },
  { type: 'h1_multiple', group: 'text', scope: 'page', by: 'code', ok: 'Her sayfada tek ana başlık var', label: 'Birden fazla H1', fix: 'Sayfada tek ana başlık olmalı.' },
  { type: 'h1_offtopic', group: 'text', scope: 'page', by: 'code', ok: 'Ana başlıklar sayfanın konusunu söylüyor', label: 'Ana başlıkta (H1) sayfanın konusu geçmiyor', fix: 'Ana başlık, Google başlığındaki kelimelerden en az birini içermeli.' },
  { type: 'thin_content', group: 'text', scope: 'page', by: 'section', ok: 'Her sayfada yeterli metin var', label: 'İçerik az (<250 kelime)', fix: 'Sayfaya kendi bölümünü ekle.' },
  { type: 'text_shared', group: 'text', scope: 'site', by: 'section', ok: 'Sayfaların kendine ait metni var', label: 'Metnin çoğu başka sayfalarla aynı', fix: 'Sadece bu yere ait bir bölüm ekle: yol, süre, alış noktası, sık yolculuklar.' },
  { type: 'old_year', group: 'text', scope: 'page', by: 'meta', ok: 'Başlıklarda eski yıl yok', label: 'Başlıkta geçmiş bir yıl var', fix: 'Yılı güncelle veya sil.' },
  { type: 'past_event', group: 'text', scope: 'page', by: 'code', ok: 'Sayfalarda geçmiş etkinlik yok', label: 'Sayfadaki etkinlik geçmişte kaldı', fix: 'Yeni yılın tarihleri yazılmalı.' },

  { type: 'broken_link', group: 'links', scope: 'site', by: 'code', ok: 'Site içindeki linkler çalışıyor', label: 'Kırık iç link', fix: 'Link artık olmayan bir sayfaya gidiyor.' },
  { type: 'redirect_link', group: 'links', scope: 'site', by: 'code', ok: 'Linkler doğrudan yeni adrese gidiyor', label: 'Link eski adrese gidiyor', fix: 'Link yönlendirme yerine doğrudan yeni adrese gitmeli.' },
  { type: 'broken_external', group: 'links', scope: 'site', by: 'code', ok: 'Başka sitelere giden linkler çalışıyor', label: 'Başka siteye giden link kırık', fix: 'Karşı sayfa kalkmış. Linki değiştir veya sil.' },
  { type: 'wrong_language_link', group: 'links', scope: 'page', by: 'code', ok: 'İngilizce ve Türkçe sayfalar kendi dilinde link veriyor', label: 'Link ziyaretçiyi Almanca sayfaya atıyor', fix: 'İngilizce ve Türkçe sayfalardaki linkler kendi dilinde kalmalı.' },
  { type: 'weak_inlinks', group: 'links', scope: 'site', by: 'links', ok: 'Her sayfaya en az 3 sayfa link veriyor', label: 'Sayfaya çok az iç link geliyor (<3)', fix: 'Benzer sayfalardan bu sayfaya link ver.' },

  { type: 'og_image_missing', group: 'data', scope: 'page', by: 'code', ok: 'Her sayfanın paylaşım resmi var', label: 'Paylaşım resmi yok (WhatsApp, Facebook)', fix: 'Link paylaşılınca resim çıkmaz.' },
  { type: 'og_image_bad', group: 'data', scope: 'site', by: 'code', ok: 'Paylaşım resimleri açılıyor ve küçük', label: 'Paylaşım resmi açılmıyor veya çok büyük', fix: 'Resim 600 KB\'ın altında olmalı, yoksa WhatsApp göstermeyebilir.' },
  { type: 'og_url_wrong', group: 'data', scope: 'page', by: 'code', ok: 'Paylaşım adresleri doğru', label: 'Paylaşım adresi başka sayfayı gösteriyor', fix: 'og:url sayfanın kendi adresi olmalı.' },
  { type: 'schema_missing', group: 'data', scope: 'page', by: 'code', ok: 'Her sayfada yapılandırılmış veri var', label: 'Yapılandırılmış veri (schema) yok', fix: 'Google\'a sayfanın türünü anlatan ek bilgi eksik.' },
  { type: 'schema_broken', group: 'data', scope: 'page', by: 'code', ok: 'Yapılandırılmış veriler okunuyor', label: 'Yapılandırılmış veri okunamıyor', fix: 'Veride yazım hatası var, Google hiç kullanmaz.' },
  { type: 'schema_fields', group: 'data', scope: 'page', by: 'code', ok: 'Yapılandırılmış veriler eksiksiz', label: 'Yapılandırılmış veride zorunlu alan eksik', fix: 'Eksik alan tamamlanmadan Google zengin sonuç göstermez.' },
  { type: 'img_alt', group: 'data', scope: 'page', by: 'code', ok: 'Resimlerin açıklaması (alt) var', label: 'Resimlerin alt metni eksik', fix: 'Resimlere kısa bir açıklama yazılmalı.' },

  { type: 'foreign_canonical', group: 'safety', scope: 'page', by: 'code', ok: 'Hiçbir sayfa yabancı bir siteyi göstermiyor', label: 'Sayfa asıl adres olarak yabancı bir siteyi gösteriyor', fix: 'Saldırı işareti. Hemen bakılmalı.' },
  { type: 'spam_text', group: 'safety', scope: 'page', by: 'code', ok: 'Sayfalarda yabancı içerik yok', label: 'Sayfada bahis, ilaç gibi yabancı içerik', fix: 'Saldırı işareti. Hemen bakılmalı.' },
  { type: 'cloaking', group: 'safety', scope: 'site', by: 'code', ok: 'Google ve ziyaretçi aynı sayfayı görüyor', label: 'Google\'a farklı sayfa gösteriliyor', fix: 'Saldırı işareti. Google olarak girince başka bir sayfa geliyor.' },
  { type: 'unknown_host', group: 'safety', scope: 'page', by: 'host', ok: 'Sayfalarda tanınmayan adres yok', label: 'Sayfada tanınmayan yabancı adres', fix: 'Adresi biliyorsan „Tanıyorum“ de. Bilmiyorsan saldırı izi olabilir.' },
];
export const ISSUE_LABELS: Record<string, string> = Object.fromEntries(CHECKS.map((c) => [c.type, c.label]));
export const PAGE_TYPES = CHECKS.filter((c) => c.scope === 'page').map((c) => c.type);

// Hosts our own pages use. More can be confirmed in the admin (config key known_hosts).
const KNOWN = ['googletagmanager.com', 'google-analytics.com', 'google.com', 'google.de', 'gstatic.com', 'googleapis.com', 'g.page', 'wa.me', 'whatsapp.com', 'wikimedia.org', 'wikipedia.org',
  'creativecommons.org', 'stripe.com', 'mapbox.com', 'openstreetmap.org', 'cloudflareinsights.com', 'oktoberfest.de', 'munich-airport.de', 'munich-airport.com', 'messe-muenchen.de', 'mvv-muenchen.de', 'bahn.de', 'schema.org'];
const SPAM = /\b(casinos?|kasino|slot (oyun|spiele|machines?|gacor)|viagra|cialis|porno?|bahis|iddaa|togel|judi online|payday loans?|replica watches|sex ?cam)\b/i;

export const fold = (s: string) => s.toLocaleLowerCase('de').replace(/ß/g, 'ss').replace(/ı/g, 'i').replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const words = (s: string) => fold(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
export const sha1 = (...p: string[]) => crypto.createHash('sha1').update(p.join('\u0001')).digest('hex');
export const norm = (u: string) => u.replace(/#.*$/, '').replace(/\/$/, '') || u;
/** Prices and other numbers change every day: they do not count as a change of the page. */
export const stable = (s: string) => s.toLowerCase().replace(/[\d.,€]+/g, ' ').replace(/\s+/g, ' ').trim();
const DATE_WORDS = /(?<!\p{L})(januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember|january|february|march|may|june|july|october|december|ocak|şubat|mart|nisan|mayıs|haziran|temmuz|ağustos|eylül|ekim|kasım|aralık|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?!\p{L})/gu;
const ours = (h: string) => h === HOST || h.endsWith(`.${HOST}`);
const inList = (h: string, list: string[]) => list.some((k) => h === k || h.endsWith(`.${k}`));

export type PageData = {
  title: string; meta: string; h1: string; h1_count: number; canonical: string; noindex: boolean; hreflang_count: number; schema_types: string; word_count: number; alt_ratio: number; internal_links: number;
  text: string; text_hash: string; links: string[]; outlinks: string[]; external: string[]; alternates: string[]; og_image: string;
};
export type Context = { sitemap: Set<string>; knownHosts: string[]; today: string };

const REQUIRED: Record<string, (n: any) => string[]> = {
  Event: (n) => ['name', 'startDate', 'location'].filter((k) => !n[k]),
  FAQPage: (n) => { const l = ([] as any[]).concat(n.mainEntity || []); return !l.length ? ['mainEntity'] : l.some((q) => !q?.name || !q?.acceptedAnswer?.text) ? ['name / acceptedAnswer.text'] : []; },
  BreadcrumbList: (n) => { const l = ([] as any[]).concat(n.itemListElement || []); return !l.length ? ['itemListElement'] : l.some((x, i) => !x?.position || !(x?.name || x?.item?.name) || (i < l.length - 1 && !x?.item)) ? ['position / name / item'] : []; },
  Product: (n) => [...(n.name ? [] : ['name']), ...(n.offers || n.review || n.aggregateRating ? [] : ['offers'])],
  AggregateRating: (n) => [...(n.ratingValue ? [] : ['ratingValue']), ...(n.reviewCount || n.ratingCount ? [] : ['reviewCount'])],
};
function walk(node: any, f: (n: any, type: string) => void) {
  if (Array.isArray(node)) return node.forEach((x) => walk(x, f));
  if (!node || typeof node !== 'object') return;
  for (const t of ([] as string[]).concat(node['@type'] || [])) f(node, String(t));
  for (const v of Object.values(node)) walk(v, f);
}

export function analyze(url: string, html: string, ctx: Context): { issues: Issue[]; data: PageData } {
  const issues: Issue[] = [];
  const add = (type: string, severity: Severity, detail = '') => issues.push({ url, type, severity, detail });
  const $ = cheerio.load(html);
  const title = $('head title').first().text().trim();
  const meta = ($('head meta[name="description"]').attr('content') || '').trim();
  const canonical = $('head link[rel="canonical"]').attr('href') || '';
  const robots = ($('head meta[name="robots"]').attr('content') || '').toLowerCase();
  const og = (p: string) => $(`head meta[property="og:${p}"]`).attr('content') || '';
  const h1 = $('h1').first().text().replace(/\s+/g, ' ').trim(); const h1Count = $('h1').length;
  const alternates = $('head link[rel="alternate"][hreflang]').map((_, el) => $(el).attr('href') || '').get().filter(Boolean);
  const year = Number(ctx.today.slice(0, 4));
  const path = new URL(url).pathname;
  const loc = localeOf(path);

  // Structured data
  const schema: string[] = []; const missing: string[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    let j: any;
    try { j = JSON.parse($(el).html() || ''); } catch { add('schema_broken', 'warning', ($(el).html() || '').slice(0, 80)); return; }
    for (const x of Array.isArray(j) ? j : j['@graph'] || [j]) if (x?.['@type']) {
      schema.push(String(x['@type']));
      // Nested mentions of the company (provider, organizer) may be short; the main entry needs its address.
      if (x['@type'] === 'LocalBusiness') { const lack = ['name', 'address'].filter((k) => !x[k]); if (lack.length) missing.push(`${x['@type']}: ${lack.join(', ')}`); }
    }
    walk(j, (n, t) => {
      const lack = REQUIRED[t]?.(n) || [];
      if (lack.length) missing.push(`${t}: ${lack.join(', ')}`);
      if (/Event$/.test(t)) { const end = String(n.endDate || n.startDate || '').slice(0, 10); if (/^\d{4}-\d\d-\d\d$/.test(end) && end < ctx.today) add('past_event', 'warning', `${n.name || t}, ${end.split('-').reverse().join('.')}`); }
    });
  });
  if (missing.length) add('schema_fields', 'warning', Array.from(new Set(missing)).slice(0, 3).join(' · '));
  if (!schema.length) add('schema_missing', 'notice');

  const imgs = $('img');
  // alt="" = bewusst dekorativ (WCAG) → ok; nur fehlendes alt-Attribut zählt
  const withAlt = imgs.filter((_, el) => $(el).attr('alt') !== undefined).length;

  // Links, and every address the page loads something from
  const links: string[] = []; const external: string[] = []; const hosts = new Map<string, string>();
  $('a[href], script[src], iframe[src], link[href], img[src], form[action], source[src]').each((_, el) => {
    const tag = (el as any).tagName as string;
    const href = $(el).attr(tag === 'a' || tag === 'link' ? 'href' : tag === 'form' ? 'action' : 'src') || '';
    // /cdn-cgi/ = Cloudflare's e-mail protection links; they work in the browser, but answer 404 to a crawler.
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript|data|blob):/i.test(href) || /\/cdn-cgi\//.test(href)) return;
    let u: URL;
    try { u = new URL(href, url); } catch { return; }
    if (!/^https?:$/.test(u.protocol)) return;
    const h = u.host.replace(/^www\./, '');
    if (ours(h)) { if (tag === 'a') links.push(norm(`${SITE}${u.pathname}`)); return; }
    if (tag === 'a') external.push(u.href);
    if (!inList(h, KNOWN) && !inList(h, ctx.knownHosts) && !hosts.has(h)) hosts.set(h, tag);
  });
  hosts.forEach((tag, h) => add('unknown_host', tag === 'a' ? 'warning' : 'error', h));

  // Visible main text only: scripts (JSON-LD, Next.js payload) and header/footer/nav would inflate the count.
  $('script, style, noscript, template, header, footer, nav').remove();
  const text = $('body').text().replace(/\s+/g, ' ').trim();
  const count = text.split(' ').filter(Boolean).length;
  const outlinks = Array.from(new Set($('a[href]').map((_, el) => { try { const u = new URL($(el).attr('href') || '', url); return ours(u.host.replace(/^www\./, '')) && !/\/cdn-cgi\//.test(u.pathname) ? norm(u.pathname) : ''; } catch { return ''; } }).get().filter(Boolean)));
  if (loc !== 'de') {
    const wrong = outlinks.filter((p) => localeOf(p) === 'de' && ctx.sitemap.has(p === '/' ? `/${loc}` : `/${loc}${p}`));
    if (wrong.length) add('wrong_language_link', 'notice', wrong.slice(0, 4).join(', '));
  }
  const spam = SPAM.exec(`${title} ${meta} ${text}`);
  if (spam) add('spam_text', 'error', `„${spam[0]}“`);

  const noindex = robots.includes('noindex');
  if (noindex) add('noindex', 'error', robots);
  if (!title) add('title_missing', 'error');
  // Google shows ~60 characters; over 70 is cut off clearly (Semrush/Ahrefs threshold).
  else if (title.length > 70) add('title_long', 'warning', `${title.length} karakter: ${title}`);
  else if (title.length > 60) add('title_long', 'notice', `${title.length} karakter: ${title}`);
  else if (title.length < 30) add('title_short', 'notice', `${title.length} karakter: ${title}`);
  if (!meta) add('meta_missing', 'warning');
  else if (meta.length > 160) add('meta_long', 'notice', `${meta.length} karakter`);
  else if (meta.length < 70) add('meta_short', 'notice', `${meta.length} karakter`);
  if (h1Count === 0) add('h1_missing', 'warning');
  else {
    if (h1Count > 1) add('h1_multiple', 'notice', `${h1Count} × H1`);
    const t = new Set(words(title));
    if (title && !words(h1).some((w) => t.has(w))) add('h1_offtopic', /^\/(en|tr)?$/.test(path) ? 'warning' : 'notice', `H1: „${h1.slice(0, 90)}“`);
  }
  const past = Array.from(`${title} ${h1}`.matchAll(/\b(20\d\d)\b/g)).map((m) => Number(m[1])).filter((y) => y < year);
  if (past.length) add('old_year', 'warning', `${past[0]}: ${title}`);
  if (!canonical) add('canonical_missing', 'warning');
  else {
    let c: URL | null = null; try { c = new URL(canonical, url); } catch { /* unusable */ }
    if (c && !ours(c.host.replace(/^www\./, ''))) add('foreign_canonical', 'error', canonical);
    else if (!c || norm(c.href) !== norm(url)) add('canonical_other', 'notice', canonical);
  }
  if (!alternates.length) add('hreflang_missing', 'notice');
  if (count < 250) add('thin_content', 'notice', `${count} kelime`);
  if (imgs.length && withAlt / imgs.length < 0.8) add('img_alt', 'notice', `${imgs.length} resmin ${imgs.length - withAlt} tanesinde alt metni yok`);
  if (!og('image')) add('og_image_missing', 'notice');
  if (og('url') && canonical && norm(og('url')) !== norm(canonical)) add('og_url_wrong', 'notice', og('url'));

  return {
    issues,
    data: { title, meta, h1, h1_count: h1Count, canonical, noindex, hreflang_count: alternates.length, schema_types: Array.from(new Set(schema)).join(', '), word_count: count, alt_ratio: imgs.length ? withAlt / imgs.length : 1, internal_links: links.length,
      text, text_hash: sha1(stable(text).replace(DATE_WORDS, '')), links, outlinks, external, alternates, og_image: og('image') },
  };
}

const fnv = (t: string) => { let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; };
/** Share of each page's text that appears on no other page (runs of five words, numbers ignored). Pauses between pages so the server keeps answering. */
export async function uniqueShare(texts: Map<string, string>): Promise<Map<string, number>> {
  const pause = () => new Promise((r) => setImmediate(r));
  const seen = new Map<number, number>(); const own = new Map<string, Set<number>>();
  for (const [key, text] of Array.from(texts.entries())) {
    const w = stable(text).split(/[^\p{L}]+/u).filter(Boolean);
    const runs = new Set<number>();
    for (let i = 0; i + 5 <= w.length; i++) runs.add(fnv(w.slice(i, i + 5).join(' ')));
    own.set(key, runs);
    runs.forEach((r) => seen.set(r, (seen.get(r) || 0) + 1));
    await pause();
  }
  const out = new Map<string, number>();
  own.forEach((runs, key) => { let n = 0; runs.forEach((r) => { if (seen.get(r) === 1) n++; }); out.set(key, runs.size ? n / runs.size : 1); });
  return out;
}
