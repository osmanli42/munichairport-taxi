// Schedules for the SEO tab (Berlin time). Kept here so the data services stay free of
// cron and alert wiring.
//   daily 04:10  Search Console sync (last 6 days; full history until it is there) → alerts
//   Sun   05:00  site audit → alert on new technical errors
//   Mon   05:30  PageSpeed (Core Web Vitals)
//   daily 05:50  website check (headers, icons, redirects, SSL, speed)
//   daily 06:20  Google index status of every sitemap URL (switchable: SEO → Indexierung)
//   daily 07:10  autopilot rules (only while its main switch is on: SEO → Otopilot)
//   start + 5 min  resubmit the sitemap to Google after a deploy (max. once a day, production)
// First start: fills 16 months of Search Console history if the table is empty.

import cron from 'node-cron';
import { gscStatus, syncGscHistory, syncGscRecent } from './gsc';
import { runAudit } from './audit';
import { runVitals } from './vitals';
import { checkAuditAlerts, checkSeoAlerts } from './insights';
import { query } from '../../db';
import { siteCheckOnce } from './sitecheck';
import { autoSubmitSitemap, indexMonitorEnabled, runIndexCheck } from './indexing';
import { runAutopilot } from './autopilot';

export async function auditWithAlerts() {
  const started = new Date(Date.now() - 1000);
  const r = await runAudit();
  await checkAuditAlerts(started);
  return r;
}

export function startSeoJobs(): void {
  setTimeout(async () => {
    try {
      const st = await gscStatus();
      if (st.connected && st.rows === 0) await syncGscHistory();
      const [a] = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM seo_audit_runs WHERE finished_at IS NOT NULL`);
      if (!Number(a?.n)) await runAudit();
      const [v] = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM seo_vitals`);
      if (!Number(v?.n)) await runVitals();
    } catch (e: any) {
      console.error('[seo] initial run:', e?.message || e);
    }
  }, 90_000);
  cron.schedule('10 4 * * *', async () => {
    try {
      if ((await gscStatus()).connected) {
        // Google fills a newly added property within about a day: until older data is in the
        // table, load the full history instead of just the last days.
        const [h] = await query<{ oldest: string | null }>(`SELECT MIN(date) AS oldest FROM seo_gsc_daily`);
        const hasHistory = h?.oldest && new Date(h.oldest).getTime() < Date.now() - 60 * 86400_000;
        if (hasHistory) await syncGscRecent(); else await syncGscHistory();
        await checkSeoAlerts();
      }
    } catch (e: any) { console.error('[seo] nightly:', e?.message || e); }
  }, { timezone: 'Europe/Berlin' });
  cron.schedule('0 5 * * 0', () => { auditWithAlerts().catch((e) => console.error('[seo] audit:', e?.message || e)); }, { timezone: 'Europe/Berlin' });
  cron.schedule('30 5 * * 1', () => { runVitals().catch(() => {}); }, { timezone: 'Europe/Berlin' });
  cron.schedule('50 5 * * *', () => { siteCheckOnce().catch((e: any) => console.error('[seo] site check:', e?.message || e)); }, { timezone: 'Europe/Berlin' });
  setTimeout(() => { autoSubmitSitemap().catch((e: any) => console.error('[seo] sitemap submit:', e?.message || e)); }, 5 * 60_000);
  cron.schedule('20 6 * * *', async () => {
    try {
      if (await indexMonitorEnabled()) await runIndexCheck();
    } catch (e: any) { console.error('[seo] index check:', e?.message || e); }
  }, { timezone: 'Europe/Berlin' });
  cron.schedule('10 7 * * *', () => { runAutopilot('cron').catch((e: any) => console.error('[seo] autopilot:', e?.message || e)); }, { timezone: 'Europe/Berlin' });
}
