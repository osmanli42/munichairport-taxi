// Admin dashboard data in one request, all in Berlin time.
//
// pickup_datetime / return_datetime are Berlin wall-clock strings ('YYYY-MM-DDTHH:mm:ss'),
// while created_at is a UTC DATETIME and the server clock is UTC. Every calendar boundary
// here is therefore taken from the Berlin clock (utils/berlinTime), never from new Date().

import { monthEndInvoices } from '../services/monthEndInvoices';
import { syncCalendarAutoBookings, calendarAutoBookingStatus, AUTO_BOOKING_SETTING } from '../services/calendarAutoBooking';
import { Router, Response } from 'express';
import { query } from '../db';
import { authenticateAdmin, AuthRequest } from '../middleware/auth';
import { MAIL_MAX_ATTEMPTS } from '../services/mailRetry';
import { marketingReminders } from '../services/marketingCalendar';
import { berlinDateSql, berlinMidnightUtcSql, berlinNowSql } from '../utils/berlinTime';
import { MAX_ATTEMPTS as RECHNUNG_MAX_ATTEMPTS } from '../services/autoRechnungJob';
import { unchargedCards, cardDeadline } from '../services/cardChargeReminder';
import { CalEvent } from '../services/calendarInvoice';
import { calendarMissingReminder } from '../services/calendarMissingAlert';
import { calendarId, calendarEventsCached, classifyEvents, loadBookingRefs, RE_CAL_CANCELLED, calendarSyncStatus, syncAll } from '../services/calendarRides';
import { backlinkReminder } from '../services/seo/backlinks';
import { indexReminder } from '../services/seo/indexing';
import { adsReminder } from '../services/ads/coach';
import { flightQuotaReminder } from '../services/flightQuota';
import { CostSettings, loadCostSettings, rideCosts, rideDrivers, resolveKm, kmFor, summarize, fixedForDays, plausibleKm, calendarDriverCounts, driverKind } from '../services/netEarnings';

const router = Router();

// What the ride list and the attention panel show. Card data stays out on purpose — the
// detail modal loads the full booking when a row is opened.
const RIDE_COLS = `b.id, b.booking_number, b.status, b.name, b.phone, b.email,
  b.pickup_address, b.dropoff_address, b.zwischenstopp_address, b.pickup_datetime, b.return_datetime,
  b.trip_type, b.vehicle_type, b.passengers, b.luggage_count, b.child_seat, b.fahrrad_count,
  b.flight_number, b.notes, b.price, b.payment_method, b.ueberweisung_paid_at, b.charge_status,
  b.charge_error, b.company_id, c.company_name, b.assigned_driver_id, d.name AS driver_name,
  b.driver_status, b.rechnung_number, b.rechnung_error, b.duration_minutes, b.source,
  b.return_pickup_address, b.return_dropoff_address, b.return_flight_number, b.zwischenstopp_leg,
  b.language, b.pickup_sign`;
const RIDE_FROM = `FROM bookings b
  LEFT JOIN companies c ON c.id = b.company_id
  LEFT JOIN drivers d ON d.id = b.assigned_driver_id`;

// Wall-clock strings come as 'YYYY-MM-DDTHH:mm:ss', older rows sometimes with a space.
// Normalised to 'YYYY-MM-DDTHH:mm' so they sort and compare as plain strings.
const wall = (s: unknown) => String(s || '').replace(' ', 'T').slice(0, 16);
// Same expression in SQL, for comparing against a Berlin 'YYYY-MM-DD HH:mm:ss' bound.
const wallSql = (col: string) => `REPLACE(${col}, 'T', ' ')`;
// When a booking's last leg ends: the Rückfahrt for round trips, else the pickup.
const lastLegSql = `CASE WHEN b.trip_type = 'roundtrip' AND b.return_datetime IS NOT NULL AND b.return_datetime <> ''
  THEN b.return_datetime ELSE b.pickup_datetime END`;

const DAYS_AHEAD = 7;
// Day a calendar ride was taken: Google's "created"; older mirror rows without it fall back to the ride time.
const ENTERED = `COALESCE(NULLIF(entered_at, ''), ride_time)`;
// Kalenderzeilen für Umsatz/Eingang: ist der Termin automatisch zur Buchung geworden
// (services/calendarAutoBooking.ts), gilt der Preis der Buchung; der Rückfahrt-Termin einer
// Hin- & Rückfahrt und stornierte Buchungen zählen nicht extra.
const CAL_ROWS = `(SELECT cr.uid, cr.ride_time, cr.entered_at, cr.kind, cr.summary, cr.pickup_address, cr.dropoff_address, cr.location,
         CASE WHEN bk.calendar_auto = 1 THEN bk.price ELSE cr.price END AS price,
         CASE WHEN bk.calendar_auto = 1 THEN bk.calendar_price_estimated ELSE cr.price_estimated END AS price_estimated
    FROM calendar_rides cr LEFT JOIN bookings bk ON bk.id = cr.booking_id AND cr.kind = 'imported'
   WHERE NOT COALESCE(bk.calendar_auto = 1 AND (bk.calendar_return_uid = cr.uid OR bk.status = 'cancelled'), FALSE)) cal`;
const CHART_DAYS = 14;

// ---- Google Kalender ---------------------------------------------------------------
// The operator's calendar holds every ride: web bookings (with their MAT… number in the
// text) and rides that only exist there (phone, Get-e, partners). The dashboard adds the
// latter to the schedule; the former are already there as bookings. Read-only.



export type CalendarLeg = {
  uid: string;
  leg_time: string;
  summary: string;
  location: string;
  from: string | null;
  to: string | null;
  via: string[];
  guest: string | null;
  price: number | null;
  /** Preis nicht im Termin, sondern mit dem Website-Tarif geschätzt */
  price_estimated?: boolean;
  html_link: string | null;
};

export type CalendarMismatch = {
  id: number;
  booking_number: string;
  name: string;
  price: number;
  booking_time: string;
  calendar_time: string;
  html_link: string | null;
};

