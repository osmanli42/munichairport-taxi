// Paid / external SEO services: where the API keys live, what each service is used for, what it
// costs, and one small adapter per service. The rest of the SEO code only asks for a capability
// ("a Google result list", "search volume") and gets the first connected service that can do it.
//
// Keys are entered in the admin (SEO → Bağlantılar), stored encrypted (AES-256-GCM, key derived
// from JWT_SECRET like the 2FA secrets) and never returned — the browser only sees the last 4
// characters. There is deliberately no key or fallback key in the code.
//
// Every call is logged in seo_api_usage and stops at the monthly limit of its service.

import crypto from 'crypto';
import { query, run } from '../../db';

export type Capability = 'serp' | 'metrics' | 'backlinks' | 'ai' | 'bing';
export type ProviderId = 'dataforseo' | 'serper' | 'serpapi' | 'ahrefs' | 'semrush' | 'seranking' | 'bing' | 'anthropic';

export type ProviderDef = {
  id: ProviderId;
  name: string;
  tagline: string;
  can: Capability[];
  price: string;
  site: string;
  steps: string[];
  fields: Array<{ key: 'login' | 'key'; label: string; placeholder: string }>;
  defaultCapUsd: number;
  /** false = usage is counted in the service's own units, the cost in $ is not reported. */
  reportsCost: boolean;
  recommended?: string;
};

export const CAPABILITY_LABELS: Record<Capability, string> = {
  serp: 'Canlı Google sırası',
  metrics: 'Arama hacmi ve zorluk',
  backlinks: 'Backlink takibi',
  ai: 'Yapay zekâ önerileri',
  bing: 'Bing verileri',
};

