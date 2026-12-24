// Replay: "tam olarak nerede bıraktı" ve hata mesajlarının anlamı.
// Ham olaylar (düğme metni, alan adı, hata yazısı) burada tek tip, Türkçe ve gruplanabilir hale gelir;
// pano, analiz ve sorun listesi aynı sözlüğü kullanır.

import { FMT_PATH_PREFIX } from '../utils/partnerSite';
import type { Step } from './replayBoard';

// ---- Alanlar ------------------------------------------------------------------------------

// Alan adı bazen etiket ("Vorname"), bazen boş alandaki örnek yazıdır ("Max Mustermann") — müşterinin dilinde
const FIELDS: Array<[string, string, RegExp]> = [
  ['cardno', 'Kart numarası', /1234 5678|kartennummer|card number|kart numaras/i],
  ['cardname', 'Kart sahibi', /karteninhaber|card holder|kart sahibi/i],
  ['cardexp', 'Kart son kullanma tarihi', /mm\s*\/\s*yy|gültig bis|expiry|son kullanma/i],
  ['invoice', 'Fatura adresi', /firmenname|company name|firma ad|rechnung/i],
  ['sign', 'Karşılama tabelası (Abholschild)', /abholschild|pickup sign|tabela|familie|family|család|ailesi/i],
  ['to', 'Zieladresse', /^ziel|destin|célcím|määränpää|προορισμ|الوجهة|bestemming|^varış/i],
  ['from', 'Abholadresse', /^abhol|pick-?up|collection|recogida|collecte|prise en charge|ritiro|nouto|átvételi|upphämt|παραλαβ|الاستلام|сбора|ġbir|ophaal|^alış/i],
  ['email', 'E-posta', /@|e-?mail|e-posta/i],
  ['phone', 'Telefon', /^\+?\d[\d\s.…]*$|\+49|phone|telefon|handy|mobil|cep num/i],
  ['flight', 'Uçuş numarası', /lh ?\d{3,4}|flug(?!hafen)|flight|uçuş/i],
  ['last', 'Nachname', /^mustermann$|nachname|last name|soyad/i],
  ['name', 'Ad / Vorname', /max mustermann|^max$|vorname|first name|^name|^ad$/i],
  ['notes', 'Not', /wünsche|requests|anmerkung|notes?\b|kindersitz|^not /i],
  ['luggage', 'Bagaj sayısı', /gepäck|luggage|bagaj/i],
  ['payment', 'Ödeme yöntemi', /payment|zahlung|ödeme/i],
  ['country', 'Telefon ülke kodu', /land suchen|search country|ülke ara/i],
  ['promo', 'İndirim kodu', /gutschein|promo|rabatt|kupon/i],
  ['no', 'Rezervasyon numarası', /MAT\d/i],
  ['address', 'Adres', /adress|address|adres/i],
];
export function fieldOf(raw: string): { key: string; label: string } | null {
  const t = raw.trim();
  if (!t || /^(input|textarea|select|tel|text)$/i.test(t)) return null;
  const hit = FIELDS.find((f) => f[2].test(t));
  return hit ? { key: hit[0], label: hit[1] } : { key: `x-${t.slice(0, 24).toLowerCase()}`, label: t.slice(0, 40) };
}
const SEARCH_FIELDS = new Set(['from', 'to', 'address']);

// ---- Kaydın içinden okunan bulgular (replayAnalysis yazar) ------------------------------------

/** number = site ev numarası istedi (sorun değildir) */
export type Hit = { k: 'rage' | 'dead' | 'number'; at: number; label: string };
/** replay_insights.detail → bulgular */
export function hitsOf(detail: string | null | undefined): Hit[] { try { return detail ? (JSON.parse(detail) as Hit[]) : []; } catch { return []; } }

// ---- Hata mesajları -------------------------------------------------------------------------