async function loadCalendar(from: string, to: string): Promise<{
  enabled: boolean; error: string | null; legs: CalendarLeg[]; mismatches: CalendarMismatch[];
}> {
  const empty = { legs: [] as CalendarLeg[], mismatches: [] as CalendarMismatch[] };
  const id = await calendarId();
  if (!id) return { enabled: false, error: null, ...empty };

  let events: CalEvent[];
  try {
    events = (await calendarEventsCached(from, to)) || [];
  } catch (e: any) {
    return { enabled: true, error: e?.message || 'Kalender nicht erreichbar', ...empty };
  }

  const legs: CalendarLeg[] = [];
  const mismatches: CalendarMismatch[] = [];
  for (const c of classifyEvents(events, await loadBookingRefs())) {
    const ev = c.event;
    if (c.kind === 'booking' && c.booking) {
      // The calendar copy of a booking: flag it when its time matches none of the legs —
      // the operator moved the ride in the calendar, or the booking has a wrong time.
      const b = c.booking;
      if (b.status === 'cancelled' || RE_CAL_CANCELLED.test(`${ev.summary}\n${ev.location}`)) continue;
      const times = [wall(b.pickup_datetime), b.trip_type === 'roundtrip' && b.return_datetime ? wall(b.return_datetime) : null]
        .filter((t): t is string => !!t);
      if (!times.includes(ev.start!)) {
        mismatches.push({
          id: b.id, booking_number: b.booking_number, name: b.name, price: Number(b.price) || 0,
          booking_time: times.find((t) => t.slice(0, 10) === ev.start!.slice(0, 10)) || times[0],
          calendar_time: ev.start!, html_link: ev.htmlLink,
        });
      }
      continue;
    }
    if (c.kind !== 'ride') continue;
    legs.push({
      uid: ev.uid,
      leg_time: ev.start!,
      summary: ev.summary.trim(),
      location: ev.location.trim(),
      from: c.from,
      to: c.to,
      via: c.via,
      guest: c.guest,
      price: c.price,
      price_estimated: false,
      html_link: ev.htmlLink,
    });
  }
  // Ohne Preis im Termin: geschätzten Preis aus calendar_rides (Sync, Website-Tarif) — als „geschätzt“
  const open = legs.filter((l) => l.price == null);
  if (open.length) {
    const est = await query<{ uid: string; ride_time: string; price: number }>(
      `SELECT uid, ride_time, price FROM calendar_rides WHERE price_estimated = 1 AND uid IN (${open.map(() => '?').join(',')})`,
      open.map((l) => l.uid)).catch(() => []);
    const m = new Map(est.map((e) => [`${e.uid}|${e.ride_time}`, Number(e.price)]));
    for (const l of open) {
      const v = m.get(`${l.uid}|${l.leg_time}`);
      if (v) { l.price = v; l.price_estimated = true; }
    }
  }
  return { enabled: true, error: null, legs, mismatches };
}

type Agg = { count: number; revenue: number };
const agg = (): Agg => ({ count: 0, revenue: 0 });
const add = (a: Agg, price: number) => { a.count += 1; a.revenue += Number(price) || 0; };