export const PROVIDERS: ProviderDef[] = [
  {
    id: 'dataforseo', name: 'DataForSEO', tagline: 'Tek anahtarla sıra, hacim, zorluk ve backlink. Aylık abonelik yok, kullandıkça öde.',
    can: ['serp', 'metrics', 'backlinks'],
    price: 'Sıra sorgusu 0,002 $\'dan başlar (ilk 10 sonuç canlı 0,004 $). En az 50 $ bakiye yüklenir.',
    site: 'https://app.dataforseo.com/api-access',
    steps: ['app.dataforseo.com adresinde hesap aç.', '„API Access“ sayfasında API login ve API password yazar.', 'İkisini buraya yapıştır. (Hesap şifren değil, API password.)'],
    fields: [{ key: 'login', label: 'API login', placeholder: 'e-posta adresi' }, { key: 'key', label: 'API password', placeholder: 'API password' }],
    defaultCapUsd: 5, reportsCost: true, recommended: 'Tek servis alacaksan bu',
  },
  {
    id: 'serper', name: 'Serper', tagline: 'Sadece canlı Google sırası, en ucuz ve hızlı seçenek.',
    can: ['serp'],
    price: 'Yaklaşık 1 $ / 1.000 sorgu, başlangıçta ücretsiz deneme kredisi. Güncel fiyat sitesinde.',
    site: 'https://serper.dev/api-key',
    steps: ['serper.dev adresinde ücretsiz hesap aç.', 'Sol menüde „API key“ sayfasını aç.', 'Anahtarı kopyalayıp buraya yapıştır.'],
    fields: [{ key: 'key', label: 'API key', placeholder: 'API key' }],
    defaultCapUsd: 3, reportsCost: true, recommended: 'Denemek için en kolayı',
  },
  {
    id: 'serpapi', name: 'SerpAPI', tagline: 'Canlı Google sırası. Haftalık rakip taraması zaten bununla çalışıyor.',
    can: ['serp'],
    price: 'Ayda 250 sorgu ücretsiz. Sonra 25 $ / ay (1.000 sorgu).',
    site: 'https://serpapi.com/manage-api-key',
    steps: ['serpapi.com hesabına gir.', '„Api Key“ sayfasındaki anahtarı kopyala.', 'Buraya yapıştır. Kota haftalık rakip taramasıyla ortaktır.'],
    fields: [{ key: 'key', label: 'API key', placeholder: 'API key' }],
    defaultCapUsd: 0, reportsCost: false,
  },
  {
    id: 'ahrefs', name: 'Ahrefs', tagline: 'Backlink verisi, arama hacmi ve kelime zorluğu.',
    can: ['metrics', 'backlinks'],
    price: 'API için Lite veya üstü bir Ahrefs aboneliği gerekir. Her sorgu planındaki API birimlerinden düşer (en az 50).',
    site: 'https://app.ahrefs.com/account/api-keys',
    steps: ['Ahrefs → Account settings → API keys.', '„Generate API key“ ile yeni anahtar oluştur.', 'Anahtarı buraya yapıştır.'],
    fields: [{ key: 'key', label: 'API key', placeholder: 'API key' }],
    defaultCapUsd: 0, reportsCost: false,
  },
  {
    id: 'semrush', name: 'Semrush', tagline: 'Arama hacmi, zorluk ve backlink.',
    can: ['metrics', 'backlinks'],
    price: 'API sadece SEO Toolkit Business, Advanced ve Enterprise planlarında var. API birimleri ayrıca satılır.',
    site: 'https://www.semrush.com/accounts/subscription-info/api-units/',
    steps: ['Semrush → Subscription info → API units.', 'API key alanındaki anahtarı kopyala.', 'Buraya yapıştır.'],
    fields: [{ key: 'key', label: 'API key', placeholder: 'API key' }],
    defaultCapUsd: 0, reportsCost: false,
  },
  {
    id: 'seranking', name: 'SE Ranking', tagline: 'Arama hacmi, tıklama fiyatı ve zorluk.',
    can: ['metrics'],
    price: 'Kendi API kredileriyle çalışır. Güncel fiyat sitesinde.',
    site: 'https://online.seranking.com/admin.api.dashboard.html',
    steps: ['SE Ranking → API Dashboard.', 'Data API anahtarını oluştur.', 'Buraya yapıştır.'],
    fields: [{ key: 'key', label: 'Data API key', placeholder: 'API key' }],
    defaultCapUsd: 0, reportsCost: false,
  },
  {
    id: 'bing', name: 'Bing Webmaster', tagline: 'Bing, DuckDuckGo ve Ecosia\'da hangi kelimelerle göründüğün.',
    can: ['bing'],
    price: 'Ücretsiz.',
    site: 'https://www.bing.com/webmasters/',
    steps: ['bing.com/webmasters adresinde siteyi ekle („Import from Google Search Console“ en kısa yol).', 'Sağ üst dişli → API access → API key oluştur.', 'Anahtarı buraya yapıştır.'],
    fields: [{ key: 'key', label: 'API key', placeholder: 'API key' }],
    defaultCapUsd: 0, reportsCost: false, recommended: 'Ücretsiz',
  },
  {
    id: 'anthropic', name: 'Claude', tagline: 'Google başlığı ve açıklaması için öneriler yazar.',
    can: ['ai'],
    price: 'Bir sayfa önerisi yaklaşık 1–2 cent.',
    site: 'https://platform.claude.com/settings/keys',
    steps: ['platform.claude.com → API keys → Create key.', 'Billing sayfasında bakiye yükle.', 'Anahtarı buraya yapıştır. Claude\'a sadece sayfa başlıkları ve arama kelimeleri gider, müşteri verisi gitmez. Anthropic bunları 30 gün saklar.'],
    fields: [{ key: 'key', label: 'API key', placeholder: 'sk-ant-…' }],
    defaultCapUsd: 5, reportsCost: true,
  },
];
export const providerDef = (id: string) => PROVIDERS.find((p) => p.id === id) || null;

// ---- Encrypted key store ---------------------------------------------------------------------------

