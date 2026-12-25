// Buchungen-Tab, neue Ansicht: Arbeitslisten („Zu erledigen“), Freitextsuche, Zahlen im Kopf, Monat und Kunden.
// Nur Lesen. Die Bedingungen hier benutzt auch GET /admin/bookings, damit jede Zahl im Kopf genau die Buchungen
// zählt, die beim Anklicken in der Liste stehen.
//
// pickup_datetime / return_datetime sind Berliner Wanduhr-Texte, created_at ist UTC (utils/berlinTime).

import { query } from '../db';
import { berlinDateSql, berlinEpoch, berlinNowSql } from '../utils/berlinTime';
import { isOwnEmail, ownEmailSql, OWN_PHONE_E164 } from '../utils/recipient';
import { add, agg, bookingDrivers, DRIVER_FIELDS, DRIVER_JOINS, loadCostSettings, ownShare } from './netEarnings';
import { MAIL_MAX_ATTEMPTS } from './mailRetry';

type Sql = { sql: string; params: string[] };

const wallSql = (col: string) => `REPLACE(${col}, 'T', ' ')`;
const PICKUP = wallSql('bookings.pickup_datetime');
const LAST_LEG = wallSql(`(CASE WHEN bookings.trip_type = 'roundtrip' AND bookings.return_datetime IS NOT NULL AND bookings.return_datetime <> ''
  THEN bookings.return_datetime ELSE bookings.pickup_datetime END)`);
const LIVE = "bookings.status <> 'cancelled'";
// Abholung am Terminal; Hotels am Flughafen brauchen keine Flugnummer
const atTerminal = (col: string) => `(${col} LIKE '%Flughafen München%' OR ${col} LIKE '%Munich Airport%' OR ${col} LIKE '%Terminal%')
  AND ${col} NOT LIKE '%hotel%' AND ${col} NOT LIKE '%hilton%' AND ${col} NOT LIKE '%novotel%'`;

// ---- Arbeitslisten --------------------------------------------------------------------

export const QUEUES = ['charge_failed', 'mail_failed', 'invoice', 'unconfirmed', 'confirm_mail', 'charge', 'transfer', 'open_status', 'flight', 'tax'] as const;
export type QueueKey = typeof QUEUES[number];
// Auf dem Dashboard ausgeblendete Einträge (attention_dismissed) stehen auch hier nicht mehr an
const DISMISSED: Partial<Record<QueueKey, string>> = {
  charge_failed: 'charge', charge: 'charge', mail_failed: 'mailFailed', invoice: 'invoiceFailed',
  unconfirmed: 'unconfirmed', transfer: 'unpaidTransfers', open_status: 'openStatus',
};