router.get('/', authenticateAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const now = berlinNowSql();                 // 'YYYY-MM-DD HH:mm:ss', Berlin
    const today = now.slice(0, 10);
    const nowTime = now.slice(11);
    const todayStart = `${today} 00:00:00`;
    const lastDay = berlinDateSql(DAYS_AHEAD - 1);

    // ---- Rides: one row per leg ------------------------------------------------------
    // Hinfahrt on pickup_datetime and, for round trips, the Rückfahrt on return_datetime.
    // The old "Heutige Fahrten" only looked at pickup_datetime, so Rückfahrten never showed.
    const legRows = await query<any>(`
      SELECT ${RIDE_COLS}, 'hin' AS leg, b.pickup_datetime AS leg_time ${RIDE_FROM}
       WHERE b.status <> 'cancelled' AND LEFT(b.pickup_datetime, 10) BETWEEN ? AND ?
      UNION ALL
      SELECT ${RIDE_COLS}, 'rueck' AS leg, b.return_datetime AS leg_time ${RIDE_FROM}
       WHERE b.status <> 'cancelled' AND b.trip_type = 'roundtrip'
         AND b.return_datetime IS NOT NULL AND b.return_datetime <> ''
         AND LEFT(b.return_datetime, 10) BETWEEN ? AND ?`,
      [today, lastDay, today, lastDay]);
    const legs = legRows
      .map((r) => ({ ...r, leg_time: wall(r.leg_time) }))
      .sort((a, b) => a.leg_time.localeCompare(b.leg_time) || (a.leg === 'hin' ? -1 : 1));

    // ---- Booking intake (created_at) -------------------------------------------------
    // Reaches back to the 1st of last month, so month-to-date can be set against the same
    // span of last month.
    const dom = +today.slice(8, 10);
    const created = await query<{ created_utc: string; price: number; status: string; payment_method: string; source: string | null }>(`
      SELECT DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_utc, price, status, payment_method, source
        FROM bookings WHERE created_at >= ?`,
      [berlinMidnightUtcSql(-(dom - 1) - 31)]);

    const yesterday = berlinDateSql(-1);
    const weekStart = berlinDateSql(-6);        // today + the 6 days before
    const prevWeekStart = berlinDateSql(-13);
    // Heute ist noch nicht vorbei: die 7 Tage davor zählen bis zur gleichen Uhrzeit
    const inPrevWeek = (date: string, time: string) => date >= prevWeekStart && (date < berlinDateSql(-7) || (date === berlinDateSql(-7) && time <= nowTime));
    const month = today.slice(0, 7);
    const prevMonth = berlinDateSql(-dom).slice(0, 7);
    const chartStart = berlinDateSql(-(CHART_DAYS - 1));

    const intake = {
      today: agg(), yesterdaySameTime: agg(), yesterday: agg(),
      week: agg(), prevWeek: agg(), mtd: agg(), prevMtd: agg(), prevMonth: agg(),
    };
    const chartMap = new Map<string, Agg>();
    for (let i = CHART_DAYS - 1; i >= 0; i--) chartMap.set(berlinDateSql(-i), agg());
    const payment: Record<string, Agg> = {};
    const status: Record<string, number> = {};
    // „Neue Buchungen heute“: Eingang je Stunde (heute/gestern) und was nach dieser Uhrzeit im Schnitt der letzten 7 Tage noch kam
    const pace = { today: Array.from({ length: 24 }, agg), yesterday: Array.from({ length: 24 }, agg), rest: agg() };
    const restStart = berlinDateSql(-7);
    const addPace = (date: string, time: string, price: number) => {
      const hour = (date === today ? pace.today : date === yesterday ? pace.yesterday : [])[+time.slice(0, 2)];
      if (hour) add(hour, price);
      if (date >= restStart && date < today && time > nowTime) add(pace.rest, price);
    };

    for (const r of created) {
      const berlin = berlinNowSql(new Date(r.created_utc));
      const date = berlin.slice(0, 10);
      const time = berlin.slice(11);
      if (date.slice(0, 7) === month) status[r.status] = (status[r.status] || 0) + 1;
      if (r.status === 'cancelled') continue;
      const price = Number(r.price) || 0;
      // Rides taken from the calendar become bookings only when the Rechnung is made. They already counted on the
      // day they were entered in the calendar (see below), so the "taken" windows and the chart skip them here.
      const viaCalendar = r.source === 'calendar';
      if (!viaCalendar) {
        addPace(date, time, price);
        if (date === today) add(intake.today, price);
        if (date === yesterday) {
          add(intake.yesterday, price);
          if (time <= nowTime) add(intake.yesterdaySameTime, price);
        }
        if (date >= weekStart) add(intake.week, price);
        else if (inPrevWeek(date, time)) add(intake.prevWeek, price);
      }
      if (date.slice(0, 7) === month) {
        add(intake.mtd, price);
        const pm = r.payment_method || 'cash';
        add(payment[pm] || (payment[pm] = agg()), price);
      } else if (date.slice(0, 7) === prevMonth) {
        add(intake.prevMonth, price);
        const day = +date.slice(8, 10);
        if (day < dom || (day === dom && time <= nowTime)) add(intake.prevMtd, price);
      }
      if (!viaCalendar && date >= chartStart && chartMap.has(date)) add(chartMap.get(date)!, price);
    }
    // "Neue Buchungen" = rides taken: calendar-only rides count on the day they were entered in the
    // calendar (Google "created"), next to the web bookings. Only today / yesterday / the 7-day
    // windows and the chart get them; the month cards keep adding the calendar by ride date below.
    const includeCalendar = await includeCalendarInStats();
    const intakeCalendar = { today: agg(), yesterday: agg(), week: agg() };
    if (includeCalendar) {
      const entries = await query<{ at: string; price: number | null }>(
        `SELECT ${ENTERED} AS at, price FROM ${CAL_ROWS} WHERE kind IN ('ride', 'imported') AND ${ENTERED} >= ?`,
        [`${prevWeekStart}T00:00`]);
      for (const e of entries) {
        const date = e.at.slice(0, 10);
        const time = `${e.at.slice(11, 16)}:00`;
        const price = Number(e.price) || 0;
        addPace(date, time, price);
        if (date === today) { add(intake.today, price); add(intakeCalendar.today, price); }
        if (date === yesterday) {
          add(intake.yesterday, price); add(intakeCalendar.yesterday, price);
          if (time <= nowTime) add(intake.yesterdaySameTime, price);
        }
        if (date >= weekStart) { add(intake.week, price); add(intakeCalendar.week, price); }
        else if (inPrevWeek(date, time)) add(intake.prevWeek, price);
        if (date >= chartStart && chartMap.has(date)) add(chartMap.get(date)!, price);
      }
    }
    const chart = Array.from(chartMap.entries()).map(([date, a]) => ({ date, ...a }));
    const taken = await loadPeriod(today, today, 'booked', includeCalendar);
    const booked = {
      hours: { today: pace.today, yesterday: pace.yesterday },
      rest: { count: pace.rest.count / 7, revenue: pace.rest.revenue / 7 },
      items: [
        ...taken.bookings.map((b) => ({
          id: b.id as number | null, at: wall(berlinNowSql(new Date(`${String(b.created_utc).replace(' ', 'T')}Z`))), name: String(b.name || ''), from: b.pickup_address, to: b.dropoff_address,
          ride: wall(b.pickup_datetime), price: Number(b.price) || 0, estimated: false, roundtrip: b.trip_type === 'roundtrip', company: b.company_name || null,
        })),
        ...taken.rides.map((r) => ({
          id: null, at: String(r.entered).slice(0, 16), name: String(r.summary || '').slice(0, 80), from: r.pickup_address, to: r.dropoff_address,
          ride: String(r.ride_time).slice(0, 16), price: r.price == null ? null : Number(r.price), estimated: r.price != null && Number(r.price_estimated) === 1, roundtrip: false, company: null,
        })),
      ].sort((a, b) => b.at.localeCompare(a.at)),
    };

    // All-time booking total (the "Gesamt" card of the old dashboard).
    const [allTime] = await query<{ count: number; revenue: number }>(`
      SELECT COUNT(*) AS count, COALESCE(SUM(price), 0) AS revenue FROM bookings WHERE status <> 'cancelled'`);

    // ---- Things that need a hand -----------------------------------------------------
    // Marketing-Erinnerung parallel zu den übrigen Abfragen starten (max. 4 s)
    const marketingPending = Promise.race([
      marketingReminders(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]).catch(() => null);
    const since14 = `${berlinDateSql(-14)} 00:00:00`;
    const since60 = `${berlinDateSql(-60)} 00:00:00`;
    const in3Days = `${berlinDateSql(3)} 23:59:59`;
    // Vom Admin ausgeblendete Einträge; dismiss_key kommt vom Server, damit Filter und Knopf zusammenpassen.
    const hidden = new Set((await query<{ item_key: string }>(`SELECT item_key FROM attention_dismissed`).catch(() => [])).map((r) => r.item_key));
    const visible = <T extends object>(rows: T[], key: (r: T) => string) =>
      rows.map((r) => ({ ...r, dismiss_key: key(r) })).filter((r) => !hidden.has(r.dismiss_key));
    const attentionQuery = (prefix: string, where: string, params: unknown[], order = 'ASC') => {
      const skip = [...hidden].filter((k) => k.startsWith(`${prefix}:`)).map((k) => Number(k.slice(prefix.length + 1))).filter(Boolean);
      return query<any>(`
      SELECT ${RIDE_COLS}, 'hin' AS leg, b.pickup_datetime AS leg_time ${RIDE_FROM}
       WHERE ${where} ${skip.length ? `AND b.id NOT IN (${skip.join(',')})` : ''}
       ORDER BY ${wallSql('b.pickup_datetime')} ${order} LIMIT 20`, params)
      .then((rows) => rows.map((r) => ({ ...r, leg_time: wall(r.leg_time), dismiss_key: `${prefix}:${r.id}` })));
    };

    // Card rides that should be charged by now: tomorrow's after the deadline (System tab), today's still ahead.
    // Same key as failedCharges: a ride hidden from one list must not resurface in the other.
    const cardsUncharged = visible(await unchargedCards(), (c: any) => `charge:${c.id}`);
    // Monthly Search Console backlink export not uploaded yet (SEO → Backlinks).
    const seoBacklinks = await backlinkReminder().catch(() => null);
    // Pages that dropped out of Google's index (SEO → Indexierung).
    const seoIndex = await indexReminder().catch(() => null);
    // Weekly Google Ads report upload not done yet (Google Ads → Veri & Bağlantı).
    const adsReports = await adsReminder().catch(() => null);
    const monthEnd = await monthEndInvoices().catch(() => null);
    // Monatliches AeroDataBox-Kontingent fast aufgebraucht (Flugnummer-Prüfung, Flugstatus)
    const flightQuotaDue = await flightQuotaReminder().catch(() => null);
    // Marketing-Anlass mit offenem Erinnerungsfenster (Ferien, Weihnachten, …) — Admin → Marketing
    const marketing = await marketingPending;
    // Buchungen ohne Termin im Google Kalender (System → E-posta Uyarıları); Kalender nicht lesbar = keine Zeile.
    const calendarMissing = await calendarMissingReminder().catch(() => []);
    const [unconfirmed, failedCharges, unpaidTransfers, invoiceFailed, openStatus, mailFailed] = await Promise.all([
      // Not yet confirmed, ride still ahead.
      attentionQuery('unconfirmed', `b.status = 'new' AND ${wallSql(lastLegSql)} >= ?`, [todayStart]),
      // Stripe charge failed — money for a ride that happened or is about to.
      attentionQuery('charge', `b.status <> 'cancelled' AND b.charge_status = 'failed' AND ${wallSql('b.pickup_datetime')} >= ?`, [since14]),
      // Bank transfer not marked as received, ride within 3 days or already done.
      attentionQuery('unpaidTransfers', `b.status <> 'cancelled' AND b.payment_method = 'ueberweisung' AND b.ueberweisung_paid_at IS NULL
        AND ${wallSql('b.pickup_datetime')} BETWEEN ? AND ?`, [since60, in3Days]),
      // The automatic invoice gave up after its retries.
      attentionQuery('invoiceFailed', `b.status <> 'cancelled' AND (b.rechnung_number IS NULL OR b.rechnung_number = '')
        AND b.rechnung_attempts >= ? AND ${wallSql('b.pickup_datetime')} >= ?`, [RECHNUNG_MAX_ATTEMPTS, since60], 'DESC'),
      // Ride over (last leg before today) but still 'confirmed' — status never closed.
      attentionQuery('openStatus', `b.status = 'confirmed' AND ${wallSql(lastLegSql)} < ? AND ${wallSql(lastLegSql)} >= ?`, [todayStart, since14], 'DESC'),
      // Kundenbestätigung trotz automatischer Wiederholungen nicht zugestellt (services/mailRetry.ts)
      attentionQuery('mailFailed', `b.status <> 'cancelled' AND b.mail_attempts >= ? AND b.mail_customer_sent_at IS NULL AND b.created_at >= ?`, [MAIL_MAX_ATTEMPTS, since14], 'DESC'),
    ]);

    // ---- Latest bookings ---------------------------------------------------------------
    const recentRows = await query<any>(`
      SELECT b.id, b.booking_number, b.name, b.pickup_address, b.dropoff_address, b.pickup_datetime,
             b.return_datetime, b.trip_type, b.vehicle_type, b.price, b.status, b.payment_method,
             b.company_id, c.company_name, b.source, b.ueberweisung_paid_at, b.charge_status,
             DATE_FORMAT(b.created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_utc
        FROM bookings b LEFT JOIN companies c ON c.id = b.company_id
       ORDER BY b.created_at DESC LIMIT 12`);
    const recent = recentRows.map((r) => ({
      ...r,
      pickup_datetime: wall(r.pickup_datetime),
      return_datetime: r.return_datetime ? wall(r.return_datetime) : null,
      created_berlin: wall(berlinNowSql(new Date(r.created_utc))),
    }));

    const calendar = await loadCalendar(today, lastDay);

    // Calendar-only rides this month up to now (by ride date), for the month card.
    const calSum = async (from: string, to: string) => {
      const [r] = await query<{ count: number; priced: number; revenue: number }>(`
        SELECT COUNT(*) AS count, COUNT(price) AS priced, COALESCE(SUM(price), 0) AS revenue,
               SUM(price_estimated = 1 AND price IS NOT NULL) AS estimated,
               COALESCE(SUM(CASE WHEN price_estimated = 1 THEN price END), 0) AS estimated_revenue
          FROM calendar_rides WHERE kind = 'ride' AND ride_time BETWEEN ? AND ?`, [from, to]);
      return { count: Number(r?.count) || 0, priced: Number(r?.priced) || 0, revenue: Number(r?.revenue) || 0,
        estimated: Number((r as any)?.estimated) || 0, estimated_revenue: Number((r as any)?.estimated_revenue) || 0 };
    };
    const calMonth = includeCalendar ? await calSum(`${month}-01T00:00`, wall(now)) : null;
    const calPrevMonth = includeCalendar ? await calSum(`${prevMonth}-01T00:00`, `${prevMonth}-31T23:59`) : null;
    const calTotal = includeCalendar ? await calSum('0000-01-01T00:00', wall(now)) : null;

    // „Uns bleibt“ für die Monatskarte — dieselben Fahrten wie oben (Buchungen nach Eingang,
    // Kalender nach Fahrtdatum) und dieselbe Spanne im Vormonat. Fehler hier legen das Dashboard nicht lahm.
    let monthNet: { mtd: ReturnType<typeof withFixed>; prevMtd: ReturnType<typeof withFixed> } | null = null;
    try {
      const s = await loadCostSettings();
      const budget = { left: 25 };
      const rows = await query<any>(`
        SELECT b.price, b.trip_type, b.pickup_address, b.dropoff_address, ${COST_FIELDS},
               DATE_FORMAT(b.created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_utc
          FROM bookings b ${COST_JOINS}
         WHERE b.status <> 'cancelled' AND b.created_at >= ?`, [berlinMidnightUtcSql(-(dom - 1) - 31)]);
      const curB: any[] = [], prevB: any[] = [];
      for (const r of rows) {
        const berlin = berlinNowSql(new Date(r.created_utc));
        const date = berlin.slice(0, 10), time = berlin.slice(11), day = +date.slice(8, 10);
        if (date.slice(0, 7) === month) curB.push(r);
        else if (date.slice(0, 7) === prevMonth && (day < dom || (day === dom && time <= nowTime))) prevB.push(r);
      }
      const calRows = async (from: string, to: string) => !includeCalendar ? [] : query<any>(`
        SELECT price, pickup_address, dropoff_address, location FROM calendar_rides
         WHERE kind = 'ride' AND ride_time BETWEEN ? AND ?`, [from, to]);
      const curC = await calRows(`${month}-01T00:00`, wall(now));
      const prevC = await calRows(`${prevMonth}-01T00:00`, `${prevMonth}-${String(dom).padStart(2, '0')}T${nowTime.slice(0, 5)}`);
      const cur = await periodCosts({ bookings: curB, rides: curC } as any, s, budget);
      const prv = await periodCosts({ bookings: prevB, rides: prevC } as any, s, budget);
      const list = (bs: any[], cs: any[], c: { web: any[]; cal: any[] }) => [
        ...bs.map((b, i) => ({ price: Number(b.price) || 0, cost: c.web[i] })),
        ...cs.map((r, i) => ({ price: r.price == null ? null : Number(r.price), cost: c.cal[i] })),
      ];
      // Fixkosten anteilig für die bisher vergangenen Tage des Monats (gleiche Zahl im Vormonat)
      monthNet = {
        mtd: withFixed(summarize(list(curB, curC, cur)), fixedForDays(s, dom)),
        prevMtd: withFixed(summarize(list(prevB, prevC, prv)), fixedForDays(s, dom)),
      };
    } catch (e: any) {
      console.error('[admin-dashboard] monthNet', e?.message || e);
    }

    const berlinDay = new Date(`${today}T12:00:00Z`);
    const adsWeek = new Date(berlinDay.getTime() - ((berlinDay.getUTCDay() + 6) % 7) * 86400_000).toISOString().slice(0, 10);
    const attentionDismissed = await query<{ item_key: string; label: string | null }>(
      `SELECT item_key, label FROM attention_dismissed WHERE created_at >= NOW() - INTERVAL 30 DAY ORDER BY created_at DESC LIMIT 30`).catch(() => []);

    res.json({
      now: wall(now),
      today,
      legs,
      intake,
      intakeCalendar,
      booked,
      chart,
      month: { month, payment, status },
      attention: {
        unconfirmed, failedCharges, unpaidTransfers, invoiceFailed, openStatus, mailFailed, cardsUncharged,
        // Wiederkehrende Erinnerungen: ausgeblendet nur für diesen Monat/diese Woche, danach wieder sichtbar
        seoBacklinks: seoBacklinks?.due && !hidden.has(`seoBacklinks:${month}`) ? { ...seoBacklinks, dismiss_key: `seoBacklinks:${month}` } : null,
        seoIndex: seoIndex?.due && !hidden.has(`seoIndex:${seoIndex.dropped}`) ? { dropped: seoIndex.dropped, dismiss_key: `seoIndex:${seoIndex.dropped}` } : null,
        adsReports: adsReports?.due && !hidden.has(`adsReports:${adsWeek}`) ? { ...adsReports, dismiss_key: `adsReports:${adsWeek}` } : null,
        flightQuota: flightQuotaDue && !hidden.has(flightQuotaDue.dismiss_key) ? flightQuotaDue : null,
        monthEndInvoices: monthEnd ? {
          companies: visible(monthEnd.companies, (c: any) => `monthEndCompany:${c.company_id}:${c.month}`),
          calendar: visible(monthEnd.calendar, (c: any) => `monthEndCalendar:${c.month}`),
        } : null,
        marketing: marketing ? visible(marketing, (m) => `marketing:${m.id}:${m.date}`) : null,
        calendarMissing: visible(calendarMissing, (l) => `calMissing:${l.booking_id}:${l.time}`),
      },
      attentionDismissed,
      card_deadline: await cardDeadline(),
      recent,
      calendar: { ...calendar, mismatches: visible(calendar.mismatches, (m) => `mismatch:${m.id}:${m.calendar_time}`) },
      calendarMonth: calMonth,
      calendarPrevMonth: calPrevMonth,
      calendarTotal: calTotal,
      monthNet,
      allTime: { count: Number(allTime?.count) || 0, revenue: Number(allTime?.revenue) || 0 },
    });
  } catch (error) {
    console.error('[admin-dashboard]', error);
    res.status(500).json({ error: 'Failed to load dashboard' });
  }
});