function encKey(): Buffer {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET eksik, anahtar şifrelenemiyor');
  return Buffer.from(crypto.hkdfSync('sha256', secret, 'seo-api-keys', 'seo-provider-secret-v1', 32));
}
export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}
export function decrypt(stored: string): string {
  const [v, iv, tag, data] = stored.split(':');
  if (v !== 'v1' || !iv || !tag || !data) throw new Error('bad secret format');
  const d = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

type Secret = { login?: string; key: string };
type KeyRow = { provider: ProviderId; secret: string; hint: string; enabled: number; monthly_cap_usd: string; tested_at: string | null; test_ok: number | null; test_message: string | null };

const keyRow = async (id: ProviderId) => (await query<KeyRow>(`SELECT * FROM seo_api_keys WHERE provider = ?`, [id]))[0] || null;

/** The key of a service that is switched on, or null. Claude also works with the server's own key. */
export async function secretOf(id: ProviderId): Promise<Secret | null> {
  const row = await keyRow(id);
  if (row) {
    if (!row.enabled) return null;
    try { return JSON.parse(decrypt(row.secret)) as Secret; } catch { throw new Error('Kayıtlı anahtar okunamadı. Anahtarı yeniden gir.'); }
  }
  if (id === 'anthropic' && process.env.ANTHROPIC_API_KEY) return { key: process.env.ANTHROPIC_API_KEY };
  return null;
}

export async function saveKey(id: ProviderId, input: { login?: string; key?: string }) {
  const def = providerDef(id);
  if (!def) throw new Error('Bilinmeyen servis');
  const secret: Secret = { key: String(input.key || '').trim() };
  if (def.fields.some((f) => f.key === 'login')) secret.login = String(input.login || '').trim();
  for (const f of def.fields) if (!secret[f.key]) throw new Error(`${f.label} boş`);
  if (secret.key.length > 400 || /\s/.test(secret.key)) throw new Error('Anahtar geçersiz görünüyor (boşluk içeriyor veya çok uzun)');
  const hint = `…${secret.key.slice(-4)}`;
  await run(`INSERT INTO seo_api_keys (provider, secret, hint, enabled, monthly_cap_usd, updated_at) VALUES (?, ?, ?, 1, ?, NOW())
    ON DUPLICATE KEY UPDATE secret = VALUES(secret), hint = VALUES(hint), enabled = 1, tested_at = NULL, test_ok = NULL, test_message = NULL, updated_at = NOW()`,
  [id, encrypt(JSON.stringify(secret)), hint, def.defaultCapUsd]);
}
export const deleteKey = (id: ProviderId) => run(`DELETE FROM seo_api_keys WHERE provider = ?`, [id]);

export async function updateProvider(id: ProviderId, patch: { enabled?: boolean; cap?: number }) {
  if (typeof patch.enabled === 'boolean') await run(`UPDATE seo_api_keys SET enabled = ?, updated_at = NOW() WHERE provider = ?`, [patch.enabled ? 1 : 0, id]);
  if (patch.cap != null) {
    const cap = Number(patch.cap);
    if (!Number.isFinite(cap) || cap < 0 || cap > 500) throw new Error('Aylık sınır 0–500 $ arasında olmalı');
    await run(`UPDATE seo_api_keys SET monthly_cap_usd = ?, updated_at = NOW() WHERE provider = ?`, [cap, id]);
  }
}

// ---- Usage and limits ------------------------------------------------------------------------------

export async function logUsage(provider: ProviderId, action: string, units: number, costUsd: number, error?: string) {
  await run(`INSERT INTO seo_api_usage (provider, action, units, cost_usd, ok, error, created_at) VALUES (?, ?, ?, ?, ?, ?, NOW())`,
    [provider, action, units, costUsd, error ? 0 : 1, error ? error.slice(0, 300) : null]);
}

export async function monthUsage(): Promise<Record<string, { calls: number; units: number; cost: number; errors: number }>> {
  const rows = await query<any>(`SELECT provider, SUM(ok = 1) AS calls, SUM(units) AS units, SUM(cost_usd) AS cost, SUM(ok = 0) AS errors
    FROM seo_api_usage WHERE created_at >= DATE_FORMAT(NOW(), '%Y-%m-01') GROUP BY provider`);
  return Object.fromEntries(rows.map((r) => [r.provider, { calls: Number(r.calls), units: Number(r.units), cost: Number(r.cost), errors: Number(r.errors) }]));
}

export class LimitError extends Error {}

async function assertBudget(id: ProviderId) {
  const def = providerDef(id)!;
  if (!def.reportsCost) return; // paid by plan units — the service itself stops at its limit
  const row = await keyRow(id);
  const cap = row ? Number(row.monthly_cap_usd) : def.defaultCapUsd;
  const used = (await monthUsage())[id]?.cost || 0;
  if (used >= cap) throw new LimitError(`${def.name}: aylık sınıra ulaşıldı (${used.toFixed(2)} $ / ${cap.toFixed(2)} $)`);
}

/** Runs one paid call: checks the limit, logs units and cost, keeps the secret out of error texts. */
async function metered<T>(id: ProviderId, action: string, call: (s: Secret) => Promise<{ value: T; units: number; cost: number }>): Promise<T> {
  const secret = await secretOf(id);
  if (!secret) throw new Error(`${providerDef(id)!.name} bağlı değil`);
  await assertBudget(id);
  try {
    const r = await call(secret);
    await logUsage(id, action, r.units, r.cost);
    return r.value;
  } catch (e: any) {
    const msg = scrub(String(e?.message || e), secret);
    await logUsage(id, action, 0, 0, msg);
    throw new Error(`${providerDef(id)!.name}: ${msg}`);
  }
}
const scrub = (msg: string, s: Secret) => [s.key, encodeURIComponent(s.key)].reduce((m, k) => (k ? m.split(k).join('***') : m), msg).slice(0, 280);

async function http(url: string, init: RequestInit = {}, timeout = 30_000): Promise<{ status: number; text: string; json: any }> {
  let res: Response;
  try { res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) }); } catch (e: any) {
    throw new Error(e?.name === 'TimeoutError' ? 'Servis zamanında cevap vermedi' : 'Servise ulaşılamadı');
  }
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* CSV or HTML */ }
  return { status: res.status, text, json };
}
const failText = (r: { status: number; text: string; json: any }) => {
  if (r.status === 401 || r.status === 403) return 'Anahtar kabul edilmedi';
  if (r.status === 402) return 'Bakiye veya plan yetersiz';
  if (r.status === 429) return 'Çok fazla istek veya kota doldu';
  const m = r.json?.error?.message || r.json?.message || r.json?.error || r.text.slice(0, 160);
  return `HTTP ${r.status}: ${typeof m === 'string' ? m : JSON.stringify(m)}`;
};
const must = async (p: ReturnType<typeof http>) => { const r = await p; if (r.status >= 400) throw new Error(failText(r)); return r; };

