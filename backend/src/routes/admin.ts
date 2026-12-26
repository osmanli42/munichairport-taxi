import { linkBookingToOffer } from '../services/rabattAutopilot';
import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { validatePassword, MIN_LENGTH, MAX_LENGTH } from '../utils/passwordPolicy';
import PDFDocument from 'pdfkit';
import Stripe from 'stripe';
import { query, run } from '../db';
import { freeBookingNumber } from '../utils/bookingNumber';
import { authenticateAdmin, generateToken, checkAdminLoginRateLimit, resetAdminLoginAttempts, AuthRequest , checkPasswordChangeRateLimit, resetPasswordChangeAttempts, bustTokenVersionCache, generateMfaPendingToken, generateTrustedDeviceToken, verifyAdminHelperToken, checkTotpRateLimit, resetTotpAttempts } from '../middleware/auth';
import { decryptSecret, verifyCode, consumeRecoveryCode } from '../services/adminTotp';
import { stornoSingleInvoice, getStorno, renderStornoPdf, sendStornoEmail, listStornos } from '../services/storno';
import { isBookingCancelReason, stornoReasonText } from '../services/cancelReasons';
import { decrypt } from './bookings';
import { BANK_SETTINGS_KEYS, fetchBankSettings, generateRechnungPdf, buildRechnungEmail, fmtPrice, roundGrossPrice, fmtDate } from '../services/rechnung';
import { nextRechnungsnummer, sendRechnungForBooking, resendRechnungForBooking, RechnungResendBlocked, defaultsFromBooking, nextProformaNummer, sendProformaForBooking, proformaDueDate } from '../services/rechnungSender';
import { chargeSavedCard, getCompanyForCharge, ChargeableCard } from '../services/stripeCards';
import { startCardPaidMark, cardPaidMarkResult } from '../services/calendarCardPaid';
import { startCancelMark, startCancelRestore, cancelMarkResult, cancelMarkText } from '../services/calendarCancel';
import { berlinMidnightUtcSql, berlinDayOfMonth, berlinNowSql, berlinDateSql } from '../utils/berlinTime';
import { getClientIp } from '../utils/ipGeo';
import { ensureInvoiceCustomersTable } from './invoiceCustomers';
import { isOwnEmail, ownEmailSql, OWN_PHONE_E164 } from '../utils/recipient';
import { mailOpenPixelUrl } from '../utils/bookingConfirmToken';
import { todayBookedTotals } from './admin-dashboard';
import { normalizeStopLeg } from '../utils/stopLeg';
import { boardFilters } from '../services/bookingBoard';



const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: '2026-03-25.dahlia' as any })
  : null;

function decryptBooking(booking: any) {
  if (!booking) return booking;
  return {
    ...booking,
    card_number: booking.card_number_enc ? decrypt(booking.card_number_enc) : null,
    card_cvv: booking.card_cvv_enc ? decrypt(booking.card_cvv_enc) : null,
    card_number_enc: undefined,
    card_cvv_enc: undefined,
  };
}

const router = Router();

interface AdminUser {
  id: number;
  username: string;
  password_hash: string;
  token_version?: number;
  password_changed_at?: string | null;
  last_login_at?: string | null;
  totp_enabled?: number;
  totp_secret_enc?: string | null;
  totp_last_step?: number | null;
  totp_recovery_hashes?: string | null;
}

async function finishAdminLogin(req: Request, res: Response, admin: AdminUser, ip: string, remember = false): Promise<void> {
  resetAdminLoginAttempts(ip);
  await run('UPDATE admin_users SET last_login_at = NOW(), last_login_ip = ? WHERE id = ?', [ip.slice(0, 64), admin.id]);
  const tv = Number(admin.token_version) || 0;
  const token = generateToken(admin.id, admin.username, tv);
  res.json({
    token,
    username: admin.username,
    ...(remember ? { device_token: generateTrustedDeviceToken(admin.id, tv) } : {}),
  });
}

interface BookingRow {
  id: number;
  booking_number: string;
  status: string;
  price: number;
  created_at: string;
}

// Constant-cost comparison target for unknown usernames (bcrypt of a random
// value; never matches a real password).
const DUMMY_HASH = '$2a$12$C6UzMDM.H6dfI/f/IKcEe.7Rj.Q1wZ8nq0kq3mYF0mF0mF0mF0mFa';

// POST /api/admin/login
router.post('/login', async (req: Request, res: Response): Promise<void> => {
  const { username, password } = req.body;

  if (!username || !password) {
    res.status(400).json({ error: 'Username and password required' });
    return;
  }

  const ip = getClientIp(req);
  if (!checkAdminLoginRateLimit(ip)) {
    res.status(429).json({ error: 'Zu viele Anmeldeversuche. Bitte versuchen Sie es in 15 Minuten erneut.' });
    return;
  }

  const [admin] = await query<AdminUser>('SELECT * FROM admin_users WHERE username = ?', [username]);

  // Always run a bcrypt comparison, even for an unknown username, so response
  // time does not reveal whether the account exists.
  const hash = admin?.password_hash || DUMMY_HASH;
  const valid = await bcrypt.compare(String(password), hash);

  if (!admin || !valid) {
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }

  // 2FA: the password alone is not enough. A browser that passed the TOTP step with
  // "remember this device" sends its device_token and skips it for 30 days.
  if (Number(admin.totp_enabled) === 1) {
    const tv = Number(admin.token_version) || 0;
    const trusted = verifyAdminHelperToken(req.body.device_token, 'trusted_device');
    if (!trusted || trusted.id !== admin.id || trusted.tv !== tv) {
      resetAdminLoginAttempts(ip);
      res.json({ mfa_required: true, mfa_token: generateMfaPendingToken(admin.id, tv) });
      return;
    }
  }

  await finishAdminLogin(req, res, admin, ip);
});

// POST /api/admin/login/2fa — second step: { mfa_token, code | recovery_code, remember }
router.post('/login/2fa', async (req: Request, res: Response): Promise<void> => {
  const pending = verifyAdminHelperToken(req.body.mfa_token, 'mfa_pending');
  if (!pending) {
    res.status(401).json({ error: 'Anmeldung abgelaufen – bitte erneut mit Passwort anmelden.', code: 'MFA_EXPIRED' });
    return;
  }
  const rlKey = `totp:${pending.id}`;
  if (!checkTotpRateLimit(rlKey)) {
    res.status(429).json({ error: 'Zu viele falsche Codes. Bitte in 15 Minuten erneut versuchen.' });
    return;
  }

  const [admin] = await query<AdminUser>('SELECT * FROM admin_users WHERE id = ?', [pending.id]);
  if (!admin || Number(admin.totp_enabled) !== 1 || !admin.totp_secret_enc || (Number(admin.token_version) || 0) !== pending.tv) {
    res.status(401).json({ error: 'Anmeldung abgelaufen – bitte erneut mit Passwort anmelden.', code: 'MFA_EXPIRED' });
    return;
  }

  const ip = getClientIp(req);
  const { code, recovery_code } = req.body;
  if (recovery_code) {
    const left = await consumeRecoveryCode(admin.totp_recovery_hashes ?? null, String(recovery_code));
    if (left === null) {
      res.status(401).json({ error: 'Wiederherstellungscode ungültig oder bereits benutzt.' });
      return;
    }
    await run('UPDATE admin_users SET totp_recovery_hashes = ? WHERE id = ?', [left, admin.id]);
    console.log(`[security] admin 2FA recovery code used: user=${admin.username} ip=${ip} left=${JSON.parse(left).length}`);
  } else {
    const step = verifyCode(decryptSecret(admin.totp_secret_enc), String(code || ''), admin.totp_last_step == null ? null : Number(admin.totp_last_step));
    if (step === null) {
      res.status(401).json({ error: 'Code ungültig. Bitte den aktuellen Code aus der App eingeben.' });
      return;
    }
    await run('UPDATE admin_users SET totp_last_step = ? WHERE id = ?', [step, admin.id]);
  }

  resetTotpAttempts(rlKey);
  await finishAdminLogin(req, res, admin, ip, req.body.remember === true);
});

// GET /api/admin/bookings - List all bookings with filters
router.get('/bookings', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const {
      status,
      vehicle_type,
      date_from,
      date_to,
      search,
      payment,
      customer,
      rechnung,
      paid,
      source,
      trip,
      repeat,
      same_as,
      sort,
      page = '1',
      limit = '20',
    } = req.query as Record<string, string>;

    // Gleicher Kunde = gleiche E-Mail ODER gleiche Telefonnummer (E.164) — viele Stammkunden
    // buchen mal mit privater, mal mit Firmen-E-Mail, aber mit derselben Handynummer.
    // Eigene Adressen/Büronummer (Kalender-Importe, manuelle Fahrten) zählen nicht als Kunde.
    const SAME_CUSTOMER = `((bookings.email <> '' AND LOWER(b2.email) = LOWER(bookings.email) AND NOT ${ownEmailSql('bookings.email')})
        OR (bookings.phone_e164 IS NOT NULL AND bookings.phone_e164 <> '' AND bookings.phone_e164 <> '${OWN_PHONE_E164}'
            AND b2.phone_e164 = bookings.phone_e164))`;
    const CUSTOMER_COUNT = `(SELECT COUNT(*) FROM bookings b2 WHERE b2.status <> 'cancelled' AND ${SAME_CUSTOMER})`;
    const SELECT_LIST = `bookings.*, companies.company_name AS company_name, ${CUSTOMER_COUNT} AS customer_booking_count`;
    let sql = `SELECT ${SELECT_LIST} FROM bookings LEFT JOIN companies ON bookings.company_id = companies.id WHERE 1=1`;
    const params: (string | number)[] = [];

    if (status) {
      sql += ' AND bookings.status = ?';
      params.push(status);
    }
    if (vehicle_type) {
      sql += ' AND bookings.vehicle_type = ?';
      params.push(vehicle_type);
    }
    if (date_from && date_to) {
      sql += ' AND (DATE(bookings.pickup_datetime) BETWEEN ? AND ? OR (bookings.return_datetime IS NOT NULL AND DATE(bookings.return_datetime) BETWEEN ? AND ?))';
      params.push(date_from, date_to, date_from, date_to);
    } else if (date_from) {
      sql += ' AND (DATE(bookings.pickup_datetime) >= ? OR (bookings.return_datetime IS NOT NULL AND DATE(bookings.return_datetime) >= ?))';
      params.push(date_from, date_from);
    } else if (date_to) {
      sql += ' AND (DATE(bookings.pickup_datetime) <= ? OR (bookings.return_datetime IS NOT NULL AND DATE(bookings.return_datetime) <= ?))';
      params.push(date_to, date_to);
    }
    if (search) {
      sql += ' AND (bookings.name LIKE ? OR bookings.phone LIKE ? OR bookings.email LIKE ? OR bookings.booking_number LIKE ? OR bookings.pickup_address LIKE ? OR bookings.dropoff_address LIKE ?)';
      const searchParam = `%${search}%`;
      params.push(searchParam, searchParam, searchParam, searchParam, searchParam, searchParam);
    }

    // --- Erweiterte Filter (nur feste SQL-Bausteine, keine Benutzereingabe im SQL) ---
    // Alte Kalender-Importe schreiben 'transfer'/'invoice' statt 'ueberweisung'/'rechnung'.
    const PAYMENT_SQL: Record<string, string> = {
      cash: "bookings.payment_method = 'cash'",
      card: "bookings.payment_method = 'card'",
      ueberweisung: "bookings.payment_method IN ('ueberweisung','transfer')",
      rechnung: "bookings.payment_method IN ('rechnung','invoice')",
    };
    if (PAYMENT_SQL[payment]) sql += ` AND ${PAYMENT_SQL[payment]}`;

    const CUSTOMER_SQL: Record<string, string> = {
      private: 'bookings.company_id IS NULL',
      company: 'bookings.company_id IS NOT NULL',
      // freigeschaltete Rechnungskunden (routes/invoiceCustomers.ts)
      invoice: `EXISTS (SELECT 1 FROM invoice_customers ic WHERE ic.active = 1
                  AND ic.email = LOWER(bookings.email) AND ic.phone_e164 = bookings.phone_e164)`,
    };
    // Tabelle wird sonst erst beim ersten Rechnungskunden-Aufruf angelegt
    if (customer === 'invoice') await ensureInvoiceCustomersTable();
    if (CUSTOMER_SQL[customer]) sql += ` AND ${CUSTOMER_SQL[customer]}`;

    const HAS_RECHNUNG = "(bookings.rechnung_number IS NOT NULL AND bookings.rechnung_number <> '')";
    const RECHNUNG_SQL: Record<string, string> = {
      requested: 'bookings.rechnung_required = 1',
      sent: HAS_RECHNUNG,
      pending: `bookings.rechnung_required = 1 AND NOT ${HAS_RECHNUNG} AND bookings.status <> 'cancelled'`,
      failed: `COALESCE(bookings.rechnung_attempts, 0) > 0 AND NOT ${HAS_RECHNUNG}`,
      none: `COALESCE(bookings.rechnung_required, 0) = 0 AND NOT ${HAS_RECHNUNG}`,
    };
    if (RECHNUNG_SQL[rechnung]) sql += ` AND ${RECHNUNG_SQL[rechnung]}`;

    const PAID_SQL: Record<string, string> = {
      transfer_open: "bookings.payment_method IN ('ueberweisung','transfer') AND bookings.ueberweisung_paid_at IS NULL AND bookings.status <> 'cancelled'",
      transfer_paid: "bookings.payment_method IN ('ueberweisung','transfer') AND bookings.ueberweisung_paid_at IS NOT NULL",
      card_paid: "bookings.payment_method = 'card' AND bookings.charge_status = 'succeeded'",
      card_failed: "bookings.payment_method = 'card' AND bookings.charge_status = 'failed'",
    };
    if (PAID_SQL[paid]) sql += ` AND ${PAID_SQL[paid]}`;

    const SOURCE_SQL: Record<string, string> = {
      web: "bookings.source = 'web'",
      portal: "bookings.source = 'portal'",
      calendar: "bookings.source = 'calendar'",
      admin: "(bookings.source IS NULL OR bookings.source = '' OR bookings.source = 'admin')",
    };
    if (SOURCE_SQL[source]) sql += ` AND ${SOURCE_SQL[source]}`;

    const TRIP_SQL: Record<string, string> = {
      roundtrip: "bookings.trip_type = 'roundtrip'",
      oneway: "(bookings.trip_type IS NULL OR bookings.trip_type <> 'roundtrip')",
      flight: "bookings.flight_number IS NOT NULL AND bookings.flight_number <> ''",
    };
    if (TRIP_SQL[trip]) sql += ` AND ${TRIP_SQL[trip]}`;

    // Häufigkeit: wie oft hat dieser Kunde insgesamt (nicht storniert) gebucht
    const REPEAT_SQL: Record<string, string> = {
      repeat2: `${CUSTOMER_COUNT} >= 2`,
      repeat3: `${CUSTOMER_COUNT} >= 3`,
      once: `${CUSTOMER_COUNT} <= 1`,
    };
    if (REPEAT_SQL[repeat]) sql += ` AND ${REPEAT_SQL[repeat]}`;

    // Alle Buchungen desselben Kunden wie Buchung #same_as (gleiche Regel wie customer_booking_count)
    const sameAsId = parseInt(same_as || '', 10);
    if (sameAsId > 0) {
      const [ref] = await query<{ email: string | null; phone_e164: string | null }>(
        'SELECT email, phone_e164 FROM bookings WHERE id = ?', [sameAsId]
      );
      if (ref) {
        const ownMail = isOwnEmail(ref.email);
        const phone = ref.phone_e164 && ref.phone_e164 !== OWN_PHONE_E164 ? ref.phone_e164 : '';
        sql += " AND ((? <> '' AND LOWER(bookings.email) = LOWER(?)) OR (? <> '' AND bookings.phone_e164 = ?))";
        const mail = ownMail ? '' : (ref.email || '');
        params.push(mail, mail, phone, phone);
      }
    }

    // Neue Buchungen-Ansicht: Arbeitslisten, Freitext, Buchungstag … (services/bookingBoard.ts)
    for (const f of await boardFilters(req.query as Record<string, string>)) { sql += ` AND ${f.sql}`; params.push(...f.params); }

    const pageNum = Math.max(1, parseInt(page));
    const limitNum = Math.min(100, Math.max(1, parseInt(limit)));
    const offset = (pageNum - 1) * limitNum;

    // Summe der gefilterten (nicht stornierten) Buchungen — z. B. Monatsabrechnung prüfen
    const countSql = sql.replace(
      `SELECT ${SELECT_LIST}`,
      "SELECT COUNT(*) as count, COALESCE(SUM(CASE WHEN bookings.status <> 'cancelled' THEN bookings.price ELSE 0 END), 0) as total_price"
    );
    const [countResult] = await query<{ count: number; total_price: number }>(countSql, params);

    const ORDER_SQL: Record<string, string> = {
      created_desc: 'bookings.created_at DESC',
      pickup_asc: 'bookings.pickup_datetime ASC',
      pickup_desc: 'bookings.pickup_datetime DESC',
      price_desc: 'bookings.price DESC',
    };
    sql += ` ORDER BY ${ORDER_SQL[sort] || ORDER_SQL.created_desc} LIMIT ${limitNum} OFFSET ${offset}`;

    const rawBookings = await query(sql, params);
    const bookings = rawBookings.map(decryptBooking);

    res.json({
      bookings,
      pagination: {
        total: countResult.count,
        total_price: Number(countResult.total_price || 0),
        page: pageNum,
        limit: limitNum,
        pages: Math.ceil(countResult.count / limitNum),
      },
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch bookings' });
  }
});