/** Bedingungen aller Arbeitslisten; Tabelle bookings, dazu companies (LEFT JOIN). */
async function queueConditions(): Promise<Record<QueueKey, Sql>> {
  const now = berlinNowSql(), start = (n: number) => `${berlinDateSql(n)} 00:00:00`, end = (n: number) => `${berlinDateSql(n)} 23:59:59`;
  const hidden = (await query<{ item_key: string }>('SELECT item_key FROM attention_dismissed').catch(() => [])).map((r) => r.item_key);
  const notHidden = (key: QueueKey) => {
    const ids = hidden.filter((k) => DISMISSED[key] && k.startsWith(`${DISMISSED[key]}:`)).map((k) => Number(k.split(':')[1])).filter((n) => Number.isInteger(n) && n > 0);
    return ids.length ? ` AND bookings.id NOT IN (${ids.join(',')})` : '';
  };
  const NOT_CHARGED = `bookings.payment_method = 'card' AND ${LIVE} AND COALESCE(bookings.charge_status, '') <> 'succeeded'
    AND COALESCE(bookings.stripe_charge_id, '') = '' AND bookings.stripe_payment_date IS NULL`;
  const base: Record<QueueKey, Sql> = {
    charge_failed: { sql: `${NOT_CHARGED} AND bookings.charge_status = 'failed' AND ${PICKUP} >= ?`, params: [start(-14)] },
    mail_failed: { sql: `${LIVE} AND bookings.mail_attempts >= ${MAIL_MAX_ATTEMPTS} AND bookings.mail_customer_sent_at IS NULL AND bookings.created_at >= ?`, params: [start(-14)] },
    invoice: { sql: `${LIVE} AND COALESCE(bookings.rechnung_number, '') = '' AND COALESCE(bookings.rechnung_attempts, 0) > 0 AND ${PICKUP} >= ?`, params: [start(-60)] },
    unconfirmed: { sql: `bookings.status = 'new' AND ${LAST_LEG} >= ?`, params: [start(0)] },
    // Vertrag erst mit der endgültigen Bestätigung (AGB § 2). Kalender-Fahrten bekommen keine Mail.
    confirm_mail: { sql: `bookings.status = 'confirmed' AND bookings.confirmed_email_sent_at IS NULL AND COALESCE(bookings.email, '') <> '' AND NOT ${ownEmailSql('bookings.email')}
      AND COALESCE(bookings.calendar_auto, 0) = 0 AND bookings.company_id IS NULL AND ${PICKUP} >= ?`, params: [now] },
    // Karten werden am Vortag belastet; Firmen mit „nach der Fahrt“ zählen nicht
    charge: { sql: `${NOT_CHARGED} AND COALESCE(bookings.charge_status, '') <> 'failed' AND COALESCE(companies.charge_mode, '') <> 'on_completion'
      AND (bookings.stripe_payment_method_id IS NOT NULL OR bookings.company_id IS NOT NULL OR COALESCE(bookings.card_number_enc, '') <> '')
      AND ${PICKUP} BETWEEN ? AND ?`, params: [start(-14), end(1)] },
    transfer: { sql: `${LIVE} AND bookings.payment_method IN ('ueberweisung','transfer') AND bookings.ueberweisung_paid_at IS NULL AND ${PICKUP} >= ?`, params: [start(-60)] },
    open_status: { sql: `bookings.status = 'confirmed' AND ${LAST_LEG} < ? AND ${LAST_LEG} >= ?`, params: [start(0), start(-14)] },
    flight: { sql: `bookings.status IN ('new','confirmed') AND (
        (${atTerminal('bookings.pickup_address')} AND COALESCE(bookings.flight_number, '') = '' AND ${PICKUP} BETWEEN ? AND ?)
        OR (bookings.trip_type = 'roundtrip' AND ${atTerminal("COALESCE(NULLIF(bookings.return_pickup_address, ''), bookings.dropoff_address)")}
            AND COALESCE(bookings.return_flight_number, '') = '' AND ${wallSql('bookings.return_datetime')} BETWEEN ? AND ?))`, params: [now, end(14), now, end(14)] },
    tax: { sql: `${LIVE} AND bookings.steuersatz IS NULL AND ${PICKUP} >= ?`, params: [start(-60)] },
  };
  for (const key of QUEUES) base[key].sql = `(${base[key].sql})${notHidden(key)}`;
  return base;
}

// ---- Zusätzliche Filter für GET /admin/bookings ----------------------------------------

const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const dayStartUtc = (day: string) => new Date(berlinEpoch(day, 0) * 1000).toISOString().slice(0, 19).replace('T', ' ');
const nextDay = (day: string, n = 1) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const HAYSTACK = ['name', 'phone', 'phone_e164', 'email', 'booking_number', 'pickup_address', 'dropoff_address', 'zwischenstopp_address',
  'return_pickup_address', 'return_dropoff_address', 'flight_number', 'return_flight_number', 'rechnung_number', 'pickup_sign', 'notes'].map((c) => `bookings.${c}`);

