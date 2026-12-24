// Replay panosu: tipler, filtreler, kuyruklar, sayılar. Sunucu bütün kayıtları küçük satırlar olarak yollar
// (backend/src/services/replayBoard.ts); süzme ve sayma burada yapılır, bu yüzden her sayı tıklanınca açılan listeyle aynıdır.
import type { SmartDecision } from '@/components/discount/format';
import { addDays, dayLabel, isAirport } from '../../dashboard/shared';

export type Step = 'home' | 'prices' | 'form' | 'done' | 'manage' | 'page';
export type Stage = 'booked' | 'called' | 'form' | 'prices' | 'landing';
export type Why = 'tech' | 'soon' | 'area' | 'address' | 'field' | 'rage' | 'slow' | 'compare' | 'price' | 'explore' | 'form' | 'think' | 'bounce' | 'nolook';
export type Src = 'ads' | 'search' | 'ai' | 'direct' | 'other';
export type ErrorType = 'field' | 'address' | 'rule' | 'js' | 'api' | 'dead' | 'rage';
export type RowError = { t: ErrorType; key: string; label: string; at: number; step: Step; raw?: string; minor?: boolean };
export type BookingRef = { id: number; no: string; price: number; name: string; at: number };
export type Trip = { from: string; to: string; price: number | null; km: number | null; vehicle: string | null; date: string | null; time: string | null; pax: number | null; round: boolean };
export type Leave = { key: string; page: string; spot: string; last: string | null; idle: number | null; afterPrice: number | null; stay: number };
export interface Row {
  id: string; visitor: string | null; at: number; day: string; hour: number; dur: number; active: number | null; bytes: number;
  site: string | null; device: string | null; browser: string | null; os: string | null; country: string | null; city: string | null; lang: string | null; variant: string | null;
  src: Src; from: string; campaign: string | null; keyword: string | null; landing: string | null;
  steps: Array<[Step, number]>; dots: Array<[string, number]>; errors: RowError[]; hints: number; left: Leave | null;
  stage: Stage; match: 'session' | 'visitor' | null; booking: BookingRef | null; later: BookingRef | null; before: boolean;
  trip: Trip | null; routes: number; price: number | null; calls: number; callback: boolean; away: number; lastField: string | null; slow: number; rage: number; dead: number; visits: number;
  why: Why | null; own: boolean; star: boolean; watched: boolean; note: string | null; notes: number; tags: number[];
  /** Tarayıcıda hesaplanır: bu kişide kaçan sipariş değeri (bütün ziyaretlerinde aynı sayı), yoksa 0 */
  miss: number;
}
export type TagDef = { id: number; label: string; color: string };
export type IssueState = { status: 'done' | 'ignored'; at: number };
export interface Board { now: number; today: string; days: number; truncated: boolean; online: number; tags: TagDef[]; issues: Record<string, IssueState>; rows: Row[]; analysis: { pending: number | null } }
export type Moment = { at: number; k: MomentKind; label: string; detail?: string; step?: Step; n?: number };
export type MomentKind = 'page' | 'price' | 'discount' | 'click' | 'field' | 'error' | 'rule' | 'hint' | 'tech' | 'call' | 'away' | 'copy' | 'rage' | 'dead' | 'read';
export type Note = { id: number; at: number; text: string; created: number };
export type Visit = { id: string; at: number; dur: number; device: string | null; src: Src; from: string; campaign: string | null; recorded: boolean; steps: Step[]; trip: Trip | null };
export type VisitorBooking = BookingRef & { status: string; pickup: string; dropoff: string; ride: string; session_id: string | null };
export type SessionInfo = { moments: Moment[]; search: string | null; notes: Note[]; smart: SmartDecision | null; visits: Visit[]; bookings: VisitorBooking[] };

// ---- Sözlük ------------------------------------------------------------------------------