// GET /api/admin/bookings/today - All bookings with pickup today
router.get('/bookings/today', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    // Berlin calendar day — the server clock is UTC, so toISOString() showed the wrong
    // day between midnight and 02:00 Berlin time.
    const today = berlinDateSql(0);
    const bookings = await query(`
      SELECT id, booking_number, name, phone, pickup_address, dropoff_address,
             pickup_datetime, vehicle_type, passengers, price, status, payment_method,
             flight_number, notes, card_holder, card_number_enc, card_expiry, card_cvv_enc,
             stripe_customer_id, stripe_payment_method_id, card_brand, card_last4
      FROM bookings
      WHERE status != 'cancelled'
        AND DATE(pickup_datetime) = ?
      ORDER BY pickup_datetime ASC
    `, [today]);
    res.json(bookings.map(decryptBooking));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch today bookings' });
  }
});

// GET /api/admin/bookings/tomorrow-cards - Card bookings for tomorrow (to charge today)
router.get('/bookings/tomorrow-cards', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const tomorrowStr = berlinDateSql(1);

    const bookings = await query(`
      SELECT id, booking_number, name, phone, pickup_address, dropoff_address,
             pickup_datetime, vehicle_type, passengers, price, status,
             card_holder, card_number_enc, card_expiry, card_cvv_enc,
             stripe_customer_id, stripe_payment_method_id, card_brand, card_last4,
             company_id, charge_status, charge_error
      FROM bookings
      WHERE payment_method = 'card'
        AND status IN ('new', 'confirmed')
        AND DATE(pickup_datetime) = ?
      ORDER BY pickup_datetime ASC
    `, [tomorrowStr]);

    res.json(bookings.map(decryptBooking));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch tomorrow cards' });
  }
});

// GET /api/admin/bookings/:id
router.get('/bookings/:id', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const [booking] = await query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
  if (!booking) {
    res.status(404).json({ error: 'Booking not found' });
    return;
  }
  res.json(decryptBooking(booking));
});

// POST /api/admin/bookings/:id/charge-card - Charge the saved Stripe card on a booking.
// Works for both company (B2B) bookings, whose card lives on the companies row and can
// be replaced between booking and charge, and regular-customer bookings, whose card is
// frozen onto the booking row at creation time.
router.post('/bookings/:id/charge-card', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const [booking] = await query('SELECT id, company_id, price, stripe_customer_id, stripe_payment_method_id, charge_status FROM bookings WHERE id = ?', [req.params.id]);
    if (!booking) { res.status(404).json({ error: 'Booking not found' }); return; }
    // A second click on a stale button must not take the money twice
    if (booking.charge_status === 'succeeded') { res.status(409).json({ success: false, error: 'Bereits abgebucht' }); return; }

    let card: ChargeableCard;
    if (booking.company_id) {
      const company = await getCompanyForCharge(booking.company_id);
      if (!company) { res.status(404).json({ error: 'Company not found' }); return; }
      card = company;
    } else {
      if (!booking.stripe_payment_method_id) { res.status(400).json({ error: 'No saved card on file for this booking' }); return; }
      card = { stripe_customer_id: booking.stripe_customer_id, stripe_payment_method_id: booking.stripe_payment_method_id };
    }

    const result = await chargeSavedCard(booking.id, card, Number(booking.price));
    // Charged — "KK bende" → "KK ödendi" in the calendar runs on its own; the answer doesn't wait for it
    if (result.success) startCardPaidMark(booking.id);
    res.status(result.success ? 200 : 402).json(result);
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to charge saved card' });
  }
});

// GET /api/admin/bookings/:id/calendar-card-paid - What became of the calendar note after a charge.
// Waits for the write started by charge-card; null when there was none lately.
router.get('/bookings/:id/calendar-card-paid', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  res.json({ calendar: await cardPaidMarkResult(Number(req.params.id)) });
});

// Has the ride actually taken place? Guards the invoice-on-"abschließen" hook below.
// Marking a *future* booking as completed (a slip, or clearing a backlog) would
// otherwise mail a numbered invoice for a ride that hasn't happened — and since the
// customer can still self-cancel up to 3h before pickup, they would be left holding a
// valid-looking invoice for a trip nobody drove. When this returns false the invoice
// isn't skipped, just deferred: autoRechnungJob picks it up once the ride is over.
//
// pickup_datetime is Berlin-local wall clock, so both sides are parsed as if UTC —
// the offsets cancel out and the comparison stays DST-safe.
function rideIsOver(booking: any): boolean {
  const raw = String(booking?.pickup_datetime || '').replace(' ', 'T');
  const pickup = new Date(`${raw}Z`);
  if (isNaN(pickup.getTime())) return true; // unparseable — don't block on it
  const endMs = pickup.getTime() + ((Number(booking.duration_minutes) || 0) + 15) * 60000;
  return endMs <= new Date(`${berlinNowSql().replace(' ', 'T')}Z`).getTime();
}

// GET /api/admin/bookings/:id/calendar-cancel - what happened to the ❌ in the calendar just now
router.get('/bookings/:id/calendar-cancel', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const r = await cancelMarkResult(Number(req.params.id));
  const line = cancelMarkText(r);
  res.json({ calendar: r && line ? { ...line, status: r.status, name: r.name } : null });
});

// PATCH /api/admin/bookings/:id/status - Update booking status
router.patch('/bookings/:id/status', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const { status } = req.body;
  const validStatuses = ['new', 'confirmed', 'completed', 'cancelled'];

  if (!validStatuses.includes(status)) {
    res.status(400).json({ error: 'Invalid status' });
    return;
  }

  // Cancellation by the admin may carry a preset reason and a note for the customer;
  // notify=false cancels silently. Without these fields it behaves exactly as before.
  const cancelReason = status === 'cancelled' && isBookingCancelReason(req.body.cancel_reason) ? req.body.cancel_reason : null;
  const cancelNote = status === 'cancelled' && typeof req.body.cancel_note === 'string' ? req.body.cancel_note.trim().slice(0, 1000) : '';
  const notifyCustomer = req.body.notify !== false;

  const [before] = await query<{ status: string }>('SELECT status FROM bookings WHERE id = ?', [req.params.id]);
  const result = status === 'cancelled'
    ? await run('UPDATE bookings SET status = ?, cancel_reason = ?, cancel_note = ?, cancelled_at = NOW() WHERE id = ?',
        [status, cancelReason, cancelNote || null, req.params.id])
    : await run('UPDATE bookings SET status = ? WHERE id = ?', [status, req.params.id]);
  if (result.affectedRows === 0) {
    res.status(404).json({ error: 'Booking not found' });
    return;
  }

  const [booking] = await query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);

  // ❌ in the Google Calendar entry — and out again when the ride is on after all
  if (status === 'cancelled' && before?.status !== 'cancelled') startCancelMark(booking.id);
  else if (status !== 'cancelled' && before?.status === 'cancelled') startCancelRestore(booking.id);

  // Company card-on-file: charge automatically if this company charges on trip completion
  if (status === 'completed' && booking?.company_id && booking.payment_method === 'card' && booking.charge_status !== 'succeeded') {
    const company = await getCompanyForCharge(booking.company_id);
    if (company?.charge_mode === 'on_completion' && company.stripe_payment_method_id) {
      chargeSavedCard(booking.id, company, Number(booking.price)).catch(err => console.error('On-completion charge error:', err));
    }
  }

  // Customer requested an invoice: marking the ride done by hand sends it right away
  // instead of waiting for autoRechnungJob's schedule (pickup + duration + 15 min),
  // which stays the fallback when nobody touches the booking. Deliberately not wired
  // into autoStatusJob — that cron can flip a booking to 'completed' before the ride
  // has actually finished, which would invoice the customer too early.
  if (status === 'completed' && booking?.rechnung_required && !booking.rechnung_number && booking.email && rideIsOver(booking)) {
    sendRechnungForBooking(booking)
      .then(({ rechnungsnummer }) =>
        console.log(`[Rechnung] ${rechnungsnummer} an ${booking.email} gesendet (manuell abgeschlossen, Buchung ${booking.booking_number})`))
      .catch(async (err) => {
        const msg = String(err?.message || err).slice(0, 500);
        console.error(`[Rechnung] Fehler bei Buchung ${booking.booking_number}:`, msg);
        // Mirror the cron's bookkeeping so a failure is visible in admin and the
        // retry budget is shared rather than reset.
        await run(
          'UPDATE bookings SET rechnung_attempts = rechnung_attempts + 1, rechnung_error = ? WHERE id = ?',
          [msg, booking.id]
        ).catch(() => {});
      });
  }

  // Send cancellation email when booking is cancelled
  if (status === 'cancelled' && booking?.email && notifyCustomer && before?.status !== 'cancelled') {
    const { sendCancellationEmail } = await import('../services/notifications');
    // Open pixel (System → "E-Mail geöffnet melden") — only on our cancellation, not self-service
    let openPixelUrl: string | undefined;
    try {
      const [mo] = await query<{ setting_value: string }>("SELECT setting_value FROM settings WHERE setting_key = 'mail_open_tracking_enabled'");
      if (mo?.setting_value === '1') openPixelUrl = mailOpenPixelUrl(booking.booking_number, 'cancel');
    } catch { /* no pixel */ }
    sendCancellationEmail({
      booking_number: booking.booking_number,
      site: booking.site,
      name: booking.name,
      email: booking.email,
      phone: booking.phone,
      pickup_address: booking.pickup_address,
      dropoff_address: booking.dropoff_address,
      pickup_datetime: booking.pickup_datetime,
      vehicle_type: booking.vehicle_type,
      passengers: booking.passengers,
      price: booking.price,
      payment_method: booking.payment_method,
      language: booking.language || 'de',
      child_seat: !!booking.child_seat,
      luggage_count: booking.luggage_count || 0,
      trip_type: booking.trip_type || undefined,
      return_datetime: booking.return_datetime || undefined,
      return_pickup_address: booking.return_pickup_address || undefined,
      return_dropoff_address: booking.return_dropoff_address || undefined,
      return_flight_number: booking.return_flight_number || undefined,
      cancel_reason: cancelReason || undefined,
      cancel_note: cancelNote || undefined,
      open_pixel_url: openPixelUrl,
    }).catch(err => console.error('Cancellation email error:', err));
  }

  res.json(booking);
});

// PATCH /api/admin/bookings/:id/steuersatz - Update tax rate
router.patch('/bookings/:id/steuersatz', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const { steuersatz } = req.body;

  if (steuersatz !== null && steuersatz !== 7 && steuersatz !== 19) {
    res.status(400).json({ error: 'Steuersatz must be 7, 19, or null' });
    return;
  }

  const result = await run('UPDATE bookings SET steuersatz = ? WHERE id = ?', [steuersatz, req.params.id]);
  if (result.affectedRows === 0) {
    res.status(404).json({ error: 'Booking not found' });
    return;
  }

  const [booking] = await query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
  res.json(decryptBooking(booking));
});

