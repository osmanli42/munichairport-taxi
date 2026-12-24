// Absender-Marke der Kundenmails. Buchungen von flughafen-muenchen-taxi.de ("fmt") kommen über
// dessen Backend (POST /api/book → /api/bookings) und bekommen ihr eigenes Erscheinungsbild:
// Logo, Farben, Fahrzeugbilder, Absender und Kontaktadresse von flughafen-muenchen-taxi.de.
// Funktionslinks (Buchung verwalten, Treffpunkt, Live-Tracking) bleiben auf
// flughafen-muenchen.taxi, weil es diese Seiten nur dort gibt.
// Buchungen von taxifreising.de ("tf") laufen genauso, mit eigenem Aussehen (weißer Kopf mit Logo,
// Taxi-Karoband, Gelb/Dunkelblau, ohne Emojis) und dem Absender „Taxi Freising“.

/** Kennzeichen am Anfang der Notiz, das fmt bei jeder Buchung setzt (fmt backend/src/routes/book.ts). */
export const FMT_NOTE_TAG = '[flughafen-muenchen-taxi.de]';

/** Kennzeichen am Anfang der Notiz, das taxifreising.de setzt (taxifreising backend/src/routes/book.ts). */
export const TF_NOTE_TAG = '[taxifreising.de]';

export type BrandKey = 'main' | 'fmt' | 'tf';

export interface MailBrand {
  key: BrandKey;
  name: string;            // Anzeigename im Absender und im Fuß
  site: string;            // Startseite (Fuß, „Neue Buchung“)
  siteLabel: string;
  mail: string;            // Kontakt- und Antwortadresse
  /** Absender, wenn die Domain bei Resend bestätigt ist; sonst fällt sendWithBrand auf FALLBACK_FROM zurück */
  from: string;
  pageBg: string;
  font: string;
  colors: {
    navy: string; navy2: string; gold: string; goldSoft: string; goldLine: string;
    text: string; muted: string; line: string; soft: string; green: string;
  };
  /** Kopf-Logo (HTML) für den dunklen Kopfbereich */
  logoHtml: string;
  /** Eigene Kopfzeilen (<tr>…) über dem dunklen Bereich; das Logo steht dann dort */
  topHtml?: string;
  vehicleImg: (key: string) => string;
  /** Letzter Schliff am fertigen Text/HTML (Ecken, Emojis …) */
  polish?: (s: string) => string;
}

const MAIN_SITE = 'https://flughafen-muenchen.taxi';
const FMT_SITE = 'https://www.flughafen-muenchen-taxi.de';

export const FALLBACK_FROM = 'Flughafen-muenchen.TAXI <info@flughafen-muenchen.taxi>';

export const MAIN_BRAND: MailBrand = {
  key: 'main',
  name: 'Flughafen-München.TAXI',
  site: MAIN_SITE,
  siteLabel: 'flughafen-muenchen.taxi',
  mail: 'info@flughafen-muenchen.taxi',
  from: FALLBACK_FROM,
  pageBg: '#eef1f5',
  font: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
  colors: {
    navy: '#0f2747', navy2: '#1a365d', gold: '#c99a2e', goldSoft: '#fdf6e3', goldLine: '#f1e2b8',
    text: '#111827', muted: '#6b7280', line: '#e5e7eb', soft: '#f6f7f9', green: '#047857',
  },
  logoHtml: `<img src="${MAIN_SITE}/images/logo-wide-400.webp" width="200" alt="Flughafen-München.TAXI" style="display:block;border:0;max-width:200px;height:auto">`,
  vehicleImg: (key) => `${MAIN_SITE}/images/${key}.webp`,
};

// Farben/Schrift wie auf flughafen-muenchen-taxi.de (assets/site.css: --night, --gold, --bg, --line)
const FMT_IMG: Record<string, string> = { kombi: 'car_kombi', van: 'car_van', grossraumtaxi: 'car_van' };