// DataForSEO: HTTP 200 also for failed tasks; the real status is in status_code (20000 = ok).
const dfsAuth = (s: Secret) => ({ Authorization: `Basic ${Buffer.from(`${s.login}:${s.key}`).toString('base64')}`, 'Content-Type': 'application/json' });
async function dfs(s: Secret, path: string, body?: unknown) {
  const r = await must(http(`https://api.dataforseo.com/v3/${path}`, { method: body ? 'POST' : 'GET', headers: dfsAuth(s), body: body ? JSON.stringify(body) : undefined }, 60_000));
  const task = r.json?.tasks?.[0];
  const bad = [r.json, task].find((x) => x && x.status_code && x.status_code !== 20000);
  if (bad) throw new Error(String(bad.status_message || bad.status_code));
  return { result: task?.result || [], cost: Number(r.json?.cost) || 0 };
}

// ---- Google result list ----------------------------------------------------------------------------

export type SerpRow = { position: number; url: string; domain: string; title: string; snippet: string };
export type Serp = { rows: SerpRow[]; features: { ads: number; map: Array<{ name: string; rating: number | null }>; questions: string[]; related: string[] }; depth: number };

export const domainOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };
const LOCATION = 'Munich,Bavaria,Germany';
const isEnglish = (q: string) => /\b(airport|to|from|city|transfer munich|munich)\b/i.test(q) && !/flughafen|münchen/i.test(q);
const row = (position: number, url: string, title: unknown, snippet: unknown): SerpRow => ({ position, url, domain: domainOf(url), title: String(title || '').slice(0, 200), snippet: String(snippet || '').slice(0, 320) });
const number = (v: unknown) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

