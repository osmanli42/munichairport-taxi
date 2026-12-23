// Dispo-Tab: Gäste um ein paar Minuten früher oder später bitten, damit mehr Fahrten auf eigene Wagen passen.
// Vorgeschlagen wird nur; gefragt wird von Hand. Erst die Zusage ändert Buchung und Kalender, Mails gehen keine raus.
import { query, run } from '../db';
import { berlinDateSql, berlinNowSql } from '../utils/berlinTime';
import { hhmm, moveInCalendar } from './calendarMove';
import { calendarRideKey } from './demandPace';
import { Move } from './dispoPlan';
import { Job } from './fleetPlan';

export const SHIFT_CHOICES = [0, 10, 15, 20, 30]; // Minuten; 0 = aus
export const SHIFT_DEFAULT = 15;
const STEP = 5;
const NOTICE = 90;      // kürzer vor der Abholung wird niemand mehr gefragt
// Was eine Bitte in € wert sein muss; zum Flughafen ist später unbeliebter als früher
const ASK = 15, ASK_MIN = 0.3, ASK_LATER = 5;

export const minuteNow = () => { const n = berlinNowSql(); return Number(n.slice(11, 13)) * 60 + Number(n.slice(14, 16)); };

/** Ab dieser Minute des Tages darf noch gefragt werden. */
export const askFrom = (date: string) => { const today = berlinDateSql(0); return date > today ? 0 : date === today ? minuteNow() + NOTICE : Infinity; };

/** Abholzeiten, um die man bitten darf; leer = gar nicht fragen (Fluggäste kommen, wann sie landen). */
export function movesOf(job: Job, max: number, from: number): Move[] {
  if (job.fromAir || job.pickup < from) return [];
  const out: Move[] = [{ by: 0, cost: 0 }];
  for (let m = STEP; m <= max; m += STEP) for (const by of [-m, m]) {
    const at = job.pickup + by;
    if (at >= from && at >= 0 && at < 1440) out.push({ by, cost: ASK + m * ASK_MIN + (by > 0 && job.toAir ? ASK_LATER : 0) });
  }
  return out.length > 1 ? out : [];
}

/** Antwort eines Gasts: von `from` auf `to`; gleich = abgelehnt. Gilt nur, solange die Fahrt um `to` beginnt. */
export interface Answer { from: number; to: number }
export async function answersOf(date: string): Promise<Map<string, Answer>> {
  const rows = await query<{ ride_key: string; from_min: number; to_min: number }>(`SELECT ride_key, from_min, to_min FROM dispo_shift WHERE ride_date = ?`, [date]);
  return new Map(rows.map(r => [r.ride_key, { from: Number(r.from_min), to: Number(r.to_min) }]));
}

type Result = { error: string } | { note: string };
const CHANGED: Result = { error: 'Bu fahrtın saati bu arada değişmiş. Sayfayı yenile.' };

/** Buchung und Kalender auf die neue Zeit setzen — nur, wenn die Fahrt noch um `from` beginnt. */
async function moveRide(date: string, key: string, from: number, to: number): Promise<Result> {
  const m = /^b(\d+):(out|back)$/.exec(key);
  if (!m) {
    const rows = await query<{ uid: string }>(`SELECT uid FROM calendar_rides WHERE kind = 'ride' AND ride_time = ?`, [`${date}T${hhmm(from)}`]);
    const uid = rows.find(r => calendarRideKey(r.uid, date) === key)?.uid;
    if (!uid) return CHANGED;
    const done = await moveInCalendar({ uid }, date, from, to);
    if (done === 'failed') return { error: `Takvim değiştirilemedi. Takvimde saati elle ${hhmm(to)} yap, plan en geç 15 dakika sonra yeni saati alır.` };
    return { note: done === 'text' ? `Takvimde saat ${hhmm(to)} oldu, ama açıklamada hâlâ ${hhmm(from)} yazıyor. Orayı elle düzelt.` : `Takvimde saat ${hhmm(to)} oldu.` };
  }
  const id = Number(m[1]), out = m[2] === 'out', column = out ? 'pickup_datetime' : 'return_datetime';
  const [b] = await query<{ booking_number: string; calendar_auto: number; at: string | null }>(`SELECT booking_number, calendar_auto, ${column} AS at FROM bookings WHERE id = ?`, [id]);
  const old = String(b?.at || '');
  if (old.slice(0, 10) !== date || old.slice(11, 16) !== hhmm(from)) return CHANGED;
  const next = `${old.slice(0, 11)}${hhmm(to)}${old.slice(16)}`;
  const { affectedRows } = await run(`UPDATE bookings SET ${column} = ? WHERE id = ? AND ${column} = ? AND ${out ? `status IN ('new', 'confirmed')` : `status <> 'cancelled'`}`, [next, id, old]);
  if (!affectedRows) return CHANGED;
  await run(`INSERT INTO booking_changes (booking_id, booking_number, old_pickup, new_pickup) VALUES (?, ?, ?, ?)`, [id, b.booking_number, old, next])
    .catch(e => console.error('[dispo] Verlauf:', e?.message || e));
  const done = await moveInCalendar({ booking: id }, date, from, to);
  if (done !== 'failed') return { note: done === 'text' ? `Sipariş ve takvim ${hhmm(to)} oldu, ama takvimdeki açıklamada hâlâ ${hhmm(from)} yazıyor. Orayı elle düzelt.` : `Saat ${hhmm(to)} oldu: sipariş ve takvim değişti.` };
  // Aus dem Kalender übernommene Buchung: sonst holt der Abgleich die alte Zeit zurück
  if (Number(b.calendar_auto) === 1) await run(`UPDATE bookings SET calendar_locked = 1 WHERE id = ?`, [id]);
  return { note: `Siparişte saat ${hhmm(to)} oldu. Takvim değiştirilemedi: takvimde elle ${hhmm(to)} yap.` };
}

export async function saveAnswer(date: string, key: string, from: number, to: number): Promise<Result> {
  const done = to === from ? { note: `Not edildi, saat ${hhmm(from)} kalıyor. Bu müşteri bir daha önerilmez.` } : await moveRide(date, key, from, to);
  if ('error' in done) return done;
  await run(`INSERT INTO dispo_shift (ride_key, ride_date, from_min, to_min) VALUES (?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE ride_date = VALUES(ride_date), from_min = VALUES(from_min), to_min = VALUES(to_min)`, [key, date, from, to]);
  return done;
}

/** Antwort zurücknehmen; nach einer Zusage bekommen Buchung und Kalender wieder die alte Zeit. */
export async function undoAnswer(date: string, key: string): Promise<Result> {
  const a = (await answersOf(date)).get(key);
  if (!a) return { error: 'Bu cevap bulunamadı. Sayfayı yenile.' };
  const done = a.to === a.from ? { note: 'Cevap silindi, müşteri yeniden önerilebilir.' } : await moveRide(date, key, a.to, a.from);
  if ('error' in done) return done;
  await run(`DELETE FROM dispo_shift WHERE ride_key = ?`, [key]);
  return done;
}
