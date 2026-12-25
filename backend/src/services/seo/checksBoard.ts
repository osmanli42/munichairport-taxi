// SEO → Site sağlığı → Kontroller: every check the audit makes, also the ones that pass, with the
// pages where something was found.

import { query, run } from '../../db';
import { pathOf } from './analytics';
import { getConfig, setConfig } from './config';
import { CHECKS, GROUPS } from './pageChecks';

const RANK: Record<string, number> = { error: 0, warning: 1, notice: 2 };

export async function checksBoard() {
  const [issues, runs, since, hosts, done] = await Promise.all([
    query<any>(`SELECT url, type, severity, detail, DATE_FORMAT(first_seen, '%Y-%m-%d') AS first_seen FROM seo_audit_issues WHERE resolved_at IS NULL ORDER BY url`),
    query<any>(`SELECT DATE_FORMAT(finished_at, '%Y-%m-%dT%H:%i:%sZ') AS at, pages, errors, warnings, notices, score FROM seo_audit_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 2`),
    query<any>(`SELECT COUNT(*) AS n FROM seo_audit_issues WHERE resolved_at >= NOW() - INTERVAL 30 DAY`),
    getConfig<string[]>('known_hosts', []), getConfig<string[]>('checks_done', []),
  ]);
  const by = new Map<string, any[]>();
  for (const i of issues) by.set(i.type, [...(by.get(i.type) || []), i]);
  return {
    last: runs[0] || null, previous: runs[1] || null, fixed_30d: Number(since[0]?.n) || 0, known_hosts: hosts,
    groups: GROUPS.map(([id, label]) => ({
      id, label,
      checks: CHECKS.filter((c) => c.group === id).map((c) => {
        const l = by.get(c.type) || [];
        const severity = l.map((x) => x.severity).sort((a, b) => RANK[a] - RANK[b])[0] || null;
        return { type: c.type, label: l.length ? c.label : c.ok, fix: c.fix, by: c.by, checked: l.length > 0 || done.includes(c.type), severity, count: new Set(l.map((x) => x.url)).size, pages: l.slice(0, 200).map((x) => ({ path: pathOf(x.url), detail: x.detail || '', since: x.first_seen })) };
      }),
    })),
  };
}

/** "Tanıyorum": this address belongs on the site; its findings are closed. */
export async function trustHost(raw: string) {
  const host = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) throw new Error('Geçersiz adres');
  const list = await getConfig<string[]>('known_hosts', []);
  if (!list.includes(host)) await setConfig('known_hosts', [...list, host].slice(-100));
  await run(`UPDATE seo_audit_issues SET resolved_at = NOW() WHERE type = 'unknown_host' AND detail = ? AND resolved_at IS NULL`, [host]);
  return { ok: true };
}
