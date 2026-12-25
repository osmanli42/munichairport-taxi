// Sind zur Wunschzeit alle eigenen Wagen unterwegs, bekommt der Gast auf /ergebnisse die nächste freie Zeit vorgeschlagen.
// Gerechnet wird mit dem Plan des Dispo-Tabs (dispo.slotFor). Er darf immer bei seiner Zeit bleiben; dann steht in der
// Admin-Nachricht zur Buchung, dass ein Partner nötig ist. Probe (Standard) = nur zählen, der Gast sieht nichts; nur wer im
// selben Browser als Admin angemeldet ist, sieht den Vorschlag schon.
import { query, run } from '../db';
import { berlinDateSql, berlinEpoch } from '../utils/berlinTime';
import { demandSettings, directionOf, ridesNear } from './demandPace';
import { forgetQuietDay, slotFor } from './dispo';

export const SLOT_MODES = ['off', 'trial', 'on'] as const;
export type SlotMode = typeof SLOT_MODES[number];
export const SLOT_MAX = [15, 30, 45, 60]; // Minuten
const KEY = 'slot_offer';
const STEP = 5;
const AROUND = 240;       // liegen weniger Fahrten als Wagen so nah an der Wunschzeit, ist sicher einer frei
const NEW_ROUTES = 4;     // neue Google-Abfragen (ohne Verkehr) je Art und Suche; jede Strecke wird nur einmal gefragt
const ASKS_A_DAY = 50;    // Suchen am Tag, die Google fragen dürfen; danach gelten geschätzte Zeiten

