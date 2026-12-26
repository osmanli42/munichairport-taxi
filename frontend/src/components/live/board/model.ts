// Live-Tab, neue Ansicht: Datentypen und Rechenregeln. Daten: GET /admin/live-visitors (gerade online) und /admin/live/* (heute, ein Besuch, Auswertung).
import type { LivePrediction } from '../Prediction';
import type { CustomerHistoryData } from '../CustomerHistory';
import type { SmartDecision } from '@/components/discount/format';
import { isAirport } from '@/components/dashboard/shared';
import type { Tone } from '@/components/dashboard/cockpit/model';

export const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';

/** Ein Besucher, der gerade online ist (routes/tracking.ts) */
export type Live = {
  session_id: string; visitor_id: string; ua_browser: string; ua_os: string; ua_device: string; screen_w: number | null; screen_h: number | null; lang: string | null;
  referrer: string | null; utm_source: string | null; utm_medium?: string | null; utm_campaign: string | null; gclid: string | null; landing_page: string; first_seen: string; last_seen: string;
  pageview_count: number; session_seconds: number; idle_seconds: number; current_path: string; is_bot: number; site?: string | null; country: string | null; city: string | null;
  prev_visits: number; max_scroll: number | null; page_history: string | null; booking_clicks: number; price_clicks: number; form_fields_touched: number; form_fields_list: string | null; form_submit_clicks: number;
  past_bookings_count: number; session_bookings_count?: number; customer?: CustomerHistoryData | null; avg_load_ms: number | null; lat: number | null; lng: number | null;
  last_booking_pickup_address: string | null; last_booking_dropoff_address: string | null; last_booking_datetime: string | null; last_booking_trip_type: string | null; last_booking_return_datetime: string | null;
  prediction?: LivePrediction | null; smart?: SmartDecision | null; discount?: VisitorDiscount | null;
};
/** Automatischer Rabatt, den der Besucher auf der Seite hat (backend/src/services/liveQuote.ts). value: Prozent oder fester Betrag */
export type VisitorDiscount = { id: number; name: string; type: 'percent' | 'fixed'; value: number; max: number | null };
export type Trip = {
  pickup: string; dropoff: string; via: string | null; date: string | null; time: string | null; roundtrip: boolean; return_date: string | null; return_time: string | null;
  passengers: number | null; km: number | null; minutes: number | null; vehicle: string | null;
  /** voller Preis, vor dem automatischen Rabatt */
  price: number | null;
  /** Besuch, aus dem gebucht wird: das Formular holt damit seinen Rabatt */
  session?: string;
};
export type StageNo = 1 | 2 | 3 | 4;
/** Letzte Tätigkeit auf der aktuellen Seite; age = Sekunden seither */
export type Act = { kind: string; at: string; age: number };
export type Visit = {
  session_id: string; visitor_id: string; device: string | null; browser: string | null; country: string | null; city: string | null; lat: number | null; lng: number | null;
  source: string; keyword: string | null; campaign: string | null; site: string | null; landing: string | null; started: string; ended: string; seconds: number; idle: number; pages: number; last_path: string | null;
  stage: StageNo; trip: Trip | null; price: number | null; form_errors: number; tech_errors: number; calls: number; compare: number; fields: number; chat: number;
  prev_visits: number; past_bookings: number; recorded: boolean; act: Act | null; booking: { id: number; number: string; price: number; status: string; created: string } | null;
};
export type Count = { visitors: number; prices: number; form: number; bookings: number; revenue: number };
export type Today = { visits: Visit[]; today: Count; yesterday: Count; hours: Array<{ visitors: number; bookings: number }>; typical: number[]; typical_days: number; return_discount?: Record<string, number> };
export type Moment = { ts: string; type: string; target: string | null; path: string | null; act?: string | null };
export type Detail = {
  visit: Visit; prices: Record<string, number>; discount?: VisitorDiscount | null; searches: Trip[]; os: string | null; lang: string | null; screen: string | null; referrer: string | null; matchtype: string | null; scroll: number | null; load_ms: number | null;
  timeline: Moment[]; earlier: Array<{ session_id: string; started: string; seconds: number; city: string | null; source: string; stage: StageNo; booking_number: string | null }>;
  callbacks: Array<{ id: number; phone: string; name: string | null; status: string; created: string }>;
  customer: CustomerHistoryData | null; prediction: LivePrediction | null; smart: SmartDecision | null;
};
export type Slice = { key: string; sessions: number; prices: number; booked: number; revenue: number; before: number };
export type Range = 'today' | '7d' | '30d';
export type Totals = Count & { sessions: number; pages: number; bounces: number };
export type Stats = {
  range: Range; from: string; totals: Totals; before: Totals; all_bookings: number; hours: Array<{ sessions: number; booked: number }>; days: Array<{ date: string; sessions: number; booked: number }>; week: number[][];
  pages: Array<{ path: string; views: number }>; routes: Array<{ from: string; to: string; sessions: number; booked: number }>; sources: Slice[]; keywords: Slice[]; devices: Slice[]; countries: Slice[];
};
export type Callback = { id: number; phone: string; name: string | null; pickup: string | null; dropoff: string | null; distance_km: number | null; trip_datetime: string | null; passengers: number | null; status: string; minutes_ago: number; session_id?: string | null };
export type FeedType = 'new_visitor' | 'booking_completed' | 'visitor_left' | 'price_viewed' | 'booking_started' | 'form_submit' | 'milestone';
export type FeedRow = { type: FeedType; ts: string; session_id?: string; city?: string | null; country?: string | null; referrer?: string | null; utm_source?: string | null; gclid?: string | null; site?: string | null; session_seconds?: number; milestone?: number; revenue?: number };

