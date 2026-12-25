// Statistik „Uns bleibt“: was nach Fahreranteil und Diesel übrig bleibt (ohne MwSt-Abzug).
//   Fahreranteil = Preis × cost_driver_share_pct — entfällt, wenn ein Partner (cost_partner_drivers,
//                  z. B. „M.Ali“) selbst fährt; bei zwei Fahrern (Bus-Tour) anteilig.
//   Diesel       = einfache Strecke × 2 (Leerfahrt zurück) × Fahrtteile × L/100 km × €/L;
//                  Hin & Rück = beide Strecken (Rückfahrt mit eigener Adresse: deren km).
// Fahrer: zugewiesener Fahrer der Buchung, sonst das Ende des „Ort“-Felds im Kalendertermin. Stehen
// Hin- und Rückfahrt mit verschiedenen Fahrern im Kalender, zählt jede Strecke zur Hälfte.
// Ohne erkennbaren Fahrer wird vorsichtig der normale Fahreranteil abgezogen.
// Fremdfirma: jeder Name am Ende des „Ort“-Felds, der weder eigener Fahrer (cost_own_drivers), früherer
// Mitarbeiter (cost_former_drivers) noch Partner (cost_partner_drivers) ist — diese
// Fahrt bringt uns nichts und zählt weder im Umsatz noch in „Uns bleibt“; das Dashboard zeigt sie extra (given).
// km: Buchungen haben distance_km; sonst (Kalender, alte Buchungen) Google Distance Matrix,
// dauerhaft in distance_cache gespeichert (pro Anfrage begrenzt, Rest beim nächsten Laden).
import crypto from 'crypto';
import { query, run } from '../db';
import { drivingDistanceKm, distanceAddress } from './calendarInvoice';
import { driverTokens, looksLikeName } from '../utils/calendarDriver';

export interface CostSettings {
  driverPct: number; lPer100: number; eurPerL: number; partners: string[];
  /** Eigene Fahrer (Fahreranteil) — jeder andere Name im Kalender ist Fremdfirma */
  ownDrivers: string[];
  /** Frühere Mitarbeiter: ihre Fahrten zählen weiter wie die der eigenen Fahrer */
  formerDrivers: string[];
  /** Alle Namen (nameKey), die mindestens dreimal als Fahrer im Kalender stehen: findet sie auch vor einer Notiz */
  calendarNames: Set<string>;
  /** Monatliche Fixkosten (Versicherung, Leasing …) — nicht je Fahrt, sondern anteilig je Tag */
  fixedMonthly: Array<{ name: string; amount: number }>;
}

const num = (v: unknown, d: number) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : d; };
const round2 = (n: number) => Math.round(n * 100) / 100;
const list = (v: unknown, d: string) => String(v ?? d).split(',').map((p) => p.trim()).filter(Boolean);
export const DEFAULT_OWN_DRIVERS = 'Zeki, Saban, Muhammet';
export const DEFAULT_FORMER_DRIVERS = 'Selahattin, Ilker, Tevfik';

export async function loadCostSettings(): Promise<CostSettings> {
  const rows = await query<{ setting_key: string; setting_value: string }>(
    `SELECT setting_key, setting_value FROM settings WHERE setting_key IN
      ('cost_driver_share_pct', 'cost_fuel_l_per_100km', 'cost_fuel_eur_per_l', 'cost_partner_drivers', 'cost_own_drivers', 'cost_former_drivers', 'cost_fixed_monthly')`);
  const s = Object.fromEntries(rows.map((r) => [r.setting_key, r.setting_value]));
  const formerDrivers = list(s.cost_former_drivers, DEFAULT_FORMER_DRIVERS);
  return {
    driverPct: num(s.cost_driver_share_pct, 40),
    lPer100: num(s.cost_fuel_l_per_100km, 8.5),
    eurPerL: num(s.cost_fuel_eur_per_l, 2.239),
    partners: list(s.cost_partner_drivers, 'M.Ali'),
    ownDrivers: list(s.cost_own_drivers, DEFAULT_OWN_DRIVERS).filter((n) => !inList(n, formerDrivers)),
    formerDrivers,
    calendarNames: await calendarNames(),
    fixedMonthly: parseFixed(s.cost_fixed_monthly),
  };
}

