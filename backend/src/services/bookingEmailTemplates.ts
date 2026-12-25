// New design for the booking mails (customer confirmation DE/EN/TR + admin notification).
// Table layout with inline styles — what Gmail, Apple Mail and Outlook render the same way —
// in the site's colours (navy + gold), readable on a phone first.
//
// Same data and the same price rounding as notifications.ts; only the presentation changes.

import type { BookingNotificationData } from './notifications';
import { BOOKING_CANCEL_REASONS, isBookingCancelReason } from './cancelReasons';
import { formatPhoneDisplay } from '../utils/phone';
import { hasCustomReturn, returnLeg } from '../utils/returnLeg';
import { stopLegs } from '../utils/stopLeg';
import { MAIN_BRAND, MailBrand, brandOf, customerNotes, payWish, polishMail } from './mailBrand';

const SITE = 'https://flughafen-muenchen.taxi';
const PHONE = '+49 151 41620000';
const PHONE_LINK = 'tel:+4915141620000';
const WHATSAPP = 'https://wa.me/4915141620000';

// Farben + Marke der gerade gerenderten Mail. Kundenmails einer fmt-Buchung laufen über
// withBrand() mit FMT_BRAND (services/mailBrand.ts); alles andere bleibt bei der Hauptmarke.
// Rendern ist synchron, daher reicht ein Modul-Zustand, der danach zurückgesetzt wird.
let C: MailBrand['colors'] = MAIN_BRAND.colors;
let BR: MailBrand = MAIN_BRAND;
function withBrand<T extends { subject: string; html: string }>(brand: MailBrand, render: () => T): T {
  const prevC = C, prevBR = BR;
  C = brand.colors; BR = brand;
  try { return polishMail(brand, render()); } finally { C = prevC; BR = prevBR; }
}

/** Startseite der Marke (fmt hat keine /en- oder /tr-Seiten). */
const brandHome = (lang: Lang) => BR.key === 'main' ? `${SITE}${lang === 'de' ? '' : `/${lang}`}` : BR.site;

function brandFooter(lang: Lang): string {
  return `${BR.name} · Eisvogelweg 2 · 85356 Freising<br>
    <a href="${brandHome(lang)}" style="color:#9ca3af">${BR.siteLabel}</a>`;
}

type Lang = 'de' | 'en' | 'tr';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

// Same rounding as notifications.ts (up to the next 0.50 €), German number format.
function money(price: number): string {
  const rounded = Math.ceil(price * 2) / 2;
  return `${rounded.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

const WEEKDAYS: Record<Lang, string[]> = {
  de: ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  tr: ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'],
};

/** 'YYYY-MM-DDTHH:mm' (Berlin wall clock) → { day: 'Mi, 07.10.2026', time: '06:30' } */
function when(s: string | undefined, lang: Lang): { day: string; time: string } {
  const v = String(s || '').replace(' ', 'T');
  const d = v.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { day: v, time: '' };
  const wd = WEEKDAYS[lang][new Date(`${d}T12:00:00Z`).getUTCDay()];
  return { day: `${wd}, ${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`, time: v.slice(11, 16) };
}

const isAirport = (a: string) => /flughafen|airport|terminal|\bMUC\b/i.test(a || '');

const VEHICLE: Record<string, { img: string; label: Record<Lang, string> }> = {
  kombi: { img: 'kombi', label: { de: 'Kombi · bis 4 Personen', en: 'Estate car · up to 4 people', tr: 'Kombi · 4 kişiye kadar' } },
  van: { img: 'van', label: { de: 'Van · bis 7 Personen', en: 'Van · up to 7 people', tr: 'Van · 7 kişiye kadar' } },
  grossraumtaxi: { img: 'grossraumtaxi', label: { de: 'Großraumtaxi · bis 8 Personen', en: 'Large taxi · up to 8 people', tr: 'Büyük taksi · 8 kişiye kadar' } },
};

const PAYMENT: Record<string, Record<Lang, string>> = {
  cash: { de: 'Bar beim Fahrer', en: 'Cash to the driver', tr: 'Şoföre nakit' },
  card: { de: 'Kreditkarte', en: 'Credit card', tr: 'Kredi kartı' },
  rechnung: { de: 'Auf Rechnung', en: 'By invoice', tr: 'Faturalı' },
  invoice: { de: 'Auf Rechnung', en: 'By invoice', tr: 'Faturalı' },
  ueberweisung: { de: 'Überweisung', en: 'Bank transfer', tr: 'Havale' },
};
const payLabel = (m: string, l: Lang) => PAYMENT[m]?.[l] || PAYMENT.cash[l];
// Zahlungswunsch von taxifreising.de (Karte / Firmenrechnung statt bar)
const PAY_WISH: Record<'card' | 'invoice', Record<Lang, string>> = {
  card: { de: 'Mit Karte im Fahrzeug', en: 'By card in the vehicle', tr: 'Araçta kartla' },
  invoice: { de: 'Auf Rechnung (Firma)', en: 'By invoice (company)', tr: 'Faturalı (firma)' },
};
const payText = (b: BookingNotificationData, l: Lang) => { const w = payWish(b); return w ? PAY_WISH[w][l] : payLabel(b.payment_method, l); };
const ADMIN_PAY: Record<string, string> = { cash: 'Bar', card: 'Kreditkarte', rechnung: 'Rechnung', invoice: 'Rechnung', ueberweisung: 'Überweisung' };
const adminPay = (m: string) => ADMIN_PAY[m] || 'Bar';

const T: Record<Lang, Record<string, string>> = {
  de: {
    subject: 'Ihre Buchungsanfrage eingegangen', status: 'Ihre Buchungsanfrage eingegangen', hello: 'Hallo',
    intro: 'vielen Dank für Ihre Buchung! Wir haben Ihre Anfrage erhalten und melden uns in Kürze bei Ihnen.',
    bookingNo: 'Buchungsnummer', outbound: 'Hinfahrt', ret: 'Rückfahrt', trip: 'Ihre Fahrt',
    pickup: 'Abholung', stop: 'Zwischenstopp', dropoff: 'Ziel', approx: 'ca.', min: 'Min.',
    price: 'Preis', total: 'Gesamtpreis', oneway: 'Einfache Fahrt', twice: '× 2 (Hin & Rück)',
    rtDiscount: 'Rabatt Hin- & Rückfahrt', approach: 'Anfahrt', bike: 'Fahrrad', base: 'Grundpreis', promo: 'Rabattcode',
    payment: 'Zahlung', cardHint: 'Die Karte wird am Tag vor der Fahrt belastet.', fixed: 'Festpreis — der Preis steht bei der Buchung fest.',
    details: 'Details', passengers: 'Personen', luggage: 'Gepäck', vehicle: 'Fahrzeug', flight: 'Flugnummer',
    pet: 'Haustier', petYes: 'Ja, im Käfig / in der Transportbox', invoice: 'Rechnung an', invoiceHint: 'Die Rechnung (PDF) senden wir Ihnen nach der Fahrt per E-Mail.',
    sign: 'Abholschild', child: 'Kindersitz', childYes: 'Ja, kostenlos', notes: 'Ihre Anmerkungen', pieces: 'Stück',
    next: 'So geht es weiter',
    step1: 'Wir prüfen Ihre Buchung und melden uns bei Rückfragen.',
    step2: 'Am Vortag bekommen Sie eine Erinnerung per E-Mail.',
    stepAirport: 'Abholung am Flughafen: So finden Sie Ihren Fahrer',
    stepHome: 'Bitte seien Sie zur Abholzeit bereit und telefonisch erreichbar.',
    manage: 'Buchung ansehen / stornieren', call: 'Anrufen', write: 'WhatsApp',
    night: 'Nachtbuchung: Bitte rufen Sie uns sicherheitshalber zusätzlich kurz an, damit Ihr Fahrer ganz sicher bereitsteht.',
    questions: 'Fragen? Wir sind rund um die Uhr erreichbar.',
  },
  en: {
    subject: 'Your booking request has been received', status: 'Your booking request has been received', hello: 'Hello',
    intro: 'thank you for your booking! We have received your request and will get back to you shortly.',
    bookingNo: 'Booking number', outbound: 'Outbound', ret: 'Return', trip: 'Your trip',
    pickup: 'Pickup', stop: 'Stop', dropoff: 'Destination', approx: 'approx.', min: 'min',
    price: 'Price', total: 'Total', oneway: 'One way', twice: '× 2 (round trip)',
    rtDiscount: 'Round-trip discount', approach: 'Approach fee', bike: 'Bicycle', base: 'Base price', promo: 'Promo code',
    payment: 'Payment', cardHint: 'Your card is charged the day before the ride.', fixed: 'Fixed price — agreed when you book.',
    details: 'Details', passengers: 'Passengers', luggage: 'Luggage', vehicle: 'Vehicle', flight: 'Flight number',
    pet: 'Pet', petYes: 'Yes, in a cage / carrier', invoice: 'Invoice to', invoiceHint: 'We e-mail you the invoice (PDF) after the ride.',
    sign: 'Name sign', child: 'Child seat', childYes: 'Yes, free of charge', notes: 'Your notes', pieces: 'pcs',
    next: 'What happens next',
    step1: 'We check your booking and get in touch if anything is unclear.',
    step2: 'You get a reminder by e-mail the day before.',
    stepAirport: 'Airport pickup: how to find your driver',
    stepHome: 'Please be ready at the pickup time and reachable by phone.',
    manage: 'View / cancel booking', call: 'Call', write: 'WhatsApp',
    night: 'Night booking: please also give us a quick call, just to be sure your driver is ready.',
    questions: 'Questions? We are available around the clock.',
  },
  tr: {
    subject: 'Rezervasyon talebiniz alındı', status: 'Rezervasyon talebiniz alındı', hello: 'Merhaba',
    intro: 'rezervasyonunuz için teşekkürler! Talebinizi aldık, en kısa sürede size dönüş yapacağız.',
    bookingNo: 'Rezervasyon numarası', outbound: 'Gidiş', ret: 'Dönüş', trip: 'Yolculuğunuz',
    pickup: 'Alış', stop: 'Ara durak', dropoff: 'Varış', approx: 'yakl.', min: 'dk',
    price: 'Fiyat', total: 'Toplam', oneway: 'Tek yön', twice: '× 2 (gidiş-dönüş)',
    rtDiscount: 'Gidiş-dönüş indirimi', approach: 'Yaklaşım ücreti', bike: 'Bisiklet', base: 'Temel fiyat', promo: 'Promosyon kodu',
    payment: 'Ödeme', cardHint: 'Kartınızdan yolculuktan bir gün önce çekilir.', fixed: 'Sabit fiyat — rezervasyonda belirlenir.',
    details: 'Detaylar', passengers: 'Yolcu', luggage: 'Bagaj', vehicle: 'Araç', flight: 'Uçuş numarası',
    pet: 'Evcil hayvan', petYes: 'Evet, kafeste / taşıma kutusunda', invoice: 'Fatura adresi', invoiceHint: 'Faturayı (PDF) yolculuktan sonra e-postayla göndeririz.',
    sign: 'Karşılama tabelası', child: 'Çocuk koltuğu', childYes: 'Evet, ücretsiz', notes: 'Notlarınız', pieces: 'adet',
    next: 'Bundan sonra',
    step1: 'Rezervasyonunuzu kontrol ediyoruz; sorumuz olursa size ulaşırız.',
    step2: 'Yolculuktan bir gün önce e-posta ile hatırlatma alırsınız.',
    stepAirport: 'Havalimanında alış: şoförünüzü nasıl bulursunuz',
    stepHome: 'Lütfen alış saatinde hazır ve telefonla ulaşılabilir olun.',
    manage: 'Rezervasyonu gör / iptal et', call: 'Ara', write: 'WhatsApp',
    night: 'Gece rezervasyonu: Şoförünüzün kesin hazır olması için lütfen bizi ayrıca kısaca arayın.',
    questions: 'Sorularınız mı var? 7/24 ulaşabilirsiniz.',
  },
};

// Second mail ("endgültige Bestätigung"), sent when the admin confirms the booking: same
// layout as the "received" mail, only the header and first step change.
const CONFIRMED: Record<Lang, Record<string, string>> = {
  de: {
    subject: 'Buchung bestätigt', status: 'Buchung verbindlich bestätigt',
    intro: 'Ihre Fahrt ist verbindlich bestätigt — wir sind für Sie eingeplant. Wir freuen uns, Sie zu fahren!',
    step1: 'Ihre Fahrt ist fest eingeplant — Sie müssen nichts weiter tun.',
  },
  en: {
    subject: 'Booking confirmed', status: 'Booking confirmed',
    intro: 'Your ride is confirmed — it is scheduled for you. We look forward to driving you!',
    step1: 'Your ride is firmly scheduled — there is nothing else you need to do.',
  },
  tr: {
    subject: 'Rezervasyon onaylandı', status: 'Rezervasyon kesin olarak onaylandı',
    intro: 'Yolculuğunuz kesin olarak onaylandı — sizin için planlandı. Sizi taşımaktan memnuniyet duyarız!',
    step1: 'Yolculuğunuz kesin olarak planlandı — başka bir şey yapmanıza gerek yok.',
  },
};

const localePath = (lang: Lang, path: string) => `${SITE}${lang === 'de' ? '' : `/${lang}`}${path}`;

// The booking form puts the pet confirmation in front of the customer's notes
// ("🐾 Haustier dabei – … · <notes>"); shown as its own line, the rest stays a note.
function splitPet(notes: string | undefined): { pet: boolean; rest: string } {
  const n = String(notes || '');
  const m = n.match(/^🐾[^·]*(?:·\s*)?/);
  return m ? { pet: true, rest: n.slice(m[0].length).trim() } : { pet: false, rest: n };
}

// ---- building blocks ------------------------------------------------------------------

function button(href: string, label: string, primary = true): string {
  return `<a href="${esc(href)}" style="display:inline-block;margin:4px 6px 4px 0;padding:11px 16px;border-radius:10px;font-size:14px;font-weight:600;text-decoration:none;${
    primary ? `background:${C.navy};color:#fff` : `background:#fff;color:${C.navy};border:1px solid ${C.line}`}">${label}</a>`;
}

