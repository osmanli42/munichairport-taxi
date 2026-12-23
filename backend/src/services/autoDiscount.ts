// Automatische Rabatte (Rabatte-Tab): kural bazlı, kod gerektirmeyen indirim motoru.
// Hem POST /api/bookings (kesin fiyat) hem POST /calculate-price (önizleme) kullanır.
import { audienceAllows, autopilotOffer, busyHourBlocks, findOfferForBooking, noteCapacityBlock } from './rabattAutopilot';
import { query } from '../db';
import { paceForTrip, ruleUsesOnTripDate, ridesNear, demandSettings, directionOf, occupancyAt } from './demandPace';
import { leerMatch, Coords, parsePlzList } from './leerfahrt';

export interface AutoDiscountRule {
  id: number;
  name: string;
  discount_type: 'percent' | 'fixed';
  discount_value: number;
  zone_scope: 'inside' | 'outside' | 'any';
  min_km: number | null;
  max_km: number | null;
  trip_time_from: number | null; // Fahrtzeit, Minute des Tages 0–1439
  trip_time_to: number | null;
  booking_time_from: number | null; // Buchungszeit (deutsche Zeit), Minute des Tages 0–1439
  booking_time_to: number | null;
  label_de: string | null;
  label_en: string | null;
  label_tr: string | null;
  show_in_banner: number;
  show_countdown: number;
  show_remaining: number;
  price_basis: 'any' | 'pflichttarif' | 'normal'; // welchen Preis der Kunde gerade sieht
  visitor_min_km: number | null; // Entfernung des Besuchers (IP) vom Betriebssitz
  visitor_max_km: number | null;
  visitor_unknown_ok: number; // 1 = gilt auch bei unbekanntem Standort (VPN o.ä.)
  weekday_mask: string | null; // '1,2,3' — 1=Montag … 7=Sonntag (ISO)
  booking_index_max: number | null;
  daily_max_uses: number | null;
  max_uses: number | null;
  used_count: number;
  max_discount_amount: number | null;
  vehicle_types: string | null; // '1,2,3'
  trip_types: string | null; // 'oneway,roundtrip'
  start_date: string | null; // Fahrtdatum von
  end_date: string | null; // Fahrtdatum bis
  booking_start_date: string | null; // Buchungsdatum von
  booking_end_date: string | null; // Buchungsdatum bis
  active: number;
  priority: number;
  stackable_with_promo: number;
  /**
   * Mindestanzahl Besuche desselben Geräts, damit die Regel greift (null = egal).
   *
   * Hintergrund: Wiederkehrende Besucher konvertieren deutlich besser als Erstbesucher
   * (2. Besuch 7,7 %, 3. 10,7 %, 4. 13,6 % gegenüber 4,6 % beim ersten), aber wer zum
   * zweiten Mal kommt, hat beim ersten Mal nachweislich NICHT gebucht. Das ist ein
   * belastbarerer Auslöser als die Verweildauer, denn lange Sitzungen sind gerade das
   * Profil der Käufer — dort würde ein Rabatt vor allem Umsatz verschenken.
   *
   * Die Besuchszahl wird serverseitig aus visitor_sessions gezählt, nie aus dem Client
   * übernommen.
   */
  visit_min: number | null;
  /**
   * 1 = Regel gilt auch auf Festpreisrouten. Standard 0: Festpreise sind bereits
   * eigenständig kalkuliert, ein Rabatt darauf wäre ein zweiter Rabatt auf dieselbe Fahrt.
   */
  allow_fixed_routes: number;
  /** "Ruhiger Tag": nur wenn pace (gebucht/erwartet) des Fahrtdatums darunter liegt. */
  demand_pace_max: number | null;
  /** Höchstzahl rabattierter Buchungen je Fahrtdatum. */
  trip_date_max_uses: number | null;
  /**
   * Besucherkreis nach IP-Bypass-Entfernung. null = bisheriges Verhalten (Fernbesucher
   * ausgeschlossen, Pflichttarif-Boden gilt), 'fern' = nur Fernbesucher, 'nah' = nur
   * Einheimische, 'alle' = alle. 'nah'/'alle' rabattieren auch unter dem Pflichttarif
   * (§51-Boden für diese Regel aus — bewusste Entscheidung im Admin).
   */
  ip_bypass_mode: 'fern' | 'nah' | 'alle' | null;
  /** Wert für Hin & Rück statt discount_value (dort gibt es schon roundtrip_discount). */
  roundtrip_value: number | null;
  /** 1 = Firmen-/Rechnungskunden ausgeschlossen. */
  exclude_business: number;
  /** Fahrt höchstens so viele Tage nach heute (Berlin), null = egal. */
  max_days_ahead: number | null;
  /** "Boş saat": nur wenn im Fenster ±so viele Minuten um die Abholzeit kaum Fahrten stehen. */
  gap_window_minutes: number | null;
  /** Höchstzahl Fahrten im Fenster (0 = Fenster muss leer sein). */
  gap_max_rides: number | null;
  /** Leerfahrt: Abholung höchstens so weit vom Ziel einer geplanten Fahrt (null = aus). */
  leer_radius_km: number | null;
  /** Leerfahrt-Fenster nach der geschätzten Ankunft dieser Fahrt, in Minuten. */
  leer_after_min: number | null;
  leer_before_min: number | null;
  /** 'muenchen' = nur Flughafen → Stadt München und neue Abholung in München; null = überall. */
  leer_area: 'muenchen' | null;
  /** München-Modus: Ziel der Fahrt höchstens so weit vom Marienplatz (Umland), null = 15 km. */
  leer_end_km: number | null;
  /** München-Modus: PLZ, deren Fahrtziel nicht zählt (NULL = Standardliste, '' = keine). */
  leer_exclude_plz: string | null;
  /** 'autopilot' = Wert je Besucher aus services/rabattAutopilot.ts (discount_value = Höchstwert) */
  dynamic_mode?: string | null;
}