// GET /api/admin/dashboard/day?date=YYYY-MM-DD&mode=booked|driven — what one day brought in:
// web/system bookings plus calendar-only rides. booked = taken that day (booking date / entered
// in the calendar), driven = rides of that day (pickup date; a round trip's whole price sits on
// the outbound day).
// ?lite=1: only the per-day totals (month calendar), no costs, no comparison.
// A window that ends today is compared up to the same time of day (booked only: the day is not over yet).
// Also ?from=YYYY-MM-DD&to=YYYY-MM-DD for a period (7/14/30 Tage or any range): same totals,
// plus a per-day breakdown and the previous period of the same length for comparison.
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const shiftDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// Für „Uns bleibt“: zugewiesener Fahrer und die „Ort“-Felder der Kalenderkopien der Buchung (eine Zeile je
// Termin, nach Uhrzeit: bei Hin & Rück steht der Fahrer der Hinfahrt zuerst)
const COST_FIELDS = `b.distance_km, b.return_distance_km, b.return_pickup_address, b.return_dropoff_address, d.name AS driver_name, cr.location AS cal_location`;
const COST_JOINS = `LEFT JOIN drivers d ON d.id = b.assigned_driver_id
          LEFT JOIN (SELECT booking_id, GROUP_CONCAT(RIGHT(REPLACE(location, '\n', ' '), 160) ORDER BY ride_time SEPARATOR '\n') AS location FROM calendar_rides
                      WHERE booking_id IS NOT NULL AND kind <> 'cancelled' AND location IS NOT NULL AND location <> '' GROUP BY booking_id) cr ON cr.booking_id = b.id`;