function route(b: BookingNotificationData, t: Record<string, string>, reverse = false): string {
  const legs = stopLegs(b);
  const showStop = reverse ? legs.rueck : legs.hin;
  const from = reverse ? returnLeg(b).from : b.pickup_address;
  const to = reverse ? returnLeg(b).to : b.dropoff_address;
  const point = (color: string, label: string, addr: string, last = false) => `
    <tr>
      <td width="22" style="vertical-align:top;padding-top:3px">
        <div style="width:12px;height:12px;border-radius:50%;background:${color};margin:0 auto"></div>
        ${last ? '' : `<div style="width:2px;height:30px;background:${C.line};margin:3px auto 0"></div>`}
      </td>
      <td style="vertical-align:top;padding:0 0 ${last ? 0 : 10}px 8px">
        <div style="font-size:11px;color:${C.muted};text-transform:uppercase;letter-spacing:.05em">${label}</div>
        <div style="font-size:14px;color:${C.text};font-weight:600;line-height:1.35">${isAirport(addr) ? '✈️ ' : ''}${esc(addr)}</div>
      </td>
    </tr>`;
  return `<table width="100%" cellpadding="0" cellspacing="0">
    ${point(C.navy, t.pickup, from)}
    ${showStop && b.zwischenstopp_address ? point('#2563eb', t.stop, b.zwischenstopp_address) : ''}
    ${point(C.gold, t.dropoff, to, true)}
  </table>`;
}

// Rückfahrt mit anderer Adresse oder mit eigenem Zwischenstopp: zweite Strecke unter der Hinfahrt
// (sonst reicht die eine Route)
function returnRoute(b: BookingNotificationData, t: Record<string, string>): string {
  if (b.trip_type !== 'roundtrip' || (!hasCustomReturn(b) && !stopLegs(b).rueck)) return '';
  return `<div style="font-size:11px;color:${C.muted};text-transform:uppercase;letter-spacing:.05em;margin:14px 0 8px;font-weight:700">⇄ ${t.ret}</div>
    ${route(b, t, true)}`;
}

function infoRows(rows: Array<[string, string] | null>): string {
  return `<table width="100%" cellpadding="0" cellspacing="0" style="font-size:14px">${
    rows.filter((r): r is [string, string] => !!r).map(([k, v]) => `
      <tr>
        <td style="padding:8px 0;border-bottom:1px solid ${C.line};color:${C.muted};vertical-align:top">${k}</td>
        <td style="padding:8px 0 8px 12px;border-bottom:1px solid ${C.line};color:${C.text};font-weight:600;text-align:right;vertical-align:top">${v}</td>
      </tr>`).join('')
  }</table>`;
}

function card(inner: string, extra = ''): string {
  return `<tr><td style="padding:0 20px 14px">
    <div style="border:1px solid ${C.line};border-radius:14px;padding:16px 18px;background:#fff;${extra}">${inner}</div>
  </td></tr>`;
}

const heading = (s: string) => `<div style="font-size:13px;font-weight:700;color:${C.navy};text-transform:uppercase;letter-spacing:.06em;margin-bottom:10px">${s}</div>`;

function priceRows(b: BookingNotificationData, t: Record<string, string>, forAdmin: boolean): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  if (b.trip_type === 'roundtrip' && b.oneway_price !== undefined && b.return_price != null) {
    rows.push([t.outbound, money(b.oneway_price)]);
    rows.push([t.ret, money(b.return_price)]);
    rows.push([t.rtDiscount, `<span style="color:${C.green}">−${b.roundtrip_discount ?? 0} %</span>`]);
  } else if (b.trip_type === 'roundtrip' && b.oneway_price !== undefined) {
    rows.push([t.oneway, money(b.oneway_price)]);
    rows.push([t.twice, money(b.oneway_price * 2)]);
    rows.push([t.rtDiscount, `<span style="color:${C.green}">−${b.roundtrip_discount ?? 0} %</span>`]);
  }
  if (b.anfahrt_cost) rows.push([t.approach, money(b.anfahrt_cost)]);
  if (b.fahrrad_count && b.fahrrad_count > 0) rows.push([`${t.bike} ${b.fahrrad_count}×`, money(b.fahrrad_total ?? 0)]);
  const showAuto = !!(b.auto_discount_name && b.auto_discount_amount && b.base_total && (forAdmin || b.auto_discount_show_in_email));
  const showPromo = !!(b.promo_code && b.discount_amount && b.base_total);
  if (showAuto || showPromo) {
    rows.push([t.base, money(b.base_total! - (showAuto ? 0 : (b.auto_discount_amount || 0)))]);
    if (showAuto) rows.push([esc(b.auto_discount_name), `<span style="color:${C.green}">−${money(b.auto_discount_amount!)}</span>`]);
    if (showPromo) rows.push([`${t.promo} ${esc(b.promo_code)}`, `<span style="color:${C.green}">−${money(b.discount_amount!)}</span>`]);
  }
  return rows;
}

// ---- customer ---------------------------------------------------------------------------

export function customerConfirmationEmail(
  b: BookingNotificationData,
  variant: 'received' | 'confirmed' = 'received',
): { subject: string; html: string } {
  return withBrand(brandOf(b), () => renderCustomerConfirmation(b, variant));
}