const SERP: Partial<Record<ProviderId, (s: Secret, q: string, depth: number) => Promise<{ value: Serp; units: number; cost: number }>>> = {
  async dataforseo(s, q, depth) {
    const { result, cost } = await dfs(s, 'serp/google/organic/live/advanced', [{ keyword: q, location_name: LOCATION, language_code: isEnglish(q) ? 'en' : 'de', device: 'mobile', depth }]);
    const items: any[] = result[0]?.items || [];
    return {
      value: {
        depth,
        rows: items.filter((i) => i.type === 'organic').map((i) => row(i.rank_group, i.url, i.title, i.description)),
        features: {
          ads: items.filter((i) => i.type === 'paid').length,
          map: items.filter((i) => i.type === 'local_pack').map((i) => ({ name: String(i.title || ''), rating: number(i.rating?.value) })),
          questions: items.filter((i) => i.type === 'people_also_ask').flatMap((i) => (i.items || []).map((x: any) => String(x.title || ''))),
          related: items.filter((i) => i.type === 'related_searches').flatMap((i) => (i.items || []).map(String)),
        },
      }, units: 1, cost,
    };
  },
  async serper(s, q, depth) {
    const out: Serp = { rows: [], features: { ads: 0, map: [], questions: [], related: [] }, depth };
    let units = 0;
    for (let page = 1; page <= Math.ceil(depth / 10); page++) {
      const r = await must(http('https://google.serper.dev/search', {
        method: 'POST', headers: { 'X-API-KEY': s.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ q, gl: 'de', hl: isEnglish(q) ? 'en' : 'de', location: LOCATION, page }),
      }));
      units += Number(r.json?.credits) || 1;
      const organic: any[] = r.json?.organic || [];
      const base = out.rows.length;
      organic.forEach((o, i) => out.rows.push(row(base + i + 1, o.link, o.title, o.snippet)));
      if (page === 1) {
        out.features = {
          ads: (r.json?.ads || []).length,
          map: (r.json?.places || []).map((p: any) => ({ name: String(p.title || ''), rating: number(p.rating) })),
          questions: (r.json?.peopleAlsoAsk || []).map((x: any) => String(x.question || '')),
          related: (r.json?.relatedSearches || []).map((x: any) => String(x.query || '')),
        };
      }
      if (organic.length < 5 || out.rows.some((x) => OWN.test(x.domain))) break; // end of the list, or we are found
    }
    return { value: out, units, cost: units * 0.001 };
  },
  async serpapi(s, q, depth) {
    const out: Serp = { rows: [], features: { ads: 0, map: [], questions: [], related: [] }, depth };
    let units = 0;
    for (let start = 0; start < depth; start += 10) {
      const p = new URLSearchParams({ engine: 'google', q, gl: 'de', hl: isEnglish(q) ? 'en' : 'de', google_domain: 'google.de', location: LOCATION, start: String(start), api_key: s.key });
      const r = await must(http(`https://serpapi.com/search.json?${p}`, {}, 45_000));
      units++;
      const organic: any[] = r.json?.organic_results || [];
      const base = out.rows.length;
      organic.forEach((o, i) => out.rows.push(row(base + i + 1, o.link, o.title, o.snippet)));
      if (start === 0) {
        out.features = {
          ads: (r.json?.ads || []).length,
          map: (r.json?.local_results?.places || []).map((x: any) => ({ name: String(x.title || ''), rating: number(x.rating) })),
          questions: (r.json?.related_questions || []).map((x: any) => String(x.question || '')),
          related: (r.json?.related_searches || []).map((x: any) => String(x.query || '')),
        };
      }
      if (organic.length < 5 || out.rows.some((x) => OWN.test(x.domain))) break;
    }
    return { value: out, units, cost: 0 };
  },
};
export const OWN = /(^|\.)flughafen-muenchen\.taxi$/;
export const SISTERS = /(^|\.)(flughafen-muenchen-taxi\.de|taxifreising\.de)$/;

// ---- Volume, CPC, difficulty -----------------------------------------------------------------------

export type Metric = { keyword: string; volume: number | null; cpc: number | null; competition: number | null; difficulty: number | null; trend: number[] | null };

/** Semicolon CSV as Semrush returns it: header line, then rows. */
export function parseSemrush(text: string): Array<Record<string, string>> {
  if (/^ERROR\s*50/i.test(text)) return []; // ERROR 50 :: NOTHING FOUND
  if (/^ERROR/i.test(text)) throw new Error(text.slice(0, 120));
  const [head, ...lines] = text.trim().split(/\r?\n/);
  const cols = (head || '').split(';');
  return lines.map((l) => { const v = l.split(';'); return Object.fromEntries(cols.map((c, i) => [c, v[i] ?? ''])); });
}

