// Fahrer aus dem „Ort“-Feld eines Kalendertermins: der Disponent schreibt ihn ans Ende,
// z. B. „✅ Kk ödendi Abdülkadir“, „✅ 2xBus16 M.ALi & Saban“ („Taxi gitti“ = Fremdtaxi).
// Genutzt vom Fahrerplan-Widget und von der Statistik „Uns bleibt“.

const DRIVER_NOISE = /^(kk|ödendi|odendi|ödedi|bende|bargeld|bar|taxi|bus\S*|\d*x\S*|sitz\S*|maxi\S*|get-?e|rechnung\S*|g[öo]n\S*|kombi|van|fs-nr|nr|stamm|kein|e-?mail|ile|ok|iptal\S*|yok|var|al[ıi]nd[ıi]|kindersitz\S*|\d+\S*)$/i;

export function driverTokens(location: string): string[] {
  // "Taxi Gitti", "Taxi EG", "Taxi Call" = handed over to another taxi.
  if (/taxi\s+(gitti|eg|call)(?!\p{L})/iu.test(location)) return ['Fremdtaxi'];
  const tokens = location
    .replace(/[☀-➿️\u{1F000}-\u{1FAFF}]/gu, ' ')
    .replace(/\*+[^*]*\*+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out: string[] = [];
  for (let i = tokens.length - 1; i >= 0 && out.length < 3; i--) {
    const t = tokens[i].replace(/[,;:]+$/, '').replace(/(\p{L}{3})\.\p{L}$/u, '$1'); // "Gökhan.C" → Gökhan
    if (t === '&' || /^und$/i.test(t) || t === '+') continue;
    if (!out.length && /^(\p{L}|\p{Lu}\p{L}{1,2})\.$/u.test(t)) continue; // "Gökhan C.", "Gökhan Ca." → Gökhan
    if (DRIVER_NOISE.test(t) || !/\p{L}/u.test(t) || t.length < 3) break;
    out.unshift(t);
    // Only keep going across an explicit "A & B".
    const prev = tokens[i - 1];
    if (!(prev === '&' || prev === '+' || /^und$/i.test(prev || ''))) break;
    i--;
  }
  return out;
}

// Notizen, die statt eines Namens am Ende stehen („Kindersitz“ kommt oft genug vor, um wie ein Fahrer auszusehen)
const NOTE = /^(kinder|baby|hund|koffer|gep[äa]ck|ipta|hotel|flughafen|m[üu]nchen|dachau|freising|kar\.|ca\.)/i;
/** Namen schreibt der Disponent groß („iLhan“ ist ein Vertipper), Notizen klein */
export const looksLikeName = (word: string) => /^i?\p{Lu}\p{L}{2}/u.test(word.replace(/\./g, '')) && !NOTE.test(word);

const SIGNS = String.raw`(?:[\s☀-➿️\u{1F000}-\u{1FAFF}]|\*+[^*]*\*+)*`;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const FREMDTAXI = 'Fremdtaxi';

/**
 * Fahrer am Ende des „Ort“-Felds setzen, ersetzen oder (leere Liste) entfernen — alles davor bleibt stehen:
 * „✅ Bus3 KK bende Saban“ → „✅ Bus3 KK bende M.ALi“. null = nicht eindeutig, dann von Hand ändern.
 * isDriver sagt, ob ein Wort ein bekannter Fahrer ist; Hotelnamen und Notizen werden nie ersetzt.
 */
export function withDrivers(location: string, drivers: string[], isDriver: (name: string) => boolean): string | null {
  const text = location.normalize('NFC');
  const current = driverTokens(text);
  let base = text;
  if (current[0] === FREMDTAXI) base = text.replace(/\s*taxi\s+gitti/i, '');
  else if (current.some(isDriver)) {
    if (!current.every(isDriver)) return null;
    const names = current.map(escapeRe).join(String.raw`[,;:]*\s*(?:&|\+|und)\s*`);
    const at = text.match(new RegExp(String.raw`(?:^|\s)${names}[,;:]*(?:\s+\p{L}\.)?(?=${SIGNS}$)`, 'iu'));
    if (!at || at.index === undefined) return null;
    base = text.slice(0, at.index) + text.slice(at.index + at[0].length);
  }
  base = base.trimEnd();
  const name = drivers[0] === FREMDTAXI ? 'Taxi gitti' : drivers.join(' & ');
  const next = [base, name].filter(Boolean).join(' ').trimStart();
  // Gegenprobe: so liest es der Fahrerplan danach
  const read = driverTokens(next).filter((t) => t === FREMDTAXI || isDriver(t));
  return read.length === drivers.length && read.every((t, i) => t.toLowerCase() === drivers[i].toLowerCase()) ? next : null;
}