// DELETE /api/admin/bookings/:id
router.delete('/bookings/:id', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  // An invoiced booking can't disappear (GoBD): the invoice number would vanish and the
  // daily WEB-… sequence could hand it out again. Cancel it with a Stornorechnung instead.
  const [inv] = await query<{ rechnung_number: string | null }>('SELECT rechnung_number FROM bookings WHERE id = ?', [req.params.id]);
  if (inv?.rechnung_number) {
    res.status(409).json({ error: `Für diese Buchung wurde die Rechnung ${inv.rechnung_number} gesendet – sie kann nicht gelöscht werden. Bitte die Buchung stornieren (Status) und die Rechnung per Stornorechnung aufheben.` });
    return;
  }
  const result = await run('DELETE FROM bookings WHERE id = ?', [req.params.id]);
  if (result.affectedRows === 0) {
    res.status(404).json({ error: 'Booking not found' });
    return;
  }
  res.json({ success: true });
});

// Payment methods an admin may set. 'ueberweisung' is admin-only on purpose: offered
// publicly it would let anyone book without paying, so the customer flow in
// routes/bookings.ts still accepts cash|card only. 'rechnung' is the B2B on-account value.
// 'transfer' and 'invoice' are legacy spellings written by old Kalender imports; they are
// accepted so re-saving such a booking is not rejected, but nothing new ever writes them.
const ADMIN_PAYMENT_METHODS = ['cash', 'card', 'ueberweisung', 'rechnung', 'transfer', 'invoice'];

// PUT /api/admin/bookings/:id — update editable booking fields
router.put('/bookings/:id', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const EDITABLE_FIELDS = [
    'name', 'email', 'phone',
    'pickup_address', 'dropoff_address', 'pickup_datetime', 'return_datetime',
    'vehicle_type', 'passengers', 'flight_number', 'pickup_sign',
    'child_seat', 'child_seat_details', 'luggage_count', 'notes', 'price',
    'payment_method', 'language', 'trip_type', 'fahrrad_count',
    'anfahrt_cost', 'zwischenstopp_address', 'promo_code', 'discount_amount',
    'rechnung_adresse',
    'return_pickup_address', 'return_dropoff_address', 'return_flight_number',
    'zwischenstopp_leg',
    // Strecken-km aus der automatischen Berechnung im Bearbeiten-Fenster (Detail: Distanz)
    'distance_km', 'return_distance_km',
  ];

  if (Object.prototype.hasOwnProperty.call(req.body, 'payment_method')
      && !ADMIN_PAYMENT_METHODS.includes(req.body.payment_method)) {
    res.status(400).json({ error: 'Ungültige Zahlungsart' });
    return;
  }

  const updates: string[] = [];
  const values: unknown[] = [];

  for (const field of EDITABLE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(req.body, field)) {
      updates.push(`${field} = ?`);
      const val = req.body[field];
      values.push(field === 'zwischenstopp_leg' ? normalizeStopLeg(val) : (val === '' ? null : val));
    }
  }

  if (updates.length === 0) {
    res.status(400).json({ error: 'No editable fields provided' });
    return;
  }

  // Aus dem Kalender übernommene Buchung: ändert der Admin die Fahrtdaten, überschreibt der
  // Kalender sie nicht mehr (calendar_locked). Name/Telefon/E-Mail/Sprache sperren nicht.
  const [cur] = await query<any>(
    `SELECT calendar_auto, calendar_locked, DATE_FORMAT(pickup_datetime, '%Y-%m-%d %H:%i') AS pickup_dt,
            pickup_address, dropoff_address, zwischenstopp_address, price, passengers, luggage_count, vehicle_type, flight_number
       FROM bookings WHERE id = ?`, [req.params.id]);
  if (cur && Number(cur.calendar_auto) === 1 && !Number(cur.calendar_locked)) {
    const norm = (k: string, v: unknown) => {
      if (v == null || v === '') return '';
      if (k === 'pickup_datetime') return String(v).replace('T', ' ').slice(0, 16);
      if (['price', 'passengers', 'luggage_count'].includes(k)) return String(Number(v));
      return String(v).trim();
    };
    const RIDE = ['pickup_datetime', 'pickup_address', 'dropoff_address', 'zwischenstopp_address', 'price',
      'passengers', 'luggage_count', 'vehicle_type', 'flight_number'];
    const changed = RIDE.some((k) => Object.prototype.hasOwnProperty.call(req.body, k)
      && norm(k, req.body[k]) !== norm(k, k === 'pickup_datetime' ? cur.pickup_dt : cur[k]));
    if (changed) updates.push('calendar_locked = 1');
  }

  values.push(req.params.id);
  const result = await run(
    `UPDATE bookings SET ${updates.join(', ')} WHERE id = ?`,
    values
  );

  if (result.affectedRows === 0) {
    res.status(404).json({ error: 'Booking not found' });
    return;
  }

  const [booking] = await query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
  res.json(decryptBooking(booking));
});

// POST /api/admin/bookings — create booking without auto-sending notifications
router.post('/bookings', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const {
    pickup_address, dropoff_address, pickup_datetime, return_datetime,
    vehicle_type, passengers, name, phone, email,
    flight_number, pickup_sign, child_seat, child_seat_details,
    luggage_count, notes, distance_km, duration_minutes, price,
    payment_method, language, trip_type, fahrrad_count,
    anfahrt_cost, zwischenstopp_address, promo_code, discount_amount,
    return_pickup_address, return_dropoff_address, return_flight_number,
    zwischenstopp_leg, return_distance_km, visit_session_id,
  } = req.body;

  if (!pickup_address || !dropoff_address || !pickup_datetime || !name || !phone || !email || !price) {
    res.status(400).json({ error: 'Missing required fields' });
    return;
  }
  if (payment_method && !ADMIN_PAYMENT_METHODS.includes(payment_method)) {
    res.status(400).json({ error: 'Ungültige Zahlungsart' });
    return;
  }

  const booking_number = await freeBookingNumber();

  // §12 Abs. 2 Nr. 10 UStG: Personenbeförderung per Taxi ist bis 50 km ermäßigt (7%), darüber regulär (19%).
  const km = parseFloat(distance_km) || 0;
  const steuersatz = km > 0 ? (km <= 50 ? 7 : 19) : null;

  // Buchung aus dem Live-Tab: automatischer Rabatt des Besuchers. price ist schon der Preis nach Abzug,
  // gespeichert wie bei einer Buchung auf der Seite (Mail, Budget und Auswertung lesen beides).
  const cut = Math.round((Number(req.body.auto_discount_amount) || 0) * 100) / 100;
  const [cutRule] = cut > 0 && cut < 1000 ? await query<{ id: number }>('SELECT id FROM auto_discounts WHERE id = ?', [Number(req.body.auto_discount_id) || 0]) : [];

  const result = await run(`
    INSERT INTO bookings (
      booking_number, status, pickup_address, dropoff_address, pickup_datetime,
      vehicle_type, passengers, name, phone, email, flight_number, pickup_sign, child_seat,
      child_seat_details, luggage_count, notes, distance_km, duration_minutes, price, payment_method,
      language, trip_type, return_datetime, fahrrad_count, anfahrt_cost, zwischenstopp_address,
      promo_code, discount_amount, steuersatz, source,
      return_pickup_address, return_dropoff_address, return_flight_number, zwischenstopp_leg, return_distance_km,
      auto_discount_id, auto_discount_amount
    ) VALUES (
      ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'admin', ?, ?, ?, ?, ?, ?, ?
    )
  `, [
    booking_number,
    pickup_address,
    dropoff_address,
    pickup_datetime,
    vehicle_type || 'kombi',
    parseInt(passengers) || 1,
    name,
    phone,
    email,
    flight_number || null,
    pickup_sign || null,
    child_seat ? 1 : 0,
    child_seat_details || null,
    parseInt(luggage_count) || 0,
    notes || null,
    distance_km || null,
    parseInt(duration_minutes) || null,
    parseFloat(price),
    payment_method || 'cash',
    language || 'de',
    trip_type || 'oneway',
    return_datetime || null,
    parseInt(fahrrad_count) || 0,
    anfahrt_cost || null,
    zwischenstopp_address || null,
    promo_code || null,
    discount_amount || null,
    steuersatz,
    trip_type === 'roundtrip' ? return_pickup_address || null : null,
    trip_type === 'roundtrip' ? return_dropoff_address || null : null,
    trip_type === 'roundtrip' ? return_flight_number || null : null,
    zwischenstopp_address ? (trip_type === 'roundtrip' ? normalizeStopLeg(zwischenstopp_leg) || 'beide' : 'hin') : null,
    trip_type === 'roundtrip' ? parseFloat(return_distance_km) || null : null,
    cutRule ? cutRule.id : null,
    cutRule ? cut : null,
  ]);

  if (cutRule) {
    await run('UPDATE auto_discounts SET used_count = used_count + 1 WHERE id = ? AND (max_uses IS NULL OR used_count < max_uses)', [cutRule.id]);
    const [visit] = await query<{ visitor_id: string }>('SELECT visitor_id FROM visitor_sessions WHERE session_id = ?', [String(visit_session_id || '')]);
    if (visit) linkBookingToOffer({
      visitorId: visit.visitor_id, pickup: pickup_address, dropoff: dropoff_address, tripDate: String(pickup_datetime).slice(0, 10), bookingId: result.insertId,
    }).catch((err) => console.error('autopilot link failed:', err));
  }

  const [newBooking] = await query('SELECT * FROM bookings WHERE id = ?', [result.insertId]);
  res.status(201).json(decryptBooking(newBooking));
});

// POST /api/admin/bookings/:id/final-confirmation — { force? } binding "Buchung bestätigt" mail
router.post('/bookings/:id/final-confirmation', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const { sendFinalConfirmation } = await import('../services/bookingConfirmed');
  let r;
  try {
    r = await sendFinalConfirmation({ id: Number(req.params.id) }, { force: req.body?.force === true, by: req.adminUsername });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || 'Fehler' });
    return;
  }
  if (r.ok) { res.json({ success: true, sent_at: r.sent_at, to: r.to }); return; }
  const status = r.reason === 'not_found' ? 404 : r.reason === 'send_failed' ? 502 : 409;
  const msg = {
    not_found: 'Buchung nicht gefunden',
    cancelled: 'Stornierte Buchung — keine Bestätigung gesendet.',
    no_email: 'Keine E-Mail-Adresse hinterlegt.',
    already_sent: 'Bestätigung wurde bereits gesendet.',
    send_failed: `Senden fehlgeschlagen${r.error ? `: ${r.error}` : ''}`,
  }[r.reason];
  res.status(status).json({ error: msg, reason: r.reason, sent_at: r.sent_at ?? null });
});

// POST /api/admin/bookings/:id/resend-confirmation — resend customer confirmation email
router.post('/bookings/:id/resend-confirmation', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const [booking] = await query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
  if (!booking) {
    res.status(404).json({ error: 'Booking not found' });
    return;
  }

  // A cancelled booking must not get a "booking received" mail.
  if (booking.status === 'cancelled') {
    res.status(409).json({ error: 'Stornierte Buchung — keine Bestätigung gesendet.' });
    return;
  }

  const { sendCustomerConfirmation } = await import('../services/notifications');
  const { buildCustomerMailData } = await import('../services/bookingConfirmed');
  try {
    await sendCustomerConfirmation(await buildCustomerMailData(booking));
  } catch (e: any) {
    res.status(502).json({ error: `E-Mail konnte nicht gesendet werden: ${e?.message || e}` });
    return;
  }
  // Zustellstatus: manuell nachgesendet → kein Eintrag mehr unter „Handlungsbedarf“
  await run('UPDATE bookings SET mail_customer_sent_at = COALESCE(mail_customer_sent_at, NOW()) WHERE id = ?', [booking.id]).catch(() => {});

  res.json({ success: true });
});

// POST /api/admin/bookings/:id/resend-admin-notification — die „Neue Buchung“-Mail noch einmal an
// die Admin-Adresse (z. B. wenn sie beim Buchen nicht zugestellt wurde)
router.post('/bookings/:id/resend-admin-notification', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const [booking] = await query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
  if (!booking) { res.status(404).json({ error: 'Booking not found' }); return; }
  try {
    const { sendAdminNotification } = await import('../services/notifications');
    const { buildCustomerMailData } = await import('../services/bookingConfirmed');
    const { bookingConfirmUrl } = await import('../utils/bookingConfirmToken');
    const data = await buildCustomerMailData(booking);
    try { data.confirm_url = bookingConfirmUrl(booking.booking_number); } catch { /* no JWT secret */ }
    await sendAdminNotification(data);
    await run('UPDATE bookings SET mail_admin_sent_at = COALESCE(mail_admin_sent_at, NOW()) WHERE id = ?', [booking.id]).catch(() => {});
    res.json({ success: true, to: process.env.ADMIN_EMAIL || 'info@flughafen-muenchen.taxi' });
  } catch (e: any) {
    res.status(502).json({ error: `E-Mail konnte nicht gesendet werden: ${e?.message || e}` });
  }
});