const METRICS: Partial<Record<ProviderId, (s: Secret, kws: string[]) => Promise<{ value: Metric[]; units: number; cost: number }>>> = {
  async dataforseo(s, kws) {
    const base = { location_code: 2276, language_code: 'de', keywords: kws };
    const vol = await dfs(s, 'keywords_data/google_ads/search_volume/live', [base]);
    const kd = await dfs(s, 'dataforseo_labs/google/bulk_keyword_difficulty/live', [base]).catch(() => ({ result: [] as any[], cost: 0 }));
    const diff = new Map<string, number>((kd.result[0]?.items || []).map((i: any) => [String(i.keyword).toLowerCase(), i.keyword_difficulty]));
    return {
      value: vol.result.map((r: any) => ({
        keyword: String(r.keyword).toLowerCase(), volume: number(r.search_volume), cpc: number(r.cpc),
        competition: r.competition_index != null ? Number(r.competition_index) / 100 : null, difficulty: number(diff.get(String(r.keyword).toLowerCase())),
        trend: Array.isArray(r.monthly_searches) ? r.monthly_searches.slice(0, 12).reverse().map((m: any) => Number(m.search_volume) || 0) : null,
      })), units: kws.length, cost: vol.cost + kd.cost,
    };
  },
  async ahrefs(s, kws) {
    const p = new URLSearchParams({ country: 'de', keywords: kws.join(','), select: 'keyword,volume,difficulty,cpc', limit: String(kws.length) });
    const r = await must(http(`https://api.ahrefs.com/v3/keywords-explorer/overview?${p}`, { headers: { Authorization: `Bearer ${s.key}`, Accept: 'application/json' } }));
    return {
      // cpc comes in US cents
      value: (r.json?.keywords || []).map((k: any) => ({ keyword: String(k.keyword).toLowerCase(), volume: number(k.volume), cpc: k.cpc != null ? Number(k.cpc) / 100 : null, competition: null, difficulty: number(k.difficulty), trend: null })),
      units: kws.length, cost: 0,
    };
  },
  async semrush(s, kws) {
    const p = new URLSearchParams({ type: 'phrase_these', key: s.key, phrase: kws.join(';'), database: 'de', export_columns: 'Ph,Nq,Cp,Co,Kd' });
    const r = await must(http(`https://api.semrush.com/?${p}`));
    return {
      value: parseSemrush(r.text).map((x) => ({ keyword: String(x.Keyword || '').toLowerCase(), volume: number(x['Search Volume']), cpc: number(x.CPC), competition: number(x.Competition), difficulty: number(x['Keyword Difficulty Index']), trend: null })),
      units: kws.length, cost: 0,
    };
  },
  async seranking(s, kws) {
    const form = new FormData();
    kws.forEach((k) => form.append('keywords[]', k));
    const r = await must(http('https://api.seranking.com/v1/keywords/export?source=de', { method: 'POST', headers: { Authorization: `Token ${s.key}` }, body: form as any }));
    return {
      value: (Array.isArray(r.json) ? r.json : []).filter((k: any) => k.is_data_found !== false).map((k: any) => ({ keyword: String(k.keyword).toLowerCase(), volume: number(k.volume), cpc: number(k.cpc), competition: number(k.competition), difficulty: number(k.difficulty), trend: k.history_trend && typeof k.history_trend === 'object' ? Object.values(k.history_trend).map(Number).slice(-12) : null })),
      units: kws.length, cost: 0,
    };
  },
};

// ---- Domains linking to us -------------------------------------------------------------------------

export type RefDomain = { domain: string; rank: number | null; backlinks: number | null };
const REFDOMAINS: Partial<Record<ProviderId, (s: Secret, target: string) => Promise<{ value: RefDomain[]; units: number; cost: number }>>> = {
  async dataforseo(s, target) {
    const { result, cost } = await dfs(s, 'backlinks/referring_domains/live', [{ target, limit: 200, order_by: ['rank,desc'] }]);
    return { value: (result[0]?.items || []).map((i: any) => ({ domain: String(i.domain), rank: number(i.rank), backlinks: number(i.backlinks) })), units: 1, cost };
  },
  async ahrefs(s, target) {
    const p = new URLSearchParams({ target, mode: 'subdomains', select: 'domain,domain_rating,links_to_target', order_by: 'domain_rating:desc', limit: '200' });
    const r = await must(http(`https://api.ahrefs.com/v3/site-explorer/refdomains?${p}`, { headers: { Authorization: `Bearer ${s.key}`, Accept: 'application/json' } }));
    return { value: (r.json?.refdomains || []).map((d: any) => ({ domain: String(d.domain), rank: number(d.domain_rating), backlinks: number(d.links_to_target) })), units: 1, cost: 0 };
  },
  async semrush(s, target) {
    const p = new URLSearchParams({ key: s.key, type: 'backlinks_refdomains', target, target_type: 'root_domain', export_columns: 'domain_ascore,domain,backlinks_num', display_limit: '200' });
    const r = await must(http(`https://api.semrush.com/analytics/v1/?${p}`));
    return { value: parseSemrush(r.text).map((x) => ({ domain: x.domain, rank: number(x.domain_ascore), backlinks: number(x.backlinks_num) })).filter((x) => x.domain), units: 1, cost: 0 };
  },
};

// ---- Bing ------------------------------------------------------------------------------------------