function parseFixed(v: unknown): Array<{ name: string; amount: number }> {
  try {
    const l = JSON.parse(String(v || '[]'));
    return Array.isArray(l) ? l.map((x: any) => ({ name: String(x?.name || ''), amount: Number(x?.amount) || 0 })).filter((x) => x.amount > 0) : [];
  } catch { return []; }
}

/** Fixkosten-Anteil für `days` Tage: Monatssumme × 12 / 365 je Tag. */
export function fixedForDays(s: CostSettings, days: number): number {
  const monthly = s.fixedMonthly.reduce((a, x) => a + x.amount, 0);
  return round2((monthly * 12 / 365) * Math.max(0, days));
}

// „M.ALi“, „M. Ali“, „mali“, „Şaban“/„Saban“, „İlker“/„Ilker“ → gleich
export const nameKey = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ı/g, 'i').replace(/[^\p{L}]/gu, '');
// „Muhammed“ = Muhammet, „Selahttin“ = Selahattin: bei langen Namen darf ein Buchstabe falsch sein, fehlen oder zu viel sein
const oneOff = (a: string, b: string) => {
  if (Math.min(a.length, b.length) < 6 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  return [[1, 1], [1, 0], [0, 1]].some(([x, y]) => a.slice(i + x) === b.slice(i + y));
};
/** Der Eintrag der Liste, der mit diesem Namen gemeint ist */
const findName = (name: string, names: string[]) => { const k = nameKey(name); return k ? names.find((p) => nameKey(p) === k) ?? names.find((p) => oneOff(nameKey(p), k)) : undefined; };
const inList = (name: string, names: string[]) => findName(name, names) !== undefined;
export function isPartnerDriver(name: string, partners: string[]): boolean { return inList(name, partners); }

export type DriverKind = 'partner' | 'own' | 'fremd' | 'unknown';
/** Partner, eigener Fahrer (auch früherer), Fremdfirma (jeder andere Name, „Taxi gitti“) oder gar kein Name. */
export function driverKind(name: string, s: CostSettings): DriverKind {
  if (name === 'Fremdtaxi') return 'fremd';
  if (inList(name, s.partners)) return 'partner';
  if (inList(name, s.ownDrivers) || inList(name, s.formerDrivers)) return 'own';
  return looksLikeName(name) ? 'fremd' : 'unknown';
}
/** Name wie in den Einstellungen, wenn er dort steht; former = früherer Mitarbeiter */
export function knownDriver(name: string, s: CostSettings): { name: string; former: boolean } | null {
  const former = findName(name, s.formerDrivers), known = findName(name, [...s.partners, ...s.ownDrivers]) ?? former;
  return known === undefined ? null : { name: known, former: known === former };
}

// Wie oft steht welcher Name als Fahrer im Kalender (letzte 180 Tage) — 1 Std. gecacht
let countsCache: { at: number; list: Array<{ key: string; name: string; count: number }> } | null = null;
export async function calendarDriverCounts(): Promise<Array<{ key: string; name: string; count: number }>> {
  if (countsCache && Date.now() - countsCache.at < 60 * 60_000) return countsCache.list;
  const since = new Date(Date.now() - 180 * 86400_000).toISOString().slice(0, 10);
  const rows = await query<{ location: string }>(
    `SELECT location FROM calendar_rides WHERE ride_time >= ? AND location IS NOT NULL AND location <> ''`, [`${since}T00:00`]);
  const m = new Map<string, { key: string; name: string; count: number }>();
  for (const r of rows) {
    for (const t of driverTokens(r.location)) {
      const key = nameKey(t);
      if (!key || t === 'Fremdtaxi') continue;
      const e = m.get(key) || { key, name: t, count: 0 };
      e.count++;
      m.set(key, e);
    }
  }
  const out = [...m.values()].sort((a, b) => b.count - a.count);
  countsCache = { at: Date.now(), list: out };
  return out;
}

// Über die ganze Zeit gezählt, damit sich alte Zahlen nicht ändern, wenn jemand nicht mehr für uns fährt
let namesCache: { at: number; names: Set<string> } | null = null;
async function calendarNames(): Promise<Set<string>> {
  if (namesCache && Date.now() - namesCache.at < 60 * 60_000) return namesCache.names;
  const m = new Map<string, number>();
  for (const r of await query<{ location: string }>(`SELECT location FROM calendar_rides WHERE location IS NOT NULL AND location <> ''`))
    for (const t of driverTokens(r.location)) if (looksLikeName(t) && t !== 'Fremdtaxi') m.set(nameKey(t), (m.get(nameKey(t)) || 0) + 1);
  namesCache = { at: Date.now(), names: new Set([...m].filter(([, n]) => n >= 3).map(([k]) => k)) };
  return namesCache.names;
}

// Fahrer im „Ort“. Steht am Ende noch eine Notiz („M.ALi 35€“, „Sadık 110€“), gilt der letzte Name davor,
// den wir kennen; eigene Fahrer und Partner gehen vor.
// Orte und Notizen am Ende des „Ort“-Felds, die kein Name sind
const NOT_A_NAME = /m[üu]nchen|flughafen|dachau|\d|^(call|ca|kar|kadar|itibaren|verilecek|yoldan|bindiler|[çc][ıi]kacak|uyanamam\p{L}*|yap[ıi]lmad[ıi]|gelmedi|[iİ]\u0307?pta+l+)\P{L}*$/iu;
function locationDrivers(location: string, s: CostSettings): string[] {
  const end = driverTokens(location).filter((t) => !NOT_A_NAME.test(t));
  const names = end.filter((t) => driverKind(t, s) !== 'unknown');
  const words = location.split(/[\s,;:]+|\.{2,}/), familiar = (w: string) => looksLikeName(w) && !NOT_A_NAME.test(w) && s.calendarNames.has(nameKey(w));
  if (names.length) {
    // „Musa Aydın“ ist Musa: steht vor einem fremden Namen direkt noch ein bekannter, ist das der Vorname
    const last = names[0], first = words[words.lastIndexOf(last) - 1] || '';
    return names.length === 1 && driverKind(last, s) === 'fremd' && last !== 'Fremdtaxi' && familiar(first) ? locationDrivers(location.slice(0, location.lastIndexOf(last)), s) : names;
  }
  const ours = words.filter((w) => isPartnerDriver(w, s.partners) || inList(w, [...s.ownDrivers, ...s.formerDrivers]));
  return (ours.length ? ours : words.filter(familiar)).slice(-1);
}

/**
 * Fahrer je Fahrtteil. locations = „Ort“ aller Kalenderkopien nach Uhrzeit (Hinfahrt zuerst).
 * Hin & Rück mit zwei Terminen: je Termin der Fahrer; sonst zugewiesener Fahrer, sonst der Kalender.
 */
export function rideDrivers(assigned: string | null | undefined, locations: string[], roundtrip: boolean, s: CostSettings): string[][] {
  const own = assigned && assigned.trim() ? [assigned.trim()] : [];
  const cal = locations.map((l) => locationDrivers(l, s));
  if (roundtrip && cal.length > 1) return cal.map((d) => (d.length ? d : own));
  if (own.length) return [own];
  const known = cal.filter((d) => d.length);
  return known.length ? known : [[]];
}

/** Fahrer einer Buchung (braucht DRIVER_FIELDS) oder eines Termins, der nur im Kalender steht. */
export const bookingDrivers = (b: { driver_name?: string | null; cal_location?: string | null; trip_type?: string | null }, s: CostSettings) =>
  rideDrivers(b.driver_name, b.cal_location == null ? [] : String(b.cal_location).split('\n'), b.trip_type === 'roundtrip', s);
export const calendarDrivers = (location: string | null | undefined, s: CostSettings) => rideDrivers(null, location ? [location] : [], false, s);

// Zugewiesener Fahrer und die „Ort“-Felder der Kalenderkopien der Buchung (eine Zeile je Termin, nach Uhrzeit:
// bei Hin & Rück steht der Fahrer der Hinfahrt zuerst; ein leeres „Ort“ bleibt als leere Zeile, sonst bekäme der
// Fahrer der Hinfahrt auch die Rückfahrt). Buchung = Alias b
export const DRIVER_FIELDS = `d.name AS driver_name, cr.location AS cal_location`;
export const DRIVER_JOINS = `LEFT JOIN drivers d ON d.id = b.assigned_driver_id
          LEFT JOIN (SELECT booking_id, GROUP_CONCAT(RIGHT(REPLACE(COALESCE(location, ''), '\n', ' '), 160) ORDER BY ride_time SEPARATOR '\n') AS location FROM calendar_rides
                      WHERE booking_id IS NOT NULL AND kind <> 'cancelled' GROUP BY booking_id) cr ON cr.booking_id = b.id`;

// Anteile je Fahrtteil: von den Fahrern eines Teils die der genannten Art, gemittelt über alle Teile
const shareOf = (parts: string[][], s: CostSettings, kind: DriverKind) =>
  parts.reduce((a, ds) => a + (ds.length ? ds.filter((d) => driverKind(d, s) === kind).length / ds.length : 0), 0) / parts.length;
/** Welchen Teil der Fahrt fahren wir selbst? 1 = ganz, 0 = ganz an eine Fremdfirma abgegeben. */
export const ownShare = (parts: string[][], s: CostSettings) => 1 - shareOf(parts, s, 'fremd');

/** count = alle Fahrten, revenue = nur unser Teil, given = Preis der an Fremdfirmen abgegebenen (given_count Fahrten, ganz oder zum Teil) */
export type Agg = { count: number; revenue: number; given: number; given_count: number };
export const agg = (): Agg => ({ count: 0, revenue: 0, given: 0, given_count: 0 });
export function add(a: Agg, price: unknown, own = 1): void {
  const p = Number(price) || 0, ours = round2(p * own), given = round2(p - ours);
  a.count += 1; a.revenue += ours;
  if (given > 0) { a.given += given; a.given_count += 1; }
}

export interface RideCost {
  km: number | null; driver: number; fuel: number; net: number;
  partner: boolean; no_driver: boolean;
  /** ganz von einer Fremdfirma gefahren → zählt weder als Umsatz noch als Kosten */
  fremd: boolean;
  /** davon für uns zählender Umsatz (bei gemischten Touren anteilig) */
  counted: number;
  fremd_names: string[];
  /** Namen aller Fahrer der Fahrt, wie sie im Kalender oder an der Buchung stehen */
  drivers: string[];
}

// Unter diesem Preis je km einfacher Strecke hat Google den falschen Ort gefunden (Tarif ab 2,45 €/km)
const MIN_EUR_PER_KM = 0.9;
/** km einer Kalender-Fahrt nur übernehmen, wenn sie zum Preis passen; sonst „ohne km“. */
export const plausibleKm = (km: number | null, price: number | null) => (km && price && price / km < MIN_EUR_PER_KM ? null : km);

/** price = Bruttopreis (null = unbepreiste Kalender-Fahrt → zählt nirgends), kmDriven = gefahrene Strecke mit Fahrgast (Hin + Rück). */
export function rideCosts(price: number | null, kmDriven: number | null, parts: string[][], s: CostSettings): RideCost {
  const p = price == null ? null : Number(price) || 0;
  const all = parts.flat().map((name) => ({ name, kind: driverKind(name, s) }));
  const names = (kind: DriverKind) => [...new Set(all.filter((d) => d.kind === kind).map((d) => d.name))];
  // Fremdfirma zählt gar nicht, Partner ohne Fahreranteil, alle anderen mit Fahreranteil
  const ours = ownShare(parts, s);
  const withShare = ours - shareOf(parts, s, 'partner');
  const base = {
    drivers: [...new Set(all.map((d) => d.name))], partner: names('partner').length > 0, no_driver: !all.length,
    fremd: ours < 1e-9, fremd_names: names('fremd'),
  };
  if (p == null) return { km: null, driver: 0, fuel: 0, net: 0, counted: 0, ...base };
  const counted = round2(p * ours);
  const driver = round2(p * (s.driverPct / 100) * withShare);
  const km = kmDriven && kmDriven > 0 ? Math.round(kmDriven * 2 * ours * 10) / 10 : null;
  const fuel = km ? round2(km * (s.lPer100 / 100) * s.eurPerL) : 0;
  return { km: base.fremd ? null : km, driver, fuel, net: round2(counted - driver - fuel), counted, ...base };
}

export interface NetSummary {
  revenue: number; driver: number; fuel: number; km: number; net: number;
  rides: number; partner_rides: number; no_driver_rides: number; missing_km: number;
  fremd_rides: number; fremd_revenue: number; fremd_names: string[];
}
export function summarize(items: Array<{ price: number | null; cost: RideCost }>): NetSummary {
  const out: NetSummary = { revenue: 0, driver: 0, fuel: 0, km: 0, net: 0, rides: 0, partner_rides: 0, no_driver_rides: 0, missing_km: 0, fremd_rides: 0, fremd_revenue: 0, fremd_names: [] };
  const names = new Set<string>();
  for (const { price, cost } of items) {
    if (price == null) continue; // ohne Preis: weder Umsatz noch Kosten
    cost.fremd_names.forEach((x) => names.add(x));
    out.fremd_revenue += (Number(price) || 0) - cost.counted;
    if (cost.fremd) { out.fremd_rides++; continue; }
    out.rides++;
    out.revenue += cost.counted;
    out.driver += cost.driver;
    out.fuel += cost.fuel;
    out.km += cost.km || 0;
    out.net += cost.net;
    if (cost.partner) out.partner_rides++;
    if (cost.no_driver) out.no_driver_rides++;
    if (!cost.km) out.missing_km++;
  }
  for (const k of ['revenue', 'driver', 'fuel', 'net', 'fremd_revenue'] as const) out[k] = round2(out[k]);
  out.km = Math.round(out.km);
  out.fremd_names = [...names].slice(0, 12);
  return out;
}

// ---- Strecke je Adresspaar (dauerhaft) ------------------------------------------------

// distanceAddress: Flughafen ohne PLZ bekommt die PLZ — dadurch auch neue Schlüssel, die alten
// (falschen, ~8 km zur Stadtmitte) Einträge im distance_cache werden nicht mehr gelesen.
const normAddr = (a: string) => distanceAddress(a).toLowerCase().replace(/,\s*(deutschland|germany)\s*$/i, '').replace(/\s+/g, ' ').trim();
export const pairKey = (from: string, to: string) => crypto.createHash('sha1').update(`${normAddr(from)}|${normAddr(to)}`).digest('hex');
const RETRY_NULL_DAYS = 7;

/**
 * km für Adresspaare: erst distance_cache, dann höchstens `budget.left` neue Google-Abfragen
 * (parallel, je Anfrage begrenzt). Rückgabe: Schlüssel „from|to“ → km (null = unbekannt).
 */
export async function resolveKm(pairs: Array<[string | null | undefined, string | null | undefined]>, budget: { left: number }): Promise<Map<string, number | null>> {
  const want = new Map<string, { from: string; to: string }>();
  for (const [from, to] of pairs) {
    if (!from || !to || !from.trim() || !to.trim()) continue;
    want.set(pairKey(from, to), { from, to });
  }
  const out = new Map<string, number | null>();
  const keys = [...want.keys()];
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    const rows = await query<{ pair_key: string; km: number | null; stale: number }>(
      `SELECT pair_key, km, (km IS NULL AND created_at < NOW() - INTERVAL ${RETRY_NULL_DAYS} DAY) AS stale
         FROM distance_cache WHERE pair_key IN (${chunk.map(() => '?').join(',')})`, chunk);
    for (const r of rows) if (!Number(r.stale)) out.set(r.pair_key, r.km == null ? null : Number(r.km));
  }
  const missing = keys.filter((k) => !out.has(k)).slice(0, Math.max(0, budget.left));
  budget.left -= missing.length;
  for (let i = 0; i < missing.length; i += 6) {
    await Promise.all(missing.slice(i, i + 6).map(async (k) => {
      const { from, to } = want.get(k)!;
      const km = await drivingDistanceKm(from, to);
      out.set(k, km);
      await run(`INSERT INTO distance_cache (pair_key, km) VALUES (?, ?) ON DUPLICATE KEY UPDATE km = VALUES(km), created_at = NOW()`, [k, km])
        .catch(() => {});
    }));
  }
  return out;
}

export function kmFor(map: Map<string, number | null>, from: string | null | undefined, to: string | null | undefined): number | null {
  if (!from || !to) return null;
  return map.get(pairKey(from, to)) ?? null;
}