/** Eine Zeile der Liste: Besuch von heute, live = gerade online */
export type Row = Visit & { live: Live | null; p: number | null; delta: number; bot: boolean };

// ---- Herkunft, Fahrt, Seite ---------------------------------------------------------------

/** Gleiche Namen wie sourceOf() in backend/src/services/liveBoard.ts */
export function sourceOf(s: { gclid?: string | null; utm_source?: string | null; utm_medium?: string | null; referrer?: string | null }): string {
  if (s.gclid || s.utm_source === 'google_ads' || ['cpc', 'ppc', 'paid'].includes(String(s.utm_medium || '').toLowerCase())) return 'Google Ads';
  if (s.utm_source) return /chatgpt|openai/i.test(s.utm_source) ? 'ChatGPT' : s.utm_source;
  const r = String(s.referrer || '');
  if (!r) return 'Direkt';
  return /google\./i.test(r) ? 'Google' : /bing\./i.test(r) ? 'Bing' : /duckduckgo\./i.test(r) ? 'DuckDuckGo' : /chatgpt|openai/i.test(r) ? 'ChatGPT' : /facebook|instagram/i.test(r) ? 'Social' : 'Diğer site';
}

/** Preis, den /buchen anzeigt: in der Adresse steht nur die einfache Fahrt. Dieselbe Rechnung wie formPrice in backend/src/services/liveQuote.ts */
function formPrice(q: URLSearchParams, off: Record<string, number>): number | null {
  const n = (k: string) => Number(q.get(k)) || 0, one = n('price'), usual = off[q.get('vehicle') || ''] || 5, cut = (k: string) => 1 - (q.get(k) != null ? n(k) : usual) / 100;
  if (!(one > 0)) return null;
  let sum = one;
  if (q.get('trip_type') === 'roundtrip') {
    const other = q.get('return_pickup') && q.get('return_dropoff') && n('return_price') > 0;
    sum = other ? one * cut('out_disc') + n('return_price') * cut('ret_disc') + n('return_anfahrt_cost') : one * 2 * (1 - usual / 100);
  }
  return Math.ceil((sum + n('anfahrt_cost')) * 2) / 2;
}

/** Abzug vom vollen Preis. Dieselbe Rechnung wie discountOf in backend/src/services/liveQuote.ts */
export function minusOf(d: VisitorDiscount | null | undefined, sum: number): number {
  if (!d) return 0;
  const raw = d.type === 'percent' ? sum * d.value / 100 : d.value;
  return Math.round(Math.min(raw, d.max ?? raw, sum) * 100) / 100;
}
/** Preis nach dem automatischen Rabatt, wie die Seite ihn zeigt (auf 0,50 € aufgerundet) */
export const afterDiscount = (d: VisitorDiscount | null | undefined, sum: number): number => (d ? Math.ceil((sum - minusOf(d, sum)) * 2 - 1e-9) / 2 : sum);
/** „Smart Rabatt %5“ */
export const discountText = (d: VisitorDiscount): string => `${d.name} ${d.type === 'percent' ? `%${String(d.value).replace('.', ',')}` : `${String(d.value).replace('.', ',')} €`}`;

