// Small key → JSON store for the SEO cockpit. Not in `settings`, because GET /api/settings is public.

import { query, run } from '../../db';

export async function getConfig<T>(k: string, fallback: T): Promise<T> {
  const [r] = await query<{ v: string }>(`SELECT v FROM seo_config WHERE k = ?`, [k]);
  if (!r) return fallback;
  try { return JSON.parse(r.v) as T; } catch { return fallback; }
}

export async function setConfig(k: string, value: unknown): Promise<void> {
  const v = JSON.stringify(value);
  await run(`INSERT INTO seo_config (k, v, updated_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE v = ?, updated_at = NOW()`, [k, v, v]);
}
