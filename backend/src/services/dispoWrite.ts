// Dispo-Tab: von Hand geplante Fahrer in den Google Kalender eintragen („Takvime yaz“) und wieder zurücknehmen. Geschrieben
// wird nur auf Klick; dispo_plan.was merkt sich, wer vorher im Termin stand.
import { run } from '../db';
import { driverTokens, FREMDTAXI } from '../utils/calendarDriver';
import { assignCalendarDriver, AssignProblem, driverChoices } from './calendarDriverAssign';
import { CrewReader, Driver, Entry, keyOf } from './dispoDrivers';

/** Fahrt, wie sie der Plan kennt; key ist je Wagen eindeutig, base je Fahrt */
export interface Written { key: string; base: string; driver: Driver | null; entries: Entry[] }
export interface Names { cars: string[][]; out: string[] }

/** Wen man eintragen kann: je Wagen seine Fahrer, für Partner-Fahrten die Fremdfirmen — so geschrieben wie im Kalender üblich. */
export async function writeNames(crew: CrewReader, cars: number): Promise<Names> {
  const choices = await driverChoices();
  const usual = (d: Driver) => choices.find(c => keyOf(c.name) === d.key)?.name ?? d.name;
  return {
    cars: Array.from({ length: cars }, (_, c) => crew.inCar(c).map(usual).filter(n => !/\s/.test(n))), // der Kalender wird Wort für Wort gelesen
    out: [FREMDTAXI, ...choices.filter(c => c.kind === 'fremd' && c.name !== FREMDTAXI).map(c => c.name)],
  };
}

const WHY: Record<AssignProblem, string> = {
  gone: 'takvimde artık yok', series: 'tekrarlanan etkinlik, takvimde elle değiştir', moved: 'takvimde saati değişmiş, sayfayı yenile', cancelled: 'takvimde iptal edilmiş',
  changed: 'takvimde şoför bu arada değişmiş, sayfayı yenile', unclear: 'takvimdeki yazıda şoförün yeri belli değil, elle değiştir', off: 'bu sunucu takvime yazamıyor',
  rights: 'takvime yazma izni yok', timeout: 'Google cevap vermedi, takvime bak', failed: 'takvim değiştirilemedi, tekrar dene',
};

/** Trägt statt des bisherigen Fahrers `to` ein (leer = niemand); alle anderen im Termin bleiben. Fehler als Text, sonst wer vorher da stand. */
async function swap(r: Written, to: string[], crew: CrewReader): Promise<{ error: string } | { was: string }> {
  const entry = r.driver ? r.entries.find(e => crew.read([e.location]).drivers.some(d => d.key === r.driver!.key)) : r.entries[0];
  if (!entry) return { error: 'takvimde bulunamadı' };
  const tokens = driverTokens(entry.location.normalize('NFC'));
  const names = [...(await driverChoices()).map(c => c.name), ...to], known = new Set(names.map(keyOf));
  const now = tokens.filter(t => known.has(keyOf(t)) || crew.knows(t)), old = now.filter(t => !r.driver || keyOf(t) === r.driver.key);
  if (r.driver && !old.length) return { error: WHY.unclear };
  const at = now.indexOf(old[0]), next = old.length ? [...now.slice(0, at), ...to, ...now.slice(at).filter(t => !old.includes(t))] : [...now, ...to];
  if (new Set(next.map(keyOf)).size < next.length) return { error: 'bu şoför zaten bu fahrtta yazıyor' };
  if (next.length > 1 && next.includes(FREMDTAXI)) return { error: 'iki araçlı fahrt, dışarıdaki şoförün adını seç' };
  const done = await assignCalendarDriver({ uid: entry.uid, time: entry.time, drivers: next, expect: now, choices: [...names, ...now] });
  return done.ok ? { was: old.join(' & ') } : { error: WHY[done.why] };
}

/** Fahrer eintragen; die Fahrt bleibt auf ihrem Wagen festgelegt. */
export async function writeDriver(r: Written, name: string, crew: CrewReader): Promise<string | null> {
  const done = await swap(r, [name], crew);
  if ('error' in done) return done.error;
  await run(`UPDATE dispo_plan SET driver = ?, was = ? WHERE ride_key = ?`, [keyOf(name), done.was.slice(0, 120), r.key]);
  return null;
}
/** Zurück zu dem, was vor „Takvime yaz“ im Termin stand; im Dispo-Tab bleibt die Änderung offen. */
export async function unwriteDriver(r: Written, was: string, crew: CrewReader): Promise<string | null> {
  const names = was.split(' & ').filter(Boolean), done = await swap(r, names, crew);
  if ('error' in done) return done.error;
  await run(`UPDATE dispo_plan SET driver = ?, was = NULL WHERE ride_key = ?`, [names.map(n => crew.read([n]).drivers[0]?.key).find(Boolean) ?? '', r.key]);
  return null;
}
