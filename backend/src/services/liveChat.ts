// Live-Chat, neue Ansicht: Posteingang (wer wartet?), Archiv und ein Gespräch. Senden, Schließen und Bilder laufen weiter über routes/liveAssist.ts.
import { query, run } from '../db';
import { berlinMidnightUtcSql } from '../utils/berlinTime';
import { ensureLiveAssistTables } from './liveAssist';
import { type LiveTrip, readTrip } from './liveQuote';

const utc = (col: string, as: string) => `DATE_FORMAT(${col}, '%Y-%m-%dT%H:%i:%sZ') AS ${as}`;
const REAL = "m.source IN ('admin', 'visitor') AND COALESCE(m.template, '') <> 'close'";

export type ChatMessage = { id: number; source: 'admin' | 'visitor' | 'auto'; template: string | null; body: string | null; promo_code: string | null; attachment_id: number | null; trip: LiveTrip | null; tr?: string | null; created_at: string; delivered_at: string | null; seen_at: string | null; action: string | null };
export type Chat = {
  session_id: string; started_at: string; last_at: string; last: { from: 'admin' | 'visitor'; ai: boolean; body: string; image: boolean; promo: string | null; delivered: boolean; seen: boolean };
  waiting_since: string | null; unread: number; visitor_msgs: number; agent_msgs: number; images: number; promo: string | null; online: boolean;
  city: string | null; country: string | null; device: string | null; path: string | null; site: string | null; booking: { id: number; number: string } | null;
  /** Der Nachtassistent braucht hier einen Menschen (liveNight.ts) */ night: 'urgent' | 'human' | null;
};

/** Gespräche der letzten Tage, neueste zuerst; q sucht im Text oder nach dem Ref-Code (erste 4 Zeichen der Sitzung) */
export async function liveChats(days: number, q = ''): Promise<Chat[]> {
  await ensureLiveAssistTables();
  const params: any[] = [days];
  let filter = '';
  if (q) { filter = ' AND (m.session_id LIKE ? OR m.session_id IN (SELECT session_id FROM live_messages WHERE body LIKE ?))'; const safe = q.replace(/[\\%_]/g, '\\$&'); params.push(`${safe.toLowerCase()}%`, `%${safe}%`); }
  const top = await query<{ session_id: string }>(`SELECT m.session_id FROM live_messages m WHERE ${REAL} AND m.created_at >= NOW() - INTERVAL ? DAY${filter} GROUP BY m.session_id ORDER BY MAX(m.id) DESC LIMIT 200`, params);
  if (!top.length) return [];
  const ids = top.map((t) => t.session_id), ph = ids.map(() => '?').join(',');
  const [msgs, visits, bookings, flags] = await Promise.all([
    query<any>(`SELECT m.session_id, m.source, LEFT(m.body, 220) AS body, m.promo_code, m.attachment_id, COALESCE(m.template, '') = 'close' AS closed, COALESCE(m.template, '') = 'ai' AS ai, m.seen_at IS NOT NULL AS seen, m.delivered_at IS NOT NULL AS delivered, ${utc('m.created_at', 'at')} FROM live_messages m WHERE m.source IN ('admin', 'visitor') AND m.session_id IN (${ph}) ORDER BY m.id`, ids),
    query<any>(`SELECT s.session_id, s.city, s.country, s.ua_device, s.site, s.last_seen >= NOW() - INTERVAL 2 MINUTE AS online, (SELECT p.path FROM visitor_pageviews p WHERE p.session_id = s.session_id ORDER BY p.id DESC LIMIT 1) AS path FROM visitor_sessions s WHERE s.session_id IN (${ph})`, ids),
    query<any>(`SELECT b.session_id, b.id, b.booking_number FROM bookings b WHERE b.session_id IN (${ph}) ORDER BY b.id`, ids),
    import('./liveNight').then((n) => n.nightFlags(ids)), // dynamisch: kein Import-Zyklus
  ]);
  const visit = new Map(visits.map((v) => [v.session_id, v])), booked = new Map(bookings.map((b) => [b.session_id, { id: b.id, number: b.booking_number }]));
  const byId = new Map<string, any[]>();
  for (const m of msgs) byId.set(m.session_id, [...(byId.get(m.session_id) || []), m]);
  return ids.map((id): Chat => {
    const all = byId.get(id) || [], list = all.filter((m) => !m.closed), last = list[list.length - 1], v = visit.get(id), mine = list.filter((m) => m.source === 'admin');
    let waiting: string | null = null;
    for (const m of all) waiting = // auch „Müşteride kapat“ beendet das Warten
      m.source === 'admin' ? null : waiting || m.at;
    return {
      session_id: id, started_at: list[0].at, last_at: last.at, last: { from: last.source, ai: !!last.ai, body: last.body || '', image: !!last.attachment_id, promo: last.promo_code, delivered: !!last.delivered, seen: !!last.seen },
      waiting_since: waiting, unread: list.filter((m) => m.source === 'visitor' && !m.seen).length, visitor_msgs: list.length - mine.length, agent_msgs: mine.length, images: list.filter((m) => m.attachment_id).length,
      promo: mine.filter((m) => m.promo_code).pop()?.promo_code || null, online: !!v?.online, city: v?.city || null, country: v?.country || null, device: v?.ua_device || null, path: v?.path || null, site: v?.site || null, booking: booked.get(id) || null, night: flags.get(id) || null,
    };
  });
}

