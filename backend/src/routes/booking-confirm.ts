// "✓ Endgültig bestätigen" from the admin's new-booking mail. GET only shows the booking
// and a button — mail scanners (Outlook Safe Links, Gmail) open links on their own, so the
// customer mail is sent only by the POST from that button.
import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { query } from '../db';
import { verifyBookingConfirmToken } from '../utils/bookingConfirmToken';
import { sendFinalConfirmation } from '../services/bookingConfirmed';
import { stopLegs } from '../utils/stopLeg';
import { returnLeg } from '../utils/returnLeg';
import { formatPhoneDisplay } from '../utils/phone';
import { brandOf } from '../services/mailBrand';

const router = Router();

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const fmtWall = (s: unknown) => {
  const v = String(s || '').replace(' ', 'T');
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]} · ${m[4]}:${m[5]} Uhr` : v;
};
const fmtDt = (d: unknown) => {
  const x = d instanceof Date ? d : new Date(String(d));
  return isNaN(x.getTime()) ? '' : x.toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

function page(title: string, body: string): string {
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>
<style>
  body{margin:0;background:#eef1f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827}
  .wrap{max-width:460px;margin:0 auto;padding:20px 14px}
  .card{background:#fff;border-radius:18px;overflow:hidden;border:1px solid #e5e7eb}
  .head{background:#10223c;color:#fff;padding:18px 20px}
  .head small{color:#e3b33f;font-weight:700;letter-spacing:.06em;text-transform:uppercase;font-size:11px}
  .head h1{margin:6px 0 0;font-size:20px}
  .body{padding:18px 20px}
  .row{margin-bottom:12px}.row b{display:block;font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:.05em;font-weight:600}
  .row span{font-size:15px}
  .btn{display:block;width:100%;box-sizing:border-box;padding:15px;border:0;border-radius:12px;font-size:16px;font-weight:700;cursor:pointer;text-align:center;text-decoration:none}
  .go{background:#10b981;color:#fff}.alt{background:#fff;color:#10223c;border:1px solid #d1d5db;margin-top:10px}
  .note{font-size:13px;color:#6b7280;margin-top:10px;line-height:1.5}
  .ok{background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;border-radius:12px;padding:12px 14px;font-size:14px;line-height:1.5;margin-bottom:14px}
  .warn{background:#fffbeb;border:1px solid #fcd34d;color:#92400e;border-radius:12px;padding:12px 14px;font-size:14px;line-height:1.5;margin-bottom:14px}
  .copy{margin-top:18px;padding-top:16px;border-top:1px solid #e5e7eb}
  .copy b{display:block;font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:.05em;font-weight:600;margin-bottom:6px}
  .copy textarea{width:100%;box-sizing:border-box;border:1px solid #d1d5db;border-radius:12px;padding:12px;font:14px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;background:#f9fafb;resize:vertical}
  .err{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:12px;padding:12px 14px;font-size:14px;line-height:1.5;margin-bottom:14px}
</style></head><body><div class="wrap"><div class="card">${body}</div></div></body></html>`;
}

async function loadBooking(bn: string): Promise<any | null> {
  const [b] = await query<any>(
    `SELECT booking_number, name, email, phone, pickup_address, dropoff_address, pickup_datetime, return_datetime,
            trip_type, price, status, language, confirmed_email_sent_at,
            flight_number, flight_info, return_flight_number, return_pickup_address, return_dropoff_address,
            zwischenstopp_address, zwischenstopp_leg, vehicle_type, passengers, luggage_count, pickup_sign,
            payment_method, child_seat, site, notes
       FROM bookings WHERE booking_number = ?`, [bn]);
  return b || null;
}

