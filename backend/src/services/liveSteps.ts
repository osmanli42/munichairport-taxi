// Was ein Besucher gerade tut: aus den vorhandenen Klick- und Feldsignalen der Seite, ohne eingegebene Werte.
// Die Seite selbst bleibt unverändert; die türkischen Texte dazu stehen in frontend/src/components/live/board/model.ts (ACTS).
import { query } from '../db';

export type Act = { kind: string; at: string; age: number };
export type Signal = { type: string; target: string | null; path: string | null; ts: string };
type Area = 'browse' | 'prices' | 'form';

export const areaOf = (path: string | null | undefined): Area => {
  const p = String(path || '').split('?')[0];
  return /\/(buchen|anfrage)\/?$/.test(p) ? 'form' : /\/ergebnisse\/?$/.test(p) ? 'prices' : 'browse';
};

const FORM_FIELDS: Array<[RegExp, string]> = [
  [/abholschild|pickup sign|tabela|famil(ie|y)|aile/i, 'sign'], [/firmenname|company name|firma ad/i, 'invoice'], [/1234 5678|mm ?\/ ?yy|karteninhaber|cardholder|cvc/i, 'card'],
  [/@|e-?mail|e-?posta/i, 'email'], [/aktionscode|promo/i, 'promo'], [/anmerkung|wünsche|requests?\b|kindersitz|child seat|çocuk|^not[es]?\b/i, 'note'],
  [/lh ?\d|flug(?!hafen)|flight|uçuş/i, 'flight'], [/151|telefon|phone|handy|land suchen|search country/i, 'phone'], [/gepäck|luggage|bagaj/i, 'luggage'], [/muster|^max$|name\b|^(soy)?ad$/i, 'name'],
];
const ROUTE_FIELDS: Array<[RegExp, string]> = [[/abhol|pick-?up|collection|alış/i, 'from'], [/ziel|destination|drop-?off|varış/i, 'to'], [/adress|address|adres|\.{3}$/i, 'address'], [/^select$/i, 'pax']];
const pick = (list: Array<[RegExp, string]>, text: string) => list.find(([re]) => re.test(text))?.[1] || null;

/** Datum, Uhrzeit, Personen und Rückfahrt: gleiche Suchleiste auf Startseite, Städteseiten und Preisseite */
function searchClick(el: string, label: string): string | null {
  if (/(\d{1,2}[./]\d{1,2}[./]\d{4}|--\.--)/.test(label)) return /^(rück|return|dönüş)/i.test(label) ? 'return' : 'date';
  if (/^[‹›]$/.test(label) || /^←.*(kalender|calendar|takvim)/i.test(label)) return 'date';
  if (/^\d{1,2}$/.test(label)) return /w-10\.h-10/.test(el) ? 'time' : /py-2\./.test(el) ? 'time' : null; // Tag gewählt → die Uhrzeit ist dran
  if (/^(bestätigen|confirm|onayla)$/i.test(label)) return 'timeset';
  if (/^[+−▲▼]$/.test(label)) return 'pax';
  if (/rückfahrt|add a return|return trip|dönüş/i.test(label)) return 'return';
  if (/^(suchen|search|ara)\b/i.test(label) && el.startsWith('button')) return 'search';
  return null;
}
function formClick(label: string): string | null {
  if (/verbindlich buchen|^confirm booking|rezervasyonu onayla/i.test(label)) return 'send';
  if (/zur überprüfung|continue to review|^kontrol et/i.test(label)) return 'review';
  if (/angaben bearbeiten|edit details|bilgileri düzenle|^(ändern|change|değiştir)$/i.test(label)) return 'fix';
  if (/^(rechnung|invoice)|fatura/i.test(label)) return 'invoice';
  if (/^(kreditkarte|credit card|kredi kartı)/i.test(label)) return 'card';
  if (/^(barzahlung|cash|nakit)/i.test(label)) return 'cash';
  if (/^(überweisung|bank transfer|havale)/i.test(label)) return 'transfer';
  if (/^(kindersitz|child seat|çocuk|haustier|traveling with a pet|evcil|fahrrad|bicycle|bisiklet)/i.test(label)) return 'extras';
  if (/rückfahrt|return trip|dönüş ekle/i.test(label)) return 'return';
  if (/anmerkung|add a note|not ekle/i.test(label)) return 'note';
  if (/^\+\d{1,3}$/.test(label)) return 'phone';
  if (/^[+−]$/.test(label)) return 'luggage';
  return null;
}

