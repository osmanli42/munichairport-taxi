import { Resend } from 'resend';
import { randomUUID } from 'crypto';
import { run, query } from '../db';
import dotenv from 'dotenv';
import { formatPhoneDisplay } from '../utils/phone';
import { customerRecipient } from '../utils/recipient';
import { customerConfirmationEmail, adminNotificationEmail, customerCancellationEmail, adminCancellationEmail, customerChangeEmail, adminChangeEmail, BookingChanges } from './bookingEmailTemplates';
import { hasCustomReturn, returnLeg } from '../utils/returnLeg';
import { brandOf, polishMail, senderFields, isUnverifiedDomainError } from './mailBrand';

dotenv.config();

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const FROM_EMAIL = 'info@flughafen-muenchen.taxi';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || FROM_EMAIL;

export interface BookingNotificationData {
  booking_number: string;
  /** Herkunftsseite (bookings.site): 'fmt' = flughafen-muenchen-taxi.de → eigenes Mail-Design (services/mailBrand.ts) */
  site?: string | null;
  name: string;
  email: string;
  phone: string;
  pickup_address: string;
  dropoff_address: string;
  pickup_datetime: string;
  vehicle_type: string;
  passengers: number;
  price: number;
  payment_method: string;
  flight_number?: string;
  flight_validated?: string;
  flight_info?: string;
  pickup_sign?: string;
  child_seat: boolean;
  child_seat_details?: string;
  luggage_count: number;
  notes?: string;
  distance_km?: number;
  duration_minutes?: number;
  language: string;
  trip_type?: string;
  return_datetime?: string;
  oneway_price?: number;
  roundtrip_discount?: number;
  /** Rückfahrt mit anderer Adresse (sonst umgekehrte Hinfahrt) und deren Einzelpreis vor Rabatt */
  return_pickup_address?: string;
  return_dropoff_address?: string;
  return_flight_number?: string;
  return_price?: number;
  fahrrad_count?: number;
  fahrrad_price?: number;
  fahrrad_total?: number;
  anfahrt_cost?: number;
  zwischenstopp_address?: string;
  /** 'hin' | 'rueck' | 'beide' (utils/stopLeg.ts); fehlt = Halt auf der Hinfahrt */
  zwischenstopp_leg?: string;
  promo_code?: string;
  discount_amount?: number;
  base_total?: number;
  night_confirm?: boolean;
  company_name?: string;
  company_discount?: number;
  /** Admin cancellation: preset key (services/cancelReasons.ts) and an optional note for the customer. */
  cancel_reason?: string;
  cancel_note?: string;
  /** Nur Nachricht an den Admin: für diese Zeit ist kein eigener Wagen frei (services/slotOffer.ts) */
  slot_notes?: string[];
  /** Admin mail: signed link to the "endgültig bestätigen" page (routes/booking-confirm.ts) */
  confirm_url?: string;
  /** Customer "received" mail: 1×1 open pixel (routes/mail-open.ts), only when enabled in System */
  open_pixel_url?: string;
  auto_discount_name?: string;
  auto_discount_amount?: number;
  auto_discount_show_in_email?: boolean;
  rechnung_adresse?: string;   // set when the customer asked for an invoice (PDF after the ride)
}

/**
 * Resend (SDK v6) wirft bei Fehlern nicht — auch ein Netzwerkfehler kommt als { error } zurück.
 * Ohne diese Prüfung stand im Log „sent successfully“, obwohl Resend die Mail nie bekam
 * (23.10.2026, MAT261023-7326). Daher: Ergebnis prüfen und zweimal kurz wiederholen.
 * Jeder Versuch hat höchstens 8 s (sonst hängt ein Request ohne Antwort beliebig lange; alle
 * drei Versuche zusammen bleiben unter dem 30-s-Timeout des Admin-Panels);
 * derselbe Idempotency-Key für alle Versuche verhindert eine doppelte Mail, falls ein
 * abgebrochener Versuch bei Resend doch angekommen ist.
 */
const RESEND_TIMEOUT_MS = 8_000;
type ResendPayload = Parameters<Resend['emails']['send']>[0];

/**
 * Wie sendViaResendOnce; ist die Absender-Domain einer Marke (flughafen-muenchen-taxi.de) bei
 * Resend noch nicht bestätigt, geht dieselbe Mail sofort mit dem bestätigten Absender raus
 * (Name bleibt, Reply-To bleibt die Marken-Adresse) — services/mailBrand.ts.
 */
export async function sendViaResend(payload: ResendPayload, attempts = 3): Promise<void> {
  try {
    await sendViaResendOnce(payload, attempts);
  } catch (e: any) {
    if (!payload.replyTo || !isUnverifiedDomainError(e?.message)) throw e;
    const from = String(payload.from).replace(/<[^>]+>/, '<info@flughafen-muenchen.taxi>');
    await sendViaResendOnce({ ...payload, from }, attempts);
  }
}