// Fertiger Bestätigungstext zum Kopieren (WhatsApp / eigene Mail) in der Sprache des Kunden.
type WaLang = 'de' | 'en' | 'tr';
const WA: Record<WaLang, Record<string, string>> = {
  de: {
    title: 'Buchungsbestätigung', hello: 'Guten Tag', intro: 'vielen Dank für Ihre Buchung. Hiermit bestätigen wir diese wie folgt.',
    bookingNo: 'Buchungsnummer', depart: 'Abfahrt am', ret: 'Rückfahrt am', pickup: 'Abholung', stop: 'Zwischenstopp', dropoff: 'Ziel',
    flight: 'Flugnummer', arrival: 'Ankunft', vehicle: 'Fahrzeug', pax: 'Passagiere', luggage: 'Gepäck', pieces: 'Stück',
    child: 'Kindersitz', yes: 'Ja', sign: 'Abholschild', phone: 'Telefon', price: 'Fahrpreis', payment: 'Zahlungsart', time: 'Uhr',
    outro: 'Wir stehen Ihnen bei Rückfragen jederzeit gerne zur Verfügung.', regards: 'Mit freundlichen Grüßen', tel: 'Tel.',
    kombi: 'Kombi', van: 'Van', grossraumtaxi: 'Großraumtaxi',
    cash: 'Bargeld', card: 'Kreditkarte', rechnung: 'Auf Rechnung', ueberweisung: 'Überweisung',
  },
  en: {
    title: 'Booking confirmation', hello: 'Dear', intro: 'thank you for your booking. We hereby confirm it as follows.',
    bookingNo: 'Booking number', depart: 'Departure', ret: 'Return', pickup: 'Pickup', stop: 'Stop', dropoff: 'Destination',
    flight: 'Flight number', arrival: 'Arrival', vehicle: 'Vehicle', pax: 'Passengers', luggage: 'Luggage', pieces: 'pcs',
    child: 'Child seat', yes: 'Yes', sign: 'Name sign', phone: 'Phone', price: 'Fare', payment: 'Payment', time: '',
    outro: 'Please do not hesitate to contact us if you have any questions.', regards: 'Kind regards', tel: 'Phone',
    kombi: 'Estate car', van: 'Van', grossraumtaxi: 'Large taxi',
    cash: 'Cash', card: 'Credit card', rechnung: 'By invoice', ueberweisung: 'Bank transfer',
  },
  tr: {
    title: 'Rezervasyon onayı', hello: 'Merhaba', intro: 'rezervasyonunuz için teşekkür ederiz. Rezervasyonunuzu aşağıdaki şekilde onaylıyoruz.',
    bookingNo: 'Rezervasyon numarası', depart: 'Hareket', ret: 'Dönüş', pickup: 'Alış', stop: 'Ara durak', dropoff: 'Varış',
    flight: 'Uçuş numarası', arrival: 'Varış', vehicle: 'Araç', pax: 'Yolcu', luggage: 'Bagaj', pieces: 'adet',
    child: 'Çocuk koltuğu', yes: 'Evet', sign: 'Karşılama tabelası', phone: 'Telefon', price: 'Ücret', payment: 'Ödeme şekli', time: '',
    outro: 'Sorularınız için her zaman bize ulaşabilirsiniz.', regards: 'Saygılarımızla', tel: 'Tel.',
    kombi: 'Kombi', van: 'Van', grossraumtaxi: 'Büyük taksi',
    cash: 'Nakit', card: 'Kredi kartı', rechnung: 'Faturalı', ueberweisung: 'Havale',
  },
};
const stripCountry = (a: unknown) => String(a || '').replace(/,\s*(Deutschland|Germany|Almanya)\s*$/i, '');