/** Ein Signal → Tätigkeit; null, wenn es nichts darüber aussagt */
export function kindOf(e: Pick<Signal, 'type' | 'target' | 'path'>): string | null {
  const t = String(e.target || '').trim(), area = areaOf(e.path);
  if (e.type === 'field_error') return area === 'form' ? `error:${pick(FORM_FIELDS, t.split(':')[0]) || ''}` : 'error:search';
  if (e.type === 'field_focus' || e.type === 'form_focus') {
    if (!t || t === 'input' || t === 'textarea') return null;
    return area === 'form' ? pick(FORM_FIELDS, t) || pick(ROUTE_FIELDS, t) : pick(ROUTE_FIELDS, t);
  }
  if (e.type !== 'click') return null;
  const el = t.split(' "')[0], label = (/"([^"]*)"/.exec(t)?.[1] || '').trim();
  if (!label) return null;
  if (area === 'form') return formClick(label);
  if (area === 'prices') {
    if (/fahrzeug buchen|book this vehicle|aracı rezerve/i.test(label)) return 'car';
    if (/suche ändern|change search|aramayı/i.test(label)) return 'edit';
    if (/^(schließen|close|kapat|abbrechen|cancel|vazgeç)$/i.test(label)) return 'prices';
  }
  return searchClick(el, label);
}

const seconds = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 1000;
/** Letzte Tätigkeit auf der aktuellen Seite. Klicks und Felder kommen in zwei Paketen (alle 5 s), daher der kleine Spielraum. */
export function lastAct(events: Signal[], view: { path: string; ts: string } | null, now = new Date().toISOString()): Act | null {
  const area = areaOf(view?.path);
  let act: { kind: string; at: string; field?: boolean } | null = null, error: { kind: string; at: string } | null = null;
  for (const e of events) {
    if (areaOf(e.path) !== area || (view && seconds(e.ts, view.ts) < -2)) continue;
    const kind = kindOf(e);
    if (!kind) continue;
    if (kind.startsWith('error:')) {
      error = { kind, at: e.ts };
      // Leer verlassenes Feld: die Meldung erscheint, während der Besucher schon im nächsten schreibt
      if (act?.field && seconds(e.ts, act.at) <= 3) continue;
      act = error;
    } else act = { kind, at: e.ts, field: e.type !== 'click' };
  }
  // „Weiter zur Überprüfung“ mit Fehlermeldung: die Kontrolle wurde nicht erreicht
  if (act?.kind === 'review' && error && Math.abs(seconds(act.at, error.at)) <= 6) act = error;
  return act && { kind: act.kind, at: act.at, age: Math.max(0, Math.round(seconds(now, act.at))) };
}

const TS = (col: string) => `DATE_FORMAT(${col}, '%Y-%m-%dT%H:%i:%sZ') AS ts`;
/** Für alle, die gerade online sind; läuft im Takt der Live-Liste (5 s) */
export async function liveNow(): Promise<Record<string, Act>> {
  const sessions = await query<any>(`SELECT session_id FROM visitor_sessions WHERE last_seen >= NOW() - INTERVAL 90 SECOND AND is_bot <> 1 LIMIT 200`);
  if (!sessions.length) return {};
  const ids = sessions.map((s) => s.session_id), ph = ids.map(() => '?').join(',');
  const [events, views, [clock]] = await Promise.all([
    query<any>(
      `SELECT session_id, type, target, path, ${TS('occurred_at')} FROM visitor_events
        WHERE session_id IN (${ph}) AND type IN ('click','form_focus','field_focus','field_error') AND occurred_at >= NOW() - INTERVAL 30 MINUTE ORDER BY id`, ids),
    query<any>(`SELECT session_id, path, ${TS('viewed_at')} FROM visitor_pageviews WHERE id IN (SELECT MAX(id) FROM visitor_pageviews WHERE session_id IN (${ph}) GROUP BY session_id)`, ids),
    query<any>(`SELECT ${TS('NOW()')}`),
  ]);
  const view = new Map<string, any>(views.map((v) => [v.session_id, v])), out: Record<string, Act> = {};
  for (const id of ids) {
    const act = lastAct(events.filter((e) => e.session_id === id), view.get(id) || null, clock.ts);
    if (act) out[id] = act;
  }
  return out;
}