// GET /api/admin/stats - Dashboard statistics
router.get('/stats', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const weekStart = berlinMidnightUtcSql(-7);
    const monthStart = berlinMidnightUtcSql(-(berlinDayOfMonth() - 1));

    // Wie Tagesarchiv "Nach Buchungsdatum" (Web + Kalender) — eine gemeinsame Rechnung.
    const todayStats = await todayBookedTotals();

    const [weekStats] = await query<{ count: number; revenue: number }>(`
      SELECT COUNT(*) as count, COALESCE(SUM(price), 0) as revenue
      FROM bookings WHERE created_at >= ? AND status != 'cancelled'
    `, [weekStart]);

    const [monthStats] = await query<{ count: number; revenue: number }>(`
      SELECT COUNT(*) as count, COALESCE(SUM(price), 0) as revenue
      FROM bookings WHERE created_at >= ? AND status != 'cancelled'
    `, [monthStart]);

    const [totalStats] = await query<{ count: number; revenue: number }>(`
      SELECT COUNT(*) as count, COALESCE(SUM(price), 0) as revenue
      FROM bookings WHERE status != 'cancelled'
    `);

    const statusCounts = await query<{ status: string; count: number }>(`
      SELECT status, COUNT(*) as count FROM bookings GROUP BY status
    `);

    const vehicleStats = await query(`
      SELECT vehicle_type, COUNT(*) as count, COALESCE(SUM(price), 0) as revenue
      FROM bookings WHERE status != 'cancelled'
      GROUP BY vehicle_type
    `);

    const recentBookings = await query(`
      SELECT id, booking_number, name, pickup_address, dropoff_address, pickup_datetime, vehicle_type, price, status, created_at
      FROM bookings ORDER BY created_at DESC LIMIT 15
    `);

    res.json({
      today: todayStats,
      week: weekStats,
      month: monthStats,
      total: totalStats,
      statusCounts,
      vehicleStats,
      recentBookings,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

// GET /api/admin/statistics - Detailed statistics
router.get('/statistics', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    // Monthly revenue for last 12 months with payment breakdown
    const monthlyRevenue = await query(`
      SELECT
        DATE_FORMAT(pickup_datetime, '%Y-%m') as month,
        COUNT(*) as count,
        COALESCE(SUM(price), 0) as revenue,
        COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN price ELSE 0 END), 0) as cash_revenue,
        COALESCE(SUM(CASE WHEN payment_method = 'card' THEN price ELSE 0 END), 0) as card_revenue,
        COALESCE(SUM(CASE WHEN payment_method = 'ueberweisung' THEN price ELSE 0 END), 0) as ueberweisung_revenue,
        SUM(CASE WHEN payment_method = 'cash' THEN 1 ELSE 0 END) as cash_count,
        SUM(CASE WHEN payment_method = 'card' THEN 1 ELSE 0 END) as card_count,
        SUM(CASE WHEN payment_method = 'ueberweisung' THEN 1 ELSE 0 END) as ueberweisung_count
      FROM bookings
      WHERE status != 'cancelled'
        AND pickup_datetime >= DATE_SUB(NOW(), INTERVAL 12 MONTH)
      GROUP BY DATE_FORMAT(pickup_datetime, '%Y-%m')
      ORDER BY month ASC
    `);

    // Month-to-date vs same period last month (day 1 → today's day)
    const mtdComparison = await query(`
      SELECT
        CASE
          WHEN DATE_FORMAT(pickup_datetime, '%Y-%m') = DATE_FORMAT(NOW(), '%Y-%m') THEN 'current'
          ELSE 'previous'
        END as period,
        COALESCE(SUM(price), 0) as revenue,
        COUNT(*) as count
      FROM bookings
      WHERE status != 'cancelled'
        AND (
          (DATE_FORMAT(pickup_datetime, '%Y-%m') = DATE_FORMAT(NOW(), '%Y-%m')
           AND DAY(pickup_datetime) <= DAY(NOW()))
          OR
          (DATE_FORMAT(pickup_datetime, '%Y-%m') = DATE_FORMAT(DATE_SUB(NOW(), INTERVAL 1 MONTH), '%Y-%m')
           AND DAY(pickup_datetime) <= DAY(NOW()))
        )
      GROUP BY period
    `);

    // Vehicle type breakdown
    const vehicleBreakdown = await query(`
      SELECT
        vehicle_type,
        COUNT(*) as count,
        COALESCE(SUM(price), 0) as revenue,
        ROUND(AVG(price), 2) as avg_price
      FROM bookings
      WHERE status != 'cancelled'
      GROUP BY vehicle_type
      ORDER BY revenue DESC
    `);

    // Payment method breakdown
    const paymentBreakdown = await query(`
      SELECT
        payment_method,
        COUNT(*) as count,
        COALESCE(SUM(price), 0) as revenue
      FROM bookings
      WHERE status != 'cancelled'
      GROUP BY payment_method
    `);

    // Day of week analysis (0=Sunday ... 6=Saturday)
    const dayOfWeekStats = await query(`
      SELECT
        (DAYOFWEEK(pickup_datetime) - 1) as dow,
        COUNT(*) as count,
        COALESCE(SUM(price), 0) as revenue
      FROM bookings
      WHERE status != 'cancelled'
      GROUP BY dow
      ORDER BY dow ASC
    `);

    // Hour of day analysis (using created_at — pickup_datetime often stored without time)
    const hourStats = await query(`
      SELECT
        HOUR(created_at) as hour,
        COUNT(*) as count
      FROM bookings
      WHERE status != 'cancelled'
      GROUP BY hour
      ORDER BY hour ASC
    `);

    // Average price and distance stats
    const [avgStats] = await query(`
      SELECT
        ROUND(AVG(price), 2) as avg_price,
        ROUND(AVG(distance_km), 2) as avg_distance,
        ROUND(AVG(passengers), 1) as avg_passengers,
        MAX(price) as max_price,
        MIN(price) as min_price
      FROM bookings
      WHERE status != 'cancelled'
    `);

    // Top routes
    const topRoutes = await query(`
      SELECT
        pickup_address,
        dropoff_address,
        COUNT(*) as count,
        COALESCE(SUM(price), 0) as revenue
      FROM bookings
      WHERE status != 'cancelled'
      GROUP BY pickup_address, dropoff_address
      ORDER BY count DESC
      LIMIT 10
    `);

    // Roundtrip vs one-way
    const tripTypeStats = await query(`
      SELECT
        trip_type,
        COUNT(*) as count,
        COALESCE(SUM(price), 0) as revenue
      FROM bookings
      WHERE status != 'cancelled'
      GROUP BY trip_type
    `);

    // Weekly revenue for last 8 weeks with payment breakdown
    const weeklyRevenue = await query(`
      SELECT
        DATE_FORMAT(pickup_datetime, '%Y-W%v') as week,
        COUNT(*) as count,
        COALESCE(SUM(price), 0) as revenue,
        COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN price ELSE 0 END), 0) as cash_revenue,
        COALESCE(SUM(CASE WHEN payment_method = 'card' THEN price ELSE 0 END), 0) as card_revenue,
        COALESCE(SUM(CASE WHEN payment_method = 'ueberweisung' THEN price ELSE 0 END), 0) as ueberweisung_revenue,
        SUM(CASE WHEN payment_method = 'cash' THEN 1 ELSE 0 END) as cash_count,
        SUM(CASE WHEN payment_method = 'card' THEN 1 ELSE 0 END) as card_count,
        SUM(CASE WHEN payment_method = 'ueberweisung' THEN 1 ELSE 0 END) as ueberweisung_count
      FROM bookings
      WHERE status != 'cancelled'
        AND pickup_datetime >= DATE_SUB(NOW(), INTERVAL 8 WEEK)
      GROUP BY DATE_FORMAT(pickup_datetime, '%Y-W%v')
      ORDER BY week ASC
    `);

    // Price distribution buckets
    const priceDistribution = await query(`
      SELECT
        CASE
          WHEN price < 50 THEN '< 50 €'
          WHEN price < 100 THEN '50–100 €'
          WHEN price < 150 THEN '100–150 €'
          WHEN price < 200 THEN '150–200 €'
          WHEN price < 300 THEN '200–300 €'
          ELSE '300 € +'
        END as bucket,
        COUNT(*) as count,
        COALESCE(SUM(price), 0) as revenue
      FROM bookings
      WHERE status != 'cancelled'
      GROUP BY bucket
      ORDER BY MIN(price) ASC
    `);

    // Lead time distribution (days between booking and pickup)
    const leadTimeBuckets = await query(`
      SELECT
        CASE
          WHEN DATEDIFF(pickup_datetime, created_at) = 0 THEN 'Gleicher Tag'
          WHEN DATEDIFF(pickup_datetime, created_at) <= 3 THEN '1–3 Tage'
          WHEN DATEDIFF(pickup_datetime, created_at) <= 7 THEN '4–7 Tage'
          WHEN DATEDIFF(pickup_datetime, created_at) <= 14 THEN '1–2 Wochen'
          WHEN DATEDIFF(pickup_datetime, created_at) <= 30 THEN '2–4 Wochen'
          ELSE '1+ Monat'
        END as bucket,
        COUNT(*) as count
      FROM bookings
      WHERE status != 'cancelled'
      GROUP BY bucket
      ORDER BY MIN(DATEDIFF(pickup_datetime, created_at)) ASC
    `);

    // Language distribution
    const languageStats = await query(`
      SELECT
        COALESCE(language, 'de') as language,
        COUNT(*) as count,
        COALESCE(SUM(price), 0) as revenue
      FROM bookings
      WHERE status != 'cancelled'
      GROUP BY COALESCE(language, 'de')
      ORDER BY count DESC
    `);

    // Top 5 best earning days — by order date (created_at)
    const topDays = await query(`
      SELECT
        DATE(created_at) as day,
        COUNT(*) as count,
        COALESCE(SUM(price), 0) as revenue
      FROM bookings
      WHERE status != 'cancelled'
      GROUP BY DATE(created_at)
      ORDER BY revenue DESC
      LIMIT 5
    `);

    // Top 5 best earning days — by trip date (pickup_datetime)
    const topDaysByTrip = await query(`
      SELECT
        DATE(pickup_datetime) as day,
        COUNT(*) as count,
        COALESCE(SUM(price), 0) as revenue
      FROM bookings
      WHERE status != 'cancelled'
      GROUP BY DATE(pickup_datetime)
      ORDER BY revenue DESC
      LIMIT 5
    `);

    // Extras statistics
    const [extrasStats] = await query(`
      SELECT
        SUM(CASE WHEN fahrrad_count > 0 THEN 1 ELSE 0 END) as fahrrad_bookings,
        COALESCE(SUM(fahrrad_count), 0) as total_fahrrad,
        SUM(CASE WHEN child_seat = 1 THEN 1 ELSE 0 END) as child_seat_bookings,
        ROUND(AVG(luggage_count), 1) as avg_luggage,
        SUM(CASE WHEN luggage_count > 3 THEN 1 ELSE 0 END) as heavy_luggage_bookings,
        COUNT(*) as total
      FROM bookings
      WHERE status != 'cancelled'
    `);

    // Cancellation rate by month (last 6 months)
    const cancellationStats = await query(`
      SELECT
        DATE_FORMAT(created_at, '%Y-%m') as month,
        COUNT(*) as total,
        SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled
      FROM bookings
      WHERE created_at >= DATE_SUB(NOW(), INTERVAL 6 MONTH)
      GROUP BY DATE_FORMAT(created_at, '%Y-%m')
      ORDER BY month ASC
    `);

    res.json({
      monthlyRevenue,
      mtdComparison,
      vehicleBreakdown,
      paymentBreakdown,
      dayOfWeekStats,
      hourStats,
      avgStats,
      topRoutes,
      tripTypeStats,
      weeklyRevenue,
      priceDistribution,
      leadTimeBuckets,
      languageStats,
      topDays,
      topDaysByTrip,
      extrasStats,
      cancellationStats,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch statistics' });
  }
});

// GET /api/admin/visitor-geo-stats?range=30d|6m|all
router.get('/visitor-geo-stats', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const range = (req.query.range as string) || '30d';
    let dateSql = 'AND first_seen >= DATE_SUB(NOW(), INTERVAL 30 DAY)';
    if (range === 'today') dateSql = 'AND DATE(first_seen) = CURDATE()';
    else if (range === '7d') dateSql = 'AND first_seen >= DATE_SUB(NOW(), INTERVAL 7 DAY)';
    else if (range === '6m') dateSql = 'AND first_seen >= DATE_SUB(NOW(), INTERVAL 6 MONTH)';
    else if (range === 'all') dateSql = '';

    const visitorCountries = await query(`
      SELECT country, COUNT(*) AS sessions, COUNT(DISTINCT visitor_id) AS visitors
      FROM visitor_sessions
      WHERE is_bot = 0 AND country IS NOT NULL AND country != ''
        ${dateSql}
      GROUP BY country
      ORDER BY sessions DESC
      LIMIT 20
    `);
    const visitorCities = await query(`
      SELECT city, country, COUNT(*) AS sessions
      FROM visitor_sessions
      WHERE is_bot = 0 AND city IS NOT NULL AND city != ''
        ${dateSql}
      GROUP BY city, country
      ORDER BY sessions DESC
      LIMIT 15
    `);
    res.json({ range, visitorCountries, visitorCities });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch visitor geo stats' });
  }
});

// POST /api/admin/change-password
router.post('/change-password', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: 'Bitte beide Passwörter ausfüllen.' });
    return;
  }

  // Tight budget keyed on the account, so a stolen token cannot be used to
  // brute-force the current password.
  const rlKey = `admin:${req.adminId}`;
  if (!checkPasswordChangeRateLimit(rlKey)) {
    res.status(429).json({ error: 'Zu viele Versuche. Bitte in 15 Minuten erneut versuchen.' });
    return;
  }

  const [admin] = await query<AdminUser>('SELECT * FROM admin_users WHERE id = ?', [req.adminId]);
  if (!admin) {
    res.status(404).json({ error: 'Konto nicht gefunden.' });
    return;
  }

  const valid = await bcrypt.compare(String(currentPassword), admin.password_hash);
  if (!valid) {
    res.status(401).json({ error: 'Das aktuelle Passwort ist falsch.' });
    return;
  }

  const policy = validatePassword(String(newPassword), admin.username);
  if (!policy.ok) {
    res.status(400).json({ error: policy.error });
    return;
  }

  if (await bcrypt.compare(String(newPassword), admin.password_hash)) {
    res.status(400).json({ error: 'Das neue Passwort muss sich vom aktuellen unterscheiden.' });
    return;
  }

  const newHash = await bcrypt.hash(String(newPassword), 12);
  const nextVersion = (Number(admin.token_version) || 0) + 1;

  // Bumping token_version invalidates every token issued so far — any other
  // session (including a stolen one) is logged out immediately.
  await run(
    'UPDATE admin_users SET password_hash = ?, token_version = ?, password_changed_at = NOW() WHERE id = ?',
    [newHash, nextVersion, admin.id]
  );
  bustTokenVersionCache(admin.id);
  resetPasswordChangeAttempts(rlKey);

  console.log(`[security] admin password changed: user=${admin.username} ip=${getClientIp(req)} at=${new Date().toISOString()}`);

  // Hand the caller a fresh token so the current tab stays signed in.
  const token = generateToken(admin.id, admin.username, nextVersion);
  res.json({
    success: true,
    token,
    message: 'Passwort geändert. Alle anderen Sitzungen wurden abgemeldet.',
  });
});