export type BingQuery = { query: string; clicks: number; impressions: number; position: number | null };
let bingCache: { at: number; rows: BingQuery[] } | null = null;
export async function bingQueries(): Promise<BingQuery[]> {
  if (bingCache && Date.now() - bingCache.at < 12 * 3600_000) return bingCache.rows;
  const rows = await metered('bing', 'queries', async (s) => {
    const r = await must(http(`https://ssl.bing.com/webmaster/api.svc/json/GetQueryStats?${new URLSearchParams({ siteUrl: 'https://flughafen-muenchen.taxi/', apikey: s.key })}`));
    const by = new Map<string, { clicks: number; impressions: number; pos: number }>();
    for (const x of (r.json?.d || []) as any[]) {
      const q = String(x.Query || '').toLowerCase();
      const a = by.get(q) || { clicks: 0, impressions: 0, pos: 0 };
      const imp = Number(x.Impressions) || 0;
      a.clicks += Number(x.Clicks) || 0; a.impressions += imp; a.pos += (Number(x.AvgImpressionPosition) || 0) * imp;
      by.set(q, a);
    }
    const value = Array.from(by, ([q, a]) => ({ query: q, clicks: a.clicks, impressions: a.impressions, position: a.impressions ? a.pos / a.impressions : null }))
      .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).slice(0, 300);
    return { value, units: 1, cost: 0 };
  });
  bingCache = { at: Date.now(), rows };
  return rows;
}

// ---- Capability lookup ------------------------------------------------------------------------------

const ORDER: Record<Capability, ProviderId[]> = {
  serp: ['serper', 'dataforseo', 'serpapi'], // cheapest first
  metrics: ['dataforseo', 'seranking', 'semrush', 'ahrefs'],
  backlinks: ['ahrefs', 'semrush', 'dataforseo'],
  ai: ['anthropic'],
  bing: ['bing'],
};
/** The service used for a job, or null when none is connected. */
export async function providerFor(cap: Capability): Promise<ProviderId | null> {
  const rows = await query<{ provider: ProviderId; enabled: number }>(`SELECT provider, enabled FROM seo_api_keys`);
  const state = new Map(rows.map((r) => [r.provider, !!r.enabled]));
  for (const id of ORDER[cap]) {
    if (state.get(id)) return id;
    if (id === 'anthropic' && !state.has(id) && process.env.ANTHROPIC_API_KEY) return id;
  }
  return null;
}
export async function capabilities(): Promise<Record<Capability, ProviderId | null>> {
  const caps = Object.keys(ORDER) as Capability[];
  const found = await Promise.all(caps.map(providerFor));
  return Object.fromEntries(caps.map((c, i) => [c, found[i]])) as Record<Capability, ProviderId | null>;
}
const need = async (cap: Capability) => {
  const id = await providerFor(cap);
  if (!id) throw new Error(`„${CAPABILITY_LABELS[cap]}“ için bağlı servis yok. SEO → Bağlantılar'dan bir anahtar ekle.`);
  return id;
};

export async function fetchSerp(q: string, depth = 30): Promise<Serp & { provider: ProviderId }> {
  const id = await need('serp');
  return { ...(await metered(id, 'serp', (s) => SERP[id]!(s, q, depth))), provider: id };
}
export async function fetchMetrics(kws: string[]): Promise<{ provider: ProviderId; rows: Metric[] }> {
  const id = await need('metrics');
  const rows: Metric[] = [];
  for (let i = 0; i < kws.length; i += 100) rows.push(...(await metered(id, 'metrics', (s) => METRICS[id]!(s, kws.slice(i, i + 100)))));
  return { provider: id, rows };
}
export async function fetchRefDomains(target: string): Promise<{ provider: ProviderId; rows: RefDomain[] }> {
  const id = await need('backlinks');
  return { provider: id, rows: await metered(id, 'backlinks', (s) => REFDOMAINS[id]!(s, target)) };
}
/** Claude call with the same limit and usage log (services/seo/ai.ts brings the request). */
export const meteredAi = <T>(call: (apiKey: string) => Promise<{ value: T; units: number; cost: number }>) => metered('anthropic', 'ai', (s) => call(s.key));

// ---- Test buttons ------------------------------------------------------------------------------------
// Account endpoints only: a test costs nothing.