async function sendViaResendOnce(payload: ResendPayload, attempts = 3): Promise<void> {
  const idempotencyKey = `mail-${randomUUID()}`;
  let last = '';
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, i === 1 ? 1000 : 3000));
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Resend: keine Antwort nach ${RESEND_TIMEOUT_MS / 1000} s`)), RESEND_TIMEOUT_MS);
      });
      const { error } = await Promise.race([new Resend(RESEND_API_KEY).emails.send(payload, { idempotencyKey }), timeout]);
      if (!error) return;
      last = `${error.name || 'error'}: ${error.message || ''}`;
      if (isUnverifiedDomainError(error.message)) break; // kein Wiederholen, Absender wechseln
    } catch (e: any) {
      last = e?.message || String(e);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw new Error(last || 'Resend-Versand fehlgeschlagen');
}

function formatPrice(price: number): string {
  const rounded = Math.ceil(price * 2) / 2;
  return rounded.toFixed(2);
}

// Display-only icon prefix for addresses (airport ✈️ / hotel 🏨) — never stored in DB
function addressIcon(addr: string): string {
  if (/flughafen|airport|terminal/i.test(addr)) return '✈️ ';
  if (/\b(hotel|hostel|pension|gasthof|gasthaus|motel|resort|novotel|mercure|ibis|marriott|hilton|hyatt)\b/i.test(addr)) return '🏨 ';
  return '';
}

function formatDateTime(dateStr: string): string {
  try {
    return new Date(dateStr).toLocaleString('de-DE', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
  } catch {
    return dateStr;
  }
}

// Admin notification email (always German) — layout in bookingEmailTemplates.ts
export async function sendAdminNotification(booking: BookingNotificationData): Promise<void> {
  const { subject, html } = adminNotificationEmail(booking);
  await sendViaResend({
    from: 'Flughafen-muenchen.TAXI <info@flughafen-muenchen.taxi>',
    to: ADMIN_EMAIL,
    subject,
    html,
  });
}

// Customer confirmation email (DE/EN/TR) — layout in bookingEmailTemplates.ts
export async function sendCustomerConfirmation(booking: BookingNotificationData): Promise<void> {
  const { subject, html } = customerConfirmationEmail(booking);
  await sendViaResend({
    ...senderFields(brandOf(booking)),
    to: customerRecipient(booking.email),
    subject,
    html,
  });
}

async function sendWhatsAppNotification(booking: BookingNotificationData): Promise<void> {
  const formattedDate = formatDateTime(booking.pickup_datetime);
  const lines = [
    `NEUE BUCHUNG ${booking.booking_number}`,
    ...(booking.slot_notes || []).map(n => `ACHTUNG: ${n}`),
    `EUR ${formatPrice(booking.price)} ${booking.trip_type === 'roundtrip' ? '(Hin+Rueck)' : '(Einfach)'}`,
    `Von: ${booking.pickup_address}`,
    `Nach: ${booking.dropoff_address}`,
    `Abfahrt: ${formattedDate}`,
    `${booking.passengers} Pax - ${booking.vehicle_type}`,
    booking.flight_number ? `Flug: ${booking.flight_number}` : '',
    booking.trip_type === 'roundtrip' && hasCustomReturn(booking)
      ? `Rueckfahrt: ${returnLeg(booking).from} -> ${returnLeg(booking).to}${booking.return_flight_number ? ` (Flug ${booking.return_flight_number})` : ''}` : '',
    `Kunde: ${booking.name}`,
    `Tel: ${formatPhoneDisplay(booking.phone)}`,
  ].filter(Boolean).join('%0A');

  await sendAdminWhatsApp(lines);
}

/** WhatsApp to the owner via CallMeBot (free, no Resend quota). `text`: lines joined with %0A. */
export const ADMIN_WHATSAPP = '491774447619';
/** Gibt zurück, ob CallMeBot die Nachricht angenommen hat */
export async function sendAdminWhatsApp(text: string): Promise<boolean> {
  const r = await fetch(
    `https://api.callmebot.com/whatsapp.php?phone=${ADMIN_WHATSAPP}&text=${text}&apikey=4111858`,
    { method: 'GET' }
  );
  return r.ok;
}

// ─── MARKETING EMAIL ──────────────────────────────────────────────────────────