// GET /api/admin/password-policy — rules for the UI hint text
router.get('/password-policy', authenticateAdmin, (_req: AuthRequest, res: Response): void => {
  res.json({ minLength: MIN_LENGTH, maxLength: MAX_LENGTH, requiredClasses: 3 });
});

// POST /api/admin/import-db — one-time data import (admin protected)
router.post('/import-db', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const { bookings, prices } = req.body;
  let importedBookings = 0;
  let importedPrices = 0;

  if (Array.isArray(prices)) {
    for (const p of prices) {
      try {
        await run(`
          REPLACE INTO prices (vehicle_type, base_price, price_per_km, roundtrip_discount, fahrrad_price, fahrrad_enabled, max_passengers, max_luggage, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [p.vehicle_type, p.base_price, p.price_per_km, p.roundtrip_discount ?? 5, p.fahrrad_price ?? 10, p.fahrrad_enabled ?? 0, p.max_passengers ?? 8, p.max_luggage ?? 10, p.updated_at ?? new Date().toISOString()]);
        importedPrices++;
      } catch { /* skip duplicate */ }
    }
  }

  if (Array.isArray(bookings)) {
    for (const b of bookings) {
      try {
        await run(`
          INSERT IGNORE INTO bookings (
            booking_number, status, pickup_address, dropoff_address, pickup_datetime,
            vehicle_type, passengers, name, phone, email, flight_number, pickup_sign,
            child_seat, child_seat_details, luggage_count, notes, distance_km,
            duration_minutes, price, payment_method, language, trip_type,
            return_datetime, fahrrad_count, created_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `, [
          b.booking_number, b.status, b.pickup_address, b.dropoff_address, b.pickup_datetime,
          b.vehicle_type, b.passengers, b.name, b.phone, b.email, b.flight_number ?? null, b.pickup_sign ?? null,
          b.child_seat, b.child_seat_details ?? null, b.luggage_count, b.notes ?? null, b.distance_km ?? null,
          b.duration_minutes ?? null, b.price, b.payment_method, b.language ?? 'de', b.trip_type ?? 'oneway',
          b.return_datetime ?? null, b.fahrrad_count ?? 0, b.created_at ?? new Date().toISOString()
        ]);
        importedBookings++;
      } catch { /* skip duplicate */ }
    }
  }

  res.json({ success: true, importedBookings, importedPrices });
});

// GET /api/admin/report/finanzamt - Generate PDF report for Finanzamt grouped by Stripe payout
router.get('/report/finanzamt', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const month = parseInt(req.query.month as string);
    const year = parseInt(req.query.year as string);

    if (!month || !year || month < 1 || month > 12) {
      res.status(400).json({ error: 'Valid month and year required' });
      return;
    }

    const monthStr = month.toString().padStart(2, '0');
    const dateFrom = `${year}-${monthStr}-01`;
    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    const dateTo = `${nextYear}-${nextMonth.toString().padStart(2, '0')}-01`;

    // For Finanzamt: group by payout ARRIVAL date (when money reaches bank account),
    // not by charge date. Fetch all payouts that arrived in this month, then fetch
    // the bookings that belong to those payouts.
    const relevantPayoutIds: string[] = [];
    const payoutMeta: Record<string, { arrivalDate: Date; grossCents: number; feeCents: number; netCents: number }> = {};

    if (stripe) {
      const arrFrom = Math.floor(new Date(year, month - 1, 1).getTime() / 1000);
      const arrTo = Math.floor(new Date(nextYear, nextMonth - 1, 1).getTime() / 1000);

      let poHasMore = true;
      let poStartingAfter: string | undefined = undefined;
      while (poHasMore) {
        const poParams: any = { arrival_date: { gte: arrFrom, lt: arrTo }, limit: 100 };
        if (poStartingAfter) poParams.starting_after = poStartingAfter;
        const poPage = await (stripe.payouts.list as any)(poParams);
        for (const po of poPage.data) {
          relevantPayoutIds.push(po.id);
          payoutMeta[po.id] = {
            arrivalDate: new Date(po.arrival_date * 1000),
            grossCents: po.amount,
            feeCents: 0,
            netCents: po.amount,
          };
        }
        poHasMore = poPage.has_more;
        if (poPage.data.length > 0) poStartingAfter = poPage.data[poPage.data.length - 1].id;
        else break;
      }

      // Compute gross/fee from balance transactions for each payout
      for (const pid of relevantPayoutIds) {
        try {
          const bts: any[] = [];
          let btHasMore = true;
          let btCursor: string | undefined = undefined;
          while (btHasMore) {
            const btParams: any = { payout: pid, limit: 100 };
            if (btCursor) btParams.starting_after = btCursor;
            const btPage = await (stripe.balanceTransactions.list as any)(btParams);
            bts.push(...btPage.data);
            btHasMore = btPage.has_more;
            if (btPage.data.length > 0) btCursor = btPage.data[btPage.data.length - 1].id;
          }
          let grossSum = 0;
          let feeSum = 0;
          for (const bt of bts) {
            if (bt.type === 'charge') { grossSum += bt.amount; feeSum += bt.fee; }
            else if (bt.type === 'refund') { grossSum += bt.amount; feeSum += bt.fee; }
          }
          payoutMeta[pid].grossCents = grossSum;
          payoutMeta[pid].feeCents = feeSum;
          payoutMeta[pid].netCents = grossSum - feeSum;
        } catch (e) { /* leave Stripe defaults */ }
      }
    }

    // Fetch bookings: those linked to payouts that arrived this month,
    // plus unassigned bookings charged this month (shown as "Nicht zugeordnet")
    let bookings: any[];
    if (relevantPayoutIds.length > 0) {
      bookings = await query(`
        SELECT booking_number, created_at, pickup_datetime, name, pickup_address, dropoff_address,
               price, steuersatz, stripe_payment_date, stripe_charge_id, stripe_payout_id
        FROM bookings
        WHERE payment_method = 'card' AND status != 'cancelled'
          AND stripe_payment_date IS NOT NULL
          AND (
            stripe_payout_id IN (${relevantPayoutIds.map(() => '?').join(',')})
            OR (stripe_payout_id IS NULL AND DATE(stripe_payment_date) >= ? AND DATE(stripe_payment_date) < ?)
          )
        ORDER BY stripe_payout_id ASC, stripe_payment_date ASC
      `, [...relevantPayoutIds, dateFrom, dateTo]);
    } else {
      bookings = await query(`
        SELECT booking_number, created_at, pickup_datetime, name, pickup_address, dropoff_address,
               price, steuersatz, stripe_payment_date, stripe_charge_id, stripe_payout_id
        FROM bookings
        WHERE payment_method = 'card' AND status != 'cancelled'
          AND stripe_payment_date IS NOT NULL
          AND stripe_payout_id IS NULL
          AND DATE(stripe_payment_date) >= ? AND DATE(stripe_payment_date) < ?
        ORDER BY stripe_payment_date ASC
      `, [dateFrom, dateTo]);
    }

    const monthNames = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
    const title = `Kreditkartenzahlungen — ${monthNames[month - 1]} ${year}`;

    // Helper: round price same as frontend
    const formatPriceForPDF = (price: number): number => Math.ceil(price * 2) / 2;

    const fmt = (n: number) => n.toFixed(2).replace('.', ',') + ' €';
    const fmtDate = (d: Date) => d.toLocaleDateString('de-DE');

    // Group bookings by payout id (null → "Nicht zugeordnet")
    interface GroupedPayout {
      payoutId: string | null;
      bookings: any[];
    }
    const groups: GroupedPayout[] = [];
    const groupMap: Record<string, GroupedPayout> = {};

    for (const b of bookings as any[]) {
      const pid: string | null = b.stripe_payout_id || null;
      const key = pid || '__none__';
      if (!groupMap[key]) {
        const group: GroupedPayout = { payoutId: pid, bookings: [] };
        groupMap[key] = group;
        groups.push(group);
      }
      groupMap[key].bookings.push(b);
    }

    // Use A4 landscape for more space
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => {
      const pdfBuffer = Buffer.concat(chunks);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Finanzamt_${monthNames[month - 1]}_${year}.pdf"`);
      res.send(pdfBuffer);
    });

    const pageW = 781;
    const startX = 30;

    const cols = [
      { x: startX,       w: 105, label: 'Buchungsnr.',  align: 'left'  as const },
      { x: startX+105,   w: 65,  label: 'Zahldatum',    align: 'left'  as const },
      { x: startX+170,   w: 65,  label: 'Fahrtdatum',   align: 'left'  as const },
      { x: startX+235,   w: 105, label: 'Name',         align: 'left'  as const },
      { x: startX+340,   w: 155, label: 'Von',          align: 'left'  as const },
      { x: startX+495,   w: 155, label: 'Nach',         align: 'left'  as const },
      { x: startX+650,   w: 65,  label: 'Brutto',       align: 'right' as const },
      { x: startX+715,   w: 50,  label: 'MwSt.',        align: 'center'as const },
    ];

    const drawColHeader = () => {
      doc.fontSize(7.5).font('Helvetica-Bold');
      const hy = doc.y;
      cols.forEach(c => {
        doc.text(c.label, c.x, hy, { width: c.w, align: c.align, lineBreak: false });
      });
      doc.moveDown(0.15);
      const lineY = doc.y + 2;
      doc.moveTo(startX, lineY).lineTo(startX + pageW, lineY).lineWidth(0.4).stroke();
      doc.y = lineY + 4;
    };

    // Grand-total accumulators
    let grandTotal7 = 0, grandTotal19 = 0, grandTotalUnset = 0;
    let grandCount7 = 0, grandCount19 = 0, grandCountUnset = 0;
    const ROW_H = 14;

    // Title
    doc.fontSize(14).font('Helvetica-Bold').text(title, startX, 30, { width: pageW, align: 'center' });
    doc.fontSize(8).font('Helvetica').text(
      `Erstellt am: ${new Date().toLocaleDateString('de-DE')} | Zeitraum: ${monthNames[month - 1]} ${year} | Gruppiert nach Stripe-Auszahlung`,
      startX, doc.y + 4, { width: pageW, align: 'center' }
    );
    doc.moveDown(0.8);

    if (bookings.length === 0) {
      doc.fontSize(11).text('Keine Kreditkartenzahlungen in diesem Zeitraum.', { align: 'center' });
      doc.end();
      return;
    }

    for (const group of groups) {
      // --- Payout header bar ---
      const meta = group.payoutId ? payoutMeta[group.payoutId] : undefined;

      // Compute booking-level sums for this group
      let gBrutto = 0;
      for (const b of group.bookings) gBrutto += formatPriceForPDF(b.price || 0);

      let headerLabel: string;
      if (!group.payoutId) {
        headerLabel = 'Nicht zugeordnet (kein Stripe-Payout)';
      } else if (meta) {
        const arrStr = fmtDate(meta.arrivalDate);
        const gross = meta.grossCents / 100;
        const fee = meta.feeCents / 100;
        const net = meta.netCents / 100;
        headerLabel = `Auszahlung ${arrStr}   Brutto: ${fmt(gross)}   Gebühren: -${fmt(Math.abs(fee))}   Netto: ${fmt(net)}`;
      } else {
        headerLabel = `Auszahlung ${group.payoutId}`;
      }

      // Ensure enough space for header; add page if needed
      if (doc.y > 490) doc.addPage();

      // Draw thick separator line
      const sepY = doc.y;
      doc.moveTo(startX, sepY).lineTo(startX + pageW, sepY).lineWidth(1.5).stroke();
      doc.y = sepY + 5;

      doc.fontSize(9).font('Helvetica-Bold').fillColor('#1a1a6e')
        .text(headerLabel, startX, doc.y, { width: pageW, lineBreak: false });
      doc.fillColor('black');

      const sepY2 = doc.y + 12;
      doc.moveTo(startX, sepY2).lineTo(startX + pageW, sepY2).lineWidth(1.5).stroke();
      doc.y = sepY2 + 5;

      drawColHeader();

      // Per-group accumulators
      let g7 = 0, g19 = 0, gUnset = 0;
      let gc7 = 0, gc19 = 0, gcUnset = 0;

      doc.font('Helvetica').fontSize(7.5);
      for (const b of group.bookings) {
        if (doc.y > 530) {
          doc.addPage();
          drawColHeader();
          doc.font('Helvetica').fontSize(7.5);
        }

        const zahlDatumRaw = b.stripe_payment_date || b.created_at;
        const zahlDatum = zahlDatumRaw ? fmtDate(new Date(zahlDatumRaw)) : '—';
        const fahrtDatum = b.pickup_datetime ? fmtDate(new Date(b.pickup_datetime)) : '—';
        const name = (b.name || '').substring(0, 22);
        const pickup = (b.pickup_address || '').replace(/, Deutschland$/, '').substring(0, 35);
        const dropoff = (b.dropoff_address || '').replace(/, Deutschland$/, '').substring(0, 35);
        const roundedPrice = formatPriceForPDF(b.price || 0);
        const priceStr = fmt(roundedPrice);
        const tax = b.steuersatz ? `${b.steuersatz}%` : '—';

        if (b.steuersatz === 7)       { g7 += roundedPrice; gc7++; }
        else if (b.steuersatz === 19) { g19 += roundedPrice; gc19++; }
        else                          { gUnset += roundedPrice; gcUnset++; }

        const rowY = doc.y;
        const values = [b.booking_number || '', zahlDatum, fahrtDatum, name, pickup, dropoff, priceStr, tax];
        const aligns: Array<'left'|'right'|'center'> = ['left','left','left','left','left','left','right','center'];
        cols.forEach((c, i) => {
          doc.text(values[i], c.x, rowY, { width: c.w, align: aligns[i], lineBreak: false });
        });
        doc.y = rowY + ROW_H;
      }

      // Accumulate into grand totals
      grandTotal7 += g7; grandCount7 += gc7;
      grandTotal19 += g19; grandCount19 += gc19;
      grandTotalUnset += gUnset; grandCountUnset += gcUnset;

      // Per-group summary — ensure enough space (need ~80px for summary block)
      if (doc.y > 470) {
        doc.addPage();
        drawColHeader();
        doc.font('Helvetica').fontSize(7.5);
      }
      doc.moveDown(0.4);
      const gsumY = doc.y;
      doc.moveTo(startX + 400, gsumY).lineTo(startX + pageW, gsumY).lineWidth(0.4).stroke();
      doc.y = gsumY + 4;

      doc.fontSize(8).font('Helvetica');
      const sumRowY = doc.y;
      if (gc7 > 0) {
        doc.text(`7% MwSt.: ${gc7} Fahrten`, startX + 400, sumRowY, { width: 160, lineBreak: false });
        doc.font('Helvetica-Bold').text(fmt(g7), startX + 560, sumRowY, { width: 80, align: 'right', lineBreak: false });
        doc.font('Helvetica');
        doc.y = sumRowY + 13;
      }
      const sumRowY2 = doc.y;
      if (gc19 > 0) {
        doc.text(`19% MwSt.: ${gc19} Fahrten`, startX + 400, sumRowY2, { width: 160, lineBreak: false });
        doc.font('Helvetica-Bold').text(fmt(g19), startX + 560, sumRowY2, { width: 80, align: 'right', lineBreak: false });
        doc.font('Helvetica');
        doc.y = sumRowY2 + 13;
      }
      const sumRowY3 = doc.y;
      doc.font('Helvetica-Bold').fontSize(8.5);
      doc.text(`Summe: ${group.bookings.length} Fahrten`, startX + 400, sumRowY3, { width: 160, lineBreak: false });
      doc.text(fmt(g7 + g19 + gUnset), startX + 560, sumRowY3, { width: 80, align: 'right', lineBreak: false });
      doc.font('Helvetica');

      if (gcUnset > 0) {
        doc.y = sumRowY3 + 14;
        doc.fontSize(7.5).fillColor('#cc0000').text(
          `! ${gcUnset} Fahrten ohne Steuersatz (${fmt(gUnset)})`,
          startX + 400, doc.y, { width: 340 }
        );
        doc.fillColor('black');
      }

      doc.moveDown(1.2);
    }

    // === Grand Total Summary ===
    if (doc.y > 490) doc.addPage();

    const gtLineY = doc.y;
    doc.moveTo(startX, gtLineY).lineTo(startX + pageW, gtLineY).lineWidth(1.5).stroke();
    doc.y = gtLineY + 8;

    doc.fontSize(11).font('Helvetica-Bold').text('Gesamtzusammenfassung', startX, doc.y);
    doc.moveDown(0.5);
    doc.fontSize(9).font('Helvetica');

    const colLeft = startX;
    const colRight = startX + 320;
    const gtY = doc.y;

    doc.text(`7% MwSt.:`, colLeft, gtY, { width: 110, lineBreak: false });
    doc.text(`${grandCount7} Fahrten`, colLeft + 110, gtY, { width: 100, lineBreak: false });
    doc.font('Helvetica-Bold').text(fmt(grandTotal7), colLeft + 210, gtY, { width: 90, align: 'right', lineBreak: false });
    doc.font('Helvetica');

    doc.text(`19% MwSt.:`, colRight, gtY, { width: 110, lineBreak: false });
    doc.text(`${grandCount19} Fahrten`, colRight + 110, gtY, { width: 100, lineBreak: false });
    doc.font('Helvetica-Bold').text(fmt(grandTotal19), colRight + 210, gtY, { width: 90, align: 'right', lineBreak: false });
    doc.font('Helvetica');

    doc.y = gtY + 18;
    const totalY = doc.y;
    doc.font('Helvetica-Bold').fontSize(10.5);
    doc.text(`Gesamt: ${bookings.length} Fahrten`, colLeft, totalY, { width: 210, lineBreak: false });
    doc.text(fmt(grandTotal7 + grandTotal19 + grandTotalUnset), colLeft + 210, totalY, { width: 90, align: 'right', lineBreak: false });
    doc.font('Helvetica').fontSize(9);

    if (grandCountUnset > 0) {
      doc.y = totalY + 22;
      doc.fillColor('#cc0000').text(
        `! ${grandCountUnset} Fahrten ohne Steuersatz (${fmt(grandTotalUnset)}) — bitte vor Abgabe ergänzen!`,
        colLeft, doc.y
      );
      doc.fillColor('black');
    }

    doc.end();
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to generate report' });
  }
});