/** Freitext: jedes Wort muss vorkommen. „24.12.“ sucht den Abholtag, „0151…“ die Nummer auch als +49151…, „LH1871“ auch „LH 1871“. */
function searchSql(q: string): Sql[] {
  // „LH 1871“ gehört zusammen, sonst passt „LH“ auf jede Lufthansa-Buchung
  const words = q.trim().replace(/\b([a-z][a-z0-9]|\d[a-z])\s+(\d{2,4})\b/gi, '$1$2').split(/\s+/).filter(Boolean).slice(0, 6);
  return words.map((w) => {
    const date = /^(\d{1,2})\.(\d{1,2})\.?(\d{4}|\d{2})?$/.exec(w);
    if (date) {
      const [, d, m, y] = date, md = `${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
      const p = `${y ? (y.length === 2 ? `20${y}` : y) : '____'}-${md}%`;
      return { sql: '(bookings.pickup_datetime LIKE ? OR bookings.return_datetime LIKE ?)', params: [p, p] };
    }
    const digits = /^[+\d()/-]{4,}$/.test(w) ? w.replace(/\D/g, '').replace(/^(00|0)/, '') : '';
    const parts = [...HAYSTACK.map((c) => `${c} LIKE ?`), 'companies.company_name LIKE ?', "REPLACE(bookings.flight_number, ' ', '') LIKE ?", "REPLACE(bookings.return_flight_number, ' ', '') LIKE ?"];
    const params = parts.map(() => like(w));
    if (digits.length >= 3) { parts.push("REPLACE(REPLACE(REPLACE(bookings.phone, ' ', ''), '-', ''), '/', '') LIKE ?", 'bookings.phone_e164 LIKE ?'); params.push(like(digits), like(digits)); }
    return { sql: `(${parts.join(' OR ')})`, params };
  });
}

/** Filter, die nur die neue Ansicht schickt. Ohne sie bleibt GET /admin/bookings wie vorher. */
export async function boardFilters(q: Record<string, string>): Promise<Sql[]> {
  const out: Sql[] = [];
  if (q.live === '1') out.push({ sql: LIVE, params: [] });
  if (q.q) out.push(...searchSql(String(q.q).slice(0, 200)));
  if (isDay(q.booked_from)) out.push({ sql: 'bookings.created_at >= ?', params: [dayStartUtc(q.booked_from)] });
  if (isDay(q.booked_to)) out.push({ sql: 'bookings.created_at < ?', params: [dayStartUtc(nextDay(q.booked_to))] });
  if (q.ids) {
    const ids = String(q.ids).split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 1000);
    out.push({ sql: ids.length ? `bookings.id IN (${ids.join(',')})` : '1 = 0', params: [] });
  }
  if ((QUEUES as readonly string[]).includes(q.queue)) out.push((await queueConditions())[q.queue as QueueKey]);
  return out;
}

// ---- Kopf: Zahlen, Arbeitslisten, Tagesleiste -------------------------------------------

type Sum = { count: number; revenue: number };
const FROM = 'FROM bookings LEFT JOIN companies ON companies.id = bookings.company_id';
/** Dieselbe Regel wie date_from/date_to in GET /admin/bookings: Hin- oder Rückfahrt an einem dieser Tage. */
const inDays = (from: string, to: string): Sql => ({
  sql: `(LEFT(bookings.pickup_datetime, 10) BETWEEN ? AND ? OR (bookings.return_datetime IS NOT NULL AND LEFT(bookings.return_datetime, 10) BETWEEN ? AND ?))`,
  params: [from, to, from, to],
});

async function sums(conds: Sql[]): Promise<Sum[]> {
  const cols = conds.map((c, i) => `SUM(CASE WHEN ${c.sql} THEN 1 ELSE 0 END) AS n${i}, SUM(CASE WHEN ${c.sql} THEN bookings.price ELSE 0 END) AS e${i}`);
  const [row] = await query<any>(`SELECT ${cols.join(', ')} ${FROM}`, conds.flatMap((c) => [...c.params, ...c.params]));
  return conds.map((_, i) => ({ count: Number(row?.[`n${i}`]) || 0, revenue: Number(row?.[`e${i}`]) || 0 }));
}
/** Was davon an Fremdfirmen abgegeben ist, gerechnet wie im Dashboard (netEarnings) */
async function givenOf(conds: Sql[]): Promise<Array<{ given: number; given_count: number }>> {
  const rows = await query<any>(`SELECT bookings.id, ${conds.map((c, i) => `(${c.sql}) AS c${i}`).join(', ')} ${FROM} WHERE ${LIVE} AND (${conds.map((c) => c.sql).join(' OR ')})`,
    [...conds, ...conds].flatMap((c) => c.params));
  const out = conds.map(agg);
  if (rows.length) {
    const settings = await loadCostSettings(), hits = new Map(rows.map((r) => [Number(r.id), r]));
    for (const b of await query<any>(`SELECT b.id, b.price, b.trip_type, ${DRIVER_FIELDS} FROM bookings b ${DRIVER_JOINS} WHERE b.id IN (${[...hits.keys()].join(',')})`)) {
      const own = ownShare(bookingDrivers(b, settings), settings);
      out.forEach((a, i) => { if (Number(hits.get(b.id)[`c${i}`])) add(a, b.price, own); });
    }
  }
  return out.map(({ given, given_count }) => ({ given, given_count }));
}
const live = (c: Sql): Sql => ({ sql: `${LIVE} AND ${c.sql}`, params: c.params });

export async function boardOverview(from: string, days: number) {
  const today = berlinDateSql(0), tomorrow = berlinDateSql(1), yesterday = berlinDateSql(-1);
  const strip = Array.from({ length: days }, (_, i) => nextDay(from, i));
  const queues = await queueConditions();
  const booked = (day: string, until?: string): Sql => ({ sql: 'bookings.created_at >= ? AND bookings.created_at < ?', params: [dayStartUtc(day), until ?? dayStartUtc(nextDay(day))] });
  const sameTimeYesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
  const shown = [booked(today), inDays(today, today), inDays(tomorrow, tomorrow), inDays(today, berlinDateSql(6))].map(live);
  const [q, tiles, given, [gone], perDay, [last], next] = await Promise.all([
    sums(QUEUES.map((k) => queues[k])),
    sums([...shown, ...[booked(yesterday, sameTimeYesterday), booked(yesterday)].map(live)]),
    givenOf(shown),
    // Heute gebucht und schon storniert: steht neben der Zahl, zählt aber nicht mit
    sums([{ sql: `NOT (${LIVE}) AND ${booked(today).sql}`, params: booked(today).params }]),
    sums(strip.map((d) => live(inDays(d, d)))),
    query<{ id: number }>('SELECT MAX(id) AS id FROM bookings'),
    // Heute noch offen und erste Abholung morgen
    query<{ d: string; t: string; done: number }>(`
      SELECT LEFT(leg, 10) AS d, SUBSTRING(leg, 12, 5) AS t, leg < ? AS done FROM (
        SELECT ${PICKUP} AS leg FROM bookings WHERE ${LIVE} AND LEFT(pickup_datetime, 10) IN (?, ?)
        UNION ALL SELECT ${wallSql('bookings.return_datetime')} FROM bookings WHERE ${LIVE} AND trip_type = 'roundtrip' AND LEFT(return_datetime, 10) IN (?, ?)) legs
      ORDER BY leg`, [berlinNowSql(), today, tomorrow, today, tomorrow]),
  ]);
  const legs = (d: string) => next.filter((l) => l.d === d);
  return {
    today, now: berlinNowSql().replace(' ', 'T').slice(0, 16), last_id: Number(last?.id) || 0,
    queues: QUEUES.map((key, i) => ({ key, ...q[i] })),
    booked: { today: { ...tiles[0], ...given[0], cancelled: gone.count }, yesterday_by_now: tiles[4], yesterday: tiles[5] },
    rides: {
      today: { ...tiles[1], ...given[1], legs: legs(today).length, left: legs(today).filter((l) => !Number(l.done)).length, next: legs(today).find((l) => !Number(l.done))?.t ?? null },
      tomorrow: { ...tiles[2], ...given[2], legs: legs(tomorrow).length, next: legs(tomorrow)[0]?.t ?? null },
      week: { ...tiles[3], ...given[3] },
    },
    strip: strip.map((date, i) => ({ date, ...perDay[i] })),
  };
}

// ---- Monat -----------------------------------------------------------------------------

export async function boardMonth(month: string) {
  const from = `${month}-01`, to = nextDay(`${month}-28`, 4).slice(0, 8) + '01';
  const cols = `bookings.id, bookings.name, bookings.status, bookings.price, bookings.vehicle_type, bookings.trip_type, bookings.pickup_address, bookings.dropoff_address,
    bookings.return_pickup_address, bookings.return_dropoff_address, bookings.pickup_datetime, bookings.return_datetime`;
  const rows = await query<any>(`SELECT ${cols} FROM bookings WHERE ${LIVE} AND
      ((LEFT(bookings.pickup_datetime, 10) >= ? AND LEFT(bookings.pickup_datetime, 10) < ?) OR (bookings.trip_type = 'roundtrip' AND LEFT(bookings.return_datetime, 10) >= ? AND LEFT(bookings.return_datetime, 10) < ?))`,
    [from, to, from, to]);
  const wall = (s: unknown) => String(s || '').replace(' ', 'T').slice(0, 16);
  const legs = rows.flatMap((b) => {
    const one = { id: b.id, name: b.name, status: b.status, vehicle: b.vehicle_type };
    const back = b.trip_type === 'roundtrip' && b.return_datetime;
    return [
      { ...one, leg: 'hin' as const, time: wall(b.pickup_datetime), from: b.pickup_address, to: b.dropoff_address, price: Number(b.price) || 0 },
      ...(back ? [{ ...one, leg: 'rueck' as const, time: wall(b.return_datetime), from: b.return_pickup_address || b.dropoff_address, to: b.return_dropoff_address || b.pickup_address, price: 0 }] : []),
    ];
  }).filter((l) => l.time.slice(0, 10) >= from && l.time.slice(0, 10) < to).sort((a, b) => a.time.localeCompare(b.time));
  return { month, today: berlinDateSql(0), legs };
}

// ---- Fahrer ----------------------------------------------------------------------------

/** Fahrer je Buchung, wie sie zugewiesen sind oder im Google Kalender stehen (Spiegel calendar_rides). */
export async function boardDrivers(ids: number[]): Promise<Record<number, string[]>> {
  if (!ids.length) return {};
  const settings = await loadCostSettings();
  const rows = await query<any>(`SELECT b.id, b.trip_type, ${DRIVER_FIELDS} FROM bookings b ${DRIVER_JOINS} WHERE b.id IN (${ids.join(',')})`);
  return Object.fromEntries(rows.map((r) => [r.id, [...new Set(bookingDrivers(r, settings).flat())]]).filter(([, d]) => (d as string[]).length));
}

// ---- Kunden ----------------------------------------------------------------------------

export type BoardCustomer = {
  key: number; name: string; phone: string | null; phone_e164: string | null; email: string | null; language: string | null; company: string | null;
  count: number; cancelled: number; revenue: number; first: string; last: string | null; next: string | null; days_since: number | null;
  route: { from: string; to: string; count: number } | null; ids: number[]; lost: boolean;
};
const LOST_AFTER_DAYS = 90;
let customersCache: { at: number; list: BoardCustomer[] } | null = null;

/** Alle Kunden: gleiche E-Mail oder gleiche Telefonnummer = ein Kunde. Unsere eigene Adresse und Büronummer verbinden niemanden. */
export async function boardCustomers(fresh = false): Promise<BoardCustomer[]> {
  if (!fresh && customersCache && Date.now() - customersCache.at < 60_000) return customersCache.list;
  const rows = await query<any>(`SELECT b.id, b.name, b.phone, b.phone_e164, b.email, b.language, b.status, b.price, b.pickup_datetime, b.pickup_address, b.dropoff_address, c.company_name
    FROM bookings b LEFT JOIN companies c ON c.id = b.company_id ORDER BY b.id`);
  const parent = new Map<string, string>();
  const root = (k: string): string => { let r = k; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(k, r); return r; };
  const keysOf = (r: any) => {
    const mail = String(r.email || '').trim().toLowerCase(), phone = r.phone_e164 && r.phone_e164 !== OWN_PHONE_E164 ? r.phone_e164 : '';
    const keys = [mail && !isOwnEmail(mail) ? `m:${mail}` : '', phone ? `p:${phone}` : ''].filter(Boolean);
    return keys.length ? keys : [`b:${r.id}`];
  };
  for (const r of rows) {
    const keys = keysOf(r);
    for (const k of keys) if (!parent.has(k)) parent.set(k, k);
    for (const k of keys.slice(1)) parent.set(root(k), root(keys[0]));
  }
  const groups = new Map<string, any[]>();
  for (const r of rows) { const k = root(keysOf(r)[0]); groups.set(k, [...(groups.get(k) || []), r]); }

  const now = berlinNowSql(), wall = (s: unknown) => String(s || '').replace('T', ' ');
  const list = [...groups.values()].map((g): BoardCustomer => {
    const kept = g.filter((r) => r.status !== 'cancelled'), latest = g[g.length - 1];
    const times = kept.map((r) => wall(r.pickup_datetime)).sort();
    const past = times.filter((t) => t <= now), next = times.find((t) => t > now) || null, last = past[past.length - 1] || null;
    const routes = new Map<string, { from: string; to: string; count: number }>();
    for (const r of kept) {
      const k = `${r.pickup_address}|${r.dropoff_address}`, e = routes.get(k) || { from: r.pickup_address, to: r.dropoff_address, count: 0 };
      e.count++; routes.set(k, e);
    }
    const days = last ? Math.floor((Date.parse(`${now.slice(0, 10)}T12:00:00Z`) - Date.parse(`${last.slice(0, 10)}T12:00:00Z`)) / 86_400_000) : null;
    const pick = (f: string) => [...g].reverse().map((r) => r[f]).find(Boolean) || null;
    return {
      key: latest.id, name: latest.name, phone: pick('phone'), phone_e164: pick('phone_e164'), email: isOwnEmail(pick('email')) ? null : pick('email'), language: latest.language, company: pick('company_name'),
      count: kept.length, cancelled: g.length - kept.length, revenue: kept.reduce((a, r) => a + (Number(r.price) || 0), 0),
      first: wall(g.map((r) => wall(r.pickup_datetime)).sort()[0]).slice(0, 10), last: last?.slice(0, 16).replace(' ', 'T') ?? null, next: next?.slice(0, 16).replace(' ', 'T') ?? null, days_since: days,
      route: [...routes.values()].sort((a, b) => b.count - a.count)[0] || null, ids: g.map((r) => r.id).reverse(),
      lost: kept.length >= 3 && !next && days !== null && days > LOST_AFTER_DAYS,
    };
  });
  customersCache = { at: Date.now(), list };
  return list;
}

const CUSTOMER_SORT: Record<string, (a: BoardCustomer, b: BoardCustomer) => number> = {
  revenue: (a, b) => b.revenue - a.revenue,
  count: (a, b) => b.count - a.count || b.revenue - a.revenue,
  recent: (a, b) => String(b.last || '').localeCompare(String(a.last || '')),
};
const CUSTOMER_GROUP: Record<string, (c: BoardCustomer) => boolean> = {
  repeat: (c) => c.count >= 2, company: (c) => !!c.company, upcoming: (c) => !!c.next, lost: (c) => c.lost,
};

export async function boardCustomerPage(q: { sort?: string; group?: string; search?: string; limit?: number }) {
  const all = await boardCustomers(), words = String(q.search || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  const digits = (s: string) => s.replace(/\D/g, '').replace(/^(00|0)/, '');
  const found = all.filter((c) => {
    if (q.group && CUSTOMER_GROUP[q.group] && !CUSTOMER_GROUP[q.group](c)) return false;
    const hay = `${c.name} ${c.email || ''} ${c.company || ''} ${c.phone || ''} ${c.phone_e164 || ''}`.toLowerCase();
    return words.every((w) => hay.includes(w) || (/^[+\d]{4,}$/.test(w) && digits(c.phone_e164 || c.phone || '').includes(digits(w))));
  }).sort(CUSTOMER_SORT[q.sort || ''] || CUSTOMER_SORT.revenue);
  const total = (l: BoardCustomer[]) => l.reduce((a, c) => a + c.revenue, 0), repeat = all.filter(CUSTOMER_GROUP.repeat);
  return {
    summary: {
      customers: all.length, revenue: total(all), repeat: repeat.length, repeat_revenue: total(repeat),
      company: all.filter(CUSTOMER_GROUP.company).length, upcoming: all.filter(CUSTOMER_GROUP.upcoming).length,
      lost: all.filter(CUSTOMER_GROUP.lost).length, lost_revenue: total(all.filter(CUSTOMER_GROUP.lost)), lost_after: LOST_AFTER_DAYS,
    },
    total: found.length, customers: found.slice(0, Math.min(200, Math.max(1, q.limit || 50))),
  };
}

/** Der Kunde hinter einer Buchung mit seinen letzten Buchungen. */
export async function boardCustomerOf(id: number) {
  const find = (l: BoardCustomer[]) => l.find((c) => c.ids.includes(id));
  const customer = find(await boardCustomers()) || find(await boardCustomers(true));
  if (!customer) return null;
  const bookings = await query<any>(`SELECT id, booking_number, status, price, pickup_datetime, pickup_address, dropoff_address FROM bookings
    WHERE id IN (${customer.ids.slice(0, 300).join(',')}) ORDER BY REPLACE(pickup_datetime, 'T', ' ') DESC LIMIT 12`);
  return { customer, bookings };
}