/** field: müşteri formda takıldı · address: adres listeden seçilmedi · rule: site kuralı (hata değil) · hint: yalnızca yönlendirme, hiç sayılmaz */
export type ErrorClass = 'field' | 'address' | 'rule' | 'hint';
export function classifyField(raw: string): { cls: ErrorClass; key: string; label: string } {
  const at = raw.indexOf(':'), field = at > 0 ? raw.slice(0, at).trim() : '', msg = (at > 0 ? raw.slice(at + 1) : raw).trim();
  // Eksik ev numarası hata sayılmaz: müşteri sokağı yazmıştır, mesaj sadece yönlendirir
  if (/hausnummer|house number|ev numaras/i.test(raw)) return { cls: 'hint', key: 'hint:number', label: 'Ev numarası istendi' };
  if (/im voraus|in advance|önceden/i.test(raw)) return { cls: 'rule', key: 'rule:soon', label: 'Çok kısa süre kala aradı (1,5 saatten az)' };
  if (/nur flughafentransfers|only offer airport|sadece havaliman/i.test(raw)) return { cls: 'rule', key: 'rule:area', label: 'Havalimanı dışı yolculuk istedi' };
  if (/route konnte|calculate route|rota hesap/i.test(raw)) return { cls: 'field', key: 'field:route', label: 'Rota hesaplanamadı' };
  if (/bitte datum|select a date|tarih seçin/i.test(raw)) return { cls: 'field', key: 'field:date', label: 'Tarih seçmeden aradı' };
  const to = /zieladresse|destination|varış adresi/i.test(msg), from = /abholadresse|pickup address|alış adresi/i.test(msg);
  if (from || to) {
    const name = to ? 'Zieladresse' : 'Abholadresse', typed = /vorschlagsliste|suggestion list|öneri listesi/i.test(raw), back = /rückfahrt|return|dönüş/i.test(msg) ? 'Dönüş: ' : '';
    return { cls: 'address', key: `address:${to ? 'to' : 'from'}:${typed ? 'list' : 'empty'}`, label: `${back}${name} ${typed ? 'yazdı ama listeden seçmedi' : 'boşken aradı'}` };
  }
  const f = fieldOf(field), empty = /erforderlich|required|gerekli/i.test(msg) && !/gültige|valid|geçerli/i.test(msg);
  return { cls: 'field', key: `field:${f?.key || 'form'}:${empty ? 'empty' : 'bad'}`, label: `${f?.label || field || 'Form'}: ${empty ? 'boş bırakıldı' : 'geçersiz girildi'}` };
}