// PATCH /api/admin/bookings/:id/stripe-date - Set stripe payment date manually
router.patch('/bookings/:id/stripe-date', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const { stripe_payment_date } = req.body;

  if (!stripe_payment_date && stripe_payment_date !== null) {
    res.status(400).json({ error: 'stripe_payment_date required (or null to clear)' });
    return;
  }

  const result = await run(
    'UPDATE bookings SET stripe_payment_date = ? WHERE id = ? AND payment_method = ?',
    [stripe_payment_date || null, req.params.id, 'card']
  );
  if (result.affectedRows === 0) {
    res.status(404).json({ error: 'Booking not found or not a card payment' });
    return;
  }

  const [booking] = await query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
  res.json(decryptBooking(booking));
});

// POST /api/admin/stripe/sync - Sync Stripe charges with bookings
router.post('/stripe/sync', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { month, year, charges } = req.body;

    if (!month || !year || !Array.isArray(charges)) {
      res.status(400).json({ error: 'month, year, and charges array required' });
      return;
    }

    let matched = 0;
    let unmatched = 0;
    const details: any[] = [];

    for (const charge of charges) {
      const { id: chargeId, amount, created } = charge;
      const chargeDate = new Date(created * 1000);
      const chargeMin = new Date(chargeDate.getTime() - 7 * 24 * 60 * 60 * 1000);
      const chargeMax = new Date(chargeDate.getTime() + 7 * 24 * 60 * 60 * 1000);

      // Find matching booking
      const candidates = await query(`
        SELECT id, booking_number, price, pickup_datetime
        FROM bookings
        WHERE payment_method = 'card'
          AND status != 'cancelled'
          AND stripe_charge_id IS NULL
          AND pickup_datetime >= ?
          AND pickup_datetime <= ?
      `, [chargeMin.toISOString(), chargeMax.toISOString()]);

      let foundMatch = false;
      for (const b of candidates) {
        const roundedCents = Math.ceil((b as any).price * 2) / 2 * 100;
        if (Math.round(roundedCents) === Math.round(amount)) {
          await run(
            'UPDATE bookings SET stripe_charge_id = ?, stripe_payment_date = ? WHERE id = ?',
            [chargeId, chargeDate.toISOString().replace('T', ' ').replace('Z', '').split('.')[0], (b as any).id]
          );
          matched++;
          details.push({ charge_id: chargeId, booking_number: (b as any).booking_number, status: 'matched' });
          foundMatch = true;
          break;
        }
      }

      if (!foundMatch) {
        unmatched++;
        details.push({ charge_id: chargeId, amount, created, status: 'unmatched' });
      }
    }

    res.json({ matched, unmatched, details });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to sync Stripe charges' });
  }
});

// GET /api/admin/stripe/unmatched - Card bookings without stripe_payment_date
router.get('/stripe/unmatched', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const bookings = await query(`
      SELECT id, booking_number, name, pickup_datetime, price, status, created_at
      FROM bookings
      WHERE payment_method = 'card'
        AND status != 'cancelled'
        AND stripe_payment_date IS NULL
      ORDER BY created_at DESC
    `);
    res.json(bookings);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch unmatched bookings' });
  }
});

// POST /api/admin/stripe/auto-sync - Fetch charges directly from Stripe and match bookings + payouts
router.post('/stripe/auto-sync', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!stripe) {
      res.status(500).json({ error: 'Stripe not configured (STRIPE_SECRET_KEY missing)' });
      return;
    }

    const { month, year } = req.body;
    if (!month || !year) {
      res.status(400).json({ error: 'month and year required' });
      return;
    }

    const monthNum = parseInt(month);
    const yearNum = parseInt(year);
    const dateFrom = new Date(yearNum, monthNum - 1, 1);
    const dateTo = new Date(yearNum, monthNum, 1);

    // Fetch all successful charges in the given month (with balance_transaction expanded for payout info)
    const charges: any[] = [];
    let hasMore = true;
    let startingAfter: string | undefined = undefined;

    while (hasMore) {
      const params: any = {
        created: { gte: Math.floor(dateFrom.getTime() / 1000), lt: Math.floor(dateTo.getTime() / 1000) },
        limit: 100,
        expand: ['data.balance_transaction'],
      };
      if (startingAfter) params.starting_after = startingAfter;

      const page = await (stripe as any).charges.list(params);
      charges.push(...page.data.filter((c: any) => c.paid && !c.refunded));
      hasMore = page.has_more;
      if (page.data.length > 0) startingAfter = page.data[page.data.length - 1].id;
      else break;
    }

    // Load all unmatched card bookings in ONE query
    const allDateFrom = new Date(yearNum, monthNum - 1, 1);
    allDateFrom.setMonth(allDateFrom.getMonth() - 1); // 1 month buffer
    const allDateTo = new Date(yearNum, monthNum, 31);
    const unmatchedBookings: any[] = await query(`
      SELECT id, booking_number, price, pickup_datetime
      FROM bookings
      WHERE payment_method = 'card' AND status != 'cancelled' AND stripe_charge_id IS NULL
        AND pickup_datetime >= ? AND pickup_datetime <= ?
    `, [allDateFrom.toISOString(), allDateTo.toISOString()]);

    let matched = 0;
    let unmatched = 0;
    const details: any[] = [];
    const chargeUpdates: Array<{ id: number; chargeId: string; paymentDate: string; payoutId: string | null }> = [];

    for (const charge of charges) {
      const chargeDate = new Date(charge.created * 1000);
      const chargeMin = chargeDate.getTime() - 7 * 24 * 60 * 60 * 1000;
      const chargeMax = chargeDate.getTime() + 7 * 24 * 60 * 60 * 1000;
      const bt = charge.balance_transaction;
      const payoutId = bt && typeof bt === 'object'
        ? (typeof bt.payout === 'string' ? bt.payout : bt.payout?.id) || null
        : null;

      let foundMatch = false;
      for (const b of unmatchedBookings) {
        const pt = new Date(b.pickup_datetime).getTime();
        if (pt >= chargeMin && pt <= chargeMax) {
          const roundedCents = Math.round(Math.ceil(b.price * 2) / 2 * 100);
          if (roundedCents === charge.amount) {
            chargeUpdates.push({ id: b.id, chargeId: charge.id, paymentDate: chargeDate.toISOString().replace('T', ' ').replace('Z', '').split('.')[0], payoutId });
            b.stripe_charge_id = charge.id; // mark as matched in memory
            matched++;
            details.push({ charge_id: charge.id, booking_number: b.booking_number, amount: charge.amount / 100, status: 'matched' });
            foundMatch = true;
            break;
          }
        }
      }
      if (!foundMatch) {
        unmatched++;
        details.push({ charge_id: charge.id, amount: charge.amount / 100, status: 'unmatched' });
      }
    }

    // Batch update: charge matches
    if (chargeUpdates.length > 0) {
      const placeholders = chargeUpdates.map(() => 'WHEN id = ? THEN ?').join(' ');
      const datePlaceholders = chargeUpdates.map(() => 'WHEN id = ? THEN ?').join(' ');
      const ids = chargeUpdates.map(u => u.id);
      await run(
        `UPDATE bookings SET
          stripe_charge_id = CASE ${placeholders} END,
          stripe_payment_date = CASE ${datePlaceholders} END
         WHERE id IN (${ids.map(() => '?').join(',')})`,
        [
          ...chargeUpdates.flatMap(u => [u.id, u.chargeId]),
          ...chargeUpdates.flatMap(u => [u.id, u.paymentDate]),
          ...ids,
        ]
      );
    }

    // --- Payout linking ---
    // Stripe's balance_transaction.payout field is unreliable (often undefined even when
    // the charge IS in a payout). The correct approach: iterate payouts → their balance
    // transactions → map chargeId → payoutId.
    let payoutLinked = 0;
    let payoutError: string | null = null;

    try {
      const payoutMap: Record<string, string> = {};

      // Search payouts created from 14 days before month start to 14 days after month end
      // to capture all payouts that could contain charges from this month.
      const poDateFrom = Math.floor(new Date(yearNum, monthNum - 1, -13).getTime() / 1000);
      const poDateTo = Math.floor(new Date(yearNum, monthNum, 15).getTime() / 1000);

      let poHasMore = true;
      let poStartingAfter: string | undefined = undefined;

      while (poHasMore) {
        const poParams: any = { created: { gte: poDateFrom, lt: poDateTo }, limit: 100 };
        if (poStartingAfter) poParams.starting_after = poStartingAfter;
        const poPage = await (stripe as any).payouts.list(poParams);

        for (const payout of poPage.data) {
          // For each payout, fetch its balance transactions to find which charges are in it
          let btHasMore = true;
          let btStartingAfter: string | undefined = undefined;
          while (btHasMore) {
            const btParams: any = { payout: payout.id, type: 'charge', limit: 100 };
            if (btStartingAfter) btParams.starting_after = btStartingAfter;
            const btPage = await (stripe as any).balanceTransactions.list(btParams);
            for (const bt of btPage.data) {
              const chargeId = typeof bt.source === 'string' ? bt.source : bt.source?.id;
              if (chargeId) payoutMap[chargeId] = payout.id;
            }
            btHasMore = btPage.has_more;
            if (btPage.data.length > 0) btStartingAfter = btPage.data[btPage.data.length - 1].id;
            else break;
          }
        }

        poHasMore = poPage.has_more;
        if (poPage.data.length > 0) poStartingAfter = poPage.data[poPage.data.length - 1].id;
        else break;
      }

      const chargeIds = Object.keys(payoutMap);
      if (chargeIds.length > 0) {
        const BATCH = 100;
        for (let i = 0; i < chargeIds.length; i += BATCH) {
          const slice = chargeIds.slice(i, i + BATCH);
          const cases = slice.map(() => 'WHEN stripe_charge_id = ? THEN ?').join(' ');
          const result = await run(
            `UPDATE bookings SET stripe_payout_id = CASE ${cases} END
             WHERE stripe_charge_id IN (${slice.map(() => '?').join(',')}) AND stripe_payout_id IS NULL`,
            [...slice.flatMap(cid => [cid, payoutMap[cid]]), ...slice]
          );
          payoutLinked += result.affectedRows || 0;
        }
      }
    } catch (pe: any) {
      console.error('Payout linking error (non-fatal):', pe);
      payoutError = pe.message || 'Payout linking failed';
    }

    res.json({ total: charges.length, matched, unmatched, payoutLinked, payoutError, details });
  } catch (error: any) {
    console.error('Stripe auto-sync error:', error);
    res.status(500).json({ error: error.message || 'Failed to sync with Stripe' });
  }
});