// Notiz im Termin, dass die Fahrt evtl. nicht stattfand („yapılmadı“, „gelmedi“ …), bei Buchungen auch ❌/„iptal“ im
// Kalender ohne Storno im System. Zählt weiter mit, nur ein Hinweis zum Prüfen.
const NOT_DRIVEN = /yap[ıi]lmad[ıi]|gelmedi|binmediler|uyanamam|iptaa+l|no.?show/i;

async function loadPeriod(from: string, to: string, mode: 'booked' | 'driven', includeCalendar: boolean) {
  const today = berlinDateSql(0);
  const bookings = mode === 'booked'
    ? await query<any>(`
        SELECT b.id, b.booking_number, b.name, b.pickup_address, b.dropoff_address, b.pickup_datetime, b.trip_type,
               b.price, b.payment_method, b.source, b.site, b.vehicle_type, c.company_name, DATE_FORMAT(b.created_at, '%Y-%m-%d %H:%i:%s') AS created_utc,
               ${COST_FIELDS}
          FROM bookings b LEFT JOIN companies c ON c.id = b.company_id ${COST_JOINS}
         WHERE b.status <> 'cancelled' AND COALESCE(b.source, '') <> 'calendar' AND b.created_at >= ? AND b.created_at < ?
         ORDER BY b.created_at`,
        [berlinMidnightUtcSql(dayDiff(today, from)), berlinMidnightUtcSql(dayDiff(today, to) + 1)])
    : await query<any>(`
        SELECT b.id, b.booking_number, b.name, b.pickup_address, b.dropoff_address, b.pickup_datetime, b.trip_type,
               b.price, b.payment_method, b.source, b.site, b.vehicle_type, c.company_name, DATE_FORMAT(b.created_at, '%Y-%m-%d %H:%i:%s') AS created_utc,
               ${COST_FIELDS}
          FROM bookings b LEFT JOIN companies c ON c.id = b.company_id ${COST_JOINS}
         WHERE b.status <> 'cancelled' AND LEFT(b.pickup_datetime, 10) BETWEEN ? AND ?
         ORDER BY b.pickup_datetime`, [from, to]);

  const rides = !includeCalendar ? [] : await query<any>(`
    SELECT ride_time, ${ENTERED} AS entered, summary, pickup_address, dropoff_address, price, price_estimated, location
      FROM ${CAL_ROWS}
     WHERE kind IN (${mode === 'booked' ? "'ride', 'imported'" : "'ride'"}) AND ${mode === 'booked' ? ENTERED : 'ride_time'} BETWEEN ? AND ?
     ORDER BY ${mode === 'booked' ? ENTERED : 'ride_time'}`,
    [`${from}T00:00`, `${to}T23:59`]);

  // Day each item counts for: Berlin booking day (created_at is UTC) or the ride day
  const webDay = (b: any) => mode === 'booked'
    ? berlinNowSql(new Date(`${String(b.created_utc).replace(' ', 'T')}Z`)).slice(0, 10)
    : wall(b.pickup_datetime).slice(0, 10);
  const calDay = (r: any) => String(mode === 'booked' ? r.entered : r.ride_time).slice(0, 10);
  return { bookings, rides, webDay, calDay };
}