const API_NAMES: Array<[RegExp, string]> = [
  [/calculate-price|\/prices|fixed-routes|plz-surcharges|pflichtgebiet/, 'Fiyat hesaplama'], [/maps\/(autocomplete|address-places|geocode)/, 'Adres önerileri'], [/maps\//, 'Rota hesaplama'],
  [/stripe|payment|setup-intent/, 'Kart ödemesi'], [/bookings?(\/|\s|$)/, 'Rezervasyon gönderme'], [/flight/, 'Uçuş sorgusu'], [/validate-phone|phone/, 'Telefon kontrolü'], [/promo|discount|gutschein/, 'İndirim kodu'],
];
export function classifyTech(type: string, raw: string): { key: string; label: string } {
  if (type === 'js_error') {
    const msg = raw.replace(/^(Uncaught|unhandled:)\s*/i, '').replace(/\?[^\s:]*/g, '');
    return { key: `js:${msg.replace(/:\d+$/, '').slice(0, 150)}`, label: `Sayfa hatası: ${msg.split(' @ ')[0].slice(0, 90)}` };
  }
  const path = raw.replace(/\?\S*/, '').replace(/\/\d+(?=\/|\s|$)/g, '/:id'), code = path.split(' ').pop() || '', name = API_NAMES.find(([re]) => re.test(path))?.[1] || path.split(' ')[1] || path;
  return { key: `api:${path.slice(0, 150)}`, label: `${name}: ${code === 'network' ? 'sunucuya ulaşılamadı' : `sunucu ${code} döndürdü`}` };
}

// ---- Düğmeler ------------------------------------------------------------------------------

type Kind = 'search' | 'book' | 'review' | 'submit' | 'date' | 'count' | 'swap' | 'pay' | 'cookie' | 'edit' | 'back' | 'phone' | 'other';
/** visitor_events'teki click hedefi: `button.sinif "Metin" -> adres` */
export function clickOf(raw: string): { kind: Kind; label: string } | null {
  const m = /"([^"]*)"?(?:\s*->\s*(\S+))?/.exec(raw), text = (m?.[1] || '').replace(/\s+/g, ' ').trim(), href = m?.[2] || '';
  if (/^(tel:|whatsapp:)|wa\.me|api\.whatsapp/i.test(href)) return { kind: 'phone', label: /^tel:/i.test(href) ? 'Telefon numarası' : 'WhatsApp' };
  if (!text) return null;
  if (/akzeptier|nur notwendige|accept|necessary|reject|kabul et|sadece gerekli|einstellungen/i.test(text) && !/buch/i.test(text)) return { kind: 'cookie', label: 'Çerez seçimi' };
  if (/^(suchen|search|ara|taxi suchen)$/i.test(text)) return { kind: 'search', label: `«${text}» düğmesi` };
  if (/(fahrzeug buchen|book this vehicle|bu aracı|jetzt buchen|book now)/i.test(text) && !/verbindlich/i.test(text)) return { kind: 'book', label: `«${cut(text)}» düğmesi` };
  if (/^(weiter zur überprüfung|continue to review|kontrol et)$/i.test(text)) return { kind: 'review', label: `«${text}» düğmesi` };
  if (/verbindlich buchen|confirm booking|book (now )?(bindingly|with obligation)|rezervasyonu (onayla|tamamla)|zahlungspflichtig/i.test(text)) return { kind: 'submit', label: `«${cut(text)}» düğmesi` };
  if (/^(\d{1,2}|[‹›▲▼<>]|[‹›]{2})$/.test(text) || /^(hin|rück)fahrt\d|^(outward|return|one.?way|pick.?up).*\d{4}|\d{2}\.\d{2}\.\d{4}/i.test(text)) return { kind: 'date', label: 'Tarih / saat seçici' };
  if (/^(bestätigen|confirm|onayla)$/i.test(text)) return { kind: 'date', label: `Tarih / saat: «${text}»` };
  if (/^[+−–-]$/.test(text)) return { kind: 'count', label: 'Kişi / bagaj sayısı (+/−)' };
  if (/tauschen|swap|değiştir$/i.test(text) && /adress|address|adres/i.test(text)) return { kind: 'swap', label: 'Adresleri yer değiştirme' };
  // Ödeme kutusunun yazısı bitişik gelir ("KreditkarteVisa, Mastercard"): yalnızca yöntemin adı alınır
  const pay = /^(kreditkarte|credit card|kredi kartı|barzahlung|bar|cash|nakit|überweisung|bank transfer|paypal|apple pay|google pay)/i.exec(text);
  if (pay) return { kind: 'pay', label: `Ödeme: «${pay[0]}»` };
  if (/suche ändern|change search|aramayı değiştir|^ändern$|^change$/i.test(text)) return { kind: 'edit', label: `«${cut(text)}»` };
  if (/^zurück|^back|dön$/i.test(text)) return { kind: 'back', label: `«${cut(text)}»` };
  return { kind: 'other', label: `«${cut(text)}»` };
}
const cut = (s: string) => (s.length > 34 ? `${s.slice(0, 33).trim()}…` : s);

// ---- Sayfa adları ---------------------------------------------------------------------------

