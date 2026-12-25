// Dispo-Tab: Wann ist ein Fluggast draußen? Die Abholzeit enthält die Wartezeit normalerweise schon, der Gast rechnet selbst.
// Nur wenn er zu knapp gerechnet hat, zählt die Landung: + 20 Min. aus dem Schengen-Raum, sonst + 45 Min. (Passkontrolle).
// Landezeit: Live-Status des Tages > Prüfung bei der Buchung > eigene Abfrage. Jede Antwort bleibt in flight_landings, das Kontingent ist klein.
import { query, run } from '../db';
import { berlinDateSql, berlinMidnightUtcSql, berlinNowSql } from '../utils/berlinTime';
import { FLIGHT_QUOTA_CUSTOMER_RESERVE, flightApiAllowed, flightQuota } from './flightQuota';
import { getFlightStatus, normalizeFlightNumber } from './flightStatus';

const EXIT_SCHENGEN = 20, EXIT_OTHER = 45;
const MAX_TRIES = 2;        // nicht gefundene Flüge: höchstens einmal am Tag, also am Vortag und am Tag der Fahrt
const PAUSE_MS = 1100;      // die API erlaubt nur etwa eine Abfrage je Sekunde
const MAX_WAIT_MS = 5000;   // so lange wartet die Seite; was danach kommt, steht beim nächsten Laden da
const UNITS = 2;            // Einheiten je Abfrage
const MAX_LATE = 120;       // landet er noch später nach der Abholzeit, passt der Flug nicht zur Fahrt (odd), außer die Buchung kannte ihn pünktlich

// Flughäfen im Schengen-Raum; was fehlt, zählt als Flug mit Passkontrolle
const SCHENGEN = new Set((
  'BER BRE CGN DRS DTM DUS ERF FDH FMO FKB FMM FRA GWT HAJ HAM HDF HHN KSF LBC LEJ LHA NUE NRN PAD RLG SCN STR ' // DE
  + 'GRZ INN KLU LNZ SZG VIE ANR BRU CRL LGG OST BOJ PDV SOF VAR BRQ KLV OSR PRG AAL AAR BLL CPH EPU TLL TAY ' // AT BE BG CZ DK EE
  + 'BWK DBV OSI PUY RJK SPU ZAD ZAG HEL IVL JOE KEM KTT KUO OUL RVN TKU TMP VAA ' // HR FI
  + 'AJA BES BIA BIQ BOD BSL BVA CDG CFE CFR CLY DOL ETZ FSC GNB LIL LRH LYS MLH MPL MRS NCE NTE ORY PUF RNS SXB TLN TLS ' // FR
  + 'AOK ATH CFU CHQ EFL GPA HER IOA JKH JMK JNX JSI JTR KGS KIT KLX KSO KVA LRS LXS MJT MLO PAS PVK RHO SKG SKU SMI VOL ZTH ' // GR
  + 'BUD DEB AEY KEF ALC BGY BLQ BRI BDS BZO CAG CIA CTA CUF EBA FCO FLR FRL GOA LIN LMP MXP NAP OLB PEG PMF PMO PNL PSA PSR REG RMI SUF TPS TRN TRS TSF VBS VCE VRN ' // HU IS IT
  + 'RIX KUN PLQ VNO LUX MLA AMS EIN GRQ MST RTM AES BGO BOO EVE HAU KRS OSL SVG TOS TRD TRF ' // LV LT LU MT NL NO
  + 'BZG GDN KRK KTW LCJ LUZ POZ RDO RZE SZZ WAW WMI WRO FAO FNC LIS OPO PDL PXO TER ' // PL PT
  + 'BBU BCM CLJ CND CRA IAS OMR OTP SBZ SCV SUJ TGM TSR BTS KSC PZY TAT LJU MBX ' // RO SK SI
  + 'ABC ACE AGP BCN BIO EAS FUE GMZ GRO GRX IBZ LCG LEI LEN LPA MAD MAH MJV OVD PMI PNA REU RMU SCQ SDR SPC SVQ TFN TFS VDE VGO VIT VLC VLL XRY ZAZ ' // ES
  + 'ARN BMA GOT KRN LLA MMX NYO UME VBY VST BRN GVA LUG SIR ZRH ACH' // SE CH
).split(' '));
const COUNTRIES = new Set('AT BE BG CH CZ DE DK EE ES FI FR GR HR HU IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK'.split(' '));

export interface FlightRef { number: string | null; info: string | null } // Flugnummer und Text der Prüfung bei der Buchung
/** at = Landung (Minute des Tages, Ortszeit), out = ab dann ist der Gast draußen. Beide gelten rund um die Abholzeit, auch über Mitternacht. */
export interface Landing { at: number; out: number; schengen: boolean; label: string; odd?: boolean } // label = „Lufthansa · Madrid (MAD)“