export function tripOf(path: string | null | undefined, off: Record<string, number>): Trip | null {
  const p = String(path || ''), i = p.indexOf('?');
  if (i < 0 || !/\/(ergebnisse|buchen|anfrage)/.test(p.slice(0, i))) return null;
  const q = new URLSearchParams(p.slice(i + 1)), pickup = q.get('pickup') || q.get('from') || '', dropoff = q.get('dropoff') || q.get('to') || '';
  if (!pickup || !dropoff) return null;
  const num = (k: string) => { const n = Number(q.get(k)); return Number.isFinite(n) && n > 0 ? n : null; }, date = q.get('date');
  return {
    pickup, dropoff, via: q.get('zwischenstopp_address') || null, date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null, time: q.get('time'),
    roundtrip: q.get('trip_type') === 'roundtrip', return_date: q.get('return_date'), return_time: q.get('return_time'),
    passengers: num('passengers'), km: num('distance_km'), minutes: num('duration'), vehicle: q.get('vehicle'), price: formPrice(q, off),
  };
}

const PAGES: Array<[RegExp, string]> = [
  [/^\/$/, 'Ana sayfa'], [/^\/ergebnisse/, 'Fiyatlar'], [/^\/(buchen|anfrage)/, 'Rezervasyon formu'], [/^\/buchung-verwalten/, 'Rezervasyonunu yönetiyor'], [/^\/vehicles/, 'Araçlar'], [/^\/leistungen/, 'Hizmetler'],
  [/^\/krankenfahrten/, 'Hasta taşıma'], [/^\/sightseeing/, 'Geziler'], [/^\/business/, 'Firma müşterileri'], [/^\/treffpunkt/, 'Buluşma noktası'], [/^\/track/, 'Canlı takip'], [/^\/contact/, 'İletişim'], [/^\/about/, 'Hakkımızda'],
  [/^\/faq/, 'Sık sorulanlar'], [/^\/oktoberfest/, 'Oktoberfest'], [/^\/messe/, 'Fuar transferi'], [/^\/stadion/, 'Stadyum ve konserler'], [/^\/impressum/, 'Impressum'], [/^\/datenschutz/, 'Datenschutz'], [/^\/agb/, 'AGB'], [/^\/blog\/?$/, 'Rehber'],
];
/** Saubere Seite ohne Sprache, Suchangaben und Partner-Domain */
export function cleanPath(path: string | null | undefined): string {
  let p = String(path || '/').split(/[?#]/)[0].replace(/^flughafen-muenchen-taxi\.de/, '').replace(/^\/(de|en|tr)(?=\/|$)/, '').replace(/\.html$/, '').replace(/\/+$/, '');
  try { p = decodeURIComponent(p); } catch { /* kaputte Kodierung so lassen */ }
  return p || '/';
}
export function pageName(path: string | null | undefined): string {
  const p = cleanPath(path), known = PAGES.find(([re]) => re.test(p));
  if (known) return known[1];
  const words = p.replace(/^\/(blog\/)?/, '').replace(/[-_/]+/g, ' ').trim();
  return `${p.startsWith('/blog/') ? 'Rehber: ' : ''}${words.charAt(0).toUpperCase()}${words.slice(1)}` || p;
}

/** „Freising“, „Leopoldstraße 50“ oder „Flughafen T2“ */
export function spot(address: string | null | undefined): string {
  const a = String(address || '').trim();
  if (!a) return '?';
  if (isAirport(a)) { const t = /(?:Terminal|T)\s?([12])\b/i.exec(a)?.[1]; return t ? `Flughafen T${t}` : 'Flughafen'; }
  const town = /\b\d{5}\s+([^,(]+)/.exec(a)?.[1].trim();
  return town && !/^(münchen|munich)/i.test(town) ? town : a.split(',')[0].trim();
}
export const VEHICLES: Record<string, string> = { kombi: 'Kombi', van: 'Van', grossraumtaxi: 'Großraum' };

// ---- Zeit --------------------------------------------------------------------------------------

export function dur(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} sn`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} dk${m < 10 && s % 60 ? ` ${s % 60} sn` : ''}` : `${Math.floor(m / 60)} sa${m % 60 ? ` ${m % 60} dk` : ''}`;
}
const CLOCK = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
export const clock = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? '' : CLOCK.format(d); };
export const hourOf = (iso: string) => Number(clock(iso).slice(0, 2));
export const dayOf = (date: string, opts: Intl.DateTimeFormatOptions) => new Date(`${date}T12:00:00Z`).toLocaleDateString('tr-TR', { ...opts, timeZone: 'UTC' });
export const shortDay = (date: string) => `${dayOf(date, { weekday: 'short' })} ${date.slice(8, 10)}.${date.slice(5, 7)}.`;
/** „bugün 21:00“, „yarın 14:30“, „Paz 27.12. 06:15“ */
export function whenText(date: string | null, time: string | null, today: string): string {
  if (!date) return '';
  const gap = Math.round((Date.parse(date) - Date.parse(today)) / 864e5);
  return `${gap === 0 ? 'bugün' : gap === 1 ? 'yarın' : shortDay(date)}${time ? ` ${time.slice(0, 5)}` : ''}`;
}
export const flag = (code: string | null) => (code && /^[a-z]{2}$/i.test(code) ? String.fromCodePoint(...Array.from(code.toUpperCase()).map(c => 0x1F1A5 + c.charCodeAt(0))) : '🌍');
let names: Intl.DisplayNames | null = null;
export function countryName(code: string): string {
  if (!/^[a-z]{2}$/i.test(code)) return 'Bilinmiyor';
  try { names = names || new Intl.DisplayNames(['tr'], { type: 'region' }); return names.of(code.toUpperCase()) || code; } catch { return code; }
}
export const refOf = (id: string) => id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase();

// ---- Stufen und Zeilen ----------------------------------------------------------------------

export const STAGES: Array<{ no: StageNo; label: string; hint: string }> = [
  { no: 1, label: 'Geziyor', hint: 'Henüz fiyat görmedi' }, { no: 2, label: 'Fiyat gördü', hint: 'Fiyatları inceliyor' }, { no: 3, label: 'Formda', hint: 'Rezervasyon formunu açtı' }, { no: 4, label: 'Rezervasyon', hint: 'Bu ziyarette rezervasyon yaptı' },
];
/** Zählt nur geöffnete Seiten: ein Klick auf „Buchen“ im Menü oder eine Adresse auf der Startseite ist noch kein Formular. */
export function liveStage(s: Live): StageNo {
  if ((s.session_bookings_count ?? 0) > 0) return 4;
  const seen = [s.current_path, ...(s.page_history ? s.page_history.split('|||') : [])];
  if (seen.some(p => /\/buchen/.test(p || '') || (s.site === 'fmt' && /\/anfrage/.test(p || '')))) return 3;
  return seen.some(p => /\/ergebnisse/.test(p || '')) ? 2 : 1;
}
/** Tätigkeiten aus backend/src/services/liveSteps.ts: gerade jetzt, beim Weggehen, als Stichwort im Ablauf */
const ACTS: Record<string, [now: string, left: string, word: string]> = {
  from: ['Alış adresini giriyor', 'Alış adresinde bıraktı', 'alış adresi'], to: ['Varış adresini giriyor', 'Varış adresinde bıraktı', 'varış adresi'], address: ['Adres giriyor', 'Adreste bıraktı', 'adres'],
  date: ['Tarih seçiyor', 'Tarihte bıraktı', 'tarih'], time: ['Saat seçiyor', 'Saatte bıraktı', 'saat'], timeset: ['Tarih ve saati seçti', 'Tarihi seçip bıraktı', 'saat'], return: ['Dönüş ekliyor', 'Dönüşte bıraktı', 'dönüş'],
  pax: ['Kişi sayısını seçiyor', 'Kişi sayısında bıraktı', 'kişi sayısı'], search: ['Fiyat arıyor', 'Aramada bıraktı', ''],
  prices: ['Fiyatlara bakıyor', 'Fiyatta bıraktı', ''], car: ['Aracı seçti', 'Araç seçip bıraktı', ''], edit: ['Aramasını değiştiriyor', 'Aramayı değiştirirken bıraktı', ''],
  name: ['İsim yazıyor', 'İsimde bıraktı', 'isim'], phone: ['Telefon yazıyor', 'Telefonda bıraktı', 'telefon'], email: ['E-posta yazıyor', 'E-postada bıraktı', 'e-posta'], flight: ['Uçuş no yazıyor', 'Uçuş noda bıraktı', 'uçuş no'],
  luggage: ['Bagaj seçiyor', 'Bagajda bıraktı', 'bagaj'], sign: ['Tabela adı yazıyor', 'Tabela adında bıraktı', 'tabela adı'], note: ['Not yazıyor', 'Notta bıraktı', 'not'], promo: ['İndirim kodu giriyor', 'İndirim kodunda bıraktı', 'indirim kodu'],
  extras: ['Ek hizmet seçiyor', 'Ek hizmette bıraktı', 'ek hizmet'], invoice: ['Fatura bilgisi giriyor', 'Fatura bilgisinde bıraktı', 'fatura bilgisi'],
  card: ['Kartla ödemeyi seçti', 'Kart ödemesinde bıraktı', ''], cash: ['Nakit ödemeyi seçti', 'Ödemede bıraktı', ''], transfer: ['Havaleyi seçti', 'Ödemede bıraktı', ''],
  fix: ['Bilgilerini düzeltiyor', 'Düzeltirken bıraktı', ''], review: ['Son kontrolü yapıyor', 'Son kontrolde bıraktı', ''], send: ['Rezervasyonu gönderiyor', 'Gönderirken bıraktı', ''],
};
/** Schritte im Ablauf, die mehr sind als ein ausgefülltes Feld */
const MILES: Record<string, [Tone, string]> = {
  search: ['quiet', 'Fiyat aradı'], car: ['good', 'Aracı seçti'], edit: ['quiet', 'Aramasını değiştirdi'], card: ['info', 'Kartla ödemeyi seçti'], cash: ['info', 'Nakit ödemeyi seçti'], transfer: ['info', 'Havaleyi seçti'],
  fix: ['quiet', 'Bilgilerini düzeltmeye döndü'], review: ['good', 'Kontrol adımına geçmek istedi'], send: ['good', 'Rezervasyonu göndermeye bastı'],
};
const WHERE: Array<[RegExp, string]> = [
  [/^\/$/, 'Ana sayfada'], [/^\/blog\//, 'Rehber okuyor'], [/buchung-verwalten/, 'Rezervasyonuna bakıyor'], [/vehicles|fahrzeuge|araclar/, 'Araçlara bakıyor'], [/kontakt|contact/, 'İletişim sayfasında'], [/faq/, 'Soruları okuyor'],
];
/** Was der Besucher gerade tut (oder wobei er gegangen ist), so genau wie die Signale der Seite es hergeben */
export function doing(r: Row): string {
  if (r.stage === 4) return 'Rezervasyon yaptı';
  const path = cleanPath(r.last_path), area = /^\/(buchen|anfrage)$/.test(path) ? 3 : /^\/ergebnisse$/.test(path) ? 2 : 1, kind = r.act?.kind || '';
  if (kind.startsWith('error:')) { const word = ACTS[kind.slice(6)]?.[2]; return kind === 'error:search' ? (r.live ? 'Aramada hata aldı' : 'Arama hatasında bıraktı') : r.live ? `Hata aldı${word ? `: ${word}` : ''}` : `Hatada bıraktı${word ? `: ${word}` : ''}`; }
  if (!r.live) return ACTS[kind]?.[1] || (area === 3 || r.stage === 3 ? 'Formda bıraktı' : r.stage === 2 ? 'Fiyatta bıraktı' : 'Fiyata bakmadı');
  const now = ACTS[kind]?.[0] || (area === 3 ? 'Formu açtı' : area === 2 ? (r.stage > 2 ? 'Fiyatlara geri döndü' : 'Fiyatlara bakıyor') : WHERE.find(([re]) => re.test(path))?.[1] || 'Geziyor');
  // Seit einer halben Minute still: „yazıyor“ wäre dann nicht mehr wahr
  return r.idle > 30 ? now.replace(/yor$/, 'yordu') : now;
}
/** Hängt schon länger an derselben Stelle */
export const stuckFor = (r: Row): string => (r.live && r.stage < 4 && r.idle <= 30 && r.act && r.act.age >= 60 && !/^(timeset|car|prices)$/.test(r.act.kind) ? dur(Math.floor(r.act.age / 60) * 60) : '');

export function rowOfLive(s: Live, v: Visit | undefined, delta: number, act: Act | null, off: Record<string, number>): Row {
  const history = [s.current_path, ...(s.page_history ? s.page_history.split('|||') : []), s.landing_page], stage = liveStage(s);
  const trip = history.map(p => tripOf(p, off)).find(Boolean) || v?.trip || null, now = Date.now();
  return {
    session_id: s.session_id, visitor_id: s.visitor_id, device: s.ua_device, browser: s.ua_browser, country: s.country, city: s.city, lat: s.lat != null ? Number(s.lat) : null, lng: s.lng != null ? Number(s.lng) : null,
    source: v?.source || sourceOf(s), keyword: v?.keyword || null, campaign: s.utm_campaign, site: s.site || null, landing: s.landing_page,
    started: v?.started || new Date(now - s.session_seconds * 1000).toISOString(), ended: new Date(now - s.idle_seconds * 1000).toISOString(), seconds: s.session_seconds, idle: s.idle_seconds, pages: s.pageview_count, last_path: s.current_path,
    stage: Math.max(stage, v?.stage || 1) as StageNo, trip: trip && { ...trip, km: trip.km ?? v?.trip?.km ?? null }, price: (trip?.price != null ? afterDiscount(s.discount, trip.price) : null) ?? s.prediction?.price ?? v?.price ?? null,
    form_errors: v?.form_errors || 0, tech_errors: v?.tech_errors || 0, calls: v?.calls || 0, compare: v?.compare || 0, fields: v?.fields || 0, chat: v?.chat || 0,
    prev_visits: s.prev_visits || 0, past_bookings: s.customer ? Math.max(0, s.customer.count - (s.session_bookings_count ?? 0)) : v?.past_bookings || 0, recorded: v?.recorded || false, booking: v?.booking || null, act,
    live: s, p: s.prediction?.p ?? null, delta, bot: s.is_bot === 1,
  };
}
export const rowOfVisit = (v: Visit): Row => ({ ...v, live: null, p: null, delta: 0, bot: false });

/** Realistische Chance, aber gerade still auf Preis- oder Buchungsseite */
export const hesitating = (r: Row) => !!r.live && !r.bot && r.stage < 4 && r.p != null && r.p >= 0.12 && r.p < 0.75 && r.idle >= 20 && /\/(ergebnisse|buchen)/.test(r.last_path || '');
export const isHot = (r: Row) => !!r.live && !r.bot && r.stage < 4 && (r.p ?? 0) >= 0.4;

export function presence(r: Row): { dot: string; text: string; tone: string } {
  if (!r.live) return { dot: 'bg-gray-300', text: 'ayrıldı', tone: 'text-gray-600' };
  if (r.idle <= 10) return { dot: 'bg-emerald-500', text: 'aktif', tone: 'text-emerald-700' };
  return { dot: r.idle <= 60 ? 'bg-amber-400' : 'bg-red-400', text: `${dur(r.idle)} hareketsiz`, tone: r.idle <= 60 ? 'text-amber-800' : 'text-red-700' };
}
export const sourceTone = (source: string): Tone => (source === 'Google Ads' ? 'warn' : source === 'Direkt' ? 'quiet' : 'info');

// ---- Filter --------------------------------------------------------------------------------------

export type FilterKey = 'hot' | 'warm' | 'prices' | 'form' | 'booked' | 'error' | 'contact' | 'ads' | 'known';
export const FILTERS: Array<{ key: FilterKey; label: string; hint: string; liveOnly?: boolean; test: (r: Row) => boolean }> = [
  { key: 'hot', label: 'Sıcak', hint: 'Sipariş ihtimali %40 ve üzeri', liveOnly: true, test: r => r.stage < 4 && (r.p ?? 0) >= 0.4 },
  { key: 'warm', label: 'Ilık', hint: 'Sipariş ihtimali %12 ile %40 arası', liveOnly: true, test: r => r.stage < 4 && (r.p ?? 0) >= 0.12 && (r.p ?? 0) < 0.4 },
  { key: 'prices', label: 'Fiyatta', hint: 'Fiyatı gördü, forma geçmedi', test: r => r.stage === 2 },
  { key: 'form', label: 'Formda', hint: 'Formu açtı, rezervasyon yapmadı', test: r => r.stage === 3 },
  { key: 'booked', label: 'Rezervasyon', hint: 'Bu ziyarette rezervasyon yaptı', test: r => r.stage === 4 },
  { key: 'error', label: 'Hata aldı', hint: 'Form hatası veya teknik hata', test: r => r.form_errors + r.tech_errors > 0 },
  { key: 'contact', label: 'Yazdı veya aradı', hint: 'Chat, telefon ya da WhatsApp', test: r => r.chat + r.calls > 0 },
  { key: 'ads', label: 'Google Ads', hint: 'Reklamdan geldi', test: r => r.source === 'Google Ads' },
  { key: 'known', label: 'Eski müşteri', hint: 'Daha önce rezervasyon yapmış', test: r => r.past_bookings > 0 },
];
export function matches(r: Row, q: string): boolean {
  const words = q.toLocaleLowerCase('tr').split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [r.city, r.country && countryName(r.country), r.source, r.keyword, r.trip?.pickup, r.trip?.dropoff, r.booking?.number, r.live?.customer?.name, r.live?.customer?.phone, r.browser, r.device, r.site, refOf(r.session_id), pageName(r.last_path)].join(' ').toLocaleLowerCase('tr');
  return words.every(w => hay.includes(w));
}

// ---- Ablauf eines Besuchs ------------------------------------------------------------------

const FIELD: Array<[RegExp, string]> = [
  [/abholadresse|pickup|alış|^from/i, 'alış adresi'], [/zieladresse|destination|dropoff|varış|^to$/i, 'varış adresi'], [/zwischenstopp|stopover/i, 'ara durak'], [/lh ?1234|flug|flight|uçuş/i, 'uçuş no'], [/@|e-?mail|e-?posta/i, 'e-posta'],
  [/151|phone|telefon/i, 'telefon'], [/muster|vorname|nachname|name|isim|^ad/i, 'isim'], [/wünsche|notes?|request|not/i, 'not'], [/payment|zahlung|karte|card|ödeme/i, 'ödeme'],
];
export const fieldName = (t: string) => FIELD.find(([re]) => re.test(t))?.[1] || t.replace(/\.+$/, '').slice(0, 30);
export type Fact = { tone: Tone; text: string; at: string };
export type Step = { path: string; at: string; seconds: number; facts: Fact[] };

/** Je Seite ein Schritt, darin das Wichtigste. Eingabefelder und Klicks werden zusammengefasst. */
export function stepsOf(timeline: Moment[], end: string): Step[] {
  const steps: Step[] = [];
  let fields: string[] = [], clicks: string[] = [], since = '';
  const flush = () => {
    const step = steps[steps.length - 1];
    if (step && fields.length) step.facts.push({ tone: 'quiet', at: since, text: `Girdi: ${Array.from(new Set(fields)).join(', ')}` });
    if (step && clicks.length) step.facts.push({ tone: 'quiet', at: since, text: `Tıkladı: ${clicks.filter((c, i) => c !== clicks[i - 1]).slice(0, 5).map(c => `“${c}”`).join(', ')}${clicks.length > 5 ? ` ve ${clicks.length - 5} tıklama daha` : ''}` });
    fields = []; clicks = [];
  };
  const prices = new Map<string, Fact>();
  for (const m of timeline) {
    if (m.type === 'page') {
      flush(); prices.clear();
      const last = steps[steps.length - 1];
      if (last && last.path === m.path) continue;
      steps.push({ path: m.path || '/', at: m.ts, seconds: 0, facts: [] });
      continue;
    }
    if (!steps.length) steps.push({ path: m.path || '/', at: m.ts, seconds: 0, facts: [] });
    const add = (tone: Tone, text: string) => { flush(); const f = { tone, text, at: m.ts }; steps[steps.length - 1].facts.push(f); return f; }, t = (m.target || '').trim();
    const word = m.act ? ACTS[m.act]?.[2] : '';
    if (word && m.type !== 'field_error') { if (clicks.length) flush(); if (!fields.length) since = m.ts; fields.push(word); }
    else if (m.act && MILES[m.act]) { const [tone, text] = MILES[m.act], now = steps[steps.length - 1].facts; if (fields.length || clicks.length || now[now.length - 1]?.text !== text) add(tone, text); }
    else if (m.type === 'field_focus' || m.type === 'form_focus') { if (t && !/^(input|textarea|select)$/.test(t)) { if (clicks.length) flush(); if (!fields.length) since = m.ts; fields.push(fieldName(t)); } }
    else if (m.type === 'click') { const label = /"([^"]*)"/.exec(t)?.[1].trim() || ''; if (label.length > 2 && !/^\d+$/.test(label)) { if (fields.length) flush(); if (!clicks.length) since = m.ts; clicks.push(label.slice(0, 40)); } }
    else if (m.type === 'price_shown') {
      const [p, , car] = t.split('|'), n = Math.ceil(Number(p) * 2) / 2, text = `${VEHICLES[car] || car || 'Fiyat'} ${n.toLocaleString('de-DE', { minimumFractionDigits: 2 })} €`;
      if (!(n > 0)) continue;
      const seen = prices.get('all'); if (seen) { if (!seen.text.includes(text)) seen.text += `, ${text}`; } else prices.set('all', add('info', `Gördüğü fiyat: ${text}`));
    }
    else if (m.type === 'field_error') add('bad', `Form hatası: ${fieldName(t.split(':')[0])}${t.includes(':') ? ` (“${t.split(':').slice(1).join(':').trim()}”)` : ''}`);
    else if (m.type === 'api_error' && / network$/.test(t)) add('warn', /\/slots /.test(t) ? 'Bağlantısı kısa süre koptu (fiyat etkilenmedi)' : `Bağlantısı koptu: ${t.replace(/ network$/, '').slice(0, 80)}`);
    else if (m.type === 'js_error' || m.type === 'api_error') add('bad', `Teknik hata: ${t.slice(0, 90)}`);
    else if (m.type === 'call_click') add('good', /whatsapp/i.test(t) ? 'WhatsApp düğmesine bastı' : 'Telefon numarasına bastı');
    else if (m.type === 'tab_away') add('warn', `Başka sekmeye geçti (${t.replace(/s$/, ' sn')}), geri döndü`);
    else if (m.type === 'price_copy') add('warn', 'Fiyatı kopyaladı');
    else if (m.type === 'discount_shown') { const [n, why] = t.split('|'), v = Number(n); add('info', `İndirim gösterildi: ${v > 0 ? `${v.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €` : n}${why ? ` (${why})` : ''}`); }
    else if (m.type === 'exit_intent') add('warn', 'Sayfadan çıkmaya yöneldi');
    else if (m.type === 'consent') add('quiet', /necessary/.test(t) ? 'Çerezlerde yalnızca gerekli olanı seçti' : 'Çerezleri kabul etti');
  }
  flush();
  steps.forEach((s, i) => { s.seconds = Math.max(0, Math.round((Date.parse(steps[i + 1]?.at || end) - Date.parse(s.at)) / 1000)); });
  return steps;
}

/** Der Besuch in ein bis zwei Sätzen */
export function story(r: Row, eur: (n: number) => string): string {
  const by = r.device === 'mobile' ? 'Telefonla' : r.device === 'tablet' ? 'Tabletle' : 'Bilgisayardan';
  const from = r.source === 'Google Ads' ? `Google Ads${r.keyword ? ` (“${r.keyword}”)` : ''} üzerinden` : r.source === 'Direkt' ? 'doğrudan' : `${r.source} üzerinden`;
  const did: string[] = [];
  if (r.stage === 1) did.push('henüz fiyata bakmadı');
  if (r.stage >= 2) did.push(r.price ? `${eur(r.price)} fiyatını gördü` : 'fiyatları gördü');
  if (r.stage === 3) did.push(r.fields ? `formda ${r.fields} alana girdi` : 'formu açtı');
  if (r.form_errors) did.push(`${r.form_errors} kez form hatası aldı`);
  if (r.tech_errors) did.push('teknik hatayla karşılaştı');
  if (r.compare) did.push('başka bir sekmeyle karşılaştırdı');
  if (r.calls) did.push('telefon veya WhatsApp düğmesine bastı');
  if (r.booking) did.push(`${eur(r.booking.price)} tutarında rezervasyon yaptı`);
  const end = r.live ? '' : r.stage === 4 ? '' : ` ${dur(r.seconds)} sonra ${r.stage === 3 ? 'formu yarım bırakıp ayrıldı' : 'ayrıldı'}.`;
  return `${by} ${from} geldi, ${did.length > 1 ? `${did.slice(0, -1).join(', ')} ve ${did[did.length - 1]}` : did[0]}.${end}`;
}
export const langOf = (path: string | null): 'de' | 'en' | 'tr' => (/^\/en(\/|\?|$)/.test(path || '') ? 'en' : /^\/tr(\/|\?|$)/.test(path || '') ? 'tr' : 'de');

/** Das Chatfenster gibt es nur auf unserer Seite: Bots und Besucher der Partnerseite (fmt) sind nicht erreichbar */
/** Fenster über der Live-Seite: solange eines offen ist, gehören ihm die Tasten */
export const MODAL = '.fixed.inset-0.z-50, .fixed.inset-0.z-\\[60\\], .fixed.inset-0.z-\\[70\\], .fixed.inset-0.z-\\[80\\], .fixed.inset-0.z-\\[100\\]';
export const canChat = (r: Row | null) => !!r && !r.bot && r.site !== 'fmt';