const PAGES: Record<string, string> = {
  about: 'Hakkımızda', agb: 'AGB', business: 'Business', contact: 'İletişim', datenschutz: 'Datenschutz', faq: 'FAQ', impressum: 'Impressum', krankenfahrten: 'Krankenfahrten', leistungen: 'Leistungen',
  sightseeing: 'Sightseeing', vehicles: 'Araçlar', track: 'Canlı takip', 'treffpunkt-flughafen-muenchen': 'Treffpunkt', blog: 'Blog',
};
export function pageName(path: string, step: Step): string {
  if (step === 'home') return path.startsWith(FMT_PATH_PREFIX) ? 'Partner ana sayfası' : 'Ana sayfa';
  if (step === 'prices') return 'Fiyat sayfası';
  if (step === 'form') return path.startsWith(FMT_PATH_PREFIX) ? 'Partner talep formu' : 'Rezervasyon formu';
  if (step === 'done') return 'Onay sayfası';
  if (step === 'manage') return 'Buchung verwalten';
  const p = path.split('?')[0].replace(FMT_PATH_PREFIX, '').replace(/^\/(en|tr|de)(?=\/|$)/, '').replace(/\.html$|\/$/g, ''), slug = p.split('/').pop() || '';
  if (p.startsWith('/blog/')) return `Blog: ${title(slug)}`;
  return PAGES[slug] || title(slug) || 'Sayfa';
}
const title = (s: string) => decodeURIComponent(s).split('-').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ').slice(0, 44);

// ---- Nerede bıraktı ---------------------------------------------------------------------------

/** number = site ev numarası istedi (hata değildir, bıraktığı yeri netleştirir) */
export type Act = { type: 'click' | 'focus' | 'error' | 'number'; raw: string; at: number; step: Step };
export interface Leave {
  /** Gruplama anahtarı: aynı yerde bırakanlar birlikte sayılır */
  key: string;
  /** Hangi sayfa · hangi adım */
  page: string;
  /** Sayfanın neresinde */
  spot: string;
  /** Son bastığı / doldurduğu şey ve üstünden geçen saniye */
  last: string | null; idle: number | null;
  /** Fiyatı gördükten kaç saniye sonra çıktı */
  afterPrice: number | null;
  /** Son sayfada geçirdiği saniye */
  stay: number;
}