function whatsappText(b: any): string {
  const lang: WaLang = (['de', 'en', 'tr'].includes(b.language) ? b.language : 'de') as WaLang;
  const t = WA[lang];
  const when = (s: unknown) => {
    const m = String(s || '').replace(' ', 'T').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    return m ? `${m[3]}.${m[2]}.${m[1]}, ${m[4]}:${m[5]}${t.time ? ` ${t.time}` : ''}` : String(s || '');
  };
  const flightInfo = (s: unknown) => String(s || '').replace(/\bAnkunft\b/g, t.arrival);
  const legs = stopLegs(b);
  const back = b.trip_type === 'roundtrip' && b.return_datetime ? returnLeg(b) : null;
  const pay = b.payment_method === 'invoice' ? 'rechnung' : b.payment_method;
  const L: string[] = [];
  L.push(`${t.title} ${b.booking_number}`, '');
  L.push(`${t.hello} ${String(b.name || '').trim()},`, '');
  L.push(t.intro, '');
  L.push(`${t.bookingNo}: ${b.booking_number}`, '');
  L.push(`${t.depart}: ${when(b.pickup_datetime)}`);
  L.push(`${t.pickup}: ${stripCountry(b.pickup_address)}`);
  if (legs.hin && b.zwischenstopp_address) L.push(`${t.stop}: ${stripCountry(b.zwischenstopp_address)}`);
  L.push(`${t.dropoff}: ${stripCountry(b.dropoff_address)}`);
  if (b.flight_number) L.push(`${t.flight}: ${b.flight_number}${b.flight_info ? ` · ${flightInfo(b.flight_info)}` : ''}`);
  if (back) {
    L.push('', `${t.ret}: ${when(b.return_datetime)}`);
    L.push(`${t.pickup}: ${stripCountry(back.from)}`);
    if (legs.rueck && b.zwischenstopp_address) L.push(`${t.stop}: ${stripCountry(b.zwischenstopp_address)}`);
    L.push(`${t.dropoff}: ${stripCountry(back.to)}`);
    if (back.flight) L.push(`${t.flight}: ${back.flight}`);
    L.push('');
  }
  L.push(`${t.vehicle}: ${t[b.vehicle_type] || b.vehicle_type || t.kombi}`);
  if (b.passengers) L.push(`${t.pax}: ${b.passengers}`);
  if (b.luggage_count != null && b.luggage_count !== '') L.push(`${t.luggage}: ${b.luggage_count} ${t.pieces}`);
  if (Number(b.child_seat) > 0) L.push(`${t.child}: ${t.yes}`);
  if (b.pickup_sign) L.push(`${t.sign}: ${b.pickup_sign}`);
  if (b.phone) L.push(`${t.phone}: ${formatPhoneDisplay(b.phone)}`);
  L.push(`${t.price}: ${Number(b.price || 0).toFixed(2).replace('.', ',')} €`);
  L.push(`${t.payment}: ${t[pay] || t.cash}`, '');
  L.push(t.outro, '');
  L.push(t.regards, '');
  const tf = brandOf(b).key === 'tf'; // Buchung von taxifreising.de
  L.push(tf ? 'Taxi Freising' : 'Flughafen München Taxi', 'Eisvogelweg 2, 85356 Freising', `${t.tel}: +49 151 41620000`, 'WhatsApp: +49 151 41620000',
    tf ? 'www.taxifreising.de' : 'www.flughafen-muenchen.taxi', 'info@flughafen-muenchen.taxi');
  return L.join('\n');
}

function copyBox(res: Response, b: any): string {
  // helmet blockt Inline-Skripte — nur dieses eine Skript per Nonce erlauben.
  const nonce = crypto.randomBytes(16).toString('base64');
  res.set('Content-Security-Policy', `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'`);
  return `
    <div class="copy">
      <b>Text für WhatsApp · ${esc(String(b.language || 'de').toUpperCase())}</b>
      <textarea id="watxt" readonly rows="14">${esc(whatsappText(b))}</textarea>
      <button class="btn alt" type="button" id="wacopy">📋 Text kopieren</button>
    </div>
    <script nonce="${nonce}">
      document.getElementById('wacopy').onclick = function () {
        var t = document.getElementById('watxt'), btn = this;
        var done = function () { btn.textContent = '✓ Kopiert'; setTimeout(function () { btn.textContent = '📋 Text kopieren'; }, 2000); };
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t.value).then(done, function () { t.select(); document.execCommand('copy'); done(); });
        else { t.focus(); t.select(); t.setSelectionRange(0, 99999); document.execCommand('copy'); done(); }
      };
    </script>`;
}

function summary(b: any): string {
  return `
    <div class="row"><b>Kunde</b><span>${esc(b.name)} · ${esc(b.email || 'keine E-Mail')}</span></div>
    <div class="row"><b>Abholung</b><span>${esc(fmtWall(b.pickup_datetime))}${b.trip_type === 'roundtrip' && b.return_datetime ? `<br>Rückfahrt: ${esc(fmtWall(b.return_datetime))}` : ''}</span></div>
    <div class="row"><b>Strecke</b><span>${esc(b.pickup_address)}<br>→ ${esc(b.dropoff_address)}</span></div>
    <div class="row"><b>Preis</b><span>${Number(b.price || 0).toFixed(2).replace('.', ',')} € · Sprache ${esc(String(b.language || 'de').toUpperCase())}</span></div>`;
}

