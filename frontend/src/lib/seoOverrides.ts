import type { Metadata } from 'next';

// What the admin (SEO → Sayfalar) or the SEO autopilot changed on a page without a deploy: Google
// title and description, "hide from Google", an extra section and extra links (components/SeoExtras).
// Without an active entry, when the API is down, or when a placeholder has no value, the page keeps
// its built-in text.
const _API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';
export const SEO_API = `${_API.endsWith('/api') ? _API : `${_API}/api`}/seo`;
const SITE = 'https://flughafen-muenchen.taxi';

export type SeoEntry = { t?: string; d?: string; n?: 1; s?: { h: string; p: string[] }; l?: Array<[string, string]> };
async function load(): Promise<Record<string, SeoEntry>> {
  try {
    const r = await fetch(`${SEO_API}/overrides`, { next: { revalidate: 60 }, signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : {};
  } catch {
    return {};
  }
}
const keyOf = (locale: string, path: string) => (locale === 'de' ? path : `/${locale}${path === '/' ? '' : path}`);
export const seoEntry = async (locale: string, path: string): Promise<SeoEntry | undefined> => (await load())[keyOf(locale, path)];

const plain = (t: Metadata['title']) => (typeof t === 'string' ? t : t && 'absolute' in t ? t.absolute || undefined : undefined);

/** vars: live values for {preis}, {km}, {min}; only called when the text uses a placeholder. */
export async function withSeoOverride(base: Metadata, locale: string, path: string, vars?: () => Promise<Record<string, string | undefined>>): Promise<Metadata> {
  const o = await seoEntry(locale, path);
  const values = o && vars && /\{\w+\}/.test(`${o.t || ''}${o.d || ''}`) ? await vars().catch(() => ({} as Record<string, string | undefined>)) : {};
  const fill = (s?: string) => {
    if (!s) return undefined;
    let complete = true;
    const text = s.replace(/\{(\w+)\}/g, (_m, name: string) => { const v = values[name]; if (!v) complete = false; return v || ''; });
    return complete ? text : undefined;
  };
  const title = fill(o?.t);
  const description = fill(o?.d);
  // Link preview (WhatsApp, Facebook, X): always this page's own title, address and a picture. Without
  // this, a page inherits the home page's address, or shows no picture once it sets its own texts.
  const og = (base.openGraph || {}) as Record<string, any>;
  const shareTitle = title || og.title || plain(base.title);
  const shareText = description || og.description || base.description || undefined;
  const canonical = base.alternates?.canonical;
  const url = typeof canonical === 'string' ? canonical : `${SITE}${keyOf(locale, path).replace(/^\/$/, '')}`;
  const images = og.images || [{ url: `/images/share-${locale}.jpg`, width: 1200, height: 630, alt: shareTitle || 'Taxi Flughafen München' }];
  return {
    ...base,
    ...(title ? { title: { absolute: title } } : {}),
    ...(description ? { description } : {}),
    ...(o?.n ? { robots: { index: false, follow: true } } : {}),
    openGraph: { siteName: 'Munich Airport Taxi', type: 'website', locale: locale === 'en' ? 'en_US' : locale === 'tr' ? 'tr_TR' : 'de_DE', ...og, title: shareTitle, description: shareText, url, images } as Metadata['openGraph'],
    twitter: { card: 'summary_large_image', title: shareTitle, description: shareText, images: images.map((i: any) => (typeof i === 'string' ? i : i.url)) },
  };
}