export function leavePlace(x: { path: string; step: Step; since: number; acts: Act[]; dur: number; seenAt: number | null; scroll: number }): Leave {
  // Olaylar 5 sn'de bir toplu gelir; sayfa geçişinden hemen önce yazılan olay yeni sayfaya sayılmasın diye adım olayın kendi yolundan alınır
  const here = x.acts.filter((a) => a.step === x.step && a.at >= x.since - 8), clicks = here.flatMap((a) => { const c = a.type === 'click' ? clickOf(a.raw) : null; return c && c.kind !== 'cookie' ? [{ ...c, at: a.at }] : []; });
  const focus = here.flatMap((a) => { const f = a.type === 'focus' ? fieldOf(a.raw) : null; return f ? [{ ...f, at: a.at }] : []; }), errs = here.filter((a) => a.type === 'error').map((a) => ({ ...classifyField(a.raw), at: a.at })).filter((e) => e.cls !== 'hint');
  const lastClick = clicks[clicks.length - 1], lastFocus = focus[focus.length - 1], lastErr = errs[errs.length - 1], find = (k: Kind) => [...clicks].reverse().find((c) => c.kind === k);
  const page = pageName(x.path, x.step), fmt = x.path.startsWith(FMT_PATH_PREFIX) ? 'fmt-' : '', read = x.scroll >= 90 ? 'sonuna kadar okudu' : x.scroll >= 25 ? `%${x.scroll} aşağı indi` : 'aşağı inmedi';
  let key = 'look', where = page, spot = '';

  if (x.step === 'form') {
    const review = find('review'), submit = find('submit'), field = lastFocus, failed = review && errs.some((e) => e.at >= review.at - 1);
    // "Weiter" sonrası tekrar form alanına dokunduysa kontrol ekranına geçememiş ya da geri dönmüştür
    const onReview = review && !failed && !focus.some((f) => f.at > review.at + 1);
    if (submit && submit.at >= (review?.at || 0)) { where = `${page} · 3/4 Kontrol`; key = 'submit'; spot = `${submit.label}ne bastı, rezervasyon oluşmadı`; }
    else if (onReview) { where = `${page} · 3/4 Kontrol`; key = 'review'; spot = 'özeti gördü, onaylamadan çıktı'; }
    else {
      where = fmt ? page : `${page} · 2/4 Bilgiler`;
      if (lastErr && (!field || lastErr.at >= field.at - 2)) { key = `err:${lastErr.key}`; spot = `takıldığı hata: ${lastErr.label}`; }
      else if (review && failed) { key = 'review-failed'; spot = '«Weiter» dedi, form kabul etmedi'; }
      else if (lastClick?.kind === 'pay' && (!field || lastClick.at >= field.at)) { key = 'pay'; spot = `ödeme seçiminde (${lastClick.label.replace('Ödeme: ', '')})`; }
      else if (lastClick?.kind === 'back') { key = 'back'; spot = 'formdan geri dönmek istedi'; }
      else if (field) { key = `field:${field.key}`; spot = `${field.label} alanında`; }
      else { key = 'untouched'; spot = clicks.length ? 'hiçbir alanı doldurmadı' : `forma hiç dokunmadı, ${read}`; }
    }
  } else if (x.step === 'prices') {
    const edit = find('edit'), book = find('book');
    if (book && book.at >= (edit?.at || 0)) { key = 'book'; spot = `${book.label}ne bastı, form açılmadan çıktı`; }
    else if (edit && lastClick === edit) { key = 'edit'; spot = 'aramayı değiştirmek istedi'; }
    else if (lastFocus) { key = `field:${lastFocus.key}`; spot = `aramayı düzeltiyordu: ${lastFocus.label}`; }
    else if (lastClick) { key = 'looked'; spot = 'araçlara baktı, seçmedi'; }
    else { key = 'untouched'; spot = 'fiyatı gördü, hiçbir şeye basmadı'; }
  } else {
    const search = find('search'), field = [...focus].reverse().find((f) => SEARCH_FIELDS.has(f.key)), date = find('date');
    if (lastErr && lastErr.at >= (lastFocus?.at ?? 0) - 6) { key = `err:${lastErr.key}`; spot = lastErr.label; }
    else if (search && search.at >= (field?.at || 0)) { const no = here.some((a) => a.type === 'number'); key = no ? 'search-number' : 'search'; spot = no ? `${search.label}ne bastı, adreste ev numarası eksikti` : `${search.label}ne bastı, fiyat sayfası açılmadı`; }
    else if (date && date.at >= (field?.at || 0)) { key = 'date'; spot = 'tarih / saat seçerken'; }
    else if (field) { key = `field:${field.key}`; spot = `arama kutusu, ${field.label} alanında`; }
    else if (lastFocus) { key = `field:${lastFocus.key}`; spot = `${lastFocus.label} alanında`; }
    else if (lastClick) { key = 'clicked'; spot = `aramaya başlamadı, ${read}`; }
    else { key = 'untouched'; spot = `hiçbir şeye dokunmadı, ${read}`; }
  }
  const f = lastFocus && (!lastClick || lastFocus.at >= lastClick.at) ? { label: `${lastFocus.label} alanı`, at: lastFocus.at } : lastClick || null;
  return {
    key: `${fmt}${x.step === 'page' ? 'page' : x.step}:${key}`, page: where, spot, last: f?.label || null, idle: f ? Math.max(0, x.dur - f.at) : null,
    afterPrice: x.seenAt !== null ? Math.max(0, x.dur - x.seenAt) : null, stay: Math.max(0, x.dur - x.since),
  };
}