export interface MarketingEmailOptions {
  subject: string;
  content: string;
  buttonText?: string;
  buttonUrl?: string;
  recipientName?: string;
  isHtml?: boolean;  // true = content is raw HTML, false = plain text with markdown
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Convert all non-ASCII characters (emojis, special chars) to HTML numeric entities
// This prevents encoding issues when sending HTML via JSON
export function encodeNonAscii(str: string): string {
  return Array.from(str).map(c => {
    const code = c.codePointAt(0) ?? 0;
    return code > 127 ? `&#${code};` : c;
  }).join('');
}

// Convert plain text content (with simple markdown-like syntax) to HTML
function contentToHtml(content: string): string {
  const lines = content.replace(/\r/g, '').split('\n');
  const blocks: string[] = [];
  let listBuffer: string[] = [];

  const flushList = () => {
    if (listBuffer.length > 0) {
      blocks.push(
        `<ul style="margin:12px 0;padding-left:20px;color:#374151;font-size:15px;line-height:1.7;">${listBuffer
          .map((li) => `<li style="margin:6px 0;">${li}</li>`)
          .join('')}</ul>`
      );
      listBuffer = [];
    }
  };

  const formatInline = (text: string): string => {
    let out = escapeHtml(text);
    // **bold**
    out = out.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    // *italic*
    out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    // [text](url)
    out = out.replace(
      /\[([^\]]+)\]\(([^)]+)\)/g,
      '<a href="$2" style="color:#1a365d;font-weight:bold;text-decoration:underline;">$1</a>'
    );
    return out;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }
    // Heading: # Header
    if (/^#{1,3}\s+/.test(line)) {
      flushList();
      const level = line.match(/^(#{1,3})/)![1].length;
      const text = formatInline(line.replace(/^#{1,3}\s+/, ''));
      const sizes = { 1: 24, 2: 20, 3: 17 } as Record<number, number>;
      blocks.push(
        `<h${level} style="color:#1a365d;font-size:${sizes[level]}px;font-weight:bold;margin:20px 0 10px;border-bottom:2px solid #f6c644;padding-bottom:6px;">${text}</h${level}>`
      );
      continue;
    }
    // List items: - item or * item
    if (/^[-*]\s+/.test(line)) {
      listBuffer.push(formatInline(line.replace(/^[-*]\s+/, '')));
      continue;
    }
    flushList();
    blocks.push(
      `<p style="margin:12px 0;color:#374151;font-size:15px;line-height:1.7;">${formatInline(line)}</p>`
    );
  }
  flushList();
  return blocks.join('\n');
}

export function generateMarketingEmailHtml(opts: MarketingEmailOptions): string {
  const { subject, content, buttonText, buttonUrl, recipientName } = opts;

  // Personalize: replace {isim} / {name} placeholder with recipient name
  let personalizedContent = content;
  if (recipientName) {
    personalizedContent = personalizedContent
      .replace(/\{isim\}/gi, recipientName)
      .replace(/\{name\}/gi, recipientName);
  } else {
    personalizedContent = personalizedContent
      .replace(/\{isim\}/gi, '')
      .replace(/\{name\}/gi, '');
  }

  const bodyHtml = contentToHtml(personalizedContent);

  const ctaHtml =
    buttonText && buttonUrl
      ? `
    <div style="text-align:center;margin:32px 0;">
      <a href="${escapeHtml(buttonUrl)}"
         style="display:inline-block;background:#f6c644;color:#1a365d;padding:14px 32px;border-radius:6px;font-weight:bold;font-size:16px;text-decoration:none;border:2px solid #1a365d;">
        ${escapeHtml(buttonText)}
      </a>
    </div>`
      : '';

  const rawHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#eef2f7;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f7;">
    <tr><td align="center" style="padding:24px 12px;">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 18px rgba(0,0,0,0.08);">
        <!-- Header -->
        <tr><td style="background:#1a365d;padding:28px 32px;text-align:center;">
          <h1 style="margin:0;color:#ffffff;font-size:24px;font-weight:bold;letter-spacing:0.5px;">Flughafen-muenchen.TAXI</h1>
          <p style="margin:8px 0 0;color:#f6c644;font-size:14px;font-weight:600;">Münchner Flughafen Transfer</p>
        </td></tr>
        <!-- Body -->
        <tr><td style="padding:32px;">
          ${bodyHtml}
          ${ctaHtml}
        </td></tr>
        <!-- Contact box -->
        <tr><td style="padding:0 32px 24px;">
          <div style="background:#1a365d;border-radius:8px;padding:18px;text-align:center;">
            <p style="margin:0 0 6px;color:#ffffff;font-size:13px;">Fragen? Wir sind für Sie da:</p>
            <p style="margin:4px 0;"><a href="tel:+4915141620000" style="color:#f6c644;text-decoration:none;font-weight:bold;">📞 +49 151 41620000</a></p>
            <p style="margin:4px 0;"><a href="https://wa.me/4915141620000" style="color:#f6c644;text-decoration:none;font-weight:bold;">💬 WhatsApp</a></p>
            <p style="margin:4px 0;"><a href="mailto:info@flughafen-muenchen.taxi" style="color:#f6c644;text-decoration:none;font-weight:bold;">✉️ info@flughafen-muenchen.taxi</a></p>
          </div>
        </td></tr>
        <!-- Footer -->
        <tr><td style="background:#f9fafb;padding:16px 32px;text-align:center;border-top:1px solid #e5e7eb;">
          <p style="margin:0;color:#9ca3af;font-size:11px;">
            Flughafen-muenchen.TAXI · Eisvogelweg 2, 85356 Freising<br>
            <a href="https://flughafen-muenchen.taxi" style="color:#9ca3af;">flughafen-muenchen.taxi</a>
          </p>
          <p style="margin:8px 0 0;color:#9ca3af;font-size:10px;">
            Sie erhalten diese E-Mail, weil Sie bei uns eine Fahrt gebucht haben.
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  // Encode all non-ASCII characters as HTML entities to prevent encoding issues
  return encodeNonAscii(rawHtml);
}

export interface MarketingRecipient {
  email: string;
  name?: string;
}

export interface MarketingSendResult {
  sent: number;
  failed: number;
  errors: Array<{ email: string; error: string }>;
}

// Send marketing email in bulk via Resend Batch API (max 100 per batch)
export async function sendMarketingEmail(
  recipients: MarketingRecipient[],
  opts: MarketingEmailOptions
): Promise<MarketingSendResult> {
  const resend = new Resend(RESEND_API_KEY);
  const result: MarketingSendResult = { sent: 0, failed: 0, errors: [] };

  // De-duplicate by email (case-insensitive)
  const seen = new Set<string>();
  const unique = recipients.filter((r) => {
    const key = r.email.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const fromAddress = `Flughafen-muenchen.TAXI <${FROM_EMAIL}>`;
  const BATCH_SIZE = 100;

  for (let i = 0; i < unique.length; i += BATCH_SIZE) {
    if (i > 0) await new Promise(r => setTimeout(r, 500));
    const batch = unique.slice(i, i + BATCH_SIZE);
    const payload = batch.map((r) => ({
      from: fromAddress,
      to: r.email,
      subject: opts.subject,
      html: opts.isHtml
        ? encodeNonAscii(opts.content.replace(/\{isim\}/gi, r.name || '').replace(/\{name\}/gi, r.name || ''))
        : generateMarketingEmailHtml({ ...opts, recipientName: r.name }),
    }));

    try {
      const response = await (resend.batch as any).send(payload);
      // Resend batch returns { data: [{ id }, ...] } on success
      if (response?.error) {
        result.failed += batch.length;
        for (const r of batch) {
          result.errors.push({ email: r.email, error: response.error.message || 'Batch error' });
        }
      } else {
        result.sent += batch.length;
      }
    } catch (err: any) {
      // Fallback: send one by one if batch fails (e.g. SDK version doesn't support batch)
      console.warn('Batch send failed, falling back to per-email send:', err?.message);
      for (const r of batch) {
        try {
          await resend.emails.send({
            from: fromAddress,
            to: r.email,
            subject: opts.subject,
            html: opts.isHtml
              ? encodeNonAscii(opts.content.replace(/\{isim\}/gi, r.name || '').replace(/\{name\}/gi, r.name || ''))
              : generateMarketingEmailHtml({ ...opts, recipientName: r.name }),
          });
          result.sent++;
        } catch (sendErr: any) {
          result.failed++;
          result.errors.push({ email: r.email, error: sendErr?.message || 'Send failed' });
        }
      }
    }
  }

  return result;
}

// Cancellation email to customer
// Cancellation mails (customer DE/EN/TR, admin on self-service) — layout in bookingEmailTemplates.ts
export async function sendCancellationEmail(booking: BookingNotificationData): Promise<void> {
  const { subject, html } = customerCancellationEmail(booking);
  await sendViaResend({
    ...senderFields(brandOf(booking)),
    to: customerRecipient(booking.email),
    subject,
    html,
  });
}

export async function sendAdminCancellationEmail(booking: BookingNotificationData, calendar?: { ok: boolean; text: string } | null): Promise<void> {
  const { subject, html } = adminCancellationEmail(booking, 'cancelled', calendar);
  const resend = new Resend(RESEND_API_KEY);
  await resend.emails.send({
    from: 'Flughafen-muenchen.TAXI <info@flughafen-muenchen.taxi>',
    to: ADMIN_EMAIL,
    subject,
    html,
  });
}

// Nacht-Stornierung: Kunde wollte online stornieren, das ist nachts gesperrt — Admin sofort warnen
export async function sendAdminNightCancelRequestEmail(booking: BookingNotificationData): Promise<void> {
  const { subject, html } = adminCancellationEmail(booking, 'night_request');
  const resend = new Resend(RESEND_API_KEY);
  await resend.emails.send({
    from: 'Flughafen-muenchen.TAXI <info@flughafen-muenchen.taxi>',
    to: ADMIN_EMAIL,
    subject,
    html,
  });
}

// Partner-Adressen aus Admin → Preise; leer = keine Mail. Mehrere Adressen mit Komma.
async function settingEmails(key: string): Promise<string[]> {
  const [row] = await query<{ setting_value: string }>('SELECT setting_value FROM settings WHERE setting_key = ?', [key]);
  return String(row?.setting_value ?? '').split(',').map(v => v.trim()).filter(Boolean);
}

// Partner-Vertretung: Admin nicht erreichbar → für die gewählten Stunden ab Start gehen alle
// Buchungs-/Storno-Mails zusätzlich an den Partner (danach automatisch aus)
async function partnerCoverRecipients(): Promise<string[]> {
  const rows = await query<{ setting_key: string; setting_value: string }>(
    "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('partner_cover_start', 'partner_cover_hours')"
  );
  const cfg: Record<string, string> = {};
  for (const r of rows) cfg[r.setting_key] = r.setting_value;
  const start = Number(cfg['partner_cover_start']);
  const hours = Number(cfg['partner_cover_hours'] || 5);
  if (!start || !(Date.now() < start + hours * 3600000)) return [];
  return settingEmails('partner_cover_email');
}

function uniqueEmails(list: string[]): string[] {
  const seen = new Set<string>();
  return list.filter(e => { const k = e.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

// Neue Buchung: Kopie der Admin-Mail an den Partner — bei Nachtbuchung (Nacht-Bestätigung)
// und/oder solange die Partner-Vertretung läuft; jede Adresse nur einmal
export async function sendPartnerBookingCopy(booking: BookingNotificationData): Promise<void> {
  const to = uniqueEmails([
    ...(booking.night_confirm ? await settingEmails('night_confirm_partner_email') : []),
    ...await partnerCoverRecipients(),
  ]);
  if (!to.length) return;
  const { subject, html } = adminNotificationEmail(booking);
  await sendViaResend({ from: 'Flughafen-muenchen.TAXI <info@flughafen-muenchen.taxi>', to, subject, html });
}

// Storno: nachts gesperrte Online-Storno-Anfrage (Nacht-Stornierung) bzw. normales Online-Storno
// (nur Partner-Vertretung) — gleiche Mail wie an den Admin
export async function sendPartnerCancelCopy(booking: BookingNotificationData, variant?: 'night_request'): Promise<void> {
  const to = uniqueEmails([
    ...(variant === 'night_request' ? await settingEmails('night_cancel_partner_email') : []),
    ...await partnerCoverRecipients(),
  ]);
  if (!to.length) return;
  const { subject, html } = variant ? adminCancellationEmail(booking, variant) : adminCancellationEmail(booking);
  await sendViaResend({ from: 'Flughafen-muenchen.TAXI <info@flughafen-muenchen.taxi>', to, subject, html });
}

// Buchung geändert (Kunde über „Buchung verwalten“ — routes/bookings.ts /manage/update):
// Bestätigung an den Kunden, Info an den Admin (Mail + WhatsApp) und — solange die
// Partner-Vertretung läuft — Kopie der Admin-Mail an den Partner. Kunde/Admin-Mail/WhatsApp
// sind in Admin → Preise einzeln schaltbar (booking_edit_customer_mail / _admin_mail / _admin_whatsapp).
export async function sendBookingChangeNotifications(booking: BookingNotificationData, changes: BookingChanges): Promise<void> {
  const rows = await query<{ setting_key: string; setting_value: string }>(
    "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('booking_edit_customer_mail', 'booking_edit_admin_mail', 'booking_edit_admin_whatsapp')"
  );
  const cfg: Record<string, string> = {};
  for (const r of rows) cfg[r.setting_key] = r.setting_value;
  const on = (key: string) => (cfg[key] ?? '1') === '1';
  const from = 'Flughafen-muenchen.TAXI <info@flughafen-muenchen.taxi>';

  const tasks: Array<[string, () => Promise<void>]> = [];
  if (on('booking_edit_customer_mail') && booking.email) {
    const { subject, html } = customerChangeEmail(booking, changes);
    tasks.push(['Customer change mail', () => sendViaResend({ ...senderFields(brandOf(booking)), to: customerRecipient(booking.email), subject, html })]);
  }
  const adminMail = adminChangeEmail(booking, changes);
  if (on('booking_edit_admin_mail')) {
    tasks.push(['Admin change mail', () => sendViaResend({ from, to: ADMIN_EMAIL, subject: adminMail.subject, html: adminMail.html })]);
  }
  const partners = uniqueEmails(await partnerCoverRecipients());
  if (partners.length) {
    tasks.push(['Partner change mail', () => sendViaResend({ from, to: partners, subject: adminMail.subject, html: adminMail.html })]);
  }
  if (on('booking_edit_admin_whatsapp')) {
    const lines = [
      `BUCHUNG GEAENDERT ${booking.booking_number}`,
      changes.pickup ? `Abfahrt: ${formatDateTime(changes.pickup.from)} -> ${formatDateTime(changes.pickup.to)}` : `Abfahrt: ${formatDateTime(booking.pickup_datetime)}`,
      changes.passengers ? `Pax: ${changes.passengers.from} -> ${changes.passengers.to}` : '',
      changes.luggage ? `Koffer: ${changes.luggage.from} -> ${changes.luggage.to}` : '',
      `Kunde: ${booking.name}`,
      `Tel: ${formatPhoneDisplay(booking.phone)}`,
    ].filter(Boolean).map(encodeURIComponent).join('%0A');
    tasks.push(['WhatsApp (CallMeBot)', async () => { await sendAdminWhatsApp(lines); }]);
  }

  const results = await Promise.allSettled(tasks.map(([, send]) => send()));
  results.forEach((r, i) => {
    if (r.status === 'rejected') console.error(`Failed to send ${tasks[i][0]}:`, r.reason);
    else console.log(`${tasks[i][0]} sent successfully`);
  });
}

export async function sendReminderEmail(booking: BookingNotificationData): Promise<void> {
  const lang = ['de', 'en', 'tr'].includes(booking.language) ? booking.language : 'de';
  // Marke der Buchung (services/mailBrand.ts): fmt-Buchungen in Farben/Namen von flughafen-muenchen-taxi.de
  const br = brandOf(booking);
  const fmt = br.key !== 'main';
  const light = !!br.topHtml; // taxifreising.de: heller Kopf mit Logo
  const NAVY = fmt ? br.colors.navy : '#1a365d';
  const GOLD = fmt ? br.colors.gold : '#f6c644';
  const NAME = fmt ? br.name : 'Flughafen-muenchen.TAXI';
  // Havalimanı ABHOLUNG: müşteri havalimanından alınıyor (pickup_address'te Flughafen var)
  const pickupIsAirport = /flughafen|airport|muc|terminal/i.test(booking.pickup_address || '');
  const hasFlightNumber = !!(booking.flight_number && booking.flight_number.trim());
  const isAirport = hasFlightNumber; // genel airport trip (uçuş no varsa)
  const showFlightTracking = hasFlightNumber && pickupIsAirport; // tracking notu sadece abholung'da

  const pickupDate = new Date(booking.pickup_datetime);
  const pickupTime = pickupDate.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const pickupDateStr = pickupDate.toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
  const pickupDateStrEN = pickupDate.toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
  const pickupDateStrTR = pickupDate.toLocaleDateString('tr-TR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });

  const vehicleLabels: Record<string, Record<string, string>> = {
    de: { kombi: 'Kombi (bis 4 Pers.)', van: 'Van (bis 7 Pers.)', grossraumtaxi: 'Großraumtaxi (bis 8 Pers.)' },
    en: { kombi: 'Kombi (up to 4 pax)', van: 'Van (up to 7 pax)', grossraumtaxi: 'Minivan (up to 8 pax)' },
    tr: { kombi: 'Kombi (4 kişiye kadar)', van: 'Van (7 kişiye kadar)', grossraumtaxi: 'Büyük Araç (8 kişiye kadar)' },
  };
  const vehicleLabel = vehicleLabels[lang]?.[booking.vehicle_type] || booking.vehicle_type;

  const flightRow = (isAirport && booking.flight_number)
    ? `<tr><td style="padding:6px 0;color:#666;width:40%;">${lang === 'de' ? 'Flugnummer' : lang === 'en' ? 'Flight Number' : 'Uçuş No'}</td><td style="padding:6px 0;color:#333;font-weight:bold;">${booking.flight_number}</td></tr>`
    : '';

  const noteDE = showFlightTracking
    ? `✈️ <strong>Flugstatus-Tracking:</strong><br>Wir beobachten Ihren Flugstatus in Echtzeit. Auch bei Verspätungen wird Ihr Fahrer angepasst. Bitte halten Sie Ihr Telefon erreichbar.`
    : `📋 <strong>Bitte beachten:</strong><br>Ihr Fahrer wird Sie pünktlich am vereinbarten Treffpunkt abholen. Bitte halten Sie Ihr Telefon erreichbar.`;

  const noteEN = showFlightTracking
    ? `✈️ <strong>Live Flight Tracking:</strong><br>We monitor your flight status in real time. Even if your flight is delayed, your driver will adjust accordingly. Please keep your phone reachable.`
    : `📋 <strong>Please note:</strong><br>Your driver will pick you up punctually at the agreed location. Please keep your phone reachable.`;

  const noteTR = showFlightTracking
    ? `✈️ <strong>Uçuş Takibi:</strong><br>Uçuşunuzu gerçek zamanlı takip ediyoruz. Gecikme durumunda sürücümüz buna göre ayarlama yapar. Lütfen telefonunuzu açık tutun.`
    : `📋 <strong>Lütfen dikkat:</strong><br>Sürücümüz sizi belirlenen noktada tam zamanında karşılayacak. Lütfen telefonunuzu açık tutun.`;

  const detailsTable = (labels: { bn: string; date: string; time: string; pickup: string; drop: string; vehicle: string; pax: string; price: string }, note: string, dateStr: string) => `
    <div style="background:#f0f4f8;border-left:4px solid ${GOLD};border-radius:6px;padding:20px;margin:20px 0;">
      <h2 style="color:${NAVY};font-size:16px;margin:0 0 15px;">🚕 ${lang === 'de' ? 'Fahrtdetails' : lang === 'en' ? 'Trip Details' : 'Transfer Detayları'}</h2>
      <table style="width:100%;border-collapse:collapse;font-size:14px;">
        <tr><td style="padding:6px 0;color:#666;width:40%;">${labels.bn}</td><td style="padding:6px 0;color:${NAVY};font-weight:bold;">${booking.booking_number}</td></tr>
        <tr><td style="padding:6px 0;color:#666;">${labels.date}</td><td style="padding:6px 0;color:#333;">${dateStr}</td></tr>
        <tr><td style="padding:6px 0;color:#666;">${labels.time}</td><td style="padding:6px 0;color:${NAVY};font-weight:bold;">${pickupTime} Uhr</td></tr>
        <tr><td style="padding:6px 0;color:#666;">${labels.pickup}</td><td style="padding:6px 0;color:#333;">${addressIcon(booking.pickup_address)}${booking.pickup_address}</td></tr>
        <tr><td style="padding:6px 0;color:#666;">${labels.drop}</td><td style="padding:6px 0;color:#333;">${addressIcon(booking.dropoff_address)}${booking.dropoff_address}</td></tr>
        ${flightRow}
        <tr><td style="padding:6px 0;color:#666;">${labels.vehicle}</td><td style="padding:6px 0;color:#333;">${vehicleLabel}</td></tr>
        <tr><td style="padding:6px 0;color:#666;">${labels.pax}</td><td style="padding:6px 0;color:#333;">${booking.passengers}</td></tr>
        <tr><td style="padding:6px 0;color:#666;">${labels.price}</td><td style="padding:6px 0;color:${NAVY};font-weight:bold;">€${formatPrice(booking.price)}</td></tr>
      </table>
    </div>
    <div style="background:#fff8e1;border:1px solid ${GOLD};border-radius:6px;padding:15px;margin:20px 0;">
      <p style="margin:0;font-size:14px;color:#555;">${note}</p>
    </div>`;

  const contact = `
    <p style="font-size:14px;color:#555;">
      📞 <a href="tel:+4915141620000" style="color:${NAVY};">+49 151 41620000</a><br>
      💬 WhatsApp: <a href="https://wa.me/4915141620000" style="color:${NAVY};">+49 151 41620000</a><br>
      ✉️ <a href="mailto:${br.mail}" style="color:${NAVY};">${br.mail}</a>
    </p>`;

  const footer = `
    <div style="background:${NAVY};padding:20px;text-align:center;">
      <p style="color:#aaa;font-size:12px;margin:0;">© ${new Date().getFullYear()} ${NAME} · <a href="${br.site}" style="color:${GOLD};">${br.siteLabel}</a></p>
    </div>`;

  const headerSubtitle = br.key === 'tf' ? '' : lang === 'de'
    ? 'Ihr zuverlässiger Flughafentransfer'
    : lang === 'en' ? 'Your reliable airport transfer'
    : 'Güvenilir havalimanı transferiniz';

  let subject: string;
  let bodyHtml: string;

  if (lang === 'de') {
    subject = `Erinnerung: Ihre Fahrt morgen – ${booking.booking_number}`;
    bodyHtml = `
      <p style="font-size:16px;color:#333;">Guten Tag, <strong>${booking.name}</strong>,</p>
      <p style="font-size:15px;color:#555;line-height:1.6;">wir möchten Sie an Ihre ${isAirport ? 'Flughafen-Fahrt' : 'Fahrt'} <strong>morgen</strong> erinnern. Wir freuen uns, Sie pünktlich zu Ihrem Ziel zu bringen.</p>
      ${detailsTable({ bn: 'Buchungsnummer', date: 'Datum', time: 'Abfahrtszeit', pickup: 'Abholadresse', drop: 'Zieladresse', vehicle: 'Fahrzeug', pax: 'Passagiere', price: 'Gesamtpreis' }, noteDE, pickupDateStr)}
      ${contact}
      <p style="font-size:14px;color:#555;margin-top:25px;">Wir wünschen Ihnen eine angenehme Fahrt!<br><br>Mit freundlichen Grüßen,<br><strong>Ihr ${NAME} Team</strong></p>`;
  } else if (lang === 'en') {
    subject = `Reminder: Your transfer tomorrow – ${booking.booking_number}`;
    bodyHtml = `
      <p style="font-size:16px;color:#333;">Dear <strong>${booking.name}</strong>,</p>
      <p style="font-size:15px;color:#555;line-height:1.6;">This is a friendly reminder about your ${isAirport ? 'airport transfer' : 'transfer'} <strong>tomorrow</strong>. We look forward to getting you there on time.</p>
      ${detailsTable({ bn: 'Booking Number', date: 'Date', time: 'Pickup Time', pickup: 'Pickup Address', drop: 'Destination', vehicle: 'Vehicle', pax: 'Passengers', price: 'Total Price' }, noteEN, pickupDateStrEN)}
      ${contact}
      <p style="font-size:14px;color:#555;margin-top:25px;">We wish you a pleasant journey!<br><br>Kind regards,<br><strong>Your ${NAME} Team</strong></p>`;
  } else {
    subject = `Hatırlatma: Yarınki transferiniz – ${booking.booking_number}`;
    bodyHtml = `
      <p style="font-size:16px;color:#333;">Sayın <strong>${booking.name}</strong>,</p>
      <p style="font-size:15px;color:#555;line-height:1.6;"><strong>Yarınki</strong> ${isAirport ? 'havalimanı transferinizi' : 'transferinizi'} hatırlatmak istedik. Sizi zamanında ve konforlu şekilde hedefinize ulaştırmaktan mutluluk duyacağız.</p>
      ${detailsTable({ bn: 'Rezervasyon No', date: 'Tarih', time: 'Alış Saati', pickup: 'Alış Adresi', drop: 'Varış Adresi', vehicle: 'Araç', pax: 'Yolcu Sayısı', price: 'Toplam Tutar' }, noteTR, pickupDateStrTR)}
      ${contact}
      <p style="font-size:14px;color:#555;margin-top:25px;">İyi yolculuklar dileriz!<br><br>Saygılarımızla,<br><strong>${NAME} Ekibi</strong></p>`;
  }

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:${fmt ? br.font : 'Arial,sans-serif'};background:${fmt ? br.pageBg : '#f4f4f4'};margin:0;padding:0;">
  <div style="max-width:600px;margin:30px auto;background:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.1);">
    <div style="background:${light ? '#ffffff' : NAVY};padding:${light ? '20px' : '30px'};text-align:center;${light ? `border-bottom:6px solid ${GOLD};` : ''}">
      ${fmt ? `<table align="center" cellpadding="0" cellspacing="0" style="margin:0 auto"><tr><td>${br.logoHtml}</td></tr></table>` : `<h1 style="color:${GOLD};margin:0;font-size:22px;">Flughafen-muenchen.TAXI</h1>`}
      ${headerSubtitle ? `<p style="color:#ffffff;margin:8px 0 0;font-size:14px;">${headerSubtitle}</p>` : ''}
    </div>
    <div style="padding:30px;">
      ${bodyHtml}
    </div>
    ${footer}
  </div>
</body>
</html>`;

  await sendViaResend({
    ...senderFields(br),
    to: customerRecipient(booking.email),
    ...polishMail(br, { subject, html }),
  });
}

export async function sendAllNotifications(booking: BookingNotificationData, bookingId?: number): Promise<void> {
  const results = await Promise.allSettled([
    sendAdminNotification(booking),
    sendCustomerConfirmation(booking),
    sendWhatsAppNotification(booking),
  ]);

  results.forEach((result, index) => {
    const names = ['Admin Email', 'Customer Email', 'WhatsApp (CallMeBot)'];
    if (result.status === 'rejected') {
      console.error(`Failed to send ${names[index]}:`, result.reason);
    } else {
      console.log(`${names[index]} sent successfully`);
    }
  });

  // Zustellstatus merken — services/mailRetry.ts sendet Fehlendes nach
  if (bookingId) {
    const [admin, customer] = results;
    await markBookingMails(bookingId, admin.status === 'fulfilled', customer.status === 'fulfilled',
      [admin, customer].map((r) => (r.status === 'rejected' ? String((r.reason as any)?.message || r.reason) : '')).filter(Boolean).join(' | '))
      .catch((e) => console.error('Mail status update failed:', e));
  }
}

/** Buchungsmails: Versandstatus in bookings (mail_admin_sent_at / mail_customer_sent_at / mail_attempts). */
export async function markBookingMails(bookingId: number, adminOk: boolean, customerOk: boolean, error: string): Promise<void> {
  await run(
    `UPDATE bookings SET
       mail_admin_sent_at = IF(?, COALESCE(mail_admin_sent_at, NOW()), mail_admin_sent_at),
       mail_customer_sent_at = IF(?, COALESCE(mail_customer_sent_at, NOW()), mail_customer_sent_at),
       mail_attempts = COALESCE(mail_attempts, 0) + 1,
       mail_last_error = ?
     WHERE id = ?`,
    [adminOk ? 1 : 0, customerOk ? 1 : 0, error ? error.slice(0, 255) : null, bookingId]
  );
}