const SWITCH = 'dispo_flight_api';
const apiOn = async () => (await query<{ setting_value: string }>(`SELECT setting_value FROM settings WHERE setting_key = ?`, [SWITCH]))[0]?.setting_value !== '0';
/** Abfragen für den Dispo-Tab an/aus; aus = nur schon bekannte Landezeiten. */
export const saveFlightApi = (on: boolean) => run(`INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`, [SWITCH, on ? '1' : '0']);
/** Stand für die Einstellungen, gezählt in Abfragen seit dem letzten Zurücksetzen; quota null = noch unbekannt. */
export interface FlightApiState { on: boolean; quota: { dispo: number; other: number; customer: number; left: number; free: number; resetAt: string } | null } // free = davon für den Dispo-Tab nutzbar
export async function flightApiState(): Promise<FlightApiState> {
  const [on, q] = await Promise.all([apiOn(), flightQuota()]), count = (units: number) => Math.max(0, Math.floor(units / UNITS)), dispo = q?.calls?.dispo || 0;
  return { on, quota: q && { dispo, other: Math.max(0, (q.calls?.live || 0) - dispo), customer: q.calls?.customer || 0, left: count(q.remaining), free: count(q.remaining - FLIGHT_QUOTA_CUSTOMER_RESERVE), resetAt: q.resetAt } };
}

const minuteOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const landing = (at: number, schengen: boolean, label: string): Landing => ({ at, out: at + (schengen ? EXIT_SCHENGEN : EXIT_OTHER), schengen, label });
/** „Lufthansa · Madrid (MAD) → MUC · Ankunft 21:10“, die Wörter stehen in der Sprache des Gasts. */
function fromBooking(info: string | null): Landing | null {
  const m = /^(.*\(([A-Z]{3})\)) → MUC\b.*?(\d{2}:\d{2})\s*$/.exec(info || '');
  return m && landing(minuteOf(m[3]), SCHENGEN.has(m[2]), m[1]);
}

type Row = { flight: string; landing: string | null; airport: string | null; country: string | null; label: string | null; tried: number };
const running = new Map<string, Promise<void>>();

/** Landung je Fahrt vom Flughafen (gleiche Reihenfolge wie `rides`); null = nicht bekannt, dann gilt die Abholzeit. ask = false: keine Abfrage. */
export async function landings(date: string, rides: { pickup: number; flight: FlightRef }[], ask = true): Promise<(Landing | null)[]> {
  const numbers = rides.map(r => normalizeFlightNumber(r.flight.number)), all = [...new Set(numbers.filter((n): n is string => !!n))];
  const read = async () => new Map((all.length ? await query<Row>(`SELECT flight, landing, airport, country, label, (tries >= ${MAX_TRIES} OR asked_at >= ?) AS tried
    FROM flight_landings WHERE flight_date = ? AND flight IN (${all.map(() => '?').join(',')})`, [berlinMidnightUtcSql(), date, ...all]) : []).map(r => [r.flight, r]));
  let rows = await read();
  // Gefragt wird nur für heute (was noch kommt) und morgen, und nur, wenn die Buchungsseite den Flug nicht schon geprüft hat
  const now = berlinNowSql(), from = date === berlinDateSql(1) ? 0 : date === berlinDateSql(0) ? minuteOf(now.slice(11, 16)) - 60 : Infinity;
  const open = all.filter(n => !rows.get(n)?.landing && !rows.get(n)?.tried && rides.some((r, i) => numbers[i] === n && !r.flight.info && r.pickup >= from));
  if (ask && open.length && await apiOn()) {
    if (!running.has(date)) running.set(date, lookUp(date, open).catch(e => console.error('[flightLanding]', e?.message || e)).finally(() => running.delete(date)));
    await Promise.race([running.get(date), new Promise(done => setTimeout(done, MAX_WAIT_MS))]);
    rows = await read();
  }
  return rides.map(({ pickup, flight }, i) => {
    const r = numbers[i] ? rows.get(numbers[i]!) : undefined;
    const late = (l: Landing | null) => !!l && l.at - pickup > MAX_LATE, near = (l: Landing | null) => l && around(l, pickup);
    const booked = near(fromBooking(flight.info)), live = r?.landing ? near(landing(minuteOf(r.landing), COUNTRIES.has(r.country || '') || SCHENGEN.has(r.airport || ''), r.label || '')) : null;
    const known = live ?? booked;
    return known && { ...known, odd: late(known) && (!booked || late(booked)) };
  });
}

/** Landung, die der Abholzeit am nächsten liegt (Flug vor Mitternacht, Abholung danach). */
function around(l: Landing, pickup: number): Landing {
  const by = Math.round((pickup - l.at) / 1440) * 1440;
  return { ...l, at: l.at + by, out: l.out + by };
}

async function lookUp(date: string, flights: string[]): Promise<void> {
  for (const [k, flight] of flights.entries()) {
    if (!process.env.AERODATABOX_API_KEY || !(await flightApiAllowed('live'))) return;
    if (k) await new Promise(done => setTimeout(done, PAUSE_MS));
    await getFlightStatus(flight, date, true); // merkt sich die Antwort selbst (rememberFlight)
  }
}