export const FMT_BRAND: MailBrand = {
  key: 'fmt',
  name: 'Flughafen München Taxi',
  site: FMT_SITE,
  siteLabel: 'flughafen-muenchen-taxi.de',
  mail: 'info@flughafen-muenchen-taxi.de',
  from: 'Flughafen München Taxi <info@flughafen-muenchen-taxi.de>',
  pageBg: '#F6F3EE',
  font: "'DM Sans','Helvetica Neue',Helvetica,Arial,sans-serif",
  colors: {
    navy: '#0D121B', navy2: '#5c4a26', gold: '#C9A76B', goldSoft: '#FBF7EE', goldLine: '#EADCBF',
    text: '#141414', muted: '#7a766e', line: '#E2DDD4', soft: '#F6F3EE', green: '#2f7d4f',
  },
  logoHtml: `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>
    <td style="vertical-align:middle;padding-right:12px"><img src="${FMT_SITE}/assets/brand/logo-m-h.png" width="64" height="42" alt="" style="display:block;border:0;width:64px;height:auto"></td>
    <td style="vertical-align:middle;border-left:1px solid rgba(201,167,107,.45);padding-left:12px">
      <div style="font-family:'Plus Jakarta Sans','Helvetica Neue',Arial,sans-serif;font-size:15px;font-weight:800;color:#fff;letter-spacing:.01em;line-height:1.15">Flughafen München</div>
      <div style="font-size:11px;font-weight:600;color:#C9A76B;letter-spacing:.32em;text-transform:uppercase;line-height:1.5">Taxi</div>
    </td>
  </tr></table>`,
  vehicleImg: (key) => `${FMT_SITE}/images/home/${FMT_IMG[key] || 'car_kombi'}.webp`,
};

// Farben/Schrift wie auf taxifreising.de (tools/basis.css): Dunkelblau, Taxigelb, heller Grund
const TF_SITE = 'https://taxifreising.de';
const TF_CHECKER = `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed">${[0, 1].map((row) => `<tr>${
  Array.from({ length: 40 }, (_, i) => `<td height="6" bgcolor="${(i + row) % 2 ? '#FFCC00' : '#122B40'}" style="height:6px;line-height:6px;font-size:0;background:${(i + row) % 2 ? '#FFCC00' : '#122B40'}">&nbsp;</td>`).join('')}</tr>`).join('')}</table>`;
const TF_FONT = "'Barlow','Helvetica Neue',Helvetica,Arial,sans-serif";
const TF_LOGO = `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>
    <td style="vertical-align:middle;padding-right:14px"><a href="${TF_SITE}"><img src="${TF_SITE}/images/logo.png" width="62" height="76" alt="Freising Taxi" style="display:block;border:0;width:62px;height:76px"></a></td>
    <td style="vertical-align:middle;font-family:${TF_FONT};text-align:left">
      <div style="font-size:23px;font-weight:800;color:#122B40;line-height:1.15">TaxiFreising.de</div>
      <div style="font-size:14px;color:#445766;line-height:1.4">Ihr Taxi in Freising, Tag und Nacht</div>
    </td>
  </tr></table>`;