export const STEP: Record<Step, { label: string; color: string; text: string }> = {
  home: { label: 'Ana sayfa', color: '#94a3b8', text: 'text-gray-600' }, prices: { label: 'Fiyat', color: '#e0a100', text: 'text-amber-800' }, form: { label: 'Form', color: '#2b6cb0', text: 'text-primary-600' },
  done: { label: 'Onay', color: '#059669', text: 'text-emerald-700' }, manage: { label: 'Buchung verwalten', color: '#7c3aed', text: 'text-violet-700' }, page: { label: 'Diğer sayfa', color: '#cbd5e1', text: 'text-gray-600' },
};
export const STAGE: Record<Stage, { label: string; tone: string; dot: string }> = {
  booked: { label: 'Rezervasyon', tone: 'bg-emerald-50 text-emerald-800', dot: '#059669' }, called: { label: 'Aradı / WhatsApp', tone: 'bg-sky-50 text-sky-800', dot: '#0284c7' },
  form: { label: 'Formda bıraktı', tone: 'bg-red-100 text-red-800', dot: '#dc2626' }, prices: { label: 'Fiyatta bıraktı', tone: 'bg-amber-100 text-amber-900', dot: '#d97706' }, landing: { label: 'Fiyata bakmadı', tone: 'bg-gray-100 text-gray-600', dot: '#94a3b8' },
};
export const WHY: Record<Why, { label: string; hint: string }> = {
  tech: { label: 'Teknik hata', hint: 'Çıktığı sayfada site hata verdi' }, soon: { label: 'Çok kısa süre kala', hint: '1,5 saatten az kala aradı, site izin vermedi' }, area: { label: 'Havalimanı dışı yol', hint: 'Havalimanı olmayan bir yolculuk istedi' },
  address: { label: 'Adresi listeden seçemedi', hint: 'Adresi yazdı ama öneri listesinden seçmedi' }, field: { label: 'Form alanında takıldı', hint: 'Bir form alanı kabul edilmedi' }, rage: { label: 'Site tepki vermedi', hint: 'Aynı yere üst üste bastı, bir şey olmadı' },
  slow: { label: 'Sayfa yavaş açıldı', hint: 'Çıktığı sayfa 6 saniyeden uzun sürede açıldı' }, compare: { label: 'Fiyat karşılaştırdı', hint: 'Fiyatı gördükten sonra sekmeden çıktı veya fiyatı kopyaladı' }, price: { label: 'Fiyatı görüp hemen çıktı', hint: 'Fiyattan sonra 20 saniyeden kısa kaldı' },
  explore: { label: 'Farklı yollar denedi', hint: 'Birden çok güzergâh için fiyat baktı' }, form: { label: 'Formu yarıda bıraktı', hint: 'Hata görünmüyor, formda vazgeçti' }, think: { label: 'Fiyatı gördü, düşündü', hint: 'Fiyat sayfasında kaldı ama seçmedi' },
  bounce: { label: 'Hemen çıktı', hint: '15 saniyeden kısa kaldı' }, nolook: { label: 'Gezdi, arama yapmadı', hint: 'Sayfaları okudu, fiyat sormadı' },
};
export const SRC: Record<Src, string> = { ads: 'Google Ads', search: 'Arama motoru', ai: 'Yapay zekâ', direct: 'Direkt', other: 'Diğer site' };
export const KIND: Record<MomentKind, { color: string; name: string; major: boolean }> = {
  page: { color: '#94a3b8', name: 'Sayfa', major: true }, price: { color: '#e0a100', name: 'Fiyat', major: true }, discount: { color: '#16a34a', name: 'İndirim', major: true }, click: { color: '#93c5fd', name: 'Tıklama', major: false },
  field: { color: '#60a5fa', name: 'Alan', major: false }, error: { color: '#fb923c', name: 'Takıldı', major: true }, rule: { color: '#c4b5fd', name: 'Site kuralı', major: true }, hint: { color: '#cbd5e1', name: 'Yönlendirme', major: false },
  tech: { color: '#ef4444', name: 'Teknik hata', major: true }, call: { color: '#38bdf8', name: 'Telefon / WhatsApp', major: true }, away: { color: '#a78bfa', name: 'Sekmeden çıktı', major: true }, copy: { color: '#a78bfa', name: 'Kopyaladı', major: true },
  rage: { color: '#f43f5e', name: 'Tepki yok', major: true }, dead: { color: '#fb7185', name: 'Tepki yok', major: true }, read: { color: '#cbd5e1', name: 'Okudu', major: false },
};
/** Satırdaki film şeridinin işaretleri */
export const DOT: Record<string, { color: string; name: string }> = {
  error: { color: '#ea580c', name: 'Formda takıldı' }, rule: { color: '#7c3aed', name: 'Site kuralı' }, tech: { color: '#dc2626', name: 'Teknik hata' }, call: { color: '#0284c7', name: 'Telefon / WhatsApp' }, away: { color: '#7c3aed', name: 'Sekmeden çıktı' },
  price: { color: '#a16207', name: 'Fiyatı gördü' }, rage: { color: '#e11d48', name: 'Üst üste bastı, tepki yok' }, dead: { color: '#e11d48', name: 'Bastı, tepki yok' },
};
export const TAG_TONE: Record<string, string> = {
  gray: 'bg-gray-100 text-gray-700', red: 'bg-red-100 text-red-800', orange: 'bg-orange-100 text-orange-900', amber: 'bg-amber-100 text-amber-900', green: 'bg-emerald-100 text-emerald-900', blue: 'bg-sky-100 text-sky-900', violet: 'bg-violet-100 text-violet-900',
};
export const TAG_DOT: Record<string, string> = { gray: '#6b7280', red: '#dc2626', orange: '#ea580c', amber: '#d97706', green: '#059669', blue: '#0284c7', violet: '#7c3aed' };