function renderCustomerConfirmation(
  b: BookingNotificationData,
  variant: 'received' | 'confirmed',
): { subject: string; html: string } {
  const lang: Lang = (['de', 'en', 'tr'].includes(b.language) ? b.language : 'de') as Lang;
  const t = variant === 'confirmed' ? { ...T[lang], ...CONFIRMED[lang] } : T[lang];
  const out = when(b.pickup_datetime, lang);
  const back = b.return_datetime ? when(b.return_datetime, lang) : null;
  const vehicle = VEHICLE[b.vehicle_type] || VEHICLE.kombi;
  const airportPickup = isAirport(b.pickup_address) || (!!back && isAirport(returnLeg(b).from));
  const firstName = String(b.name || '').trim();
  const { pet, rest: notes } = splitPet(customerNotes(b.notes));

  const dateBlock = (label: string, w: { day: string; time: string }) => `
    <td style="vertical-align:top;padding-right:12px">
      <div style="font-size:11px;color:${C.muted};text-transform:uppercase;letter-spacing:.05em">${label}</div>
      <div style="font-size:15px;color:${C.text};font-weight:600;margin-top:2px">${esc(w.day)}</div>
      <div style="font-size:26px;color:${C.navy};font-weight:800;line-height:1.1">${esc(w.time)}</div>
    </td>`;

  const prices = priceRows(b, t, false);
  const html = `
<div style="background:${BR.pageBg};padding:20px 10px;font-family:${BR.font}">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#fff;border-radius:18px;overflow:hidden;border:1px solid ${C.line}">
  ${BR.topHtml || ''}<tr><td style="background:${C.navy};padding:22px 20px 20px${BR.key === 'fmt' ? `;border-bottom:3px solid ${C.gold}` : ''}">
    ${BR.topHtml ? '' : BR.logoHtml}
    <div style="margin-top:18px">
      <span style="display:inline-block;background:#10b981;color:#fff;font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px">✓ ${t.status}</span>
    </div>
    <div style="font-size:22px;color:#fff;font-weight:700;margin-top:10px">${t.hello} ${esc(firstName)},</div>
    <div style="font-size:14px;color:#cbd5e1;margin-top:6px;line-height:1.5">${t.intro}</div>
    <div style="font-size:12px;color:#94a3b8;margin-top:12px">${t.bookingNo}: <span style="color:${C.gold};font-weight:700;letter-spacing:.03em">${esc(b.booking_number)}</span></div>
  </td></tr>

  <tr><td style="height:16px"></td></tr>

  ${b.night_confirm && variant === 'received' ? card(`<div style="font-size:14px;color:#92400e;line-height:1.5">🌙 ${t.night}</div>
    <div style="margin-top:10px">${button(PHONE_LINK, `📞 ${PHONE}`)}</div>`, `background:#fffbeb;border-color:#fcd34d`) : ''}

  ${card(`
    ${heading(t.trip)}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:14px"><tr>
      ${dateBlock(back ? t.outbound : t.pickup, out)}
      ${back ? dateBlock(t.ret, back) : ''}
    </tr></table>
    ${route(b, t)}${returnRoute(b, t)}
    ${b.distance_km || b.duration_minutes ? `<div style="margin-top:12px;font-size:12px;color:${C.muted}">
      ${b.distance_km ? `${Number(b.distance_km).toFixed(1).replace('.', ',')} km` : ''}${b.distance_km && b.duration_minutes ? ' · ' : ''}${b.duration_minutes ? `${t.approx} ${b.duration_minutes} ${t.min}` : ''}
    </div>` : ''}
  `)}

  ${card(`
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="vertical-align:middle">
        <div style="font-size:11px;color:${C.muted};text-transform:uppercase;letter-spacing:.05em">${t.vehicle}</div>
        <div style="font-size:15px;color:${C.text};font-weight:700;margin-top:2px">${vehicle.label[lang]}</div>
        <div style="font-size:13px;color:${C.muted};margin-top:4px">👤 ${b.passengers} ${t.passengers} · 🧳 ${b.luggage_count} ${t.pieces}</div>
      </td>
      <td width="150" style="vertical-align:middle;text-align:right">
        <img src="${BR.vehicleImg(vehicle.img)}" width="150" alt="" style="display:block;border:0;width:150px;height:auto;border-radius:10px;margin-left:auto">
      </td>
    </tr></table>
  `)}

  ${card(`
    ${heading(t.price)}
    ${prices.length ? infoRows(prices) : ''}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:${prices.length ? 12 : 0}px"><tr>
      <td style="font-size:15px;color:${C.text};font-weight:700">${t.total}</td>
      <td style="text-align:right;font-size:28px;color:${C.navy};font-weight:800;white-space:nowrap">${money(b.price)}</td>
    </tr></table>
    <div style="margin-top:10px;font-size:13px;color:${C.text}">
      ${t.payment}: <b>${payText(b, lang)}</b>
      ${b.payment_method === 'card' && !b.company_name ? `<div style="color:${C.muted};font-size:12px;margin-top:3px">${t.cardHint}</div>` : ''}
    </div>
    <div style="margin-top:8px;font-size:12px;color:${C.green}">✓ ${t.fixed}</div>
  `, `background:${C.goldSoft};border-color:${C.goldLine}`)}

  ${b.flight_number || b.return_flight_number || b.pickup_sign || b.child_seat || notes || pet || b.rechnung_adresse ? card(`
    ${heading(t.details)}
    ${infoRows([
      b.flight_number ? [t.flight, esc(b.flight_number)] : null,
      b.return_flight_number ? [`${t.flight} (${t.ret})`, esc(b.return_flight_number)] : null,
      b.pickup_sign ? [t.sign, esc(b.pickup_sign)] : null,
      b.child_seat ? [t.child, `${t.childYes}${b.child_seat_details ? ` — ${esc(b.child_seat_details)}` : ''}`] : null,
      pet ? [t.pet, t.petYes] : null,
    ])}
    ${b.rechnung_adresse ? `<div style="margin-top:10px;font-size:13px;color:${C.muted}">${t.invoice}:</div>
      <div style="font-size:14px;color:${C.text};margin-top:3px;line-height:1.5">${esc(b.rechnung_adresse).replace(/\n/g, '<br>')}</div>
      <div style="font-size:12px;color:${C.muted};margin-top:4px">${t.invoiceHint}</div>` : ''}
    ${notes ? `<div style="margin-top:10px;font-size:13px;color:${C.muted}">${t.notes}:</div>
      <div style="font-size:14px;color:${C.text};margin-top:3px;line-height:1.5">${esc(notes)}</div>` : ''}
  `) : ''}

  ${card(`
    ${heading(t.next)}
    ${[t.step1, t.step2].map((s, i) => `
      <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:8px"><tr>
        <td width="26" style="vertical-align:top"><div style="width:20px;height:20px;border-radius:50%;background:${C.navy};color:#fff;font-size:11px;font-weight:700;text-align:center;line-height:20px">${i + 1}</div></td>
        <td style="font-size:14px;color:${C.text};line-height:1.45">${s}</td>
      </tr></table>`).join('')}
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
      <td width="26" style="vertical-align:top"><div style="width:20px;height:20px;border-radius:50%;background:${C.navy};color:#fff;font-size:11px;font-weight:700;text-align:center;line-height:20px">3</div></td>
      <td style="font-size:14px;color:${C.text};line-height:1.45">${airportPickup
        ? `<a href="${localePath(lang, '/treffpunkt-flughafen-muenchen')}" style="color:${C.navy2};font-weight:600">${t.stepAirport} →</a>`
        : t.stepHome}</td>
    </tr></table>
    <div style="margin-top:14px">${button(localePath(lang, '/buchung-verwalten'), t.manage, false)}</div>
  `)}

  <tr><td style="padding:6px 20px 22px">
    <div style="background:${C.navy};border-radius:14px;padding:18px">
      <div style="font-size:14px;color:#fff;font-weight:600">${t.questions}</div>
      <div style="margin-top:10px">
        <a href="${PHONE_LINK}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:10px;background:${C.gold};color:${C.navy};font-size:14px;font-weight:700;text-decoration:none">📞 ${t.call}</a>
        <a href="${WHATSAPP}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:10px;background:#25d366;color:#fff;font-size:14px;font-weight:700;text-decoration:none">💬 ${t.write}</a>
      </div>
      <div style="font-size:12px;color:#cbd5e1;margin-top:10px">${PHONE} · <a href="mailto:${BR.mail}" style="color:#cbd5e1">${BR.mail}</a></div>
    </div>
  </td></tr>

  <tr><td style="padding:0 20px 22px;text-align:center;font-size:11px;color:#9ca3af;line-height:1.6">
    ${brandFooter(lang)}
    ${b.open_pixel_url && variant === 'received' ? `<img src="${esc(b.open_pixel_url)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">` : ''}
  </td></tr>
</table>
</div>`;

  const subject = `✅ ${t.subject}: ${out.day} ${out.time} · ${b.booking_number}`;
  return { subject, html };
}

// ---- admin ------------------------------------------------------------------------------

export function adminNotificationEmail(b: BookingNotificationData): { subject: string; html: string } {
  const t = T.de;
  const site = brandOf(b).key;
  // Herkunft im Kopf und im Betreff: fmt = flughafen-muenchen-taxi.de, TaxiFreising = taxifreising.de
  const siteTag = site === 'fmt' ? 'fmt' : site === 'tf' ? 'TaxiFreising' : '';
  const out = when(b.pickup_datetime, 'de');
  const back = b.return_datetime ? when(b.return_datetime, 'de') : null;
  const vehicle = VEHICLE[b.vehicle_type] || VEHICLE.kombi;
  const phoneDigits = String(b.phone || '').replace(/[^\d]/g, '');
  const maps = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(b.pickup_address)}&destination=${encodeURIComponent(b.dropoff_address)}${
    b.zwischenstopp_address && stopLegs(b).hin ? `&waypoints=${encodeURIComponent(b.zwischenstopp_address)}` : ''}`;

  const flags: string[] = (b.slot_notes || []).map(n => `<b>🚗 ${esc(n)}</b>`);
  if (b.night_confirm) flags.push('🌙 Nachtbuchung — Kunde soll zusätzlich anrufen');
  if (b.company_name) flags.push(`🏢 Firmenkunde: ${esc(b.company_name)}`);
  if (b.flight_number && b.flight_validated !== '1') flags.push(`✈️ Flug ${esc(b.flight_number)} nicht verifiziert`);
  if (b.child_seat) flags.push(`👶 Kindersitz${b.child_seat_details ? `: ${esc(b.child_seat_details)}` : ''}`);
  if (b.fahrrad_count && b.fahrrad_count > 0) flags.push(`🚲 ${b.fahrrad_count}× Fahrrad`);
  if (b.pickup_sign) flags.push(`🪧 Abholschild: ${esc(b.pickup_sign)}`);
  const { pet, rest: notes } = splitPet(b.notes);
  if (pet) flags.push('🐾 Haustier dabei — im Käfig / in der Transportbox (vom Kunden bestätigt)');
  const wish = payWish(b);
  if (wish) flags.push(`💳 Kunde möchte ${wish === 'card' ? 'mit Karte im Fahrzeug' : 'auf Rechnung (Firma)'} zahlen`);
  if (b.rechnung_adresse) flags.push('🧾 Rechnung gewünscht — PDF geht nach der Fahrt automatisch raus');

  const payColor: Record<string, [string, string]> = {
    cash: ['#ecfdf5', '#047857'], card: ['#eff6ff', '#1d4ed8'], rechnung: ['#f5f3ff', '#6d28d9'],
    invoice: ['#f5f3ff', '#6d28d9'], ueberweisung: ['#fff7ed', '#c2410c'],
  };
  const [pb, pf] = payColor[b.payment_method] || payColor.cash;
  const prices = priceRows(b, t, true);

  const html = `
<div style="background:#eef1f5;padding:16px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;border:1px solid ${C.line}">
  <tr><td style="background:${C.navy};padding:18px 20px">
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
      <td>
        <div style="font-size:12px;color:${C.gold};font-weight:700;letter-spacing:.08em;text-transform:uppercase">🚕 Neue Buchung · ${esc(b.booking_number)}${siteTag ? ` · <span style="background:${site === 'tf' ? '#FFCC00' : '#C9A76B'};color:#0D121B;padding:1px 6px;border-radius:4px">${siteTag}</span>` : ''}</div>
        <div style="font-size:15px;color:#cbd5e1;margin-top:6px">${esc(out.day)}</div>
        <div style="font-size:28px;color:#fff;font-weight:800;line-height:1.1">${esc(out.time)}</div>
        ${back ? `<div style="font-size:14px;color:#cbd5e1;margin-top:2px">⇄ Rückfahrt ${esc(back.day)} · ${esc(back.time)}</div>` : ''}
      </td>
      <td style="text-align:right;vertical-align:top;white-space:nowrap">
        <div style="font-size:24px;color:#fff;font-weight:800">${money(b.price)}</div>
        <span style="display:inline-block;margin-top:4px;background:${pb};color:${pf};font-size:12px;font-weight:700;padding:3px 9px;border-radius:999px">${adminPay(b.payment_method)}</span>
      </td>
    </tr></table>
  </td></tr>

  ${b.confirm_url ? `<tr><td style="padding:14px 20px 0">
    <a href="${esc(b.confirm_url)}" style="display:block;text-align:center;padding:13px 16px;border-radius:12px;background:#10b981;color:#fff;font-size:15px;font-weight:700;text-decoration:none">✓ Endgültig bestätigen &amp; Kunden informieren</a>
    <div style="font-size:11px;color:${C.muted};text-align:center;margin-top:5px">Öffnet eine Seite mit Bestätigungsknopf — erst dort geht die Mail an den Kunden.</div>
  </td></tr>` : ''}

  <tr><td style="padding:14px 20px 4px">
    ${button(`tel:${b.phone}`, '📞 Anrufen')}
    ${phoneDigits ? button(`https://wa.me/${phoneDigits}`, '💬 WhatsApp', false) : ''}
    ${button(maps, '🗺️ Route', false)}
    ${button(`${SITE}/admin`, 'Admin öffnen', false)}
  </td></tr>

  ${flags.length ? `<tr><td style="padding:10px 20px 0">
    <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:12px;padding:10px 14px;font-size:13px;color:#92400e;line-height:1.7">${flags.join('<br>')}</div>
  </td></tr>` : ''}

  <tr><td style="height:12px"></td></tr>

  ${card(`
    ${heading('Fahrt')}
    ${route(b, t)}${returnRoute(b, t)}
    <div style="margin-top:12px;font-size:12px;color:${C.muted}">
      ${vehicle.label.de} · 👤 ${b.passengers} · 🧳 ${b.luggage_count}${b.distance_km ? ` · ${Number(b.distance_km).toFixed(1).replace('.', ',')} km` : ''}${b.duration_minutes ? ` · ca. ${b.duration_minutes} Min.` : ''}
    </div>
  `)}

  ${card(`
    ${heading('Kunde')}
    ${infoRows([
      ['Name', esc(b.name)],
      ['Telefon', `<a href="tel:${esc(b.phone)}" style="color:${C.navy2}">${esc(formatPhoneDisplay(b.phone))}</a>`],
      ['E-Mail', `<a href="mailto:${esc(b.email)}" style="color:${C.navy2}">${esc(b.email)}</a>`],
      b.return_flight_number ? ['Flug Rückfahrt', esc(b.return_flight_number)] : null,
      b.flight_number ? ['Flug', `${esc(b.flight_number)} ${b.flight_validated === '1' ? `<span style="color:${C.green}">✓ ${esc(b.flight_info || 'bestätigt')}</span>` : '<span style="color:#b45309">⚠ nicht verifiziert</span>'}`] : null,
      ['Sprache', esc(String(b.language || 'de').toUpperCase())],
    ])}
    ${b.rechnung_adresse ? `<div style="margin-top:10px;font-size:13px;color:${C.muted}">Rechnungsadresse:</div>
      <div style="font-size:14px;color:${C.text};margin-top:3px;line-height:1.5">${esc(b.rechnung_adresse).replace(/\n/g, '<br>')}</div>` : ''}
    ${notes ? `<div style="margin-top:10px;background:${C.soft};border-radius:10px;padding:10px 12px;font-size:14px;color:${C.text};line-height:1.5"><b>Anmerkung:</b> ${esc(notes)}</div>` : ''}
  `)}

  ${card(`
    ${heading('Preis')}
    ${prices.length ? infoRows(prices) : ''}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:${prices.length ? 10 : 0}px"><tr>
      <td style="font-size:15px;font-weight:700;color:${C.text}">Endpreis</td>
      <td style="text-align:right;font-size:22px;font-weight:800;color:${C.navy}">${money(b.price)}</td>
    </tr></table>
  `)}

  <tr><td style="padding:4px 20px 18px;font-size:11px;color:#9ca3af;text-align:center">Automatisch erstellt · flughafen-muenchen.taxi</td></tr>
</table>
</div>`;

  // fmt = Buchung über flughafen-muenchen-taxi.de (services/mailBrand.ts)
  const subject = `🚕 Neue Buchung${siteTag ? ` (${siteTag})` : ''} · ${out.day} ${out.time} · ${money(b.price)} · ${adminPay(b.payment_method)} · ${b.name}`;
  return { subject, html };
}

// ---- cancellation -----------------------------------------------------------------------
// Same wording as the previous cancellation mails, in the booking-mail layout.

const CANCEL: Record<Lang, Record<string, string>> = {
  de: {
    subject: 'Stornierungsbestätigung', status: 'Buchung storniert', hello: 'Hallo',
    intro: 'Ihre Buchung wurde erfolgreich storniert. Wir bedauern, dass Sie Ihre Reise nicht antreten können.',
    details: 'Stornierte Fahrt', outbound: 'Hinfahrt', ret: 'Rückfahrt', when: 'Datum & Uhrzeit',
    outro: 'Wir hoffen, Sie bald wieder bei uns begrüßen zu dürfen. Für Ihre nächste Reise stehen wir Ihnen jederzeit gerne zur Verfügung.',
    newBooking: 'Neue Buchung', questions: 'Fragen? Wir sind rund um die Uhr erreichbar.', call: 'Anrufen',
  },
  en: {
    subject: 'Cancellation confirmation', status: 'Booking cancelled', hello: 'Hello',
    intro: 'Your booking has been successfully cancelled. We are sorry you cannot make your journey this time.',
    details: 'Cancelled trip', outbound: 'Outbound', ret: 'Return', when: 'Date & time',
    outro: 'We hope to welcome you again soon. For your next trip, we are always happy to assist you.',
    newBooking: 'New booking', questions: 'Questions? We are available around the clock.', call: 'Call',
  },
  tr: {
    subject: 'İptal onayı', status: 'Rezervasyon iptal edildi', hello: 'Merhaba',
    intro: 'Rezervasyonunuz başarıyla iptal edildi. Bu seyahati gerçekleştiremeyeceğiniz için üzgünüz.',
    details: 'İptal edilen yolculuk', outbound: 'Gidiş', ret: 'Dönüş', when: 'Tarih & saat',
    outro: 'Sizi yakında tekrar misafir etmekten mutluluk duyarız. Bir sonraki yolculuğunuz için her zaman hizmetinizdeyiz.',
    newBooking: 'Yeni rezervasyon', questions: 'Sorularınız mı var? 7/24 ulaşabilirsiniz.', call: 'Ara',
  },
};

function cancelledTrip(b: BookingNotificationData, lang: Lang, c: Record<string, string>): string {
  const t = T[lang];
  const out = when(b.pickup_datetime, lang);
  const back = b.trip_type === 'roundtrip' && b.return_datetime ? when(b.return_datetime, lang) : null;
  const dateBlock = (label: string, w: { day: string; time: string }) => `
    <td style="vertical-align:top;padding-right:12px">
      <div style="font-size:11px;color:${C.muted};text-transform:uppercase;letter-spacing:.05em">${label}</div>
      <div style="font-size:15px;color:${C.muted};font-weight:600;margin-top:2px;text-decoration:line-through">${esc(w.day)}</div>
      <div style="font-size:24px;color:${C.muted};font-weight:800;line-height:1.1;text-decoration:line-through">${esc(w.time)}</div>
    </td>`;
  return `
    ${heading(c.details)}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:14px"><tr>
      ${dateBlock(back ? c.outbound : c.when, out)}
      ${back ? dateBlock(c.ret, back) : ''}
    </tr></table>
    ${route(b, t)}${returnRoute(b, t)}
    <div style="margin-top:12px;font-size:12px;color:${C.muted}">${(VEHICLE[b.vehicle_type] || VEHICLE.kombi).label[lang]}</div>`;
}

// Header for the admin's note in the cancellation mail.
const CANCEL_NOTE_LABEL: Record<Lang, string> = { de: 'Hinweis', en: 'Note', tr: 'Not' };

export function customerCancellationEmail(b: BookingNotificationData): { subject: string; html: string } {
  return withBrand(brandOf(b), () => renderCustomerCancellation(b));
}

function renderCustomerCancellation(b: BookingNotificationData): { subject: string; html: string } {
  const lang: Lang = (['de', 'en', 'tr'].includes(b.language) ? b.language : 'de') as Lang;
  // Cancelled by us with a reason: the reason text replaces the generic "successfully
  // cancelled" intro, which only fits when the customer cancelled themselves.
  const reasonIntro = isBookingCancelReason(b.cancel_reason) ? BOOKING_CANCEL_REASONS[b.cancel_reason][lang] : null;
  const c = reasonIntro ? { ...CANCEL[lang], intro: esc(reasonIntro) } : CANCEL[lang];
  const note = String(b.cancel_note || '').trim();
  const html = `
<div style="background:${BR.pageBg};padding:20px 10px;font-family:${BR.font}">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#fff;border-radius:18px;overflow:hidden;border:1px solid ${C.line}">
  ${BR.topHtml || ''}<tr><td style="background:${C.navy};padding:22px 20px 20px${BR.key === 'fmt' ? `;border-bottom:3px solid ${C.gold}` : ''}">
    ${BR.topHtml ? '' : BR.logoHtml}
    <div style="margin-top:18px">
      <span style="display:inline-block;background:#ef4444;color:#fff;font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px">✕ ${c.status}</span>
    </div>
    <div style="font-size:22px;color:#fff;font-weight:700;margin-top:10px">${c.hello} ${esc(String(b.name || '').trim())},</div>
    <div style="font-size:14px;color:#cbd5e1;margin-top:6px;line-height:1.5">${c.intro}</div>
    <div style="font-size:12px;color:#94a3b8;margin-top:12px">${T[lang].bookingNo}: <span style="color:${C.gold};font-weight:700;letter-spacing:.03em">${esc(b.booking_number)}</span></div>
  </td></tr>

  <tr><td style="height:16px"></td></tr>

  ${note ? card(`
    <div style="font-size:11px;color:${C.muted};text-transform:uppercase;letter-spacing:.05em">${CANCEL_NOTE_LABEL[lang]}</div>
    <div style="font-size:14px;color:${C.text};line-height:1.55;margin-top:4px;white-space:pre-line">${esc(note)}</div>
  `) : ''}

  ${card(cancelledTrip(b, lang, c))}

  ${card(`
    <div style="font-size:14px;color:${C.text};line-height:1.55">${c.outro}</div>
    <div style="margin-top:14px">${button(brandHome(lang), `🚕 ${c.newBooking}`)}</div>
  `, `background:${C.goldSoft};border-color:${C.goldLine}`)}

  <tr><td style="padding:6px 20px 22px">
    <div style="background:${C.navy};border-radius:14px;padding:18px">
      <div style="font-size:14px;color:#fff;font-weight:600">${c.questions}</div>
      <div style="margin-top:10px">
        <a href="${PHONE_LINK}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:10px;background:${C.gold};color:${C.navy};font-size:14px;font-weight:700;text-decoration:none">📞 ${c.call}</a>
        <a href="${WHATSAPP}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:10px;background:#25d366;color:#fff;font-size:14px;font-weight:700;text-decoration:none">💬 WhatsApp</a>
      </div>
      <div style="font-size:12px;color:#cbd5e1;margin-top:10px">${PHONE} · <a href="mailto:${BR.mail}" style="color:#cbd5e1">${BR.mail}</a></div>
    </div>
  </td></tr>

  <tr><td style="padding:0 20px 22px;text-align:center;font-size:11px;color:#9ca3af;line-height:1.6">
    ${brandFooter(lang)}
    ${b.open_pixel_url ? `<img src="${esc(b.open_pixel_url)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">` : ''}
  </td></tr>
</table>
</div>`;
  const out = when(b.pickup_datetime, lang);
  return { subject: `❌ ${c.subject}: ${out.day} ${out.time} · ${b.booking_number}`, html };
}

/** Admin mail when the customer cancels on the manage-booking page. */
// variant 'night_request': Kunde wollte nachts online stornieren — gesperrt, Fahrt ist NOCH AKTIV.
export function adminCancellationEmail(b: BookingNotificationData, variant: 'cancelled' | 'night_request' = 'cancelled', calendar?: { ok: boolean; text: string } | null): { subject: string; html: string } {
  const night = variant === 'night_request';
  const out = when(b.pickup_datetime, 'de');
  const back = b.trip_type === 'roundtrip' && b.return_datetime ? when(b.return_datetime, 'de') : null;
  const phoneDigits = String(b.phone || '').replace(/[^\d]/g, '');
  const html = `
<div style="background:#eef1f5;padding:16px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;border:1px solid ${C.line}">
  <tr><td style="background:${night ? '#b45309' : '#991b1b'};padding:18px 20px">
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
      <td>
        <div style="font-size:12px;color:#fecaca;font-weight:700;letter-spacing:.08em;text-transform:uppercase">${night ? '⚠ Nacht · Stornierungswunsch · noch NICHT storniert' : '✕ Storniert durch Kunden'} · ${esc(b.booking_number)}</div>
        <div style="font-size:15px;color:#fee2e2;margin-top:6px">${esc(out.day)}</div>
        <div style="font-size:28px;color:#fff;font-weight:800;line-height:1.1">${esc(out.time)}</div>
        ${back ? `<div style="font-size:14px;color:#fecaca;margin-top:2px">⇄ Rückfahrt ${esc(back.day)} · ${esc(back.time)}</div>` : ''}
      </td>
      <td style="text-align:right;vertical-align:top;white-space:nowrap">
        <div style="font-size:22px;color:#fff;font-weight:800;${night ? '' : 'text-decoration:line-through'}">${money(b.price)}</div>
        <span style="display:inline-block;margin-top:4px;background:#fff;color:#991b1b;font-size:12px;font-weight:700;padding:3px 9px;border-radius:999px">${adminPay(b.payment_method)}</span>
      </td>
    </tr></table>
  </td></tr>

  ${night ? `<tr><td style="padding:14px 20px 0"><div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:12px;padding:12px 14px;font-size:14px;color:#78350f;line-height:1.5">
    <b>Der Kunde möchte diese Fahrt stornieren.</b> Online-Storno ist nachts gesperrt (Nacht-Stornierung) —
    der Kunde wurde gebeten, <b>jetzt anzurufen</b>. Die Fahrt ist <b>weiterhin aktiv</b>, bis du sie im Admin stornierst.
    Ruft er nicht an: bitte zurückrufen und klären.</div></td></tr>` : ''}
  <tr><td style="padding:14px 20px 4px">
    ${b.phone ? button(`tel:${b.phone}`, '📞 Anrufen') : ''}
    ${phoneDigits ? button(`https://wa.me/${phoneDigits}`, '💬 WhatsApp', false) : ''}
    ${button(`${SITE}/admin`, 'Admin öffnen', false)}
  </td></tr>

  <tr><td style="height:12px"></td></tr>

  ${card(`
    ${heading(night ? 'Betroffene Fahrt (noch aktiv)' : 'Stornierte Fahrt')}
    ${route(b, T.de)}
    <div style="margin-top:12px;font-size:12px;color:${C.muted}">${(VEHICLE[b.vehicle_type] || VEHICLE.kombi).label.de} · 👤 ${b.passengers}</div>
    ${calendar ? `<div style="margin-top:12px;font-size:13px;line-height:1.5;${calendar.ok ? `color:${C.muted}` : 'background:#fffbeb;border:1px solid #fcd34d;border-radius:10px;padding:10px 12px;color:#78350f;font-weight:600'}">📅 ${esc(calendar.text)}</div>` : ''}
  `)}

  ${card(`
    ${heading('Kunde')}
    ${infoRows([
      ['Name', esc(b.name)],
      b.phone ? ['Telefon', `<a href="tel:${esc(b.phone)}" style="color:${C.navy2}">${esc(formatPhoneDisplay(b.phone))}</a>`] : null,
      b.email ? ['E-Mail', `<a href="mailto:${esc(b.email)}" style="color:${C.navy2}">${esc(b.email)}</a>`] : null,
    ])}
  `)}

  <tr><td style="padding:4px 20px 18px;font-size:11px;color:#9ca3af;text-align:center">${night ? 'Nacht-Stornierungswunsch über „Buchung verwalten“' : 'Selbstservice-Stornierung'} · automatisch erstellt</td></tr>
</table>
</div>`;
  return {
    subject: night
      ? `⚠️ NACHT: Kunde möchte stornieren – ruft an · ${out.day} ${out.time} · ${b.name}`
      : `❌ Storniert durch Kunden · ${out.day} ${out.time} · ${money(b.price)} · ${b.name}`,
    html,
  };
}

// ---- Buchung geändert (Kunde über „Buchung verwalten“) ------------------------------------
// Abholzeit, Personen und/oder Gepäck. Kundenmail DE/EN/TR (Bestätigung der Änderung) und
// Admin-Mail (immer Deutsch) mit alt → neu.

export interface BookingChanges {
  pickup?: { from: string; to: string };
  passengers?: { from: number; to: number };
  luggage?: { from: number; to: number };
}

const CHANGED: Record<Lang, Record<string, string>> = {
  de: {
    subject: 'Änderung bestätigt', status: 'Änderung gespeichert', hello: 'Hallo',
    intro: 'Ihre Buchung wurde wie gewünscht geändert. Alle übrigen Angaben bleiben unverändert.',
    changes: 'Was sich geändert hat', pickup: 'Abholung', passengers: 'Personen', luggage: 'Koffer',
    details: 'Ihre Fahrt jetzt', persons: 'Personen', bags: 'Koffer',
    outro: 'Sie haben diese Änderung nicht vorgenommen? Dann rufen Sie uns bitte umgehend an.',
    questions: 'Fragen oder weitere Änderungen?', call: 'Anrufen',
  },
  en: {
    subject: 'Change confirmed', status: 'Change saved', hello: 'Hello',
    intro: 'Your booking has been changed as requested. Everything else stays the same.',
    changes: 'What changed', pickup: 'Pickup', passengers: 'Passengers', luggage: 'Luggage',
    details: 'Your trip now', persons: 'passengers', bags: 'bags',
    outro: 'Did not make this change yourself? Please call us right away.',
    questions: 'Questions or further changes?', call: 'Call us',
  },
  tr: {
    subject: 'Değişiklik onaylandı', status: 'Değişiklik kaydedildi', hello: 'Merhaba',
    intro: 'Rezervasyonunuz talebiniz doğrultusunda değiştirildi. Diğer tüm bilgiler aynı kalır.',
    changes: 'Neler değişti', pickup: 'Alış', passengers: 'Yolcu', luggage: 'Bagaj',
    details: 'Yolculuğunuz şimdi', persons: 'yolcu', bags: 'bagaj',
    outro: 'Bu değişikliği siz yapmadınız mı? Lütfen hemen bizi arayın.',
    questions: 'Sorularınız veya başka değişiklikleriniz mi var?', call: 'Ara',
  },
};

/** „alt → neu“-Zeilen für die geänderten Felder. */
function changeRows(ch: BookingChanges, lang: Lang, label: { pickup: string; passengers: string; luggage: string }): Array<[string, string]> {
  const arrow = (from: string, to: string) =>
    `<span style="color:${C.muted};font-weight:400;text-decoration:line-through">${esc(from)}</span> <span style="color:${C.muted}">→</span> ${esc(to)}`;
  const rows: Array<[string, string]> = [];
  if (ch.pickup) {
    const a = when(ch.pickup.from, lang), b = when(ch.pickup.to, lang);
    rows.push([label.pickup, arrow(`${a.day} · ${a.time}`, `${b.day} · ${b.time}`)]);
  }
  if (ch.passengers) rows.push([label.passengers, arrow(String(ch.passengers.from), String(ch.passengers.to))]);
  if (ch.luggage) rows.push([label.luggage, arrow(String(ch.luggage.from), String(ch.luggage.to))]);
  return rows;
}

export function customerChangeEmail(b: BookingNotificationData, ch: BookingChanges): { subject: string; html: string } {
  return withBrand(brandOf(b), () => renderCustomerChange(b, ch));
}

function renderCustomerChange(b: BookingNotificationData, ch: BookingChanges): { subject: string; html: string } {
  const lang: Lang = (['de', 'en', 'tr'].includes(b.language) ? b.language : 'de') as Lang;
  const c = CHANGED[lang];
  const t = T[lang];
  const out = when(b.pickup_datetime, lang);
  const back = b.trip_type === 'roundtrip' && b.return_datetime ? when(b.return_datetime, lang) : null;
  const dateBlock = (label: string, w: { day: string; time: string }) => `
    <td style="vertical-align:top;padding-right:12px">
      <div style="font-size:11px;color:${C.muted};text-transform:uppercase;letter-spacing:.05em">${label}</div>
      <div style="font-size:15px;color:${C.text};font-weight:600;margin-top:2px">${esc(w.day)}</div>
      <div style="font-size:24px;color:${C.navy};font-weight:800;line-height:1.1">${esc(w.time)}</div>
    </td>`;
  const html = `
<div style="background:${BR.pageBg};padding:20px 10px;font-family:${BR.font}">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#fff;border-radius:18px;overflow:hidden;border:1px solid ${C.line}">
  ${BR.topHtml || ''}<tr><td style="background:${C.navy};padding:22px 20px 20px${BR.key === 'fmt' ? `;border-bottom:3px solid ${C.gold}` : ''}">
    ${BR.topHtml ? '' : BR.logoHtml}
    <div style="margin-top:18px">
      <span style="display:inline-block;background:${C.green};color:#fff;font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px">✓ ${c.status}</span>
    </div>
    <div style="font-size:22px;color:#fff;font-weight:700;margin-top:10px">${c.hello} ${esc(String(b.name || '').trim())},</div>
    <div style="font-size:14px;color:#cbd5e1;margin-top:6px;line-height:1.5">${c.intro}</div>
    <div style="font-size:12px;color:#94a3b8;margin-top:12px">${t.bookingNo}: <span style="color:${C.gold};font-weight:700;letter-spacing:.03em">${esc(b.booking_number)}</span></div>
  </td></tr>

  <tr><td style="height:16px"></td></tr>

  ${card(`
    ${heading(c.changes)}
    ${infoRows(changeRows(ch, lang, { pickup: c.pickup, passengers: c.passengers, luggage: c.luggage }))}
  `)}

  ${card(`
    ${heading(c.details)}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:14px"><tr>
      ${dateBlock(back ? t.outbound : c.pickup, out)}
      ${back ? dateBlock(t.ret, back) : ''}
    </tr></table>
    ${route(b, t)}${returnRoute(b, t)}
    <div style="margin-top:12px;font-size:12px;color:${C.muted}">${(VEHICLE[b.vehicle_type] || VEHICLE.kombi).label[lang]} · 👤 ${b.passengers} ${c.persons} · 🧳 ${b.luggage_count || 0} ${c.bags}</div>
  `)}

  ${card(`<div style="font-size:14px;color:${C.text};line-height:1.55">${c.outro}</div>`, `background:${C.goldSoft};border-color:${C.goldLine}`)}

  <tr><td style="padding:6px 20px 22px">
    <div style="background:${C.navy};border-radius:14px;padding:18px">
      <div style="font-size:14px;color:#fff;font-weight:600">${c.questions}</div>
      <div style="margin-top:10px">
        <a href="${PHONE_LINK}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:10px;background:${C.gold};color:${C.navy};font-size:14px;font-weight:700;text-decoration:none">📞 ${c.call}</a>
        <a href="${WHATSAPP}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:10px;background:#25d366;color:#fff;font-size:14px;font-weight:700;text-decoration:none">💬 WhatsApp</a>
      </div>
      <div style="font-size:12px;color:#cbd5e1;margin-top:10px">${PHONE} · <a href="mailto:${BR.mail}" style="color:#cbd5e1">${BR.mail}</a></div>
    </div>
  </td></tr>

  <tr><td style="padding:0 20px 22px;text-align:center;font-size:11px;color:#9ca3af;line-height:1.6">
    ${brandFooter(lang)}
  </td></tr>
</table>
</div>`;
  return { subject: `✏️ ${c.subject}: ${out.day} ${out.time} · ${b.booking_number}`, html };
}

/** Admin-Mail: Kunde hat Abholzeit / Personen / Gepäck selbst geändert (alt → neu). */
export function adminChangeEmail(b: BookingNotificationData, ch: BookingChanges): { subject: string; html: string } {
  const out = when(b.pickup_datetime, 'de');
  const back = b.trip_type === 'roundtrip' && b.return_datetime ? when(b.return_datetime, 'de') : null;
  const phoneDigits = String(b.phone || '').replace(/[^\d]/g, '');
  const what = [ch.pickup && 'Zeit', ch.passengers && 'Personen', ch.luggage && 'Koffer'].filter(Boolean).join(' + ');
  const html = `
<div style="background:#eef1f5;padding:16px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;border:1px solid ${C.line}">
  <tr><td style="background:#1d4ed8;padding:18px 20px">
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
      <td>
        <div style="font-size:12px;color:#dbeafe;font-weight:700;letter-spacing:.08em;text-transform:uppercase">✏️ Geändert durch Kunden (${esc(what)}) · ${esc(b.booking_number)}</div>
        <div style="font-size:15px;color:#dbeafe;margin-top:6px">${esc(out.day)}</div>
        <div style="font-size:28px;color:#fff;font-weight:800;line-height:1.1">${esc(out.time)}</div>
        ${back ? `<div style="font-size:14px;color:#bfdbfe;margin-top:2px">⇄ Rückfahrt ${esc(back.day)} · ${esc(back.time)}</div>` : ''}
      </td>
      <td style="text-align:right;vertical-align:top;white-space:nowrap">
        <div style="font-size:22px;color:#fff;font-weight:800">${money(b.price)}</div>
        <span style="display:inline-block;margin-top:4px;background:#fff;color:#1d4ed8;font-size:12px;font-weight:700;padding:3px 9px;border-radius:999px">${adminPay(b.payment_method)}</span>
      </td>
    </tr></table>
  </td></tr>

  <tr><td style="padding:14px 20px 4px">
    ${b.phone ? button(`tel:${b.phone}`, '📞 Anrufen') : ''}
    ${phoneDigits ? button(`https://wa.me/${phoneDigits}`, '💬 WhatsApp', false) : ''}
    ${button(`${SITE}/admin`, 'Admin öffnen', false)}
  </td></tr>

  <tr><td style="height:12px"></td></tr>

  ${card(`
    ${heading('Änderung (alt → neu)')}
    ${infoRows(changeRows(ch, 'de', { pickup: 'Abholung', passengers: 'Personen', luggage: 'Koffer' }))}
  `)}

  ${card(`
    ${heading('Fahrt jetzt')}
    ${route(b, T.de)}
    <div style="margin-top:12px;font-size:12px;color:${C.muted}">${(VEHICLE[b.vehicle_type] || VEHICLE.kombi).label.de} · 👤 ${b.passengers} · 🧳 ${b.luggage_count || 0}</div>
  `)}

  ${card(`
    ${heading('Kunde')}
    ${infoRows([
      ['Name', esc(b.name)],
      b.phone ? ['Telefon', `<a href="tel:${esc(b.phone)}" style="color:${C.navy2}">${esc(formatPhoneDisplay(b.phone))}</a>`] : null,
      b.email ? ['E-Mail', `<a href="mailto:${esc(b.email)}" style="color:${C.navy2}">${esc(b.email)}</a>`] : null,
    ])}
  `)}

  <tr><td style="padding:4px 20px 18px;font-size:11px;color:#9ca3af;text-align:center">Selbstservice-Änderung über „Buchung verwalten“ · automatisch erstellt</td></tr>
</table>
</div>`;
  return { subject: `✏️ Buchung geändert (${what}) · ${out.day} ${out.time} · ${b.name}`, html };
}

// ---- persönlicher Gutschein (Rabatte → „Kişisel indirim“) --------------------------------
// Gleiche Hülle wie die Buchungsbestätigung (Navy-Kopf, Karten, Kontaktblock), dazu ein
// Gutschein-Coupon mit großem Rabatt und Buchen-Button. Text kommt vom Admin (vorbelegt).

export type GutscheinReason = 'entschuldigung' | 'danke' | 'allgemein';
export const GUTSCHEIN_REASONS: GutscheinReason[] = ['entschuldigung', 'danke', 'allgemein'];

const pct = (p: number, lang: Lang) => {
  const n = Number.isInteger(p) ? String(p) : String(p).replace('.', lang === 'en' ? '.' : ',');
  return lang === 'tr' ? `%${n}` : lang === 'en' ? `${n}%` : `${n} %`;
};

const GS_DEFAULTS: Record<GutscheinReason, Record<Lang, { subject: string; message: string }>> = {
  entschuldigung: {
    de: {
      subject: 'Wir entschuldigen uns – {p} auf Ihre nächste Fahrt',
      message: 'wir entschuldigen uns aufrichtig für die entstandenen Unannehmlichkeiten. Ihre Zufriedenheit liegt uns sehr am Herzen, und wir möchten es wiedergutmachen. Als kleines Zeichen unseres Bedauerns schenken wir Ihnen {p} Rabatt auf Ihre nächste Fahrt mit uns.',
    },
    en: {
      subject: 'Our apologies – {p} off your next ride',
      message: 'Please accept our sincere apologies for the inconvenience caused. Your satisfaction matters a great deal to us, and we would like to make it up to you. As a small token of our apology, we are giving you {p} off your next ride with us.',
    },
    tr: {
      subject: 'Özür dileriz – bir sonraki yolculuğunuzda {p} indirim',
      message: 'Yaşadığınız aksaklık için içtenlikle özür dileriz. Memnuniyetiniz bizim için çok önemli ve bunu telafi etmek istiyoruz. Küçük bir özür jesti olarak bir sonraki yolculuğunuzda size {p} indirim hediye ediyoruz.',
    },
  },
  danke: {
    de: {
      subject: 'Danke für Ihr Vertrauen – {p} auf Ihre nächste Fahrt',
      message: 'vielen Dank, dass Sie mit uns fahren. Ihr Vertrauen bedeutet uns viel. Als kleines Dankeschön schenken wir Ihnen {p} Rabatt auf Ihre nächste Fahrt mit uns.',
    },
    en: {
      subject: 'Thank you for your trust – {p} off your next ride',
      message: 'Thank you for riding with us. Your trust means a lot to us. As a small thank-you, we are giving you {p} off your next ride with us.',
    },
    tr: {
      subject: 'Güveniniz için teşekkürler – bir sonraki yolculuğunuzda {p} indirim',
      message: 'Bizimle yolculuk ettiğiniz için teşekkür ederiz. Güveniniz bizim için çok değerli. Küçük bir teşekkür olarak bir sonraki yolculuğunuzda size {p} indirim hediye ediyoruz.',
    },
  },
  allgemein: {
    de: {
      subject: 'Ihr persönlicher Gutschein: {p} auf Ihre nächste Fahrt',
      message: 'wir haben einen persönlichen Gutschein für Sie: {p} Rabatt auf Ihre nächste Fahrt mit uns.',
    },
    en: {
      subject: 'Your personal voucher: {p} off your next ride',
      message: 'We have a personal voucher for you: {p} off your next ride with us.',
    },
    tr: {
      subject: 'Size özel kupon: bir sonraki yolculuğunuzda {p} indirim',
      message: 'Size özel bir hediye kuponumuz var: bir sonraki yolculuğunuzda {p} indirim.',
    },
  },
};

/** Vorbelegter Betreff + Text (Admin kann beides vor dem Senden ändern). */
export function gutscheinDefaults(reason: GutscheinReason, lang: Lang, percent: number): { subject: string; message: string } {
  const d = GS_DEFAULTS[reason]?.[lang] || GS_DEFAULTS.allgemein.de;
  const p = pct(percent, lang);
  return { subject: d.subject.replace('{p}', p), message: d.message.replace('{p}', p) };
}

const GS: Record<Lang, Record<string, string>> = {
  de: {
    badge: 'Persönlicher Gutschein', hello: 'Guten Tag', off: 'auf Ihre nächste Fahrt',
    valid: 'Einmalig gültig bis {d}', book: 'Jetzt mit {p} Rabatt buchen',
    how: 'Einfach über den Button buchen – der Rabatt wird automatisch abgezogen, ein Code ist nicht nötig. Gilt auch für Hin- und Rückfahrt und bei Zahlung per Rechnung. Nicht mit anderen Aktionscodes kombinierbar.',
    closeSorry: 'Wir hoffen, Sie bald wieder bei uns begrüßen zu dürfen, und versprechen Ihnen eine angenehme Fahrt.',
    close: 'Wir freuen uns darauf, Sie bald wieder bei uns begrüßen zu dürfen.',
    regards: 'Mit freundlichen Grüßen', team: 'Ihr Team von Flughafen-München.TAXI',
    questions: T.de.questions, call: 'Anrufen', write: 'WhatsApp',
  },
  en: {
    badge: 'Personal voucher', hello: 'Hello', off: 'off your next ride',
    valid: 'Valid once until {d}', book: 'Book now with {p} off',
    how: 'Simply book via the button – the discount is deducted automatically, no code needed. Also valid for return trips and when paying by invoice. Cannot be combined with other promo codes.',
    closeSorry: 'We hope to welcome you on board again soon and promise you a pleasant ride.',
    close: 'We look forward to welcoming you on board again soon.',
    regards: 'Kind regards', team: 'Your Flughafen-München.TAXI team',
    questions: T.en.questions, call: 'Call', write: 'WhatsApp',
  },
  tr: {
    badge: 'Kişisel hediye kuponu', hello: 'Merhaba', off: 'bir sonraki yolculuğunuzda',
    valid: '{d} tarihine kadar bir kez geçerli', book: '{p} indirimle hemen rezervasyon yap',
    how: 'Butona tıklayıp rezervasyon yapmanız yeterli – indirim otomatik düşülür, kod girmenize gerek yok. Gidiş-dönüşte ve faturalı ödemede de geçerlidir. Diğer promosyon kodlarıyla birleştirilemez.',
    closeSorry: 'Sizi yakında yeniden ağırlamayı umuyor, keyifli bir yolculuk vaat ediyoruz.',
    close: 'Sizi yakında yeniden ağırlamayı dört gözle bekliyoruz.',
    regards: 'Saygılarımızla', team: 'Flughafen-München.TAXI ekibi',
    questions: T.tr.questions, call: 'Ara', write: 'WhatsApp',
  },
};

export interface GutscheinMailData {
  name?: string | null;
  lang: string;
  percent: number;
  code: string;
  url: string;
  endDate: string; // YYYY-MM-DD
  reason: GutscheinReason;
  subject: string;
  message: string;
}

export function customerGutscheinEmail(g: GutscheinMailData): { subject: string; html: string } {
  const lang: Lang = (['de', 'en', 'tr'].includes(g.lang) ? g.lang : 'de') as Lang;
  const t = GS[lang];
  const p = pct(g.percent, lang);
  const [y, m, d] = String(g.endDate).slice(0, 10).split('-');
  const until = lang === 'en' ? `${d}/${m}/${y}` : `${d}.${m}.${y}`;
  const name = String(g.name || '').trim();
  const paragraphs = String(g.message || '').trim().split(/\n\s*\n/).map(s => s.trim()).filter(Boolean)
    .map(s => `<p style="margin:0 0 10px;font-size:15px;color:${C.text};line-height:1.6">${esc(s).replace(/\n/g, '<br>')}</p>`).join('');

  const html = `
<div style="background:${BR.pageBg};padding:20px 10px;font-family:${BR.font}">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#fff;border-radius:18px;overflow:hidden;border:1px solid ${C.line}">
  ${BR.topHtml || ''}<tr><td style="background:${C.navy};padding:22px 20px 20px${BR.key === 'fmt' ? `;border-bottom:3px solid ${C.gold}` : ''}">
    ${BR.topHtml ? '' : BR.logoHtml}
    <div style="margin-top:18px">
      <span style="display:inline-block;background:${C.gold};color:${C.navy};font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px">🎁 ${t.badge}</span>
    </div>
    <div style="font-size:22px;color:#fff;font-weight:700;margin-top:10px">${t.hello}${name ? ` ${esc(name)}` : ''},</div>
  </td></tr>

  <tr><td style="height:16px"></td></tr>

  ${card(paragraphs)}

  <tr><td style="padding:0 20px 14px">
    <div style="border:2px dashed ${C.gold};border-radius:16px;padding:22px 18px;background:${C.goldSoft};text-align:center">
      <div style="font-size:54px;line-height:1;font-weight:800;color:${C.navy};letter-spacing:-.02em">−${p}</div>
      <div style="font-size:16px;color:${C.text};font-weight:600;margin-top:6px">${t.off}</div>
      <div style="font-size:13px;color:${C.muted};margin-top:10px">${t.valid.replace('{d}', until)}</div>
      <div style="margin-top:18px">
        <a href="${esc(g.url)}" style="display:inline-block;padding:15px 26px;border-radius:12px;background:${C.navy};color:#fff;font-size:16px;font-weight:700;text-decoration:none">🚕 ${t.book.replace('{p}', p)}</a>
      </div>
    </div>
  </td></tr>

  ${card(`
    <div style="font-size:13px;color:${C.muted};line-height:1.55">${t.how}</div>
    <div style="font-size:15px;color:${C.text};line-height:1.6;margin-top:14px">${g.reason === 'entschuldigung' ? t.closeSorry : t.close}</div>
    <div style="font-size:15px;color:${C.text};line-height:1.6;margin-top:10px">${t.regards}<br><b>${t.team}</b></div>
  `)}

  <tr><td style="padding:6px 20px 22px">
    <div style="background:${C.navy};border-radius:14px;padding:18px">
      <div style="font-size:14px;color:#fff;font-weight:600">${t.questions}</div>
      <div style="margin-top:10px">
        <a href="${PHONE_LINK}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:10px;background:${C.gold};color:${C.navy};font-size:14px;font-weight:700;text-decoration:none">📞 ${t.call}</a>
        <a href="${WHATSAPP}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:10px;background:#25d366;color:#fff;font-size:14px;font-weight:700;text-decoration:none">💬 ${t.write}</a>
      </div>
      <div style="font-size:12px;color:#cbd5e1;margin-top:10px">${PHONE} · <a href="mailto:${BR.mail}" style="color:#cbd5e1">${BR.mail}</a></div>
    </div>
  </td></tr>

  <tr><td style="padding:0 20px 22px;text-align:center;font-size:11px;color:#9ca3af;line-height:1.6">
    ${brandFooter(lang)}
  </td></tr>
</table>
</div>`;
  return { subject: `🎁 ${String(g.subject || '').trim() || gutscheinDefaults(g.reason, lang, g.percent).subject}`, html };
}


// ---- Marketing-Kampagne (Admin → Marketing) ------------------------------------------------
// Gleiche Hülle wie Bestätigung/Gutschein. Optional ein persönlicher Gutschein-Coupon (Link,
// kein Code). Jede Mail hat unten den Abmeldelink (UWG §7 Abs. 3).

const MK: Record<Lang, Record<string, string>> = {
  de: {
    hello: 'Guten Tag', off: 'auf Ihre nächste Fahrt', valid: 'Einmalig gültig bis {d}', max: 'max. {m}',
    bookCoupon: 'Jetzt mit {p} Rabatt buchen', book: 'Jetzt Fahrt buchen',
    how: 'Einfach über den Button buchen – der Rabatt wird automatisch abgezogen, ein Code ist nicht nötig. Gilt auch für Hin- und Rückfahrt und bei Zahlung per Rechnung. Nicht mit anderen Aktionscodes kombinierbar.',
    regards: 'Mit freundlichen Grüßen', team: 'Ihr Team von Flughafen-München.TAXI',
    why: 'Sie erhalten diese E-Mail, weil Sie bei uns eine Fahrt gebucht haben.',
    unsub: 'Keine E-Mails mehr erhalten? Hier abmelden', call: 'Anrufen',
  },
  en: {
    hello: 'Hello', off: 'off your next ride', valid: 'Valid once until {d}', max: 'max. {m}',
    bookCoupon: 'Book now with {p} off', book: 'Book your ride',
    how: 'Simply book via the button – the discount is deducted automatically, no code needed. Also valid for return trips and when paying by invoice. Cannot be combined with other promo codes.',
    regards: 'Kind regards', team: 'Your Flughafen-München.TAXI team',
    why: 'You are receiving this e-mail because you booked a ride with us.',
    unsub: 'No longer want these e-mails? Unsubscribe here', call: 'Call',
  },
  tr: {
    hello: 'Merhaba', off: 'bir sonraki yolculuğunuzda', valid: '{d} tarihine kadar bir kez geçerli', max: 'en fazla {m}',
    bookCoupon: '{p} indirimle hemen rezervasyon yap', book: 'Hemen rezervasyon yap',
    how: 'Butona tıklayıp rezervasyon yapmanız yeterli – indirim otomatik düşülür, kod girmenize gerek yok. Gidiş-dönüşte ve faturalı ödemede de geçerlidir. Diğer promosyon kodlarıyla birleştirilemez.',
    regards: 'Saygılarımızla', team: 'Flughafen-München.TAXI ekibi',
    why: 'Bu e-postayı bizimle bir yolculuk rezervasyonu yaptığınız için alıyorsunuz.',
    unsub: 'Artık e-posta almak istemiyor musunuz? Buradan çıkın', call: 'Ara',
  },
};

/** Einfacher Text mit **fett**, *kursiv*, # Überschrift, - Liste, [Text](URL) → HTML im Mail-Stil. */
export function campaignTextToHtml(text: string): string {
  const inline = (t: string) => esc(t)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, `<a href="$2" style="color:${C.navy2};font-weight:600">$1</a>`);
  const out: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) out.push(`<ul style="margin:0 0 12px;padding-left:20px;font-size:15px;color:${C.text};line-height:1.6">${list.map(li => `<li style="margin:4px 0">${li}</li>`).join('')}</ul>`);
    list = [];
  };
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) out.push(`<p style="margin:0 0 12px;font-size:15px;color:${C.text};line-height:1.6">${para.join('<br>')}</p>`);
    para = [];
  };
  for (const raw of String(text || '').replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line) { flushPara(); flush(); continue; }
    if (/^#{1,3}\s+/.test(line)) {
      flushPara(); flush();
      out.push(`<div style="font-size:18px;font-weight:800;color:${C.navy};margin:4px 0 10px">${inline(line.replace(/^#{1,3}\s+/, ''))}</div>`);
      continue;
    }
    if (/^[-*•]\s+/.test(line)) { flushPara(); list.push(inline(line.replace(/^[-*•]\s+/, ''))); continue; }
    flush();
    para.push(inline(line));
  }
  flushPara(); flush();
  return out.join('');
}

export interface CampaignMailData {
  lang: string;
  name?: string | null;
  subject: string;
  message: string;          // Text (Markdown-light), {isim}/{name} = Vorname/Name
  badge?: string | null;    // z. B. „🎄 Frohe Weihnachten“
  buttonText?: string | null;
  buttonUrl?: string | null;
  coupon?: { percent: number; endDate: string; url: string; maxAmount?: number | null } | null;
  unsubscribeUrl: string;
}

export function customerCampaignEmail(m: CampaignMailData): { subject: string; html: string } {
  const lang: Lang = (['de', 'en', 'tr'].includes(m.lang) ? m.lang : 'de') as Lang;
  const t = MK[lang];
  const name = String(m.name || '').trim();
  const body = campaignTextToHtml(String(m.message || '').replace(/\{isim\}|\{name\}/gi, name));
  const siteUrl = `${SITE}${lang === 'de' ? '' : `/${lang}`}`;

  let coupon = '';
  if (m.coupon) {
    const p = pct(m.coupon.percent, lang);
    const [y, mo, d] = String(m.coupon.endDate).slice(0, 10).split('-');
    const until = lang === 'en' ? `${d}/${mo}/${y}` : `${d}.${mo}.${y}`;
    const maxTxt = m.coupon.maxAmount ? ` · ${t.max.replace('{m}', money(m.coupon.maxAmount).replace(',00', ''))}` : '';
    coupon = `
  <tr><td style="padding:0 20px 14px">
    <div style="border:2px dashed ${C.gold};border-radius:16px;padding:22px 18px;background:${C.goldSoft};text-align:center">
      <div style="font-size:54px;line-height:1;font-weight:800;color:${C.navy};letter-spacing:-.02em">−${p}</div>
      <div style="font-size:16px;color:${C.text};font-weight:600;margin-top:6px">${t.off}</div>
      <div style="font-size:13px;color:${C.muted};margin-top:10px">${t.valid.replace('{d}', until)}${maxTxt}</div>
      <div style="margin-top:18px">
        <a href="${esc(m.coupon.url)}" style="display:inline-block;padding:15px 26px;border-radius:12px;background:${C.navy};color:#fff;font-size:16px;font-weight:700;text-decoration:none">🚕 ${t.bookCoupon.replace('{p}', p)}</a>
      </div>
      <div style="font-size:12px;color:${C.muted};line-height:1.5;margin-top:14px">${t.how}</div>
    </div>
  </td></tr>`;
  }
  const cta = !m.coupon ? `<div style="margin-top:8px;text-align:center">
      <a href="${esc(m.buttonUrl || siteUrl)}" style="display:inline-block;padding:14px 24px;border-radius:12px;background:${C.navy};color:#fff;font-size:15px;font-weight:700;text-decoration:none">🚕 ${esc(m.buttonText || t.book)}</a>
    </div>` : '';

  const html = `
<div style="background:${BR.pageBg};padding:20px 10px;font-family:${BR.font}">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#fff;border-radius:18px;overflow:hidden;border:1px solid ${C.line}">
  ${BR.topHtml || ''}<tr><td style="background:${C.navy};padding:22px 20px 20px${BR.key === 'fmt' ? `;border-bottom:3px solid ${C.gold}` : ''}">
    ${BR.topHtml ? '' : BR.logoHtml}
    ${m.badge ? `<div style="margin-top:18px"><span style="display:inline-block;background:${C.gold};color:${C.navy};font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px">${esc(m.badge)}</span></div>` : ''}
    <div style="font-size:22px;color:#fff;font-weight:700;margin-top:${m.badge ? 10 : 18}px">${t.hello}${name ? ` ${esc(name)}` : ''},</div>
  </td></tr>

  <tr><td style="height:16px"></td></tr>

  ${card(`${body}${cta}`)}
  ${coupon}

  ${card(`<div style="font-size:15px;color:${C.text};line-height:1.6">${t.regards}<br><b>${t.team}</b></div>`)}

  <tr><td style="padding:6px 20px 22px">
    <div style="background:${C.navy};border-radius:14px;padding:18px">
      <div style="font-size:14px;color:#fff;font-weight:600">${T[lang].questions}</div>
      <div style="margin-top:10px">
        <a href="${PHONE_LINK}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:10px;background:${C.gold};color:${C.navy};font-size:14px;font-weight:700;text-decoration:none">📞 ${t.call}</a>
        <a href="${WHATSAPP}" style="display:inline-block;margin:4px 6px 4px 0;padding:10px 14px;border-radius:10px;background:#25d366;color:#fff;font-size:14px;font-weight:700;text-decoration:none">💬 WhatsApp</a>
      </div>
      <div style="font-size:12px;color:#cbd5e1;margin-top:10px">${PHONE} · <a href="mailto:${BR.mail}" style="color:#cbd5e1">${BR.mail}</a></div>
    </div>
  </td></tr>

  <tr><td style="padding:0 20px 22px;text-align:center;font-size:11px;color:#9ca3af;line-height:1.6">
    Flughafen-München.TAXI · Eisvogelweg 2 · 85356 Freising<br>
    <a href="${siteUrl}" style="color:#9ca3af">flughafen-muenchen.taxi</a><br>
    ${t.why}<br>
    <a href="${esc(m.unsubscribeUrl)}" style="color:#6b7280;text-decoration:underline">${t.unsub}</a>
  </td></tr>
</table>
</div>`;
  return { subject: String(m.subject || '').trim(), html };
}

/** Pflicht-Fußzeile für eigene HTML-Mails (HTML-Modus): Grund + Abmeldelink. */
export function campaignFooterHtml(lang: string, unsubscribeUrl: string): string {
  const t = MK[(['de', 'en', 'tr'].includes(lang) ? lang : 'de') as Lang];
  return `<div style="text-align:center;font-family:Arial,sans-serif;font-size:11px;color:#9ca3af;line-height:1.6;padding:16px 10px">
    Flughafen-München.TAXI · Eisvogelweg 2 · 85356 Freising<br>${t.why}<br>
    <a href="${esc(unsubscribeUrl)}" style="color:#6b7280;text-decoration:underline">${t.unsub}</a></div>`;
}