// ─── BANK & COMPANY SETTINGS ─────────────────────────────────────────────────

// GET /api/admin/bank-settings
router.get('/bank-settings', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const rows = await query<{ setting_key: string; setting_value: string }>(
      `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${BANK_SETTINGS_KEYS.map(() => '?').join(',')})`,
      BANK_SETTINGS_KEYS
    );
    const result: Record<string, string> = {};
    for (const key of BANK_SETTINGS_KEYS) result[key] = '';
    for (const row of rows) result[row.setting_key] = row.setting_value;
    res.json(result);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to fetch bank settings' });
  }
});

// PUT /api/admin/bank-settings
router.put('/bank-settings', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const body = req.body as Record<string, string>;
    for (const key of Object.keys(body)) {
      if (!BANK_SETTINGS_KEYS.includes(key)) continue;
      await run(
        `INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = ?`,
        [key, body[key] ?? '', body[key] ?? '']
      );
    }
    // Return updated settings
    const rows = await query<{ setting_key: string; setting_value: string }>(
      `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${BANK_SETTINGS_KEYS.map(() => '?').join(',')})`,
      BANK_SETTINGS_KEYS
    );
    const result: Record<string, string> = {};
    for (const key of BANK_SETTINGS_KEYS) result[key] = '';
    for (const row of rows) result[row.setting_key] = row.setting_value;
    res.json(result);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to save bank settings' });
  }
});

// ─── RECHNUNG (INVOICE) ───────────────────────────────────────────────────────

// GET /api/admin/rechnung/next-number - Suggest next invoice number for today (WEB-YYYYMMDD-NNN).
// Sequence resets each day and only advances once a Rechnung has actually been sent (gapless per GoBD).
router.get('/rechnung/next-number', authenticateAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    res.json({ rechnungsnummer: await nextRechnungsnummer() });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/admin/bookings/:id/rechnung
router.post('/bookings/:id/rechnung', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { rechnungsnummer, mwst_satz, sprache, empfaenger_adresse, zahlungsart, force } = req.body as {
      rechnungsnummer: string;
      mwst_satz: 0 | 7 | 19;
      sprache: 'de' | 'en';
      empfaenger_adresse?: string;
      zahlungsart?: 'bar' | 'kreditkarte' | 'ueberweisung';
      force?: boolean;
    };

    if (!rechnungsnummer) {
      res.status(400).json({ error: 'Rechnungsnummer ist erforderlich' });
      return;
    }
    if (![0, 7, 19].includes(Number(mwst_satz))) {
      res.status(400).json({ error: 'Ungültiger MwSt.-Satz' });
      return;
    }

    const lang = sprache === 'en' ? 'en' : 'de';
    const mwst = Number(mwst_satz) as 0 | 7 | 19;

    const [booking] = await query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    // A number that was already used and cancelled may never be issued again.
    const [reused] = await query<{ storno_number: string }>(
      'SELECT storno_number FROM invoice_cancellations WHERE original_number = ? LIMIT 1', [String(rechnungsnummer).trim()]);
    if (reused || (force && booking.rechnung_number && String(rechnungsnummer).trim() === booking.rechnung_number)) {
      res.status(400).json({ error: `Die Rechnungsnummer ${String(rechnungsnummer).trim()} ist bereits vergeben bzw. storniert – bitte eine neue Nummer verwenden.` });
      return;
    }

    // Re-issuing an already sent invoice (GoBD): first cancel the old one with a
    // Stornorechnung (mailed to the customer), then send the new invoice. Both stay on record.
    let storno: { number: string; emailError: string | null } | null = null;
    if (force && booking.rechnung_number) {
      const r = await stornoSingleInvoice(booking.id, {
        reason: stornoReasonText('reissue', null, booking.rechnung_sprache === 'en' ? 'en' : 'de'),
        send: true, createdBy: req.adminUsername,
      });
      storno = { number: r.storno.storno_number, emailError: r.existed ? null : r.emailError };
    }

    // Shared with autoRechnungJob: builds + mails the PDF and persists the render
    // params, so this invoice can be reproduced later via .../rechnung.pdf.
    await sendRechnungForBooking(booking, { rechnungsnummer, mwst, lang, empfaenger_adresse, zahlungsart, force });

    res.json({ success: true, storno });
  } catch (error: any) {
    console.error('Rechnung error:', error);
    // "already sent" is a distinct, expected conflict (not a server error) — the
    // frontend uses this status to offer an explicit "send again anyway" confirm.
    if (error.message?.includes('bereits eine Rechnung gesendet')) {
      res.status(409).json({ error: error.message, already_sent: true });
      return;
    }
    res.status(500).json({ error: error.message || 'Failed to generate invoice' });
  }
});

// POST /api/admin/bookings/:id/rechnung/resend — { email? } mail the issued invoice again,
// unchanged: same number and date, no Storno, nothing written to the booking.
router.post('/bookings/:id/rechnung/resend', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const [booking] = await query<any>('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
    if (!booking) { res.status(404).json({ error: 'Booking not found' }); return; }
    const to = typeof req.body?.email === 'string' && req.body.email.trim() ? req.body.email.trim() : booking.email || '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { res.status(400).json({ error: 'Gültige E-Mail-Adresse erforderlich' }); return; }
    const r = await resendRechnungForBooking(booking, to);
    console.log(`[rechnung] ${r.rechnungsnummer} erneut gesendet (booking ${booking.booking_number}) by ${req.adminUsername || '?'}`);
    res.json({ success: true, ...r });
  } catch (error: any) {
    if (error instanceof RechnungResendBlocked) { res.status(409).json({ error: error.message }); return; }
    console.error('Rechnung resend error:', error);
    res.status(500).json({ error: error.message || 'Senden fehlgeschlagen' });
  }
});

// ─── STORNORECHNUNG ─────────────────────────────────────────────────────────

// POST /api/admin/bookings/:id/storno — { reason?, send? } cancel the booking's sent invoice
router.post('/bookings/:id/storno', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const [lb] = await query<{ rechnung_sprache: string | null }>('SELECT rechnung_sprache FROM bookings WHERE id = ?', [req.params.id]);
    const r = await stornoSingleInvoice(Number(req.params.id), {
      reason: stornoReasonText(req.body?.reason_key, req.body?.reason, lb?.rechnung_sprache === 'en' ? 'en' : 'de'),
      send: req.body?.send === true,
      createdBy: req.adminUsername,
    });
    if (r.existed) {
      res.status(409).json({ error: `Diese Rechnung ist bereits storniert (${r.storno.storno_number}).`, storno: r.storno });
      return;
    }
    res.json({ success: true, storno: r.storno, email_error: r.emailError });
  } catch (error: any) {
    res.status(400).json({ error: error.message || 'Storno fehlgeschlagen' });
  }
});

// GET /api/admin/bookings/:id/stornos — cancellations issued for this booking's invoices
router.get('/bookings/:id/stornos', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const rows = await query(
    `SELECT id, storno_number, original_number, amount, reason, sent_to, sent_at, send_error, created_at
       FROM invoice_cancellations WHERE kind = 'single' AND booking_id = ? ORDER BY id DESC`, [req.params.id]);
  res.json(rows);
});

// GET /api/admin/stornos — register of all Stornorechnungen
router.get('/stornos', authenticateAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  res.json(await listStornos());
});

// GET /api/admin/stornos/:id/pdf
router.get('/stornos/:id/pdf', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const st = await getStorno(Number(req.params.id));
    if (!st) { res.status(404).json({ error: 'not_found' }); return; }
    const pdf = await renderStornoPdf(st);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename=Stornorechnung_${st.storno_number}.pdf`);
    res.send(pdf);
  } catch (error: any) {
    res.status(500).json({ error: 'PDF konnte nicht erstellt werden' });
  }
});

// POST /api/admin/stornos/:id/send — { email? } (re)send the Stornorechnung
router.post('/stornos/:id/send', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const st = await getStorno(Number(req.params.id));
  if (!st) { res.status(404).json({ error: 'not_found' }); return; }
  let to = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  if (!to && st.booking_id) {
    const [b] = await query<{ email: string }>('SELECT email FROM bookings WHERE id = ?', [st.booking_id]);
    to = b?.email || '';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { res.status(400).json({ error: 'Gültige E-Mail-Adresse erforderlich' }); return; }
  const err = await sendStornoEmail(st, to);
  if (err) { res.status(502).json({ error: err }); return; }
  res.json({ success: true });
});

// POST /api/admin/bookings/:id/rechnung-vormerken — arm the automatic invoice for a
// booking without sending anything yet.
//
// The tickbox in the booking form is the only way a customer can arm autoRechnungJob,
// and many of them miss it and ask for an invoice on the phone instead. Sending one by
// hand then means remembering the ride date and pressing "Rechnung senden" at the right
// moment. This writes the billing address and flips rechnung_required, so the existing
// cron mails the invoice once the ride is over — exactly as it does for customers who
// did tick the box, however far in the future the pickup is.
//
// No invoice number is drawn here: the WEB-… sequence has to stay gapless (GoBD), so
// the number is only taken at send time.
router.post('/bookings/:id/rechnung-vormerken', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const enabled = req.body?.enabled !== false;

    const [booking] = await query<any>('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    if (!enabled) {
      // rechnung_adresse stays as it is — switching the automation off should not throw
      // away an address the office typed in, so it can be re-armed with one click.
      await run('UPDATE bookings SET rechnung_required = 0 WHERE id = ?', [req.params.id]);
      const [updated] = await query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
      res.json({ success: true, booking: decryptBooking(updated) });
      return;
    }

    if (booking.rechnung_number) {
      res.status(409).json({ error: `Für diese Buchung wurde bereits eine Rechnung gesendet (${booking.rechnung_number}).` });
      return;
    }
    if (!booking.email) {
      res.status(400).json({ error: 'Buchung hat keine E-Mail-Adresse — die Rechnung kann nicht automatisch versendet werden.' });
      return;
    }
    if (booking.status === 'cancelled') {
      res.status(400).json({ error: 'Stornierte Buchungen werden vom automatischen Versand übersprungen.' });
      return;
    }

    // Same normalisation the public booking form applies (routes/bookings.ts): one entry
    // per line, no blank lines, capped at 500 chars — that is what the PDF prints.
    const raw = typeof req.body?.empfaenger_adresse === 'string' ? req.body.empfaenger_adresse : '';
    const adresse = raw.replace(/\r/g, '').split('\n').map((l: string) => l.trim()).filter(Boolean).join('\n').slice(0, 500);
    if (!adresse) {
      res.status(400).json({ error: 'Rechnungsadresse ist erforderlich' });
      return;
    }

    // Attempts and the last error are reset so a booking that already burned its three
    // retries (wrong address, dead API key) is picked up again instead of staying stuck.
    await run(
      `UPDATE bookings
         SET rechnung_required = 1, rechnung_adresse = ?, rechnung_attempts = 0, rechnung_error = NULL
       WHERE id = ?`,
      [adresse, req.params.id]
    );

    const [updated] = await query('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
    res.json({ success: true, booking: decryptBooking(updated) });
  } catch (error: any) {
    console.error('Rechnung vormerken error:', error);
    res.status(500).json({ error: error.message || 'Failed to schedule invoice' });
  }
});

// GET /api/admin/bookings/:id/rechnung.pdf — re-render the invoice that was sent.
// Nothing is archived, so the PDF is rebuilt from the stored render params; the
// persisted rechnung_sent_at keeps Datum/Zahlungsziel identical to the customer's copy.
router.get('/bookings/:id/rechnung.pdf', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const [booking] = await query<any>('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }
    if (!booking.rechnung_number) {
      res.status(404).json({ error: 'Für diese Buchung wurde noch keine Rechnung versendet' });
      return;
    }

    const d = defaultsFromBooking(booking);
    const s = await fetchBankSettings();
    const pdfBuffer = await generateRechnungPdf({
      booking,
      rechnungsnummer: booking.rechnung_number,
      mwst: [0, 7, 19].includes(Number(booking.rechnung_mwst)) ? Number(booking.rechnung_mwst) as 0 | 7 | 19 : d.mwst,
      lang: booking.rechnung_sprache === 'en' ? 'en' : 'de',
      s,
      empfaenger_adresse: booking.rechnung_adresse || undefined,
      zahlungsart: (booking.rechnung_zahlungsart as any) || d.zahlungsart,
      invoice_date: booking.rechnung_sent_at || undefined,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Rechnung_${booking.rechnung_number}.pdf"`);
    res.send(pdfBuffer);
  } catch (error: any) {
    console.error('Rechnung PDF error:', error);
    res.status(500).json({ error: error.message || 'Failed to render invoice' });
  }
});

// ─── PROFORMA-RECHNUNG ────────────────────────────────────────────────────────
//
// Admin-only, for customers paying by bank transfer: sent BEFORE the ride so the money
// arrives in time. A proforma is not an invoice under §14 UStG, so it uses its own
// PRO-YYYYMMDD-NNN series and never touches rechnung_number — the real invoice still
// goes out automatically once the ride is over.

// GET /api/admin/proforma/next-number
router.get('/proforma/next-number', authenticateAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    res.json({ proformanummer: await nextProformaNummer() });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/admin/bookings/:id/proforma
router.post('/bookings/:id/proforma', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { proformanummer, mwst_satz, sprache, empfaenger_adresse, force } = req.body as {
      proformanummer: string;
      mwst_satz: 0 | 7 | 19;
      sprache: 'de' | 'en';
      empfaenger_adresse?: string;
      force?: boolean;
    };

    if (!proformanummer) {
      res.status(400).json({ error: 'Proforma-Nummer ist erforderlich' });
      return;
    }
    if (![0, 7, 19].includes(Number(mwst_satz))) {
      res.status(400).json({ error: 'Ungültiger MwSt.-Satz' });
      return;
    }

    const lang = sprache === 'en' ? 'en' : 'de';
    const mwst = Number(mwst_satz) as 0 | 7 | 19;

    const [booking] = await query<any>('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    const result = await sendProformaForBooking(booking, { proformanummer, mwst, lang, empfaenger_adresse, force });
    res.json({ success: true, ...result });
  } catch (error: any) {
    console.error('Proforma error:', error);
    if (error.message?.includes('bereits eine Proforma-Rechnung gesendet')) {
      res.status(409).json({ error: error.message, already_sent: true });
      return;
    }
    res.status(500).json({ error: error.message || 'Failed to generate proforma invoice' });
  }
});