function head(b: any, title: string): string {
  const tf = !!b && brandOf(b).key === 'tf';
  return `${tf ? '<div style="height:10px;background:repeating-linear-gradient(90deg,#FFCC00 0 10px,#122B40 10px 20px)"></div>' : ''}<div class="head"${tf ? ' style="background:#122B40"' : ''}><small${tf ? ' style="color:#FFCC00"' : ''}>${esc(b?.booking_number || 'Buchung')}${tf ? ' · TaxiFreising.de' : ''}</small><h1>${esc(title)}</h1></div>`;
}

// GET /api/booking-confirm/:token — booking + confirm button
router.get('/:token', async (req: Request, res: Response) => {
  try { await showPage(req, res); } catch (e: any) { fail(res, e); }
});

// Express 4 does not catch rejected async handlers — an error here would crash the process.
function fail(res: Response, e: any) {
  console.error('[booking-confirm]', e?.message || e);
  if (!res.headersSent) res.status(500).send(page('Fehler', `<div class="body"><div class="err">Technischer Fehler — bitte im Admin bestätigen.</div></div>`));
}

async function showPage(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  const bn = verifyBookingConfirmToken(req.params.token);
  const b = bn ? await loadBooking(bn) : null;
  if (!b) { res.status(404).send(page('Link ungültig', `<div class="body"><div class="err">Dieser Link ist ungültig oder abgelaufen. Bitte im Admin bestätigen.</div></div>`)); return; }

  let state = '';
  let form = `<form method="post"><button class="btn go" type="submit">✓ Jetzt verbindlich bestätigen &amp; Kunden informieren</button></form>
    <div class="note">Der Kunde erhält die Mail „Buchung verbindlich bestätigt“ in seiner Sprache.</div>`;
  if (b.status === 'cancelled') {
    state = `<div class="err">Diese Buchung ist storniert — es wird keine Bestätigung gesendet.</div>`;
    form = '';
  } else if (!b.email) {
    state = `<div class="err">Für diese Buchung ist keine E-Mail-Adresse hinterlegt.</div>`;
    form = '';
  } else if (b.confirmed_email_sent_at) {
    state = `<div class="ok">✓ Bestätigung wurde bereits am ${esc(fmtDt(b.confirmed_email_sent_at))} an ${esc(b.email)} gesendet.</div>`;
    form = `<form method="post"><input type="hidden" name="force" value="1"><button class="btn alt" type="submit">Erneut senden</button></form>`;
  }
  res.send(page('Buchung bestätigen', `${head(b, 'Buchung endgültig bestätigen')}<div class="body">${state}${summary(b)}${form}${b.status === 'cancelled' ? '' : copyBox(res, b)}</div>`));
}

// POST /api/booking-confirm/:token — actually confirms and mails the customer
router.post('/:token', async (req: Request, res: Response) => {
  try { await confirmNow(req, res); } catch (e: any) { fail(res, e); }
});

async function confirmNow(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  const bn = verifyBookingConfirmToken(req.params.token);
  if (!bn) { res.status(404).send(page('Link ungültig', `<div class="body"><div class="err">Dieser Link ist ungültig oder abgelaufen.</div></div>`)); return; }
  const force = String((req.body && req.body.force) || '') === '1';
  const r = await sendFinalConfirmation({ bookingNumber: bn }, { force, by: 'mail-link' });
  const b = await loadBooking(bn);
  let msg: string;
  if (r.ok) msg = `<div class="ok">✓ Bestätigt. Die Mail „Buchung verbindlich bestätigt“ ist an <b>${esc(r.to)}</b> gegangen.</div>`;
  else if (r.reason === 'already_sent') msg = `<div class="warn">Bereits am ${esc(fmtDt(r.sent_at))} gesendet — nichts erneut verschickt.</div>`;
  else if (r.reason === 'cancelled') msg = `<div class="err">Die Buchung ist storniert — nichts gesendet.</div>`;
  else if (r.reason === 'no_email') msg = `<div class="err">Keine E-Mail-Adresse hinterlegt — nichts gesendet.</div>`;
  else msg = `<div class="err">Senden fehlgeschlagen${r.error ? `: ${esc(r.error)}` : ''}. Bitte im Admin erneut versuchen.</div>`;
  res.send(page(r.ok ? 'Bestätigung gesendet' : 'Buchung bestätigen', `${head(b, r.ok ? 'Bestätigung gesendet' : 'Buchung bestätigen')}<div class="body">${msg}${b ? summary(b) : ''}${b && b.status !== 'cancelled' ? copyBox(res, b) : ''}</div>`));
}

export default router;