/** Heute: wie viele Gespräche, wie viele beantwortet, wie schnell die erste Antwort kam (Mittelwert in Sekunden), Buchungen danach */
export async function chatToday(): Promise<{ chats: number; answered: number; first_reply: number | null; bookings: number }> {
  await ensureLiveAssistTables();
  const since = berlinMidnightUtcSql(0);
  const [msgs, [booked]] = await Promise.all([
    query<any>(`SELECT m.session_id, m.source, UNIX_TIMESTAMP(m.created_at) AS at FROM live_messages m WHERE ${REAL} AND m.created_at >= ? ORDER BY m.id`, [since]),
    query<{ n: number }>("SELECT COUNT(DISTINCT b.id) AS n FROM bookings b JOIN live_messages m ON m.session_id = b.session_id AND m.source = 'visitor' AND m.created_at >= ? AND m.created_at <= b.created_at WHERE b.created_at >= ?", [since, since]),
  ]);
  const asked = new Map<string, number>(), waits: number[] = [], done = new Set<string>();
  for (const m of msgs) {
    if (m.source === 'visitor') { if (!asked.has(m.session_id)) asked.set(m.session_id, Number(m.at)); }
    else if (asked.has(m.session_id) && !done.has(m.session_id)) { done.add(m.session_id); waits.push(Number(m.at) - asked.get(m.session_id)!); }
  }
  return { chats: asked.size, answered: done.size, first_reply: waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : null, bookings: Number(booked?.n || 0) };
}

/** Ein Gespräch; Nachrichten des Besuchers gelten danach als gelesen (read = false: nur mitlesen, für den Nachtassistenten) */
export async function chatThread(sessionId: string, read = true): Promise<ChatMessage[]> {
  await ensureLiveAssistTables();
  const rows = await query<any>(
    `SELECT id, source, template, body, promo_code, attachment_id, trip, ${utc('created_at', 'created_at')}, ${utc('delivered_at', 'delivered_at')}, ${utc('seen_at', 'seen_at')}, action, IF(template = 'ai', (SELECT l.tr FROM live_night_log l WHERE l.sent_id = live_messages.id LIMIT 1), NULL) AS tr FROM live_messages WHERE session_id = ? ORDER BY id LIMIT 500`, [sessionId]);
  if (read && rows.some((m) => m.source === 'visitor' && !m.seen_at)) await run("UPDATE live_messages SET seen_at = NOW() WHERE session_id = ? AND source = 'visitor' AND seen_at IS NULL", [sessionId]);
  return rows.map((m): ChatMessage => ({ ...m, trip: readTrip(m.trip) }));
}