// Kosten je Fahrt für „Uns bleibt“ (services/netEarnings.ts); km fehlender Strecken über den
// dauerhaften Cache, Google-Abfragen über alle Aufrufe einer Anfrage gedeckelt (budget).
async function periodCosts(p: Awaited<ReturnType<typeof loadPeriod>>, s: CostSettings, budget: { left: number }) {
  const known = (v: any) => (Number(v) > 0 ? Number(v) : null);
  // Rückfahrt mit anderer Adresse als der umgekehrten Hinfahrt
  const back = (b: any): [string, string] | null => (b.trip_type === 'roundtrip' && b.return_pickup_address && b.return_dropoff_address
    && (b.return_pickup_address !== b.dropoff_address || b.return_dropoff_address !== b.pickup_address) ? [b.return_pickup_address, b.return_dropoff_address] : null);
  const kmMap = await resolveKm([
    ...p.bookings.filter((b) => !known(b.distance_km)).map((b): [string, string] => [b.pickup_address, b.dropoff_address]),
    ...p.bookings.filter((b) => !known(b.return_distance_km)).map(back).filter((x): x is [string, string] => !!x),
    ...p.rides.filter((r) => r.price != null).map((r): [string, string] => [r.pickup_address, r.dropoff_address]),
  ], budget);
  const bookingKm = (b: any): number | null => {
    const out = known(b.distance_km) ?? kmFor(kmMap, b.pickup_address, b.dropoff_address);
    if (!out || b.trip_type !== 'roundtrip') return out;
    const other = back(b);
    return out + (known(b.return_distance_km) ?? (other && kmFor(kmMap, ...other)) ?? out);
  };
  const web = p.bookings.map((b) => rideCosts(Number(b.price) || 0, bookingKm(b),
    rideDrivers(b.driver_name, String(b.cal_location || '').split('\n').filter(Boolean), b.trip_type === 'roundtrip', s), s));
  const cal = p.rides.map((r) => {
    const price = r.price == null ? null : Number(r.price);
    return rideCosts(price, plausibleKm(kmFor(kmMap, r.pickup_address, r.dropoff_address), price), rideDrivers(null, r.location ? [r.location] : [], false, s), s);
  });
  return { web, cal };
}

// „Uns bleibt“ minus anteilige monatliche Fixkosten (Versicherung, Leasing …)
const withFixed = (n: ReturnType<typeof summarize>, fixed: number) => ({ ...n, fixed, after_fixed: Math.round((n.net - fixed) * 100) / 100 });

// "Heute" für die Live-Karten (Bugün rezervasyon/gelir) — exakt dieselbe Rechnung wie das Tagesarchiv
// "Nach Buchungsdatum" (Web + Kalender), damit beide Stellen nie auseinanderlaufen.
export async function todayBookedTotals(): Promise<{ count: number; revenue: number }> {
  const day = berlinDateSql(0);
  const { bookings, rides } = await loadPeriod(day, day, 'booked', await includeCalendarInStats());
  return {
    count: bookings.length + rides.length,
    revenue: bookings.reduce((s, b) => s + (Number(b.price) || 0), 0) + rides.reduce((s, r) => s + (Number(r.price) || 0), 0),
  };
}

// Handlungsbedarf: Eintrag aus der Liste nehmen / zurückholen. Ändert nur die Anzeige, nie die Buchung.
const DISMISS_KEY_RE = /^[a-zA-Z]+:[\w:.\-]{1,160}$/;

router.post('/attention/dismiss', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const key = String(req.body?.key || '');
  if (!DISMISS_KEY_RE.test(key)) { res.status(400).json({ error: 'Invalid key' }); return; }
  const label = String(req.body?.label || '').slice(0, 255) || null;
  try {
    await query(`INSERT INTO attention_dismissed (item_key, label) VALUES (?, ?) ON DUPLICATE KEY UPDATE label = VALUES(label), created_at = CURRENT_TIMESTAMP`, [key, label]);
    res.json({ ok: true });
  } catch (error) {
    console.error('[admin-dashboard/attention/dismiss]', error);
    res.status(500).json({ error: 'Failed' });
  }
});

router.post('/attention/restore', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const key = String(req.body?.key || '');
  if (!DISMISS_KEY_RE.test(key)) { res.status(400).json({ error: 'Invalid key' }); return; }
  try {
    await query(`DELETE FROM attention_dismissed WHERE item_key = ?`, [key]);
    res.json({ ok: true });
  } catch (error) {
    console.error('[admin-dashboard/attention/restore]', error);
    res.status(500).json({ error: 'Failed' });
  }
});

