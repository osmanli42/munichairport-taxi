// Dispo-Tab: Gäste um ein paar Minuten früher oder später bitten, damit mehr Fahrten auf eigene Wagen passen.
// Vorgeschlagen wird nur; gefragt wird von Hand. Eine Zusage ändert Buchung und Kalender nur, wenn der Dispo-Tab mit dem
// Kalender verbunden ist, sonst gilt sie allein im Plan (local). Mails gehen keine raus.
import { query, run } from '../db';
import { berlinDateSql, berlinNowSql } from '../utils/berlinTime';
import { hhmm, moveInCalendar } from './calendarMove';
import { calendarRideKey, plannedRides } from './demandPace';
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

/** Antwort eines Gasts: von `from` auf `to`; gleich = abgelehnt. local = nur im Plan verschoben, gebucht ist weiter `from`. */
export interface Answer { from: number; to: number; local: boolean }
export async function answersOf(date: string): Promise<Map<string, Answer>> {
  const rows = await query<{ ride_key: string; from_min: number; to_min: number; only_dispo: number }>(`SELECT ride_key, from_min, to_min, only_dispo FROM dispo_shift WHERE ride_date = ?`, [date]);
  return new Map(rows.map(r => [r.ride_key, { from: Number(r.from_min), to: Number(r.to_min), local: Number(r.only_dispo) === 1 }]));
}
/** Was von einer Antwort noch gilt, wenn die Fahrt um `booked` gebucht ist; null = die Zeit wurde inzwischen anders geändert. */
export const validAnswer = (a: Answer | undefined, booked: number): Answer | null =>
  !a ? null : a.to === booked ? { ...a, local: false } : a.local && a.from === booked ? a : null;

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

/** Zusage nur im Plan: Buchung und Kalender bleiben, wie sie sind. */
async function moveInPlan(date: string, key: string, from: number, to: number): Promise<Result> {
  if (!(await plannedRides(date)).some(r => r.info.key === key && r.job.pickup === from)) return CHANGED;
  return { note: `Sadece Dispo'da ${hhmm(to)} oldu. Sipariş ve takvim değişmedi.` };
}

export async function saveAnswer(date: string, key: string, from: number, to: number, connected: boolean): Promise<Result> {
  const local = to !== from && !connected;
  const done = to === from ? { note: `Not edildi, saat ${hhmm(from)} kalıyor. Bu müşteri bir daha önerilmez.` } : await (local ? moveInPlan : moveRide)(date, key, from, to);
  if ('error' in done) return done;
  await run(`INSERT INTO dispo_shift (ride_key, ride_date, from_min, to_min, only_dispo) VALUES (?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE ride_date = VALUES(ride_date), from_min = VALUES(from_min), to_min = VALUES(to_min), only_dispo = VALUES(only_dispo)`, [key, date, from, to, local ? 1 : 0]);
  return done;
}

/** Zusage, die bisher nur im Plan steht, in Buchung und Kalender eintragen. */
export async function writeAnswer(date: string, key: string): Promise<Result> {
  const a = (await answersOf(date)).get(key);
  if (!a?.local) return { error: 'Yazılacak bir saat yok. Sayfayı yenile.' };
  const done = await moveRide(date, key, a.from, a.to);
  if (!('error' in done)) await run(`UPDATE dispo_shift SET only_dispo = 0 WHERE ride_key = ?`, [key]);
  return done;
}

/** Antwort zurücknehmen; standen Buchung und Kalender auf der neuen Zeit, bekommen sie wieder die alte. */
export async function undoAnswer(date: string, key: string): Promise<Result> {
  const a = (await answersOf(date)).get(key);
  if (!a) return { error: 'Bu cevap bulunamadı. Sayfayı yenile.' };
  const done = a.to === a.from ? { note: 'Cevap silindi, müşteri yeniden önerilebilir.' } : a.local ? { note: 'Cevap silindi. Siparişe ve takvime dokunulmadı.' } : await moveRide(date, key, a.to, a.from);
  if ('error' in done) return done;
  await run(`DELETE FROM dispo_shift WHERE ride_key = ?`, [key]);
  return done;
}