/** Tage von heute (Berlin) bis zum Fahrtdatum 'YYYY-MM-DD' — 0 = heute. */
export function daysAheadOf(dateStr: string, now: Date = new Date()): number {
  const today = berlinParts(now).dateStr;
  return Math.round((Date.parse(`${dateStr}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
}

/** Tatsächlich angewendeter Regelwert (% bzw. €) — bei Hin & Rück ggf. roundtrip_value. */
export function appliedValue(rule: AutoDiscountRule, isRoundtrip: boolean): number {
  return isRoundtrip && rule.roundtrip_value != null ? Number(rule.roundtrip_value) : Number(rule.discount_value);
}

/** true, wenn diese Regel den Pflichttarif-Boden (§51 PBefG) bewusst nicht einhält. */
export function ruleIgnoresPgFloor(rule: AutoDiscountRule): boolean {
  return rule.ip_bypass_mode === 'nah' || rule.ip_bypass_mode === 'alle';
}

export interface AutoDiscountInput {
  km: number;
  zone: 'inside' | 'outside';
  vehicleType: string | null;
  isRoundtrip: boolean;
  pickupRaw: string | null; // transfer zamanı "YYYY-MM-DDTHH:MM" (Berlin, rezervasyon anı değil)
  customerBookingCount: number | null; // null = bilinmiyor (önizleme) → booking_index koşulu geçer sayılır
  baseTotal: number;
  // Preis, den der Kunde tatsächlich sieht: 'pflichttarif' = amtlicher Tarif angewendet,
  // 'normal' = normale Preisberechnung (auch bei IP-Bypass des Pflichtgebiets).
  priceBasis: 'pflichttarif' | 'normal';
  visitorDistanceKm: number | null; // null = Standort unbekannt (VPN, lokale IP, Geo-Fehler)
  // Serverseitig gezählte Besuche dieses Geräts. null = unbekannt (kein visitor_id) →
  // Regeln mit visit_min greifen dann NICHT: ohne Nachweis kein Rabatt.
  visitCount: number | null;
  /**
   * true, wenn der Kunde den günstigeren Besucherpreis sieht, weil der IP-Bypass den
   * Pflichttarif ersetzt hat (Fahrt läge im Pflichtfahrgebiet, Besucher sitzt aber weit
   * entfernt). Dieser Preis IST bereits die reduzierte Stufe — ein Rabatt darauf wäre
   * ein zweiter Rabatt auf denselben Fahrpreis.
   */
  visitorPriceByBypass: boolean;
  /** true, wenn der Preis aus einer Festpreisroute stammt (nicht aus der km-Rechnung). */
  fixedRouteApplied: boolean;
  /**
   * Besucher sitzt weiter als die IP-Bypass-Entfernung (Pflichtgebiet-Tab) vom Betriebssitz —
   * unabhängig davon, ob die Fahrt im Pflichtgebiet liegt. Grundlage für ip_bypass_mode.
   */
  visitorIsFar: boolean;
  /**
   * Abholort, erst bei Bedarf ermittelt (nur Leerfahrt-Regeln brauchen ihn) — so kostet eine
   * Preisanfrage ohne solche Regeln keinen Geokodier-Aufruf.
   */
  pickupCoords?: () => Promise<Coords | null>;
  pickupAddress?: string | null;
  dropoffAddress?: string | null;
  /** Firmen-/Rechnungskunde? null = unbekannt (Vorschau ohne Kundendaten) → Regel greift. */
  isBusinessCustomer: boolean | null;
  /**
   * Rabatt-Autopilot: Besucher + Strecke. 'preview' entscheidet (und friert ein),
   * 'booking' liest nur das eingefrorene Angebot — so zahlt der Kunde, was er gesehen hat.
   * Ohne Angabe (z. B. Kalender-Schätzpreis, Startseiten-Routen) greift der Autopilot nie.
   */
  autopilot?: { mode: 'preview' | 'booking'; visitorId: string | null; sessionId: string | null; pickup: string | null; dropoff: string | null };
  /** POST /api/bookings: Kunde hat den Rabatt auf /buchen gesehen — er bleibt, auch wenn die Stunde inzwischen voll ist. */
  discountShown?: boolean;
}

export interface AutoDiscountResult {
  rule: AutoDiscountRule;
  amount: number;
  endsAt: string | null; // UTC ISO — echtes Ende des Buchungsfensters, sonst null
  remaining: number | null; // freie Rabattplätze (Tages- bzw. Gesamtkontingent), null = unbegrenzt
}

let cache: { rules: AutoDiscountRule[]; enabled: boolean; loadedAt: number } | null = null;
const CACHE_MS = 30_000;

async function loadRules(): Promise<{ rules: AutoDiscountRule[]; enabled: boolean }> {
  if (cache && Date.now() - cache.loadedAt < CACHE_MS) return cache;
  const settingRows = await query<{ setting_value: string }>(
    `SELECT setting_value FROM settings WHERE setting_key = 'auto_discounts_enabled'`
  );
  const enabled = (settingRows[0]?.setting_value ?? '1') === '1';
  const rules = enabled
    ? await query<AutoDiscountRule>(`SELECT * FROM auto_discounts WHERE active = 1`)
    : [];
  cache = { rules, enabled, loadedAt: Date.now() };
  return cache;
}

export function invalidateAutoDiscountCache(): void {
  cache = null;
}

const TZ = 'Europe/Berlin';

// Wer den Leerfahrt-Rabatt schon gesehen hat, behält ihn, auch wenn der Dispo-Plan sich danach ändert.
const LEER_SEEN_MS = 24 * 3_600_000;
const leerSeen = new Map<string, number>();
function rememberLeer(key: string): void {
  if (leerSeen.size > 2000) for (const [k, at] of leerSeen) if (Date.now() - at > LEER_SEEN_MS) leerSeen.delete(k);
  if (!leerSeen.has(key)) leerSeen.set(key, Date.now());
}

interface LocalParts {
  dateStr: string; // YYYY-MM-DD
  minutes: number; // 0–1439
  isoWeekday: number; // 1=Mo … 7=So
}

// Server läuft in UTC — alle Kalender-/Uhrzeitvergleiche müssen in deutscher Zeit passieren.
function berlinParts(d: Date): LocalParts {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(d).map(p => [p.type, p.value])
  );
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    dateStr,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    isoWeekday: isoWeekdayOf(dateStr),
  };
}

function isoWeekdayOf(dateStr: string): number {
  const day = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

// Fahrtzeit kommt als naive deutsche Zeit "YYYY-MM-DDTHH:MM" — direkt aus dem String lesen,
// nicht über new Date() (auf dem UTC-Server wäre das nur zufällig richtig). Mit Zeitzone
// (Z/±hh:mm) wird sie nach Berlin umgerechnet.
export function pickupParts(raw: string | null | undefined): LocalParts | null {
  if (!raw) return null;
  const s = String(raw).trim();
  const naive = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/);
  if (naive) {
    return { dateStr: naive[1], minutes: Number(naive[2]) * 60 + Number(naive[3]), isoWeekday: isoWeekdayOf(naive[1]) };
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : berlinParts(d);
}

// Minutenfenster [from, to): from === to → ganzer Tag; from > to → über Mitternacht (22:00–06:00).
export function windowMatches(from: number | null, to: number | null, minutes: number | null): boolean {
  if (from == null || to == null) return true;
  if (minutes == null) return false;
  const f = Number(from);
  const t = Number(to);
  if (f === t) return true;
  if (f < t) return minutes >= f && minutes < t;
  return minutes >= f || minutes < t;
}

function weekdayMatches(rule: AutoDiscountRule, trip: LocalParts | null): boolean {
  if (!rule.weekday_mask) return true;
  if (!trip) return false;
  return rule.weekday_mask.split(',').map(s => parseInt(s.trim(), 10)).includes(trip.isoWeekday);
}

// UTC-Zeitpunkt für eine deutsche Wandzeit (dateStr + Minute). Offset wird zweimal
// bestimmt, damit Tage der Sommer-/Winterzeitumstellung korrekt bleiben.
function berlinWallToUtc(dateStr: string, minutes: number): Date {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const guess = Date.UTC(y, mo - 1, d, Math.floor(minutes / 60), minutes % 60);
  const offsetAt = (ms: number) => {
    const p = berlinParts(new Date(ms));
    const [py, pm, pd] = p.dateStr.split('-').map(Number);
    return Date.UTC(py, pm - 1, pd, Math.floor(p.minutes / 60), p.minutes % 60) - ms;
  };
  let ms = guess - offsetAt(guess);
  ms = guess - offsetAt(ms);
  return new Date(ms);
}

function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Countdown nur für echte Buchungs-Deadlines: Ende des Buchungsdatums bzw. Ende des
// aktuellen Buchungszeit-Fensters. Fahrtdatum/-zeit sind keine Deadline zum Buchen.
export function computeEndsAt(rule: AutoDiscountRule, now: Date = new Date()): string | null {
  const nowP = berlinParts(now);
  const candidates: number[] = [];
  const be = toDateOnlyStr(rule.booking_end_date);
  if (be) candidates.push(berlinWallToUtc(addDays(be, 1), 0).getTime());
  const f = rule.booking_time_from;
  const t = rule.booking_time_to;
  if (f != null && t != null && Number(f) !== Number(t)) {
    const to = Number(t);
    // Über Mitternacht und aktuell im Abendteil → Ende ist morgen früh.
    const endDate = Number(f) > to && nowP.minutes >= Number(f) ? addDays(nowP.dateStr, 1) : nowP.dateStr;
    candidates.push(berlinWallToUtc(endDate, to).getTime());
  }
  const future = candidates.filter(ms => ms > now.getTime());
  return future.length ? new Date(Math.min(...future)).toISOString() : null;
}

function listMatches(list: string | null, value: number | string | null): boolean {
  if (!list) return true;
  if (value == null) return true;
  return list.split(',').map(s => s.trim()).includes(String(value));
}

// DB'den gelen DATE kolonları mysql2 tarafından JS Date nesnesi olarak dönebilir —
// Date.toString() ISO değildir ("Fri Jul 31 2026 …"), String(v).slice(0,10) o zaman
// çöp üretip karşılaştırmayı hep yanlış sonuçlandırır. Hem Date hem string/ISO girdiyi
// güvenle "YYYY-MM-DD"ye çevirir.
function toDateOnlyStr(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) {
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  }
  return String(v).slice(0, 10);
}

// Tägliches Kontingent — läuft immer gegen den heutigen Kalendertag, braucht also
// keinen manuellen Reset-Knopf: um 00:00 zählt "heute" automatisch neu ab null.
async function getDailyUsageCounts(ruleIds: number[]): Promise<Record<number, number>> {
  if (ruleIds.length === 0) return {};
  // Deutscher Kalendertag (Server = UTC) — sonst würde das Kontingent erst um 02:00 zurückgesetzt.
  const today = berlinParts(new Date()).dateStr;
  const startOfDay = berlinWallToUtc(today, 0);
  const startOfTomorrow = berlinWallToUtc(addDays(today, 1), 0);
  const rows = await query<{ auto_discount_id: number; cnt: number }>(
    `SELECT auto_discount_id, COUNT(*) as cnt FROM bookings
     WHERE auto_discount_id IN (${ruleIds.map(() => '?').join(',')})
       AND status != 'cancelled'
       AND created_at >= ? AND created_at < ?
     GROUP BY auto_discount_id`,
    [...ruleIds, startOfDay, startOfTomorrow]
  );
  const map: Record<number, number> = {};
  for (const r of rows) map[Number(r.auto_discount_id)] = Number(r.cnt);
  return map;
}

export async function resolveAutoDiscount(input: AutoDiscountInput): Promise<AutoDiscountResult | null> {
  const loaded = await loadRules();
  const enabled = loaded.enabled;
  // Autopilot aktiv → er ersetzt die Ruhiger-Tag- und Boş-Saat-Regeln (deren Signale nutzt er selbst)
  const autopilotOn = loaded.rules.some(r => r.dynamic_mode === 'autopilot');
  const rules = autopilotOn
    ? loaded.rules.filter(r => r.dynamic_mode === 'autopilot' || (r.demand_pace_max == null && r.gap_window_minutes == null))
    : loaded.rules;
  if (!enabled || rules.length === 0 || input.baseTotal <= 0) return null;

  // Standard: kein Rabatt auf den IP-Besucherpreis — dort wurde der Pflichttarif schon
  // durch den günstigeren Besucherpreis ersetzt, ein Rabatt obendrauf wäre ein zweiter
  // Rabatt auf dieselbe Fahrt. Nur Regeln mit Besucherkreis 'fern' oder 'alle' dürfen
  // Fernbesucher erreichen, siehe bypassMatches.

  const dailyCapRuleIds = rules.filter(r => r.daily_max_uses != null).map(r => r.id);
  const dailyUsage = await getDailyUsageCounts(dailyCapRuleIds);

  // Tarih aralığı, rezervasyonun YAPILDIĞI güne değil, YOLCULUĞUN gerçekleşeceği güne
  // (pickupDateTime) göre kontrol edilir — "30.07'de az sipariş var, o güne indirim"
  // gibi kurallar ancak böyle çalışır. pickupDateTime yoksa (olmamalı, zorunlu alan)
  // tarihli bir kural güvenli tarafta kalıp eşleşmez.
  // Lokale Datumsteile (nicht toISOString/UTC) — konsistent mit hourMatches/weekdayMatches,
  // die ebenfalls getHours()/getDay() (lokale Serverzeit) verwenden.
  // Fahrt- und Buchungszeit immer in deutscher Zeit (Server = UTC).
  const trip = pickupParts(input.pickupRaw);
  const tripDateStr = trip?.dateStr ?? null;
  // Buchungsdatum/-zeit — der Moment, in dem JETZT gebucht wird (unabhängig von der Fahrt).
  // Beide Bereiche sind unabhängig voneinander nutzbar (auch gleichzeitig).
  const now = new Date();
  const booking = berlinParts(now);

  const candidates = rules.filter(r => {
    if (r.zone_scope !== 'any' && r.zone_scope !== input.zone) return false;
    if (r.min_km != null && input.km < Number(r.min_km)) return false;
    if (r.max_km != null && input.km > Number(r.max_km)) return false;
    if (!windowMatches(r.trip_time_from, r.trip_time_to, trip?.minutes ?? null)) return false;
    if (!weekdayMatches(r, trip)) return false;
    if (r.booking_index_max != null && input.customerBookingCount != null
        && input.customerBookingCount >= Number(r.booking_index_max)) return false;
    // Anders als booking_index_max: unbekannt heißt hier "greift nicht" (siehe visit_min)
    if (r.visit_min != null
        && (input.visitCount == null || input.visitCount < Number(r.visit_min))) return false;
    // Festpreisroute: nur mit ausdrücklicher Freigabe der Regel
    if (input.fixedRouteApplied && Number(r.allow_fixed_routes) !== 1) return false;
    if (!vehicleIndependentMatches(r, booking, dailyUsage)) return false;
    if (!priceBasisMatches(r, input.priceBasis)) return false;
    if (!visitorMatches(r, input.visitorDistanceKm)) return false;
    if (!bypassMatches(r, input.visitorPriceByBypass, input.visitorIsFar)) return false;
    if (Number(r.exclude_business) === 1 && input.isBusinessCustomer === true) return false;
    if (!listMatches(r.vehicle_types, input.vehicleType)) return false;
    if (r.trip_types && !r.trip_types.split(',').map(s => s.trim())
        .includes(input.isRoundtrip ? 'roundtrip' : 'oneway')) return false;
    if (r.max_days_ahead != null) {
      if (!tripDateStr || daysAheadOf(tripDateStr, now) > Number(r.max_days_ahead)) return false;
    }
    if (r.start_date || r.end_date) {
      if (!tripDateStr) return false;
      const s = toDateOnlyStr(r.start_date);
      const e = toDateOnlyStr(r.end_date);
      if (s && s > tripDateStr) return false;
      if (e && e < tripDateStr) return false;
    }
    return true;
  });

  // Alle Fahrzeuge um diese Zeit belegt → kein automatischer Rabatt, egal welche Regel
  // (nur im echten Buchungsablauf, nicht beim Kalender-Schätzpreis).
  if (candidates.length > 0 && input.autopilot && trip && !input.discountShown) {
    const cap = await demandSettings();
    if (cap.capacityEnabled) {
      const full = await (cap.capacityByCars
        ? occupancyAt(trip.dateStr, trip.minutes, input.km, directionOf(input.autopilot.pickup, input.autopilot.dropoff)).then(o => o.full)
        : ridesNear(trip.dateStr, trip.minutes, cap.capacityWindow).then(n => n >= cap.capacityVehicles)).catch(() => false);
      if (full) {
        if (input.autopilot.mode === 'preview') {
          noteCapacityBlock({ ...input.autopilot, tripDate: trip.dateStr, km: input.km }).catch(() => {});
        }
        return null;
      }
    }
  }

  // Ruhiger Tag / Kontingent je Fahrtdatum: brauchen DB-Abfragen, daher erst nach den
  // billigen Bedingungen und nur für Regeln, die bis hierher passen.
  const matching: AutoDiscountRule[] = [];
  for (const r0 of candidates) {
    let r = r0;
    if (r.dynamic_mode === 'autopilot') {
      if (!input.autopilot?.visitorId) continue;
      // Wer den Rabatt auf /buchen gesehen hat, behält ihn (wie bei voller Stunde)
      if (!input.discountShown && !(await audienceAllows(input.autopilot).catch(() => false))) continue;
      // Hin & Rück: Rückfahrt-Rabatt steckt schon im Preis — Autopilot gibt dort nur
      // roundtrip_value % dazu (Admin „Hin & Rück: zusätzlich %", NULL/0 = kein zweiter Rabatt)
      const rtMax = r.roundtrip_value != null ? Number(r.roundtrip_value) : 0;
      if (input.isRoundtrip && !(rtMax > 0)) continue;
      // Freie Fahrzeuge füllen sich voraussichtlich ohne Rabatt (Leerfahrt und eigene Regeln bleiben)
      if (!input.discountShown && trip && await busyHourBlocks(input.autopilot, trip.dateStr, trip.minutes, input.km).catch(() => false)) {
        if (input.autopilot.mode === 'preview') {
          noteCapacityBlock({ ...input.autopilot, tripDate: trip.dateStr, km: input.km }, 'busy').catch(() => {});
        }
        continue;
      }
      const maxPercent = Number(r.discount_value) || 0;
      const ctx = { ...input.autopilot, tripDate: tripDateStr, tripMinutes: trip?.minutes ?? null, km: input.km, maxPercent };
      const offer = input.autopilot.mode === 'preview'
        ? await autopilotOffer(ctx, r.id).catch((e) => { console.error('autopilot offer failed:', e); return null; })
        : await findOfferForBooking(ctx).catch(() => null);
      if (!offer || offer.percent <= 0) continue;
      const pct = Math.min(offer.percent, maxPercent);
      r = { ...r, discount_type: 'percent', discount_value: pct, roundtrip_value: Math.min(rtMax, pct) };
    }
    if (r.demand_pace_max != null) {
      const pace = await paceForTrip(tripDateStr);
      if (pace == null || pace >= Number(r.demand_pace_max)) continue;
    }
    if (r.gap_window_minutes != null) {
      // Eigener Hauptschalter "Boş saat indirimi"; ohne Abholzeit keine Lücke prüfbar
      if (!trip || !(await demandSettings()).gapEnabled) continue;
      const near = await ridesNear(trip.dateStr, trip.minutes, Number(r.gap_window_minutes));
      if (near > Number(r.gap_max_rides ?? 0)) continue;
    }
    if (r.leer_radius_km != null) {
      // Eigener Hauptschalter "Leerfahrt"; ohne Abholzeit/-ort kein Abgleich möglich
      const leer = await demandSettings();
      if (!trip || !input.pickupCoords || !leer.leerEnabled) continue;
      const pickup = await input.pickupCoords();
      if (!pickup) continue;
      const hh = String(Math.floor(trip.minutes / 60)).padStart(2, '0');
      const mm = String(trip.minutes % 60).padStart(2, '0');
      const visitor = input.autopilot?.visitorId;
      const seenKey = visitor ? [visitor, input.pickupAddress, input.dropoffAddress, trip.dateStr, trip.minutes].join('|') : null;
      const seen = !!seenKey && Date.now() - (leerSeen.get(seenKey) ?? 0) < LEER_SEEN_MS;
      const match = await leerMatch({
        dropoffAddress: input.dropoffAddress ?? null, toAirportOnly: leer.leerToAirport, ownCarOnly: leer.leerOwnCar && !seen,
        pickup, pickupAddress: input.pickupAddress ?? null, area: r.leer_area === 'muenchen' ? 'muenchen' : null,
        endKm: r.leer_end_km != null ? Number(r.leer_end_km) : undefined,
        excludePlz: parsePlzList(r.leer_exclude_plz),
        pickupWall: `${trip.dateStr}T${hh}:${mm}`, radiusKm: Number(r.leer_radius_km),
        afterMin: Number(r.leer_after_min ?? 45), beforeMin: Number(r.leer_before_min ?? 120),
      });
      if (!match) continue;
      if (seenKey && input.autopilot?.mode === 'preview') rememberLeer(seenKey);
    }
    if (r.trip_date_max_uses != null && !(r.dynamic_mode === 'autopilot' && input.discountShown)) {
      if (!tripDateStr) continue;
      if (await ruleUsesOnTripDate(r.id, tripDateStr) >= Number(r.trip_date_max_uses)) continue;
    }
    matching.push(r);
  }

  if (matching.length === 0) return null;

  // Tek kural uygulanır: en yüksek priority, eşitse en yüksek indirim tutarı (€ karşılığı).
  // Hin & Rück: dort steckt schon roundtrip_discount im Preis — roundtrip_value ersetzt
  // dann den Regelwert, damit nicht zwei volle Rabatte übereinander liegen.
  const valueFor = (r: AutoDiscountRule) => appliedValue(r, input.isRoundtrip);
  const amountFor = (r: AutoDiscountRule) =>
    r.discount_type === 'fixed' ? valueFor(r) : input.baseTotal * (valueFor(r) / 100);
  matching.sort((a, b) =>
    (Number(b.priority) - Number(a.priority)) || (amountFor(b) - amountFor(a))
  );
  const rule = matching[0];

  let amount = amountFor(rule);
  amount = Math.min(amount, input.baseTotal); // Rabatt kann den Fahrpreis nicht überschreiten
  if (rule.max_discount_amount != null) {
    amount = Math.min(amount, Number(rule.max_discount_amount));
  }
  amount = Math.round(amount * 100) / 100;
  if (amount <= 0) return null;

  return { rule, amount, endsAt: computeEndsAt(rule, now), remaining: remainingSpots(rule, dailyUsage) };
}

// Kleinster Rest aus Tageskontingent und Gesamtkontingent — "Nur noch 2 Rabattplätze".
function remainingSpots(r: AutoDiscountRule, dailyUsage: Record<number, number>): number | null {
  const rests: number[] = [];
  if (r.daily_max_uses != null) rests.push(Number(r.daily_max_uses) - (dailyUsage[r.id] || 0));
  if (r.max_uses != null) rests.push(Number(r.max_uses) - Number(r.used_count));
  return rests.length ? Math.max(0, Math.min(...rests)) : null;
}

// Zielgruppe: Entfernung des Besuchers (IP-Standort) zum Betriebssitz.
export function visitorMatches(r: AutoDiscountRule, distanceKm: number | null): boolean {
  if (r.visitor_min_km == null && r.visitor_max_km == null) return true;
  if (distanceKm == null) return Number(r.visitor_unknown_ok) === 1;
  if (r.visitor_min_km != null && distanceKm < Number(r.visitor_min_km)) return false;
  if (r.visitor_max_km != null && distanceKm > Number(r.visitor_max_km)) return false;
  return true;
}

// Besucherkreis (siehe AutoDiscountRule.ip_bypass_mode). 'fern'/'nah' richten sich nach
// der Entfernung des Besuchers, nicht danach, ob die Fahrt im Pflichtgebiet liegt — ein
// Fernbesucher, der nach Ingolstadt fährt, ist genauso Fernbesucher.
function bypassMatches(r: AutoDiscountRule, bypassPriced: boolean, visitorIsFar: boolean): boolean {
  switch (r.ip_bypass_mode) {
    case 'fern': return visitorIsFar;
    case 'nah': return !visitorIsFar;
    case 'alle': return true;
    default: return !bypassPriced; // bisheriges Verhalten: kein Rabatt auf den Besucherpreis
  }
}

/**
 * Firmen-/Rechnungskunde: B2B-Login, angefragte Firmenrechnung, freigeschalteter
 * Rechnungskunde (invoice_customers) oder frühere Buchung mit Firma bzw. Rechnung — über
 * Gerät, E-Mail oder Telefon. Ohne jede Kennung null (unbekannt).
 */
export async function isBusinessCustomer(params: {
  companyLoggedIn?: boolean;
  rechnungRequested?: boolean;
  visitorId?: string | null;
  email?: string | null;
  phoneE164?: string | null;
}): Promise<boolean | null> {
  if (params.companyLoggedIn || params.rechnungRequested) return true;
  const conds: string[] = [];
  const args: any[] = [];
  if (params.visitorId) { conds.push('visitor_id = ?'); args.push(params.visitorId); }
  if (params.email) { conds.push('email = ?'); args.push(params.email); }
  if (params.phoneE164) { conds.push('phone_e164 = ?'); args.push(params.phoneE164); }
  if (conds.length === 0) return null;
  try {
    const [b] = await query<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM bookings
        WHERE (${conds.join(' OR ')}) AND status != 'cancelled'
          AND (company_id IS NOT NULL OR rechnung_required = 1)`,
      args
    );
    if (Number(b?.cnt) > 0) return true;
    if (params.email || params.phoneE164) {
      const ic: string[] = [];
      const icArgs: any[] = [];
      if (params.email) { ic.push('email = ?'); icArgs.push(params.email); }
      if (params.phoneE164) { ic.push('phone_e164 = ?'); icArgs.push(params.phoneE164); }
      const [c] = await query<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM invoice_customers WHERE active = 1 AND (${ic.join(' OR ')})`, icArgs
      );
      if (Number(c?.cnt) > 0) return true;
    }
  } catch {
    return null; // Tabelle fehlt o.ä. — lieber unbekannt als falsch
  }
  return false;
}

/** Fernbesucher nach IP-Bypass-Entfernung (ohne aktivierten IP-Bypass: nie). */
export function visitorIsFarAway(v: { rawDistanceKm: number | null; bypassDistanceKm: number | null }): boolean {
  return v.bypassDistanceKm != null && v.rawDistanceKm != null && v.rawDistanceKm > v.bypassDistanceKm;
}

// Zielgruppe: Preisbasis. Fernbesucher sehen im Pflichtfahrgebiet dank IP-Bypass schon den
// günstigeren Normalpreis — 'pflichttarif' schließt sie hier vom Rabatt aus.
function priceBasisMatches(r: AutoDiscountRule, basis: 'pflichttarif' | 'normal'): boolean {
  const want = r.price_basis || 'any';
  return want === 'any' || want === basis;
}

// Bedingungen, die nur vom Buchungsmoment abhängen (nicht von Route/Fahrzeug/Kunde) —
// gemeinsam genutzt von der Preisberechnung und dem Startseiten-Banner.
function vehicleIndependentMatches(r: AutoDiscountRule, booking: LocalParts, dailyUsage: Record<number, number>): boolean {
  if (r.max_uses != null && r.used_count >= Number(r.max_uses)) return false;
  if (r.daily_max_uses != null && (dailyUsage[r.id] || 0) >= Number(r.daily_max_uses)) return false;
  if (!windowMatches(r.booking_time_from, r.booking_time_to, booking.minutes)) return false;
  const bs = toDateOnlyStr(r.booking_start_date);
  const be = toDateOnlyStr(r.booking_end_date);
  if (bs && bs > booking.dateStr) return false;
  if (be && be < booking.dateStr) return false;
  return true;
}

export function ruleLabels(r: AutoDiscountRule): { de: string; en: string; tr: string } {
  const pick = (v: string | null) => (v && v.trim() ? v.trim() : r.name);
  return { de: pick(r.label_de), en: pick(r.label_en), tr: pick(r.label_tr) };
}

// Startseiten-Banner: aktive Regel mit show_in_banner, die JETZT buchbar ist. Route-abhängige
// Bedingungen (km, Zone, Fahrzeug, Fahrtdatum) prüft erst die Preisberechnung.
export async function resolveBannerDiscount(
  visitorDistanceKm: number | null = null,
  bypassDistanceKm: number | null = null,
  rawDistanceKm: number | null = null,
): Promise<AutoDiscountResult | null> {
  const { rules, enabled } = await loadRules();
  if (!enabled) return null;
  // Ruhiger-Tag-Regeln hängen vom Fahrtdatum ab, das beim Banner noch unbekannt ist.
  const candidates = rules.filter(r => Number(r.show_in_banner) === 1 && r.demand_pace_max == null && r.gap_window_minutes == null && r.leer_radius_km == null);
  if (candidates.length === 0) return null;
  const now = new Date();
  const booking = berlinParts(now);
  const dailyUsage = await getDailyUsageCounts(candidates.filter(r => r.daily_max_uses != null).map(r => r.id));
  // Beim Banner ist die Fahrt noch unbekannt — geprüft wird, was jetzt schon feststeht:
  // Besucherstandort und (daraus ableitbar) ob dieser Besucher überhaupt Pflichttarife sieht.
  // Für die Bypass-Frage zählt die gemessene Entfernung (auch bei VPN), denn die Preislogik
  // richtet sich unverändert danach.
  const measured = rawDistanceKm ?? visitorDistanceKm;
  const bypassed = bypassDistanceKm != null && measured != null && measured > bypassDistanceKm;
  const matching = candidates.filter(r => {
    if (!vehicleIndependentMatches(r, booking, dailyUsage)) return false;
    if (!visitorMatches(r, visitorDistanceKm)) return false;
    if (r.price_basis === 'pflichttarif' && bypassed) return false;
    if (r.ip_bypass_mode === 'fern' && !bypassed) return false;
    if (r.ip_bypass_mode === 'nah' && bypassed) return false;
    // Fahrtdatum komplett in der Vergangenheit → Aktion ist vorbei.
    const e = toDateOnlyStr(r.end_date);
    if (e && e < booking.dateStr) return false;
    return true;
  });
  if (matching.length === 0) return null;
  matching.sort((a, b) =>
    (Number(b.priority) - Number(a.priority)) || (Number(b.discount_value) - Number(a.discount_value))
  );
  const rule = matching[0];
  return { rule, amount: 0, endsAt: computeEndsAt(rule, now), remaining: remainingSpots(rule, dailyUsage) };
}

// Müşterinin (iptal hariç) önceki rezervasyon sayısı — "ilk N rezervasyon" koşulu için.
/**
 * Wievielter Besuch dieses Geräts ist das? Zählt die Sitzungen zu einer visitor_id
 * (Bots ausgenommen). Der laufende Besuch ist mitgezählt: beim ersten Besuch 1.
 *
 * Absichtlich serverseitig: der Wert entscheidet über Rabatte, und ein Client könnte
 * localStorage beliebig hochzählen.
 */
export async function countVisitorSessions(visitorId: string | null | undefined): Promise<number | null> {
  if (!visitorId) return null;
  try {
    const rows = await query<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM visitor_sessions WHERE visitor_id = ? AND is_bot = 0`,
      [visitorId]
    );
    return Number(rows[0]?.cnt || 0);
  } catch {
    // Tracking-Tabelle fehlt/fehlerhaft → kein Rabatt statt falschem Rabatt
    return null;
  }
}

export async function countCustomerBookings(params: {
  visitorId?: string | null;
  phoneE164?: string | null;
  email?: string | null;
}): Promise<number> {
  const conds: string[] = [];
  const args: any[] = [];
  if (params.visitorId) { conds.push('visitor_id = ?'); args.push(params.visitorId); }
  if (params.phoneE164) { conds.push('phone_e164 = ?'); args.push(params.phoneE164); }
  if (params.email) { conds.push('email = ?'); args.push(params.email); }
  if (conds.length === 0) return 0;
  const rows = await query<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM bookings WHERE (${conds.join(' OR ')}) AND status != 'cancelled'`,
    args
  );
  return Number(rows[0]?.cnt || 0);
}