router.get('/day', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const single = String(req.query.date || '');
    const from = String(req.query.from || single);
    const to = String(req.query.to || single);
    if (!ISO_DAY.test(from) || !ISO_DAY.test(to) || to < from) { res.status(400).json({ error: 'date or from/to required (YYYY-MM-DD)' }); return; }
    const span = dayDiff(from, to) + 1;
    if (span > 400) { res.status(400).json({ error: 'Zeitraum zu lang (max. 400 Tage)' }); return; }
    const mode = req.query.mode === 'driven' ? 'driven' : 'booked';
    const includeCalendar = await includeCalendarInStats();

    const period = await loadPeriod(from, to, mode, includeCalendar);
    const { bookings, rides, webDay, calDay } = period;
    const webTime = (b: any) => wall(berlinNowSql(new Date(`${String(b.created_utc).replace(' ', 'T')}Z`)));
    if (req.query.lite === '1') {
      const byDay = new Map<string, Agg>();
      for (let i = 0; i < span; i++) byDay.set(shiftDay(from, i), agg());
      for (const b of bookings) { const d = byDay.get(webDay(b)); if (d) add(d, b.price); }
      for (const r of rides) { const d = byDay.get(calDay(r)); if (d) add(d, r.price); }
      res.json({ from, to, mode, days: [...byDay].map(([date, a]) => ({ date, ...a })) });
      return;
    }
    // Heute läuft noch: Vergleiche nur bis zur gleichen Uhrzeit
    const cut = mode === 'booked' && to === berlinDateSql(0) ? wall(berlinNowSql()).slice(11, 16) : null;
    const webRevenue = bookings.reduce((s, b) => s + (Number(b.price) || 0), 0);
    const calRevenue = rides.reduce((s, r) => s + (Number(r.price) || 0), 0);

    // „Uns bleibt“ je Fahrt (Fahreranteil + Diesel abgezogen)
    const costSettings = await loadCostSettings();
    const budget = { left: 40 };
    const costs = await periodCosts(period, costSettings, budget);
    const webList = bookings.map((b, i) => ({ price: Number(b.price) || 0, cost: costs.web[i] }));
    const calList = rides.map((r, i) => ({ price: r.price == null ? null : Number(r.price), cost: costs.cal[i] }));

    // Per-day breakdown (every day of the period, also empty ones) — only for a period
    let days: { date: string; web: Agg; calendar: Agg; net: number }[] | undefined;
    let prev: { from: string; to: string; until: string | null; total: Agg & { net: number } } | undefined;
    // Ein Tag: gegen den Vortag, denselben Wochentag davor und den Schnitt der letzten 4 gleichen Wochentage
    let compare: { until: string | null; day_before: Agg; week_before: Agg; weekday_avg: Agg } | undefined;
    if (span > 1) {
      const byDay = new Map<string, { date: string; web: Agg; calendar: Agg; net: number }>();
      for (let i = 0; i < span; i++) { const d = shiftDay(from, i); byDay.set(d, { date: d, web: agg(), calendar: agg(), net: 0 }); }
      bookings.forEach((b, i) => { const d = byDay.get(webDay(b)); if (d) { add(d.web, b.price); d.net += costs.web[i].net; } });
      rides.forEach((r, i) => { const d = byDay.get(calDay(r)); if (d) { add(d.calendar, r.price); d.net += costs.cal[i].net; } });
      days = [...byDay.values()].map((d) => ({ ...d, net: Math.round(d.net * 100) / 100 }));

      // Same length directly before — for "+12 % zum Vorzeitraum". Ein ganzer Monat (oder der laufende bis heute) gegen den Vormonat
      const monthEnd = (d: string) => shiftDay(`${shiftDay(`${d.slice(0, 7)}-28`, 7).slice(0, 7)}-01`, -1);
      const oneMonth = from.endsWith('-01') && from.slice(0, 7) === to.slice(0, 7) && (to === monthEnd(to) || to === berlinDateSql(0));
      const before = shiftDay(from, -1), sameDay = `${before.slice(0, 7)}-${to.slice(8)}`;
      const pFrom = oneMonth ? `${before.slice(0, 7)}-01` : shiftDay(from, -span);
      const pTo = oneMonth && to !== monthEnd(to) && sameDay < before ? sameDay : before;
      const p = await loadPeriod(pFrom, pTo, mode, includeCalendar);
      if (cut) {
        p.bookings = p.bookings.filter((b) => webTime(b) <= `${pTo}T${cut}`);
        p.rides = p.rides.filter((r) => String(r.entered) <= `${pTo}T${cut}`);
      }
      const pc = await periodCosts(p, costSettings, budget);
      prev = {
        from: pFrom, to: pTo, until: cut,
        total: {
          count: p.bookings.length + p.rides.length,
          revenue: p.bookings.reduce((s, b) => s + (Number(b.price) || 0), 0) + p.rides.reduce((s, r) => s + (Number(r.price) || 0), 0),
          net: summarize([
            ...p.bookings.map((b, i) => ({ price: Number(b.price) || 0, cost: pc.web[i] })),
            ...p.rides.map((r, i) => ({ price: r.price == null ? null : Number(r.price), cost: pc.cal[i] })),
          ]).net,
        },
      };
    } else {
      const p = await loadPeriod(shiftDay(from, -28), shiftDay(from, -1), mode, includeCalendar);
      const at = (days: number[]) => {
        const a = agg(), dates = new Set(days.map((n) => shiftDay(from, -n)));
        for (const b of p.bookings) if (dates.has(webDay(b)) && (!cut || webTime(b).slice(11, 16) <= cut)) add(a, b.price);
        for (const r of p.rides) if (dates.has(calDay(r)) && (!cut || String(r.entered).slice(11, 16) <= cut)) add(a, r.price);
        return { count: a.count / days.length, revenue: a.revenue / days.length };
      };
      compare = { until: cut, day_before: at([1]), week_before: at([7]), weekday_avg: at([7, 14, 21, 28]) };
    }

    res.json({
      date: from, from, to, mode, calendar_enabled: includeCalendar,
      web: {
        count: bookings.length, revenue: webRevenue,
        items: bookings.map((b, i) => ({
          id: b.id, booking_number: b.booking_number, name: b.name, from: b.pickup_address, to: b.dropoff_address,
          pickup: wall(b.pickup_datetime), trip_type: b.trip_type, price: Number(b.price) || 0,
          payment_method: b.payment_method, company: b.company_name || null, day: webDay(b),
          booked_at: webTime(b), source: b.source || null, site: b.site || null, vehicle: b.vehicle_type || null,
          check: String(b.cal_location || '').split('\n').some((l) => RE_CAL_CANCELLED.test(l) || NOT_DRIVEN.test(l)),
          costs: costs.web[i],
        })),
        net: summarize(webList),
      },
      calendar: {
        count: rides.length, revenue: calRevenue, unpriced: rides.filter((r) => r.price == null).length,
        estimated: rides.filter((r) => r.price != null && Number(r.price_estimated) === 1).length,
        estimated_revenue: Math.round(rides.filter((r) => r.price != null && Number(r.price_estimated) === 1).reduce((s, r) => s + Number(r.price), 0) * 100) / 100,
        items: rides.map((r, i) => ({
          ride_time: r.ride_time, entered: r.entered, summary: String(r.summary || '').slice(0, 80),
          from: r.pickup_address, to: r.dropoff_address, price: r.price == null ? null : Number(r.price),
          estimated: r.price != null && Number(r.price_estimated) === 1,
          check: NOT_DRIVEN.test(`${r.location || ''} ${r.summary || ''}`),
          costs: costs.cal[i],
        })),
        net: summarize(calList),
      },
      total: { count: bookings.length + rides.length, revenue: webRevenue + calRevenue, net: withFixed(summarize([...webList, ...calList]), fixedForDays(costSettings, span)) },
      cost_settings: { driver_pct: costSettings.driverPct, l_per_100km: costSettings.lPer100, eur_per_l: costSettings.eurPerL, partners: costSettings.partners, own_drivers: costSettings.ownDrivers, fixed_monthly: costSettings.fixedMonthly },
      days, prev, compare,
    });
  } catch (error) {
    console.error('[admin-dashboard/day]', error);
    res.status(500).json({ error: 'Failed to load day' });
  }
});