export const TF_BRAND: MailBrand = {
  key: 'tf',
  name: 'Taxi Freising',
  site: TF_SITE,
  siteLabel: 'taxifreising.de',
  // Wunsch des Betreibers: alles läuft über info@flughafen-muenchen.taxi (bei Resend bestätigt)
  mail: 'info@flughafen-muenchen.taxi',
  from: 'Taxi Freising <info@flughafen-muenchen.taxi>',
  pageBg: '#F1F5F7',
  font: TF_FONT,
  colors: {
    navy: '#122B40', navy2: '#00558C', gold: '#FFCC00', goldSoft: '#FFF8DB', goldLine: '#F5DE85',
    text: '#122B40', muted: '#5A6B78', line: '#D9E2E8', soft: '#F1F5F7', green: '#1F7A4D',
  },
  logoHtml: TF_LOGO,
  topHtml: `<tr><td style="background:#fff;padding:16px 20px">${TF_LOGO}</td></tr><tr><td style="padding:0">${TF_CHECKER}</td></tr>`,
  vehicleImg: (key) => `${TF_SITE}/images/mail-${key === 'kombi' ? 'kombi' : 'van'}.jpg`,
  polish: (s) => s
    .replace(/🧳 (\d+) Stück/g, '$1 × Gepäck').replace(/🧳 (\d+) pcs/g, '$1 × luggage').replace(/🧳 (\d+) adet/g, '$1 × bagaj')
    .replace(/(?![©®™#*\d])\p{Extended_Pictographic}[\u{FE0F}\u{200D}]*\s?/gu, '')
    .replace(/ [—–] /g, ', ')
    .replace(/border-radius:(?:18|14|12)px/g, 'border-radius:8px')
    .replace(/border-radius:10px/g, 'border-radius:6px')
    .replace(/border-radius:999px/g, 'border-radius:4px'),
};

/** Fertige Mail einer Marke: { subject, html } mit ihrem letzten Schliff. */
export function polishMail<T extends { subject: string; html: string }>(brand: MailBrand, m: T): T {
  return brand.polish ? { ...m, subject: brand.polish(m.subject), html: brand.polish(m.html) } : m;
}

/** Marke einer Buchung: Spalte bookings.site oder (ältere Daten) das Notiz-Kennzeichen. */
export function brandOf(b: { site?: string | null; notes?: string | null } | null | undefined): MailBrand {
  if (!b) return MAIN_BRAND;
  const notes = String(b.notes || '').trimStart();
  if (b.site === 'fmt' || notes.startsWith(FMT_NOTE_TAG)) return FMT_BRAND;
  if (b.site === 'tf' || notes.startsWith(TF_NOTE_TAG)) return TF_BRAND;
  return MAIN_BRAND;
}

/**
 * Zahlungswunsch einer taxifreising.de-Buchung: gezahlt wird im Fahrzeug (payment_method 'cash'),
 * der Kunde kann dort aber Karte oder Rechnung (Firma) wählen. null = bar oder andere Seite.
 */
export function payWish(b: { site?: string | null; notes?: string | null }): 'card' | 'invoice' | null {
  if (brandOf(b).key !== 'tf') return null;
  const m = String(b.notes || '').match(/ · Zahlung: (Karte im Fahrzeug|Rechnung \(Firma\)) gewünscht/);
  return !m ? null : m[1].startsWith('Karte') ? 'card' : 'invoice';
}

/**
 * Notiz für die Kundenmail: fmt-Kennzeichen und interne Zusätze (Anrede) entfernen,
 * die das Backend von fmt vorne anhängt ("[flughafen-muenchen-taxi.de] · Anrede: Herr · …").
 */
export function customerNotes(notes: string | undefined | null): string {
  let n = String(notes || '').trim();
  const tag = [FMT_NOTE_TAG, TF_NOTE_TAG].find((t) => n.startsWith(t));
  if (!tag) return n;
  n = n.slice(tag.length);
  // Bei taxifreising.de steht der Zahlungswunsch schon in der Zeile „Zahlung“ (payWish)
  if (tag === TF_NOTE_TAG) n = n.replace(/ · Zahlung: [^·]* gewünscht(?= ·|$)/, '');
  return n.split(' · ').map((p) => p.trim()).filter((p) => p && !/^Anrede:/i.test(p)).join(' · ');
}

// ---- Versand ------------------------------------------------------------------------------
// Resend versendet nur von bestätigten Domains. Solange flughafen-muenchen-taxi.de dort nicht
// bestätigt ist, geht die Mail mit fmt-Namen über die bestätigte Adresse raus; Antworten landen
// trotzdem bei info@flughafen-muenchen-taxi.de (Reply-To). Sobald die Domain bestätigt ist,
// gilt automatisch der echte fmt-Absender — keine Codeänderung nötig.

export const isUnverifiedDomainError = (msg: unknown) => /not verified|verify your domain/i.test(String(msg || ''));

/** Ersatzabsender, falls die Domain der Marke bei Resend (noch) nicht bestätigt ist. */
export function fallbackFrom(brand: MailBrand): string {
  return brand.key === 'main' ? FALLBACK_FROM : `${brand.name} <info@flughafen-muenchen.taxi>`;
}

/** Absender-Felder einer Kundenmail (from + replyTo). Hauptmarke unverändert. */
export function senderFields(brand: MailBrand): { from: string; replyTo?: string } {
  return brand.key === 'main' ? { from: brand.from } : { from: brand.from, replyTo: brand.mail };
}