const TESTS: Record<ProviderId, (s: Secret) => Promise<string>> = {
  async dataforseo(s) {
    const { result } = await dfs(s, 'appendix/user_data');
    const b = result[0]?.money?.balance;
    return b != null ? `Bakiye ${Number(b).toFixed(2)} $` : 'Bağlantı çalışıyor';
  },
  async serper(s) {
    const r = await must(http('https://google.serper.dev/account', { headers: { 'X-API-KEY': s.key } }));
    return r.json?.balance != null ? `${Number(r.json.balance).toLocaleString('de-DE')} sorgu hakkı kaldı` : 'Bağlantı çalışıyor';
  },
  async serpapi(s) {
    const r = await must(http(`https://serpapi.com/account.json?api_key=${encodeURIComponent(s.key)}`));
    return r.json?.total_searches_left != null ? `${r.json.total_searches_left} sorgu hakkı kaldı` : 'Bağlantı çalışıyor';
  },
  async ahrefs(s) {
    const r = await must(http('https://api.ahrefs.com/v3/subscription-info/limits-and-usage', { headers: { Authorization: `Bearer ${s.key}`, Accept: 'application/json' } }));
    const l = r.json?.limits_and_usage || {};
    const left = Number(l.units_limit_workspace) - Number(l.units_usage_workspace);
    return Number.isFinite(left) ? `${left.toLocaleString('de-DE')} API birimi kaldı` : 'Bağlantı çalışıyor';
  },
  async semrush(s) {
    const r = await must(http(`https://www.semrush.com/users/countapiunits.html?key=${encodeURIComponent(s.key)}`));
    const n = Number(r.text.trim());
    if (!Number.isFinite(n)) throw new Error('Anahtar kabul edilmedi');
    return `${n.toLocaleString('de-DE')} API birimi kaldı`;
  },
  async seranking(s) {
    const r = await must(http('https://api.seranking.com/v1/account/subscription', { headers: { Authorization: `Token ${s.key}` } }));
    const left = r.json?.subscription_info?.units_left ?? r.json?.units_left;
    return left != null ? `${Number(left).toLocaleString('de-DE')} kredi kaldı` : 'Bağlantı çalışıyor';
  },
  async bing(s) {
    const r = await must(http(`https://ssl.bing.com/webmaster/api.svc/json/GetUserSites?apikey=${encodeURIComponent(s.key)}`));
    const sites: any[] = r.json?.d || [];
    const ours = sites.find((x) => String(x.Url || '').includes('flughafen-muenchen.taxi'));
    if (!ours) throw new Error('Anahtar çalışıyor ama flughafen-muenchen.taxi bu Bing hesabında ekli değil');
    return ours.IsVerified === false ? 'Site ekli, doğrulama bekliyor' : 'Site bulundu';
  },
  async anthropic(s) {
    // Lists models: free, proves the key. An empty balance only shows on the first real request.
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    await new Anthropic({ apiKey: s.key, maxRetries: 0, timeout: 20_000 }).models.list({ limit: 1 });
    return 'Anahtar geçerli (bakiye ilk öneride belli olur)';
  },
};

export async function testProvider(id: ProviderId): Promise<{ ok: boolean; message: string }> {
  const secret = await secretOf(id);
  if (!secret) throw new Error('Önce anahtarı kaydet');
  let ok = true;
  let message: string;
  try { message = await TESTS[id](secret); } catch (e: any) {
    ok = false;
    message = e?.status === 401 ? 'Anahtar kabul edilmedi' : scrub(String(e?.message || e), secret);
  }
  await run(`UPDATE seo_api_keys SET tested_at = NOW(), test_ok = ?, test_message = ? WHERE provider = ?`, [ok ? 1 : 0, message.slice(0, 300), id]);
  return { ok, message };
}

/** Cards for SEO → Bağlantılar. No secret, not even encrypted, leaves this function. */
export async function providerCards() {
  const [rows, usage] = await Promise.all([
    query<any>(`SELECT provider, hint, enabled, monthly_cap_usd, DATE_FORMAT(tested_at, '%Y-%m-%dT%H:%i:%sZ') AS tested_at, test_ok, test_message FROM seo_api_keys`),
    monthUsage(),
  ]);
  const by = new Map(rows.map((r) => [r.provider, r]));
  return PROVIDERS.map((p) => {
    const r = by.get(p.id);
    const env = p.id === 'anthropic' && !r && !!process.env.ANTHROPIC_API_KEY;
    return {
      ...p, can: p.can.map((c) => ({ key: c, label: CAPABILITY_LABELS[c] })),
      connected: !!r || env, enabled: r ? !!r.enabled : env, from_server: env, hint: r?.hint || null,
      cap: r ? Number(r.monthly_cap_usd) : p.defaultCapUsd,
      tested_at: r?.tested_at || null, test_ok: r?.test_ok == null ? null : !!r.test_ok, test_message: r?.test_message || null,
      usage: usage[p.id] || { calls: 0, units: 0, cost: 0, errors: 0 },
    };
  });
}