// GET /api/admin/bookings/:id/proforma.pdf — re-render the proforma that was sent,
// from the stored params, so the reproduced copy matches the customer's exactly.
router.get('/bookings/:id/proforma.pdf', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const [booking] = await query<any>('SELECT * FROM bookings WHERE id = ?', [req.params.id]);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }
    if (!booking.proforma_number) {
      res.status(404).json({ error: 'Für diese Buchung wurde noch keine Proforma-Rechnung versendet' });
      return;
    }

    const d = defaultsFromBooking(booking);
    const s = await fetchBankSettings();
    const pdfBuffer = await generateRechnungPdf({
      booking,
      rechnungsnummer: booking.proforma_number,
      mwst: [0, 7, 19].includes(Number(booking.rechnung_mwst)) ? Number(booking.rechnung_mwst) as 0 | 7 | 19 : d.mwst,
      lang: booking.rechnung_sprache === 'en' ? 'en' : 'de',
      s,
      empfaenger_adresse: booking.proforma_adresse || booking.rechnung_adresse || undefined,
      zahlungsart: 'ueberweisung',
      invoice_date: booking.proforma_sent_at || undefined,
      due_date_override: proformaDueDate(booking),
      proforma: true,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Proforma_${booking.proforma_number}.pdf"`);
    res.send(pdfBuffer);
  } catch (error: any) {
    console.error('Proforma PDF error:', error);
    res.status(500).json({ error: error.message || 'Failed to render proforma invoice' });
  }
});

// POST /api/admin/bookings/:id/ueberweisung-paid — admin confirms the transfer landed.
// This is what flips the real invoice from "Zahlungsziel + IBAN" to the green
// "Bereits per Überweisung bezahlt" box, so it must stay reversible (paid: false).
router.post('/bookings/:id/ueberweisung-paid', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const paid = req.body?.paid !== false;
    const [booking] = await query<any>('SELECT id FROM bookings WHERE id = ?', [req.params.id]);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }
    const paidAt = paid ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null;
    await run('UPDATE bookings SET ueberweisung_paid_at = ? WHERE id = ?', [paidAt, req.params.id]);
    res.json({ success: true, ueberweisung_paid_at: paidAt });
  } catch (error: any) {
    console.error('Überweisung paid error:', error);
    res.status(500).json({ error: error.message || 'Failed to update payment status' });
  }
});

// ─── MARKETING ────────────────────────────────────────────────────────────────

// GET /api/admin/marketing/customers - Unique customer emails from bookings
router.get('/marketing/customers', authenticateAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const customers = await query(`
      SELECT
        LOWER(TRIM(email)) AS email,
        MAX(name) AS name,
        MAX(pickup_datetime) AS lastBooking,
        COUNT(*) AS bookingCount
      FROM bookings
      WHERE email IS NOT NULL AND email != '' AND email LIKE '%@%'
        AND status != 'cancelled'
      GROUP BY LOWER(TRIM(email))
      ORDER BY MAX(pickup_datetime) DESC
    `);
    res.json(customers);
  } catch (error: any) {
    console.error('Marketing customers error:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch customers' });
  }
});

// POST /api/admin/marketing/parse-ics - Parse .ics calendar file for emails
router.post('/marketing/parse-ics', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { icsContent } = req.body as { icsContent?: string };
    if (!icsContent || typeof icsContent !== 'string') {
      res.status(400).json({ error: 'icsContent string required' });
      return;
    }

    // Unfold lines (RFC 5545: lines starting with space/tab continue previous line)
    const unfolded = icsContent.replace(/\r?\n[ \t]/g, '');
    const lines = unfolded.split(/\r?\n/);

    // Parse VEVENT blocks
    interface ParsedContact { email: string; name?: string }
    const contactMap = new Map<string, ParsedContact>();

    let inEvent = false;
    let currentSummary = '';
    let currentDescription = '';
    let currentAttendees: ParsedContact[] = [];
    let currentOrganizer: ParsedContact | null = null;

    const emailRegex = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

    const addContact = (email: string, name?: string) => {
      const key = email.trim().toLowerCase();
      if (!key || !key.includes('@')) return;
      const existing = contactMap.get(key);
      if (!existing || (!existing.name && name)) {
        contactMap.set(key, { email: key, name: name?.trim() || existing?.name });
      }
    };

    for (const line of lines) {
      if (line.startsWith('BEGIN:VEVENT')) {
        inEvent = true;
        currentSummary = '';
        currentDescription = '';
        currentAttendees = [];
        currentOrganizer = null;
      } else if (line.startsWith('END:VEVENT')) {
        // Filter: only events with "Fahrt" / "Taxi" / "Transfer" in summary (case-insensitive)
        // If no filter keyword, include anyway (user may want all calendar contacts)
        const summaryLower = currentSummary.toLowerCase();
        const isRelevant =
          /fahrt|taxi|transfer|abholung|rückfahrt|ruckfahrt|hinfahrt|flughafen/i.test(summaryLower) ||
          summaryLower === ''; // include if no summary

        if (isRelevant || currentAttendees.length > 0 || currentOrganizer) {
          for (const a of currentAttendees) addContact(a.email, a.name);
          if (currentOrganizer) addContact(currentOrganizer.email, currentOrganizer.name);

          // Also extract emails from DESCRIPTION
          const descMatches = currentDescription.match(emailRegex);
          if (descMatches) for (const e of descMatches) addContact(e);
        }
        inEvent = false;
      } else if (inEvent) {
        if (line.startsWith('SUMMARY')) {
          const idx = line.indexOf(':');
          if (idx > -1) currentSummary = line.slice(idx + 1).trim();
        } else if (line.startsWith('DESCRIPTION')) {
          const idx = line.indexOf(':');
          if (idx > -1) {
            currentDescription = line
              .slice(idx + 1)
              .replace(/\\n/g, '\n')
              .replace(/\\,/g, ',')
              .replace(/\\;/g, ';');
          }
        } else if (line.startsWith('ATTENDEE')) {
          const mailto = line.match(/mailto:([^\r\n;>]+)/i);
          const cn = line.match(/CN=([^;:]+)/i);
          if (mailto) currentAttendees.push({ email: mailto[1], name: cn ? cn[1] : undefined });
        } else if (line.startsWith('ORGANIZER')) {
          const mailto = line.match(/mailto:([^\r\n;>]+)/i);
          const cn = line.match(/CN=([^;:]+)/i);
          if (mailto) currentOrganizer = { email: mailto[1], name: cn ? cn[1] : undefined };
        }
      }
    }

    // Filter out the company's own email and common system addresses
    const ownEmail = ('info@flughafen-muenchen.taxi').toLowerCase();
    const blocklist = new Set([ownEmail, 'noreply@', 'no-reply@']);
    const result = Array.from(contactMap.values()).filter(
      (c) => !c.email.startsWith('noreply') && !c.email.startsWith('no-reply') && c.email !== ownEmail
    );

    res.json(result);
  } catch (error: any) {
    console.error('Marketing parse-ics error:', error);
    res.status(500).json({ error: error.message || 'Failed to parse .ics file' });
  }
});

// POST /api/admin/marketing/preview - Generate HTML preview from content
router.post('/marketing/preview', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { subject, content, buttonText, buttonUrl, isHtml } = req.body as {
      subject?: string;
      content?: string;
      buttonText?: string;
      buttonUrl?: string;
      isHtml?: boolean;
    };
    if (!content) {
      res.status(400).json({ error: 'content required' });
      return;
    }
    let html: string;
    if (isHtml) {
      // Raw HTML mode — return as-is, replacing {isim} placeholder, encode non-ASCII
      const { encodeNonAscii } = await import('../services/notifications');
      html = encodeNonAscii(
        content.replace(/\{isim\}/gi, 'Vorschau').replace(/\{name\}/gi, 'Vorschau')
      );
    } else {
      const { generateMarketingEmailHtml } = await import('../services/notifications');
      html = generateMarketingEmailHtml({
        subject: subject || 'Vorschau',
        content,
        buttonText,
        buttonUrl,
        recipientName: 'Vorschau',
      });
    }
    res.json({ html });
  } catch (error: any) {
    console.error('Marketing preview error:', error);
    res.status(500).json({ error: error.message || 'Failed to generate preview' });
  }
});

// POST /api/admin/marketing/send - Bulk send marketing email via Resend Batch API
router.post('/marketing/send', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { recipients, subject, content, buttonText, buttonUrl, isHtml } = req.body as {
      recipients?: Array<{ email: string; name?: string }>;
      subject?: string;
      content?: string;
      buttonText?: string;
      buttonUrl?: string;
      isHtml?: boolean;
    };

    if (!Array.isArray(recipients) || recipients.length === 0) {
      res.status(400).json({ error: 'recipients array required (min 1)' });
      return;
    }
    if (!subject || !content) {
      res.status(400).json({ error: 'subject and content required' });
      return;
    }
    if (recipients.length > 50000) {
      res.status(400).json({ error: 'Too many recipients (max 50000 per request)' });
      return;
    }

    const { sendMarketingEmail } = await import('../services/notifications');
    const result = await sendMarketingEmail(recipients, { subject, content, buttonText, buttonUrl, isHtml });
    res.json(result);
  } catch (error: any) {
    console.error('Marketing send error:', error);
    res.status(500).json({ error: error.message || 'Failed to send marketing email' });
  }
});

// GET /api/admin/settings/reminder
router.get('/settings/reminder', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const rows = await query<{ setting_key: string; setting_value: string }>(
      "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('reminder_enabled', 'reminder_time')"
    );
    const map: Record<string, string> = {};
    rows.forEach((r) => { map[r.setting_key] = r.setting_value; });
    res.json({
      enabled: map['reminder_enabled'] === 'true',
      time: map['reminder_time'] || '18:00',
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/admin/settings/reminder
router.post('/settings/reminder', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { enabled, time } = req.body as { enabled?: boolean; time?: string };
    if (enabled !== undefined) {
      await run(
        "INSERT INTO settings (setting_key, setting_value) VALUES ('reminder_enabled', ?) ON DUPLICATE KEY UPDATE setting_value = ?",
        [String(enabled), String(enabled)]
      );
    }
    if (time !== undefined) {
      if (!/^\d{2}:\d{2}$/.test(time)) {
        res.status(400).json({ error: 'time must be HH:MM format' });
        return;
      }
      await run(
        "INSERT INTO settings (setting_key, setting_value) VALUES ('reminder_time', ?) ON DUPLICATE KEY UPDATE setting_value = ?",
        [time, time]
      );
    }
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/admin/test-reminder — JWT korumalı, yarınki gerçek fahrtlara test gönderimi
router.get('/test-reminder', authenticateAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { sendReminderEmail } = await import('../services/notifications');
    const bookings = await query<any>(
      `SELECT * FROM bookings
       WHERE DATE(pickup_datetime) = DATE(DATE_ADD(NOW(), INTERVAL 1 DAY))
       AND status NOT IN ('cancelled', 'storniert')
       ORDER BY pickup_datetime ASC`
    );
    const results: any[] = [];
    for (const b of bookings) {
      try {
        await sendReminderEmail(b);
        results.push({ booking_number: b.booking_number, email: b.email, status: 'sent' });
      } catch (e: any) {
        results.push({ booking_number: b.booking_number, email: b.email, status: 'error', error: e.message });
      }
    }
    res.json({ count: bookings.length, results });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── SEO Dashboard ──────────────────────────────────────────────────────────
import * as fsSync from 'fs';
import * as pathMod from 'path';

const SEO_DATA_DIR = pathMod.join(__dirname, '../../../frontend/scripts/seo-tracker/data');

router.get('/seo/data', authenticateAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const read = (file: string, fallback: any) => {
      const p = pathMod.join(SEO_DATA_DIR, file);
      if (!fsSync.existsSync(p)) return fallback;
      const raw = fsSync.readFileSync(p, 'utf8');
      try { return JSON.parse(raw); } catch { return raw; }
    };

    const history = read('history.json', { entries: [] });
    const entries = (history.entries || []).slice(-30);
    const latest = entries[entries.length - 1] || null;

    // Read autopilot proposals (latest file)
    const dataFiles = fsSync.existsSync(SEO_DATA_DIR) ? fsSync.readdirSync(SEO_DATA_DIR) : [];
    const autopilotFiles = dataFiles.filter((f: string) => f.startsWith('autopilot-')).sort().reverse();
    const autopilotRaw = autopilotFiles[0] ? fsSync.readFileSync(pathMod.join(SEO_DATA_DIR, autopilotFiles[0]), 'utf8') : '';

    const rankOneSummaryFiles = dataFiles.filter((f: string) => f.startsWith('rank-one-summary-')).sort().reverse();
    const rankOneSummary = rankOneSummaryFiles[0] ? fsSync.readFileSync(pathMod.join(SEO_DATA_DIR, rankOneSummaryFiles[0]), 'utf8') : '';

    const alertsLog = fsSync.existsSync(pathMod.join(SEO_DATA_DIR, 'alerts.log'))
      ? fsSync.readFileSync(pathMod.join(SEO_DATA_DIR, 'alerts.log'), 'utf8').trim().split('\n').slice(-20).reverse()
      : [];

    // Trend series
    const scoreSeries = entries.map((e: any) => ({ ts: e.ts, score: e.siteScore || 0 }));
    const rankSeries: Record<string, Array<{ ts: string; position: number | null }>> = {};
    for (const e of entries) {
      for (const [kw, v] of Object.entries(e.ranks || {})) {
        if (!rankSeries[kw]) rankSeries[kw] = [];
        rankSeries[kw].push({ ts: e.ts, position: (v as any).position || null });
      }
    }

    res.json({
      latest,
      scoreSeries,
      rankSeries,
      pageScores: latest?.pages || [],
      ranks: latest?.ranks || {},
      autopilot: autopilotRaw,
      rankOneSummary,
      alertsLog,
      dataDir: SEO_DATA_DIR,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Drivers and live tracking moved to routes/admin-tracking.ts (/api/admin/tracking).

export default router;
