import { MetadataRoute } from 'next';
import { headers } from 'next/headers';
import { allCitySlugs } from '@/lib/citiesData';
import { SEO_API } from '@/lib/seoOverrides';

const GERMAN_ONLY = new Set(['/blog/taxi-flughafen-muenchen']);

// Day the text of a page last changed in the code. Google only uses these dates when they are true, so
// they are not set to "now". Later changes are noticed by the weekly site audit and come from the API.
const CITY_EDITED = '2026-11-04';
const EDITED: Record<string, string> = {
  '': '2026-12-24', '/vehicles': '2026-10-06', '/business': '2026-11-14', '/leistungen': '2026-11-14', '/about': '2026-11-14', '/contact': '2026-11-14', '/faq': '2026-11-14', '/treffpunkt-flughafen-muenchen': '2026-10-06',
  '/blog/taxi-flughafen-muenchen': '2026-11-04', '/oktoberfest': '2026-12-24', '/munich-airport-to-city-centre': '2026-10-02', '/messe-muenchen-transfer': '2026-11-14', '/sightseeing': '2026-11-14', '/stadion-konzerte': '2026-11-14', '/krankenfahrten': '2026-11-14',
};

async function fromAdmin(): Promise<{ hidden: string[]; changed: Record<string, string> }> {
  try {
    const r = await fetch(`${SEO_API}/sitemap`, { next: { revalidate: 300 }, signal: AbortSignal.timeout(2000) });
    if (r.ok) return await r.json();
  } catch { /* the built-in dates are enough */ }
  return { hidden: [], changed: {} };
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const host = headers().get('host') ?? 'flughafen-muenchen.taxi';
  const baseUrl = `https://${host}`;
  const locales = ['', '/en', '/tr'];
  const pages = [...Object.keys(EDITED), ...allCitySlugs.map((slug) => `/blog/${slug}`)];
  const { hidden, changed } = await fromAdmin();

  const routes: MetadataRoute.Sitemap = [];

  for (const locale of locales) {
    for (const page of pages) {
      // Ratgeber ist nur deutsch; /en und /tr zeigen per canonical auf die DE-Seite → nicht in die Sitemap
      if (locale && GERMAN_ONLY.has(page)) continue;
      const path = `${locale}${page}` || '/';
      if (hidden.includes(path)) continue;
      const edited = EDITED[page] || CITY_EDITED;
      routes.push({
        url: `${baseUrl}${locale}${page}`,
        lastModified: changed[path] > edited ? changed[path] : edited,
        changeFrequency: page === '' ? 'weekly' : 'monthly',
        priority: page === '' ? 1.0 : 0.8,
      });
    }
  }

  return routes;
}