/** always = an allen Tagen vorschlagen, sonst nur an days (JJJJ-MM-TT); an den übrigen Tagen wird wie in der Probe nur gezählt. */
export interface SlotSettings { mode: SlotMode; max: number; always: boolean; days: string[] }
export const DAYS_AHEAD = 365;
const MAX_DAYS = 100;
/** Tage aus einer Eingabe: sortiert, ohne Doppelte und ohne vergangene; null = ungültig. */
export function slotDays(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_DAYS || !v.every(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T12:00:00Z`).toJSON()?.startsWith(d))) return null;
  const days = [...new Set<string>(v)].filter(d => d >= berlinDateSql(0)).sort();
  return days.some(d => d > berlinDateSql(DAYS_AHEAD)) ? null : days;
}

export async function slotSettings(): Promise<SlotSettings> {
  const [row] = await query<{ setting_value: string }>(`SELECT setting_value FROM settings WHERE setting_key = ?`, [KEY]);
  let saved: unknown;
  try { saved = JSON.parse(row?.setting_value || 'null'); } catch { /* Standard */ }
  const [mode, max, always, days] = Array.isArray(saved) ? saved : [];
  return { mode: SLOT_MODES.includes(mode) ? mode : 'trial', max: SLOT_MAX.includes(max) ? max : 30, always: always !== false, days: slotDays(days) ?? [] };
}
export async function saveSlotSettings(change: Partial<SlotSettings>): Promise<void> {
  const now = { ...await slotSettings(), ...change };
  await run(`INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`, [KEY, JSON.stringify([now.mode, now.max, now.always, now.days])]);
}

export interface SlotLeg { leg: 'out' | 'back'; date: string; minute: number; from: string; to: string; minutes: number | null; km: number | null }
export const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

let asked = { day: '', n: 0 };
function newRoutes(): number {
  const day = berlinDateSql(0);
  if (asked.day !== day) asked = { day, n: 0 };
  return asked.n++ < ASKS_A_DAY ? NEW_ROUTES : 0;
}

/** null = ein eigener Wagen ist frei; sonst free = nächste passende Zeit (Minute des Tages) oder null. skip = Buchung, die schon gespeichert ist. */
export async function checkSlot(l: SlotLeg, van: boolean, max: number, minAdvanceHours: number, skip?: number): Promise<{ free: number | null } | null> {
  if (await ridesNear(l.date, l.minute, AROUND) < (await demandSettings()).capacityVehicles) return null;
  // Zum Flughafen nur früher, vom Flughafen nur später: sonst ist der Flug weg oder der Gast noch nicht da
  const { fromAir, toAir } = directionOf(l.from, l.to), sign = fromAir === toAir ? 0 : toAir ? -1 : 1;
  const earliest = Date.now() / 1000 + minAdvanceHours * 3600;
  const shifts = !sign ? [] : Array.from({ length: max / STEP }, (_, i) => sign * STEP * (i + 1))
    .filter(by => l.minute + by >= 0 && l.minute + by < 1440 && berlinEpoch(l.date, l.minute + by) >= earliest);
  const hit = await slotFor(l.date, { from: l.from, to: l.to, minute: l.minute, minutes: l.minutes, km: l.km, van }, shifts, newRoutes(), skip);
  return hit && { free: hit.by ? l.minute + hit.by : null };
}

export interface SlotOffer { leg: 'out' | 'back'; date: string; time: string; free: string }
/** Vorschläge für eine Suche; jede volle Zeit wird je Besucher einmal gezählt. Leer, solange der Gast nichts sehen soll. visitor null = Admin: sieht ihn auch in der Probe und zählt nie. */
export async function offersFor(visitor: string | null, legs: SlotLeg[], van: boolean): Promise<{ offers: SlotOffer[]; preview: boolean }> {
  const { mode, max, always, days } = await slotSettings();
  const preview = visitor === null && mode === 'trial';
  if (mode === 'off') return { offers: [], preview };
  const shows = (date: string) => (mode === 'on' || preview) && (always || days.includes(date));
  const [adv] = await query<{ setting_value: string }>(`SELECT setting_value FROM settings WHERE setting_key = 'min_advance_hours'`);
  const hits = await Promise.all(legs.map(l => checkSlot(l, van, max, Number(adv?.setting_value) || 1.5)));
  const offers: SlotOffer[] = [];
  for (const [i, l] of legs.entries()) {
    const hit = hits[i];
    if (!hit) continue;
    // Hin- und Rückfahrt am selben Tag dürfen sich nicht überholen
    const other = legs.find(o => o !== l && o.date === l.date);
    if (hit.free !== null && other && (l.leg === 'out' ? hit.free >= other.minute : hit.free <= other.minute)) hit.free = null;
    if (visitor) await run(`INSERT INTO slot_offers (visitor_id, ride_date, leg, wanted, offered, shown) VALUES (?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE offered = VALUES(offered), shown = GREATEST(shown, VALUES(shown))`, [visitor, l.date, l.leg, l.minute, hit.free, shows(l.date) && hit.free !== null ? 1 : 0]);
    if (shows(l.date) && hit.free !== null) offers.push({ leg: l.leg, date: l.date, time: hhmm(l.minute), free: hhmm(hit.free) });
  }
  return { offers, preview };
}

export async function answerSlot(visitor: string, date: string, leg: 'out' | 'back', minute: number, answer: 'moved' | 'kept'): Promise<void> {
  await run(`UPDATE slot_offers SET answer = ? WHERE visitor_id = ? AND ride_date = ? AND leg = ? AND wanted = ? AND shown = 1`, [answer, visitor, date, leg, minute]);
}

const NOTE_WAIT_MS = 5000; // so lange darf die Admin-Nachricht auf die Rechnung warten
/** Wie bookingSlotNotes, stört aber nie den Versand: bei Fehler oder zu langer Rechnung ohne Hinweis. */
export function slotNotesInTime(...args: Parameters<typeof bookingSlotNotes>): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string[]>(done => { timer = setTimeout(() => done([]), NOTE_WAIT_MS); });
  const notes = bookingSlotNotes(...args).catch((e): string[] => { console.error('[slotOffer]', e?.message || e); return []; });
  return Promise.race([notes, late]).finally(() => clearTimeout(timer));
}

/** Nach dem Speichern einer Buchung: Hinweise für die Admin-Nachricht, wenn für eine Strecke kein eigener Wagen frei ist. */
export async function bookingSlotNotes(bookingId: number, visitor: string | null, legs: SlotLeg[], van: boolean): Promise<string[]> {
  legs.forEach(l => forgetQuietDay(l.date));
  const { mode, max } = await slotSettings();
  if (mode === 'off') return [];
  const notes: string[] = [];
  for (const l of legs) {
    if (visitor) await run(`UPDATE slot_offers SET booking_id = ? WHERE visitor_id = ? AND ride_date = ? AND leg = ? AND (wanted = ? OR (answer = 'moved' AND offered = ?))`, [bookingId, visitor, l.date, l.leg, l.minute, l.minute]);
    if (!await checkSlot(l, van, max, 0, bookingId)) continue;
    const [kept] = visitor ? await query<{ offered: number }>(`SELECT offered FROM slot_offers WHERE visitor_id = ? AND ride_date = ? AND leg = ? AND wanted = ? AND answer = 'kept'`, [visitor, l.date, l.leg, l.minute]) : [];
    notes.push(`Um ${hhmm(l.minute)}${l.leg === 'back' ? ' (Rückfahrt)' : ''} ist kein eigener Wagen frei, Partner nötig${kept ? `. ${hhmm(kept.offered)} wurde angeboten, der Gast blieb bei ${hhmm(l.minute)}` : ''}`);
  }
  return notes;
}

export interface SlotStats { full: number; free: number; moved: number; kept: number; booked: number }
/** Letzte 30 Tage, für die Einstellungen im Dispo-Tab. */
export async function slotStats(): Promise<SlotStats> {
  const [r] = await query<Record<keyof SlotStats, string | null>>(`SELECT COUNT(*) full, SUM(offered IS NOT NULL) free, SUM(answer = 'moved') moved, SUM(answer = 'kept') kept, SUM(booking_id IS NOT NULL) booked
    FROM slot_offers WHERE created_at >= NOW() - INTERVAL 30 DAY`);
  const n = (v: unknown) => Number(v) || 0;
  return { full: n(r?.full), free: n(r?.free), moved: n(r?.moved), kept: n(r?.kept), booked: n(r?.booked) };
}
