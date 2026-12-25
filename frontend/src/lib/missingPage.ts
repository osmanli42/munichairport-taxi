import { headers } from 'next/headers';
import { notFound, permanentRedirect } from 'next/navigation';
import { SEO_API } from './seoOverrides';

const ENGINE = /googlebot|google-inspectiontool|bingbot|duckduckbot|applebot|yandexbot|gptbot|oai-searchbot|chatgpt-user|perplexitybot|claudebot/i;
const BOT = /bot|crawl|spider|scan|curl|wget|python|go-http|java\/|headless|axios|node|okhttp|libwww|httpclient|zgrab|masscan/i;

/** An address without a page: send it on when the admin set a new address for it (SEO → Site sağlığı →
 *  Kayıp adresler), otherwise count it there and show the 404 page. */
export async function missingPage(locale: string, path: string): Promise<never> {
  const h = headers();
  const ua = h.get('user-agent') || '';
  const who = ENGINE.test(ua) ? 'engine' : !ua || BOT.test(ua) ? 'other' : 'visitor';
  let to: string | null = null;
  try {
    const r = await fetch(`${SEO_API}/missing`, {
      method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(1500), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: locale === 'de' ? path : `/${locale}${path}`, who, ref: h.get('referer') || undefined }),
    });
    to = r.ok ? (await r.json()).to : null;
  } catch { /* API not reachable: plain 404 */ }
  if (to && /^\/(?!\/)/.test(to)) permanentRedirect(to);
  notFound();
}
