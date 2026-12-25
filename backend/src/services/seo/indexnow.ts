// IndexNow: tells Bing (and through it DuckDuckGo, Ecosia, Yahoo) plus Yandex, Seznam and Naver
// that pages are new or changed. Free, no account. Google does not take part.
// The key is public by design: the engines read https://flughafen-muenchen.taxi/<key>.txt to check
// that the sender controls the site (file in frontend/public).

import { query } from '../../db';
import { getConfig, setConfig } from './config';

const HOST = 'flughafen-muenchen.taxi';
export const INDEXNOW_KEY = '7d1f0c2ab94e4c5e8a36f1d95b7e2c40';
const LAST = 'indexnow_last';
export type IndexNowLast = { at: string; count: number; status: number } | null;
export const indexNowLast = () => getConfig<IndexNowLast>(LAST, null);

/** Sitemap pages the engines have not heard of yet: all of them the first time, later new and changed ones. */
export async function pendingUrls(): Promise<string[]> {
  const last = await indexNowLast();
  if (!last) return (await query<{ url: string }>(`SELECT url FROM seo_index_pages WHERE in_sitemap = 1 ORDER BY url`)).map((r) => r.url);
  const since = last.at.replace('T', ' ').slice(0, 19);
  const fresh = await query<{ url: string }>(`SELECT url FROM seo_index_pages WHERE in_sitemap = 1 AND first_seen > ?`, [since]);
  const changed = await query<{ path: string }>(`SELECT path FROM seo_overrides WHERE updated_at > ? UNION SELECT path FROM seo_page_extras WHERE updated_at > ? UNION SELECT from_path FROM seo_page_links WHERE created_at > ? UNION SELECT path FROM seo_page_changes WHERE changed_at > ?`, [since, since, since, since]);
  return Array.from(new Set([...fresh.map((r) => r.url), ...changed.map((r) => `https://${HOST}${r.path === '/' ? '/' : r.path}`)]));
}

export async function submitIndexNow(urls: string[]): Promise<{ sent: number; status: number }> {
  const list = urls.filter((u) => u.startsWith(`https://${HOST}`)).slice(0, 10_000);
  if (!list.length) throw new Error('Gönderilecek sayfa yok');
  if (process.env.NODE_ENV !== 'production') throw new Error('Yerel testte gönderilmez, sadece canlı sitede çalışır');
  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: HOST, key: INDEXNOW_KEY, keyLocation: `https://${HOST}/${INDEXNOW_KEY}.txt`, urlList: list }),
    signal: AbortSignal.timeout(30_000),
  });
  if (![200, 202].includes(res.status)) throw new Error(`IndexNow HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
  await setConfig(LAST, { at: new Date().toISOString(), count: list.length, status: res.status });
  return { sent: list.length, status: res.status };
}