// GET /api/admin/dashboard/calendar-legs?from=YYYY-MM-DD&to=YYYY-MM-DD — Fahrten, die nur im
// Google Kalender stehen (ohne Buchung), für die Buchungen-Liste mit Abholtag-Filter. Max. 62 Tage.
router.get('/calendar-legs', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const re = /^\d{4}-\d{2}-\d{2}$/;
    const from = String(req.query.from || '');
    const to = String(req.query.to || from);
    if (!re.test(from) || !re.test(to) || to < from) { res.status(400).json({ error: 'from/to: YYYY-MM-DD' }); return; }
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 62) { res.status(400).json({ error: 'Zeitraum max. 62 Tage' }); return; }
    const cal = await loadCalendar(from, to);
    const legs = cal.legs
      .filter((l) => { const d = l.leg_time.slice(0, 10); return d >= from && d <= to; })
      .sort((a, b) => a.leg_time.localeCompare(b.leg_time));
    res.json({ enabled: cal.enabled, error: cal.error, legs });
  } catch (error) {
    console.error('[admin-dashboard/calendar-legs]', error);
    res.status(500).json({ error: 'failed' });
  }
});

// GET /api/admin/dashboard/driver-names — Namen am Ende des Kalender-„Ort“ (letzte 180 Tage) und wie
// „Uns bleibt“ sie zählt: Partner / eigener Fahrer / Fremdfirma / selten (zählt als eigene Fahrt).
router.get('/driver-names', authenticateAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const s = await loadCostSettings();
    const names = (await calendarDriverCounts()).slice(0, 40).map((d) => {
      const kind = driverKind(d.name, s);
      return { name: d.name, count: d.count, kind: kind === 'unknown' ? 'rare' : kind };
    });
    res.json({ names });
  } catch (error) {
    console.error('[admin-dashboard/driver-names]', error);
    res.status(500).json({ error: 'failed' });
  }
});

// ---- Calendar revenue for the statistics ---------------------------------------------

async function includeCalendarInStats(): Promise<boolean> {
  const [row] = await query<{ setting_value: string }>(`SELECT setting_value FROM settings WHERE setting_key = 'stats_include_calendar'`);
  return (row?.setting_value ?? '1') === '1';
}

// GET /api/admin/dashboard/calendar-stats — calendar-only rides (kind 'ride') by month and
// year, plus booking totals per year so the Statistik tab can show both side by side.
router.get('/calendar-stats', authenticateAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const enabled = !!(await calendarId());
    const include = await includeCalendarInStats();
    const now = berlinNowSql();
    const today = now.slice(0, 10);
    const dom = +today.slice(8, 10);
    const month = today.slice(0, 7);
    const prevMonth = berlinDateSql(-dom).slice(0, 7);
    const prevEnd = `${prevMonth}-${String(dom).padStart(2, '0')}T${now.slice(11, 16)}`;

    const monthly = await query<any>(`
      SELECT LEFT(ride_time, 7) AS month, COUNT(*) AS count, COUNT(price) AS priced, COALESCE(SUM(price), 0) AS revenue
        FROM calendar_rides WHERE kind = 'ride'
       GROUP BY LEFT(ride_time, 7) ORDER BY month`);
    const [mtdCur] = await query<any>(`
      SELECT COUNT(*) AS count, COALESCE(SUM(price), 0) AS revenue FROM calendar_rides
       WHERE kind = 'ride' AND ride_time BETWEEN ? AND ?`, [`${month}-01T00:00`, wall(now)]);
    const [mtdPrev] = await query<any>(`
      SELECT COUNT(*) AS count, COALESCE(SUM(price), 0) AS revenue FROM calendar_rides
       WHERE kind = 'ride' AND ride_time BETWEEN ? AND ?`, [`${prevMonth}-01T00:00`, prevEnd]);
    const bookingYears = await query<any>(`
      SELECT LEFT(pickup_datetime, 4) AS year, COUNT(*) AS count, COALESCE(SUM(price), 0) AS revenue
        FROM bookings WHERE status <> 'cancelled'
       GROUP BY LEFT(pickup_datetime, 4) ORDER BY year`);
    const [kinds] = await query<any>(`
      SELECT COUNT(*) AS events, SUM(kind = 'ride') AS rides, SUM(kind = 'duplicate') AS duplicates,
             SUM(kind IN ('booking', 'imported')) AS bookings, SUM(kind = 'cancelled') AS cancelled,
             MAX(synced_at) AS synced_at
        FROM calendar_rides`);

    const num = (r: any) => ({ count: Number(r?.count) || 0, revenue: Number(r?.revenue) || 0 });
    res.json({
      enabled,
      include,
      sync: {
        last: calendarSyncStatus(),
        synced_at: kinds?.synced_at || null,
        events: Number(kinds?.events) || 0,
        rides: Number(kinds?.rides) || 0,
        duplicates: Number(kinds?.duplicates) || 0,
        bookings: Number(kinds?.bookings) || 0,
        cancelled: Number(kinds?.cancelled) || 0,
      },
      monthly: monthly.map((m) => ({ month: m.month, count: Number(m.count), priced: Number(m.priced), revenue: Number(m.revenue) })),
      mtd: { current: num(mtdCur), previous: num(mtdPrev) },
      bookingYears: bookingYears.map((y) => ({ year: y.year, ...num(y) })),
    });
  } catch (error) {
    console.error('[calendar-stats]', error);
    res.status(500).json({ error: 'Failed to load calendar stats' });
  }
});

// POST /api/admin/dashboard/calendar-sync — re-read the whole calendar now (≈10 s).
// Kalender → Buchungen (services/calendarAutoBooking.ts): Status und sofortiger Lauf
router.get('/calendar-autobook', authenticateAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  const [row] = await query<{ setting_value: string }>(`SELECT setting_value FROM settings WHERE setting_key = ?`, [AUTO_BOOKING_SETTING]);
  res.json({ enabled: (row?.setting_value ?? '1') === '1', last: calendarAutoBookingStatus() });
});
router.post('/calendar-autobook/run', authenticateAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  if (!(await calendarId())) { res.status(400).json({ error: 'Kalender nicht verbunden' }); return; }
  res.json({ last: await syncCalendarAutoBookings() });
});

router.post('/calendar-sync', authenticateAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  if (!(await calendarId())) { res.status(400).json({ error: 'Kalender nicht verbunden' }); return; }
  const result = await syncAll();
  if (!result) { res.status(409).json({ error: calendarSyncStatus()?.error || 'Synchronisierung läuft bereits' }); return; }
  res.json({ success: true, ...result });
});

export default router;