// ---- Biçim -------------------------------------------------------------------------------

export const euro = (n: number) => `${Math.round(n).toLocaleString('de-DE')}\u00a0€`;
export const num = (n: number) => n.toLocaleString('de-DE');
export const share = (a: number, b: number) => (b ? (a / b) * 100 : 0);
export const pct = (a: number, b: number) => { const v = share(a, b); return `%${v && v < 10 ? v.toFixed(1).replace('.', ',').replace(',0', '') : Math.round(v)}`; };
/** 134 → "2 dk 14 sn" */
export function span(s: number): string {
  const t = Math.round(s);
  if (t < 60) return `${t} sn`;
  if (t < 3600) return t % 60 && t < 600 ? `${Math.floor(t / 60)} dk ${t % 60} sn` : `${Math.round(t / 60)} dk`;
  return `${Math.floor(t / 3600)} sa ${Math.round((t % 3600) / 60)} dk`;
}
export const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)), two = (n: number) => String(n).padStart(2, '0'); return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`; };
const TZ = 'Europe/Berlin';
export const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
export const dayOf = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: TZ });
const DAYS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
export const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
export function dayName(day: string, today: string): string {
  const d = dayLabel(day, { day: '2-digit', month: '2-digit' });
  return day === today ? `Bugün, ${d}` : day === addDays(today, -1) ? `Dün, ${d}` : `${DAYS[weekday(day)]}, ${d}`;
}
export const when = (ms: number, today: string) => { const d = dayOf(ms); return `${d === today ? 'bugün' : d === addDays(today, -1) ? 'dün' : dayLabel(d, { day: '2-digit', month: '2-digit' })} ${hhmm(ms)}`; };
export function flag(code: string | null): string {
  return code && code.length === 2 ? String.fromCodePoint(...code.toUpperCase().split('').map(c => 0x1f1a5 + c.charCodeAt(0))) : '';
}
/** "Schönstraße 6, 81543 München-Untergiesing, Deutschland" → "Schönstraße 6, München-Untergiesing"; havalimanı → "Flughafen T2" */
export function place(a: string): string {
  if (isAirport(a)) { const t = /terminal\s*(\d)/i.exec(a); return `Flughafen${t ? ` T${t[1]}` : ''}`; }
  const p = a.split(',').map(x => x.trim()).filter(x => x && !/^(deutschland|germany|almanya)$/i.test(x));
  return p.length > 1 ? `${p[0]}, ${p[p.length - 1].replace(/^\d{5}\s*/, '')}` : p[0] || a;
}
export function city(a: string): string {
  if (isAirport(a)) return 'Flughafen';
  const p = a.split(',').map(x => x.trim()).filter(x => x && !/^(deutschland|germany|almanya)$/i.test(x)), last = p[p.length - 1] || a;
  return (last.replace(/^\d{5}\s*/, '').split('-')[0].trim() || last).slice(0, 28);
}
export const deviceName = (d: string | null) => (d === 'mobile' ? 'Telefon' : d === 'tablet' ? 'Tablet' : d === 'desktop' ? 'Bilgisayar' : 'Bilinmiyor');

// ---- Değer ve sıcaklık ----------------------------------------------------------------------

export const lost = (r: Row) => (r.stage === 'form' || r.stage === 'prices') && !r.later;
const person = (r: Row) => r.visitor || r.id;
/** Kaçan değer kişi başına bir kezdir: almadığı son ziyarette gördüğü fiyat. Sonradan, ya da en çok bir gün önce, alan veya arayan kişi sayılmaz. */
export function prepare(board: Board): Board {
  const own = new Set(board.rows.filter(r => r.own).map(person)), won = new Map<string, number>(), value = new Map<string, number>();
  for (const r of board.rows) if (r.stage === 'booked' || r.stage === 'called') won.set(person(r), Math.max(won.get(person(r)) || 0, r.at));
  const gone = (r: Row) => !own.has(person(r)) && lost(r) && !!r.price && (won.get(person(r)) || 0) < r.at - 86_400_000;
  for (const r of board.rows) if (gone(r) && !value.has(person(r))) value.set(person(r), r.price!);
  return { ...board, rows: board.rows.map(r => ({ ...r, miss: gone(r) ? value.get(person(r)) || 0 : 0 })) };
}
export function lostBy(rows: Row[]): { people: number; value: number } {
  const seen = new Set<string>();
  let value = 0;
  for (const r of rows) if (r.miss && !seen.has(person(r))) { seen.add(person(r)); value += r.miss; }
  return { people: seen.size, value };
}
export const lostValue = (rows: Row[]) => lostBy(rows).value;
const LAST_STEP = /^(fmt-)?form:(submit|review|review-failed|pay|field:(card|invoice))/;
/** 0–100: almaya ne kadar yakındı */
export function heat(r: Row): number {
  if (r.stage === 'booked') return 100;
  const base = r.stage === 'called' ? 70 : r.stage === 'form' ? (LAST_STEP.test(r.left?.key || '') ? 80 : r.left?.key.endsWith('untouched') ? 45 : 60) : r.stage === 'prices' ? 30 : 5;
  return Math.min(99, base + Math.min(12, (r.visits - 1) * 4) + (r.price && r.price >= 100 ? 6 : 0) + (r.dur > 120 ? 4 : 0));
}

// ---- Kuyruklar: bugün izlemeye değer olanlar ---------------------------------------------------

export type QueueKey = 'last' | 'form' | 'search' | 'tech' | 'click' | 'price' | 'back' | 'slow';
export const QUEUES: Array<{ key: QueueKey; label: string; hint: string; tone: 'bad' | 'warn' | 'info'; match: (r: Row) => boolean }> = [
  { key: 'last', label: 'Son adımda kaçtı', hint: 'Ödeme, kart veya kontrol ekranına kadar geldi', tone: 'bad', match: r => r.stage === 'form' && !r.later && LAST_STEP.test(r.left?.key || '') },
  { key: 'form', label: 'Formu açıp bıraktı', hint: 'Rezervasyon formunu açtı, bitirmedi', tone: 'bad', match: r => r.stage === 'form' && !r.later && !LAST_STEP.test(r.left?.key || '') },
  { key: 'search', label: 'Aradı, fiyat göremedi', hint: '«Suchen»e bastı ya da adresi listeden seçemedi', tone: 'bad', match: r => r.stage === 'landing' && (/home:search$/.test(r.left?.key || '') || r.errors.some(e => e.t === 'address')) },
  { key: 'tech', label: 'Teknik hata yaşadı', hint: 'Site veya sunucu hata verdi', tone: 'bad', match: r => r.stage !== 'booked' && r.errors.some(e => (e.t === 'js' || e.t === 'api') && !e.minor) },
  { key: 'click', label: 'Bastı, site tepki vermedi', hint: 'Bir düğmeye bastı, sayfada hiçbir şey değişmedi', tone: 'warn', match: r => r.stage !== 'booked' && r.rage + r.dead > 0 },
  { key: 'price', label: '100 € ve üstü fiyatta çıktı', hint: 'Değerli yolculuk, fiyatı görüp gitti', tone: 'warn', match: r => r.stage === 'prices' && !r.later && (r.price || 0) >= 100 },
  { key: 'back', label: 'Tekrar geldi, yine almadı', hint: 'En az ikinci ziyareti, hiç rezervasyonu yok', tone: 'info', match: r => r.visits > 1 && !r.before && lost(r) },
  { key: 'slow', label: 'Sayfa yavaş açıldı', hint: 'Bir sayfa 6 saniyeden uzun sürdü', tone: 'info', match: r => r.stage !== 'booked' && r.slow > 0 },
];

// ---- Filtreler ----------------------------------------------------------------------------------

export type Facet = 'stage' | 'why' | 'spot' | 'queue' | 'src' | 'campaign' | 'keyword' | 'device' | 'browser' | 'country' | 'lang' | 'landing' | 'variant' | 'route' | 'band' | 'slot' | 'tag' | 'issue' | 'site' | 'mark' | 'person' | 'vehicle' | 'after';
export const BANDS: Array<[string, number, number]> = [['50 € altı', 0, 50], ['50–75 €', 50, 75], ['75–100 €', 75, 100], ['100–150 €', 100, 150], ['150 € üstü', 150, 1e9]];
/** Fiyatı gördükten kaç saniye sonra çıktı */
export const AFTER: Array<[string, number, number]> = [['10 sn içinde', 0, 10], ['10–30 sn', 10, 30], ['30–60 sn', 30, 60], ['1–3 dk', 60, 180], ['3 dk ve üstü', 180, 1e9]];
/** Aynı yerde bırakanlar bir arada: "%50 aşağı indi" gibi ayrıntılar gruplamada atılır */
export const spotOf = (l: Leave) => `${l.page}: ${l.spot.replace(/, (%\d+ aşağı indi|aşağı inmedi|sonuna kadar okudu)$/, '')}`;
export const VALUE: Record<Facet, (r: Row) => string[]> = {
  stage: r => [r.stage], why: r => (r.why ? [r.why] : []), spot: r => (r.left ? [spotOf(r.left)] : []), queue: r => QUEUES.filter(q => q.match(r)).map(q => q.key), src: r => [r.src], campaign: r => (r.campaign ? [r.campaign] : []), keyword: r => (r.keyword ? [r.keyword] : []),
  device: r => [r.device || 'desktop'], browser: r => (r.browser ? [r.browser] : []), country: r => (r.country ? [r.country] : []), lang: r => (r.lang ? [r.lang.slice(0, 2).toLowerCase()] : []), landing: r => (r.landing ? [r.landing] : []), variant: r => (r.variant ? r.variant.split(',').map(v => v.trim()).filter(Boolean) : []),
  route: r => (r.trip ? [`${city(r.trip.from)} → ${city(r.trip.to)}`] : []), band: r => { const p = r.price, b = p ? BANDS.find(x => p >= x[1] && p < x[2]) : null; return b ? [b[0]] : []; }, slot: r => [`${weekday(r.day)}-${r.hour}`],
  tag: r => r.tags.map(String), issue: r => Array.from(new Set(r.errors.map(e => e.key))), site: r => [r.site || 'main'], vehicle: r => (r.trip?.vehicle ? [r.trip.vehicle] : []), person: r => [r.before ? 'customer' : r.visits > 1 ? 'back' : 'new'],
  after: r => { const s = r.stage === 'landing' ? null : r.left?.afterPrice, b = s === null || s === undefined ? null : AFTER.find(x => s >= x[1] && s < x[2]); return b ? [b[0]] : []; },
  mark: r => [r.watched ? 'watched' : 'unwatched', ...(r.star ? ['star'] : []), ...(r.note || r.notes ? ['note'] : []), ...(r.later ? ['later'] : []), ...(r.own ? ['own'] : []), ...(r.errors.some(e => !e.minor && e.t !== 'rule') ? ['trouble'] : [])],
};
export const FACET_NAME: Record<Facet, string> = {
  stage: 'Sonuç', why: 'Sebep', spot: 'Bıraktığı yer', queue: 'Liste', src: 'Kaynak', campaign: 'Kampanya', keyword: 'Anahtar kelime', device: 'Cihaz', browser: 'Tarayıcı', country: 'Ülke', lang: 'Dil', landing: 'Giriş sayfası', variant: 'A/B sürümü', route: 'Yol', band: 'Fiyat', slot: 'Saat', tag: 'Etiket', issue: 'Sorun', site: 'Site', mark: 'İşaret', person: 'Ziyaretçi', vehicle: 'Araç', after: 'Fiyattan sonra',
};
const LANGS: Record<string, string> = { de: 'Almanca', en: 'İngilizce', tr: 'Türkçe', fr: 'Fransızca', it: 'İtalyanca', es: 'İspanyolca', ru: 'Rusça', zh: 'Çince', pl: 'Lehçe', nl: 'Felemenkçe', ar: 'Arapça' };
const MARKS: Record<string, string> = { watched: 'İzlendi', unwatched: 'İzlenmedi', star: 'Yıldızlı', note: 'Notlu', later: 'Sonra rezervasyon yaptı', trouble: 'Sorun yaşadı', own: 'Bizim cihazlarımız' }, PEOPLE: Record<string, string> = { new: 'İlk ziyaret', back: 'Tekrar gelen', customer: 'Eski müşteri' };
let regions: Intl.DisplayNames | null = null;
const country = (c: string) => { try { regions = regions || new Intl.DisplayNames(['tr'], { type: 'region' }); return regions.of(c.toUpperCase()) || c; } catch { return c; } };
export function valueLabel(f: Facet, v: string, board?: Pick<Board, 'tags' | 'rows'> | null): string {
  switch (f) {
    case 'stage': return STAGE[v as Stage]?.label || v; case 'why': return WHY[v as Why]?.label || v; case 'queue': return QUEUES.find(q => q.key === v)?.label || v; case 'src': return SRC[v as Src] || v;
    case 'device': return deviceName(v); case 'country': return `${flag(v)} ${country(v)}`; case 'lang': return LANGS[v] || v.toUpperCase(); case 'site': return v === 'fmt' ? 'flughafen-muenchen-taxi.de' : 'flughafen-muenchen.taxi';
    case 'mark': return MARKS[v] || v; case 'person': return PEOPLE[v] || v; case 'slot': { const [d, h] = v.split('-').map(Number); return `${DAYS[d]} ${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00`; }
    case 'tag': return board?.tags.find(t => String(t.id) === v)?.label || 'Etiket'; case 'issue': { for (const r of board?.rows || []) { const e = r.errors.find(x => x.key === v); if (e) return e.label; } return v; }
    case 'campaign': return /^\d{6,}$/.test(v) ? `Kampanya ${v}` : v; case 'landing': return v === '/' ? 'Ana sayfa' : v; case 'vehicle': return v === 'kombi' ? 'Kombi' : v === 'van' ? 'Van' : v; default: return v;
  }
}

export type Period = 'today' | 'yesterday' | '7' | '30' | '90' | 'all';
export const PERIODS: Array<[Period, string]> = [['today', 'Bugün'], ['yesterday', 'Dün'], ['7', '7 gün'], ['30', '30 gün'], ['90', '90 gün'], ['all', 'Tümü']];
/** Sunucudan kaç günlük veri gerekir: 30 güne kadar hepsi tek yüklemeden süzülür */
export const loadDays = (p: Period) => (p === 'all' ? 0 : p === '90' ? 90 : 30);
export function periodRange(p: Period, today: string): [string, string] {
  if (p === 'today') return [today, today];
  if (p === 'yesterday') return [addDays(today, -1), addDays(today, -1)];
  return [p === 'all' ? '0000-00-00' : addDays(today, 1 - Number(p)), today];
}
export type Sort = 'new' | 'hot' | 'value' | 'long' | 'trouble';
export const SORTS: Array<[Sort, string]> = [['new', 'En yeni'], ['hot', 'Almaya en yakın'], ['value', 'En yüksek fiyat'], ['trouble', 'En çok sorun'], ['long', 'En uzun']];
export interface Filters { q: string; period: Period; range: [string, string] | null; pick: Partial<Record<Facet, string[]>>; short: boolean; sort: Sort }
export const START: Filters = { q: '', period: '7', range: null, pick: {}, short: true, sort: 'new' };

const SHORT_S = 10;
const haystack = new WeakMap<Row, string>();
function textOf(r: Row): string {
  let t = haystack.get(r);
  if (!t) { t = [r.id, r.city, r.country, r.campaign, r.keyword, r.from, r.trip?.from, r.trip?.to, r.booking?.no, r.booking?.name, r.later?.no, r.later?.name, r.note, r.left?.page, r.left?.spot, r.landing, r.price && Math.round(r.price)].filter(Boolean).join(' ').toLocaleLowerCase('de'); haystack.set(r, t); }
  return t;
}
/** skip: bu özellik sayılırken kendi filtresi uygulanmaz (çapraz filtre) */
export function matcher(f: Filters, today: string, skip?: Facet | 'range'): (r: Row) => boolean {
  const [a, z] = f.range && skip !== 'range' ? f.range : periodRange(f.period, today), words = f.q.toLocaleLowerCase('de').split(/\s+/).filter(Boolean), picks = (Object.entries(f.pick) as Array<[Facet, string[] | undefined]>).filter((e): e is [Facet, string[]] => e[0] !== skip && !!e[1]?.length);
  const ours = !!f.pick.mark?.includes('own') || skip === 'mark';
  return r => (ours || !r.own) && r.day >= a && r.day <= z && !(f.short && r.dur < SHORT_S && r.stage === 'landing' && !r.star && !words.length) && words.every(w => textOf(r).includes(w)) && picks.every(([k, v]) => { const own = VALUE[k](r); return v.some(x => own.includes(x)); });
}
const trouble = (r: Row) => r.errors.filter(e => !e.minor && e.t !== 'rule').length * 2 + r.rage * 3 + r.dead + (r.slow ? 1 : 0);
export function sortRows(rows: Row[], sort: Sort): Row[] {
  const by: Record<Sort, (r: Row) => number> = { new: r => r.at, hot: r => (r.stage === 'booked' ? -1 : heat(r)), value: r => (r.miss ? r.price || 0 : -1), long: r => r.dur, trouble };
  return sort === 'new' ? rows : [...rows].sort((x, y) => by[sort](y) - by[sort](x) || y.at - x.at);
}
export function toggle(f: Filters, facet: Facet, value: string, only = false): Filters {
  const now = f.pick[facet] || [], on = now.includes(value), next = only ? (on && now.length === 1 ? [] : [value]) : on ? now.filter(x => x !== value) : [...now, value], pick = { ...f.pick, [facet]: next };
  if (!next.length) delete pick[facet];
  return { ...f, pick };
}
export const isFiltered = (f: Filters) => !!f.q || !!f.range || Object.values(f.pick).some(v => !!v?.length);

export type Count = { value: string; n: number; booked: number; lost: number };
/** Bir özelliğe göre dağılım, en çoktan aza */
export function countBy(rows: Row[], facet: Facet): Count[] {
  const m = new Map<string, Row[]>();
  for (const r of rows) for (const v of VALUE[facet](r)) { const l = m.get(v); if (l) l.push(r); else m.set(v, [r]); }
  return Array.from(m, ([value, l]) => ({ value, n: l.length, booked: l.filter(r => r.stage === 'booked').length, lost: lostValue(l) })).sort((a, b) => b.n - a.n);
}

// ---- Dönüşüm hunisi ---------------------------------------------------------------------------------

export const sawPrices = (r: Row) => r.price !== null || r.steps.some(s => s[0] === 'prices' || s[0] === 'form') || r.stage === 'booked';
export const openedForm = (r: Row) => r.steps.some(s => s[0] === 'form') || r.stage === 'booked';
export const funnel = (rows: Row[]) => ({ visits: rows.length, prices: rows.filter(sawPrices).length, forms: rows.filter(openedForm).length, booked: rows.filter(r => r.stage === 'booked').length, called: rows.filter(r => r.stage === 'called').length });

// ---- Kayıtlı görünümler (bu tarayıcıda) ----------------------------------------------------------------

export type SavedView = { name: string; filters: Filters };
const VIEWS = 'replay.board.views';
export const loadViews = (): SavedView[] => { try { return JSON.parse(localStorage.getItem(VIEWS) || '[]'); } catch { return []; } };
export const storeViews = (v: SavedView[]) => { try { localStorage.setItem(VIEWS, JSON.stringify(v)); } catch { /* gizli pencere */ } };

export function csv(rows: Row[], board: Board): string {
  const head = ['Tarih', 'Saat', 'Süre (sn)', 'Sonuç', 'Bıraktığı sayfa', 'Bıraktığı yer', 'Son işlem', 'Fiyattan sonra (sn)', 'Olası sebep', 'Nereden', 'Nereye', 'Fiyat', 'Kaynak', 'Kampanya', 'Cihaz', 'Şehir', 'Rezervasyon', 'Etiketler', 'Not', 'Kayıt no'];
  const cell = (v: unknown) => { const s = String(v ?? ''); return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
  const lines = rows.map(r => [r.day, hhmm(r.at), r.dur, STAGE[r.stage].label, r.left?.page, r.left?.spot, r.left?.last, r.left?.afterPrice, r.why && WHY[r.why].label, r.trip?.from, r.trip?.to, r.price ? String(r.price).replace('.', ',') : '', r.from, r.campaign, deviceName(r.device), r.city, r.booking?.no || r.later?.no, r.tags.map(t => board.tags.find(d => d.id === t)?.label).join(', '), r.note, r.id]);
  return `\ufeff${[head, ...lines].map(l => l.map(cell).join(';')).join('\r\n')}`;
}

// ---- Sorunlar --------------------------------------------------------------------------------------------

export type Issue = { key: string; t: ErrorType; label: string; step: Step; raw?: string; rows: Row[]; at: Record<string, number>; last: number; lost: number; state: 'open' | 'back' | 'done' | 'ignored'; since: number | null };
/** Aynı sorunu yaşayanlar bir arada. "Çözüldü" denen sorun yeniden görülürse "geri geldi" olur. */
export function issuesOf(rows: Row[], states: Board['issues']): Issue[] {
  const m = new Map<string, Issue>();
  for (const r of rows) for (const e of r.errors) {
    if (e.minor) continue;
    let i = m.get(e.key);
    if (!i) m.set(e.key, i = { key: e.key, t: e.t, label: e.label, step: e.step, raw: e.raw, rows: [], at: {}, last: 0, lost: 0, state: 'open', since: null });
    if (!(r.id in i.at)) { i.at[r.id] = Math.max(0, e.at - 4); i.rows.push(r); i.last = Math.max(i.last, r.at + e.at * 1000); }
  }
  for (const i of Array.from(m.values())) { const s = states[i.key]; i.lost = lostValue(i.rows); if (s) { i.since = s.at; i.state = s.status === 'ignored' ? 'ignored' : i.last > s.at ? 'back' : 'done'; } }
  return Array.from(m.values()).sort((a, b) => Number(b.state === 'back') - Number(a.state === 'back') || b.rows.length - a.rows.length || b.last - a.last);
}

/** Çok sık gelen cihazlar: büyük olasılıkla kendi telefonumuz ya da ofis bilgisayarı */
export type Device = { visitor: string; visits: number; recorded: number; name: string; own: boolean; booked: boolean };
export function devices(rows: Row[]): Device[] {
  const m = new Map<string, Device>();
  for (const r of rows) if (r.visitor && (r.own || r.visits >= 20)) {
    const d = m.get(r.visitor);
    if (d) { d.recorded++; d.booked = d.booked || r.stage === 'booked'; } else m.set(r.visitor, { visitor: r.visitor, visits: r.visits, recorded: 1, name: `${deviceName(r.device)}${r.browser ? `, ${r.browser}` : ''}${r.city ? `, ${r.city}` : ''}`, own: r.own, booked: r.stage === 'booked' });
  }
  return Array.from(m.values()).sort((a, b) => b.visits - a.visits);
}
