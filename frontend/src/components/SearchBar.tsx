'use client';

import { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale } from 'next-intl';
import { MapPin, Users, Search, Loader2, AlertCircle, Plane, ArrowLeftRight, Calendar, X, Hotel, Phone, MessageCircle, UtensilsCrossed, Store, User, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { newPlacesSessionToken } from '@/lib/placesSession';

const _BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';
const API_URL = _BASE.endsWith('/api') ? _BASE : `${_BASE}/api`;

const AIRPORT_TERMINALS = [
  { id: 'muc-t1a', label: 'Terminal 1 · Modul A', address: 'Flughafen München, Terminal 1 Modul A, 85356 München-Flughafen' },
  { id: 'muc-t1b', label: 'Terminal 1 · Modul B', address: 'Flughafen München, Terminal 1 Modul B, 85356 München-Flughafen' },
  { id: 'muc-t1c', label: 'Terminal 1 · Modul C', address: 'Flughafen München, Terminal 1 Modul C, 85356 München-Flughafen' },
  { id: 'muc-t1d', label: 'Terminal 1 · Modul D', address: 'Flughafen München, Terminal 1 Modul D, 85356 München-Flughafen' },
  { id: 'muc-t1e', label: 'Terminal 1 · Modul E', address: 'Flughafen München, Terminal 1 Modul E, 85356 München-Flughafen' },
  { id: 'muc-t1f', label: 'Terminal 1 · Modul F', address: 'Flughafen München, Terminal 1 Modul F, 85356 München-Flughafen' },
  { id: 'muc-t2',  label: 'Terminal 2', address: 'Flughafen München, Terminal 2 E03, 85356 München-Flughafen' },
  { id: 'muc-mac', label: 'München Airport Center (MAC)', address: 'München Airport Center, Terminalstraße Mitte, 85356 München-Flughafen' },
  { id: 'muc-gat', label: 'GAT - General Aviation Terminal', address: 'Allgemeine Luftfahrt 1, 85356 München-Flughafen' },
];

const AIRPORT_KEYWORDS = ['flughafen', 'flugplatz', 'airport', 'aeropuerto', 'aéroport', 'aeroport', 'aeroporto', 'havalimanı', 'havaalanı', 'havaalani', 'havalimani', 'lotnisko', 'port lotniczy', 'luchthaven', 'vliegveld', 'letiště', 'letiste', 'repülőtér', 'repuloter', 'aerodrom', 'muc ', 'muc)', '(muc', 'munich ai', 'münchen flug', 'munchen flug', 'münih hava', 'munih hava', 'terminal 1', 'terminal 2', 'terminal1', 'terminal2'];
const AIRPORT_FILTER_KEYWORDS = ['flughafen münchen', 'flughafen munchen', 'munich airport', 'munich international airport', 'aeropuerto de múnich', 'aeropuerto de munich', 'aéroport de munich', 'aeroport de munich', 'aeroporto di monaco', 'münih havalimanı', 'münih havaalanı', 'munih havaalani', 'lotnisko monachium', 'luchthaven münchen', '(muc)', 'muc,', 'münchen airport', 'munchen airport'];

// "muc" und "eddm" sind eigenständige Flughafencodes. Sie dürfen NICHT als Teilstring
// geprüft werden ("Schmuckstraße" enthält "muc"), deshalb Prüfung als ganzes Wort.
// Vorher stand nur 'muc ' (mit Leerzeichen) in AIRPORT_KEYWORDS — durch das .trim()
// konnte die Eingabe "muc" den Treffer nie erreichen und der Kunde bekam keinen
// Vorschlag, sondern die Fehlermeldung "Bitte Abholadresse auswählen".
const AIRPORT_CODES = ['muc', 'eddm'];
function hasAirportCode(input: string): boolean {
  const words = input.toLowerCase().trim().split(/[^a-z0-9äöüß]+/);
  return AIRPORT_CODES.some(code => words.includes(code));
}
// Hotels, restaurants etc. near the airport ("Novotel München Airport", "Hilton Munich Airport") are normal
// pick-up addresses: a brand/venue word in the input means "address search", not "the airport itself".
const VENUE_WORDS = /(?:^|[^a-zäöüß])(hotel|hotels|novotel|hilton|sheraton|kempinski|ibis|mercure|moxy|marriott|courtyard|residence inn|fairfield|aloft|element|holiday inn|crowne plaza|best western|hampton|radisson|park inn|steigenberger|maritim|dorint|nh|meli[aá]|premier inn|b&b|motel one|motel|leonardo|wyndham|ramada|hyatt|intercity|westin|pullman|sofitel|accor|intercontinental|lindner|arcotel|jufa|a&o|hostel|herberge|resort|lodge|suites?|residenz|apartments?|boardinghouse|boarding house|pension|gasthof|gasthaus|landhotel|landgasthof|g[aä]stehaus|wirtshaus|restaurant|caf[eé])(?![a-zäöüß])/i;
function isAirportSearch(input: string): boolean {
  if (VENUE_WORDS.test(input)) return false;
  if (hasAirportCode(input)) return true;
  return AIRPORT_KEYWORDS.some(kw => input.toLowerCase().trim().includes(kw));
}
function isAirportResult(description: string, types?: string[]): boolean {
  // Keep hotels and other venues whose name merely contains the airport name.
  if (types?.includes('lodging') || VENUE_WORDS.test(description)) return false;
  return AIRPORT_FILTER_KEYWORDS.some(kw => description.toLowerCase().includes(kw));
}

interface Prediction { place_id: string; description: string; types?: string[]; }
/** Betrieb an einer Hausadresse (Hotel, Gasthaus …) — vom Backend /maps/address-places */
interface AddressPlace { place_id: string; name: string; address: string; types: string[]; }
/** Zeile der Vorschlagsliste: Google-Vorschlag oder Betrieb an einer der vorgeschlagenen Adressen. */
interface SuggestionRow extends Prediction { name?: string; address?: string; }

// Nur für konkrete Hausadressen (mit Nummer) nach Betrieben suchen, und nur für die ersten zwei —
// jede Abfrage kostet zwei Google-Aufrufe.
const ADDRESS_TYPES = ['premise', 'subpremise', 'street_address'];
const MAX_ADDRESS_LOOKUPS = 2;
const LODGING_TYPES = ['lodging', 'hotel', 'motel', 'hostel', 'guest_house', 'bed_and_breakfast', 'inn', 'resort_hotel', 'extended_stay_hotel'];
const FOOD_TYPES = ['restaurant', 'cafe', 'bar', 'pub', 'bakery', 'meal_takeaway', 'food', 'beer_garden', 'brewery', 'wine_bar', 'coffee_shop'];

const MONTHS_SHORT_DE = ['Jan','Feb','Mär','Apr','Mai','Jun','Jul','Aug','Sep','Okt','Nov','Dez'];
const MONTHS_SHORT_EN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const MONTHS_SHORT_TR = ['Oca','Şub','Mar','Nis','May','Haz','Tem','Ağu','Eyl','Eki','Kas','Ara'];

function formatDateShort(dateStr: string, locale: string) {
  if (!dateStr) return '';
  const d = new Date(dateStr + 'T00:00:00');
  const months = locale === 'en' ? MONTHS_SHORT_EN : locale === 'tr' ? MONTHS_SHORT_TR : MONTHS_SHORT_DE;
  return `${months[d.getMonth()]} ${d.getDate()}`;
}

/* ─── Address Field ─── */
function AddressField({
  placeholder, value, onChange, onValidSelect, locale, icon, airportOnFocus, openSignal, bare,
}: {
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  onValidSelect: (v: string) => void;
  locale: string;
  icon: React.ReactNode;
  /** City landing pages pre-fill the text "Flughafen München" without a terminal: open the terminal list on focus. */
  airportOnFocus?: boolean;
  /** Wird erhöht, wenn "Suchen" ohne gewählten Vorschlag gedrückt wurde: Feld fokussieren und Vorschlagsliste öffnen. */
  openSignal?: number;
  /** Startseiten-Hero: transparenter Hintergrund, größere Schrift */
  bare?: boolean;
}) {
  const [predictions, setPredictions] = useState<Prediction[]>([]);
  const [addressPlaces, setAddressPlaces] = useState<Record<string, AddressPlace[]>>({});
  const addressPlacesCache = useRef<Record<string, AddressPlace[]>>({});
  const [loading, setLoading] = useState(false);
  const [validating, setValidating] = useState(false);
  const [open, setOpen] = useState(false);
  const [showAirport, setShowAirport] = useState(false);
  const [fieldError, setFieldError] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const airportRef = useRef(false);
  const sessionTokenRef = useRef(newPlacesSessionToken());
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const errorMsg: Record<string, string> = {
    de: 'Bitte genaue Adresse mit Straße und Hausnummer eingeben',
    en: 'Please enter a specific address with street and house number',
    tr: 'Lütfen sokak ve ev numarası ile tam adres girin',
  };

  useEffect(() => {
    const fn = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false); setShowAirport(false);
      }
    };
    document.addEventListener('mousedown', fn);
    return () => document.removeEventListener('mousedown', fn);
  }, []);

  const fetchPredictions = useCallback(async (input: string) => {
    if (input.length < 3) { setPredictions([]); setOpen(false); return; }
    if (isAirportSearch(input)) {
      setPredictions([]); setShowAirport(true); airportRef.current = true; setOpen(true); return;
    }
    setShowAirport(false); airportRef.current = false; setLoading(true);
    try {
      const res = await fetch(`${API_URL}/maps/autocomplete?input=${encodeURIComponent(input)}&language=${locale}&sessiontoken=${sessionTokenRef.current}`);
      const data = await res.json();
      if (airportRef.current) return;
      const preds: Prediction[] = (data.predictions || []).filter((p: Prediction) => !isAirportResult(p.description, p.types));
      setPredictions(preds);
      setOpen(true);
      lookupAddressPlaces(preds);
    } catch { setPredictions([]); } finally { setLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);

  // Was liegt an der Hausadresse? Ergebnisse kommen nach den Vorschlägen und werden darüber eingeblendet.
  const lookupAddressPlaces = (preds: Prediction[]) => {
    const targets = preds
      .filter(p => p.types?.some(t => ADDRESS_TYPES.includes(t)) && /\d/.test(p.description))
      .slice(0, MAX_ADDRESS_LOOKUPS);
    for (const p of targets) {
      if (addressPlacesCache.current[p.place_id]) continue;
      addressPlacesCache.current[p.place_id] = [];
      fetch(`${API_URL}/maps/address-places?place_id=${encodeURIComponent(p.place_id)}&language=${locale}`)
        .then(r => r.json())
        .then(d => {
          const places: AddressPlace[] = (d.places || []).filter((x: AddressPlace) => !isAirportResult(`${x.name}, ${x.address}`, x.types));
          addressPlacesCache.current[p.place_id] = places;
          if (places.length) setAddressPlaces(prev => ({ ...prev, [p.place_id]: places }));
        })
        .catch(() => { delete addressPlacesCache.current[p.place_id]; });
    }
  };

  // Betriebe direkt über ihrer Adresse; doppelte (Google schlägt das Hotel schon selbst vor) entfallen.
  const rows = useMemo<SuggestionRow[]>(() => {
    const seen = new Set(predictions.map(p => p.place_id));
    const out: SuggestionRow[] = [];
    for (const p of predictions) {
      for (const pl of addressPlaces[p.place_id] || []) {
        if (seen.has(pl.place_id)) continue;
        seen.add(pl.place_id);
        out.push({ place_id: pl.place_id, description: `${pl.name}, ${pl.address}`, types: pl.types, name: pl.name, address: pl.address });
      }
      out.push(p);
    }
    return out;
  }, [predictions, addressPlaces]);

  // "Suchen" ohne Auswahl: Statt nur einer Fehlermeldung die Vorschläge direkt wieder zeigen.
  // Replay-Analyse (Okt. 2026): ~260 Sitzungen/Monat tippten eine Adresse, wählten keinen
  // Vorschlag und sahen nur "Bitte Abholadresse auswählen" — ein Drittel brach danach ab.
  // SearchBar rendert Desktop- und Mobilfassung gleichzeitig; nur das sichtbare Feld reagiert.
  useEffect(() => {
    if (!openSignal) return;
    const el = inputRef.current;
    if (!el || el.offsetParent === null) return;
    el.focus();
    el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    if (value.trim().length >= 3) {
      if (showAirport || predictions.length > 0) setOpen(true);
      else fetchPredictions(value);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSignal]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    onChange(val); onValidSelect(''); setFieldError(''); setHighlightIdx(-1);
    if (val.length >= 3 && isAirportSearch(val)) {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      setPredictions([]); setShowAirport(true); airportRef.current = true; setOpen(true); return;
    }
    setShowAirport(false); airportRef.current = false;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => fetchPredictions(val), 350);
  };

  const handleSelectTerminal = (t: typeof AIRPORT_TERMINALS[0]) => {
    onChange(t.address); onValidSelect(t.address); setFieldError('');
    setOpen(false); setShowAirport(false);
  };
  // mousedown feuert vor dem Blur (Desktop), click fängt Taps ab, bei denen das
  // Handy kein mousedown liefert.
  const pickHandlers = (fn: () => void) => ({ onMouseDown: fn, onClick: fn });

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open) return;
    const count = showAirport ? AIRPORT_TERMINALS.length : rows.length;
    if (count === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIdx(i => (i + 1) % count);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIdx(i => (i <= 0 ? count - 1 : i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const idx = highlightIdx >= 0 ? highlightIdx : 0;
      if (showAirport) {
        handleSelectTerminal(AIRPORT_TERMINALS[idx]);
      } else {
        const p = rows[idx];
        if (p) handleSelect(p.place_id, p.description);
      }
      setHighlightIdx(-1);
    } else if (e.key === 'Escape') {
      setOpen(false); setShowAirport(false); setHighlightIdx(-1);
    }
  };

  // Auf Touch-Geräten kommt nach dem Tippen sowohl mousedown als auch click an —
  // die zweite Meldung würde denselben Ort erneut auflösen, deshalb kurz sperren.
  const selectingRef = useRef('');
  const handleSelect = async (placeId: string, desc: string) => {
    if (selectingRef.current === placeId) return;
    selectingRef.current = placeId;
    setTimeout(() => { if (selectingRef.current === placeId) selectingRef.current = ''; }, 800);
    onChange(desc); setPredictions([]); setOpen(false); setShowAirport(false); setValidating(true);
    try {
      const res = await fetch(`${API_URL}/maps/place-details?place_id=${encodeURIComponent(placeId)}&language=${locale}&sessiontoken=${sessionTokenRef.current}`);
      sessionTokenRef.current = newPlacesSessionToken(); // Sitzung beendet, naechste Eingabe = neue Sitzung
      const data = await res.json();
      if (data.is_specific) {
        const base = data.formatted_address || desc;
        // Keep POI name (hotel etc.) in front of the resolved address so it survives into booking/emails
        const addr = data.is_establishment && data.name && !base.toLowerCase().includes(String(data.name).toLowerCase())
          ? `${data.name}, ${base}`
          : base;
        onChange(addr); onValidSelect(addr); setFieldError('');
      } else {
        onValidSelect(''); setFieldError(errorMsg[locale] || errorMsg.de);
      }
    } catch { onValidSelect(desc); } finally { setValidating(false); }
  };

  return (
    <div ref={wrapperRef} className="relative flex-1 min-w-0">
      <div className={`flex items-center h-full ${bare ? 'gap-2.5 min-[1360px]:gap-3 bg-transparent px-3.5 min-[1360px]:px-6 py-3' : 'gap-2 bg-white px-4 py-3'}`}>
        <span className="shrink-0">{icon}</span>
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            if (airportOnFocus && isAirportSearch(value) && !AIRPORT_TERMINALS.some(t => t.address === value)) {
              setShowAirport(true); airportRef.current = true; setOpen(true); return;
            }
            if (showAirport || predictions.length > 0) setOpen(true);
          }}
          placeholder={placeholder}
          className={`flex-1 bg-transparent text-gray-800 outline-none min-w-0 ${bare ? 'text-[15px] min-[1360px]:text-[17px] font-normal placeholder:text-[#5b5b5b]' : 'text-[15px] font-medium placeholder:text-gray-400'}`}
        />
        {(loading || validating) && <Loader2 size={14} className="animate-spin text-gray-400 shrink-0" />}
      </div>
      {fieldError && (
        <div className="absolute left-0 top-full mt-1 flex items-center gap-1 text-xs bg-red-50 text-red-600 border border-red-200 rounded-lg px-3 py-1.5 shadow-sm z-[9999] whitespace-nowrap">
          <AlertCircle size={10} /> {fieldError}
        </div>
      )}
      {open && showAirport && (
        <ul className="absolute z-[9999] left-0 min-w-[280px] w-max max-w-xs bg-white border border-gray-200 rounded-xl shadow-2xl mt-1 overflow-hidden">
          <li className="px-4 py-2.5 text-xs font-bold text-primary-600 bg-primary-50 border-b border-gray-100">
            Flughafen München — Terminal wählen
          </li>
          {AIRPORT_TERMINALS.map((t, ti) => (
            <li key={t.id} {...pickHandlers(() => handleSelectTerminal(t))} className={`px-4 py-2.5 text-sm text-gray-800 cursor-pointer hover:bg-primary-50 flex items-center gap-2 transition-colors ${ti === highlightIdx ? 'bg-primary-50' : ''}`}>
              <Plane size={12} className="text-primary-500 shrink-0" />
              {t.label}
            </li>
          ))}
        </ul>
      )}
      {open && !showAirport && rows.length > 0 && (
        <ul className="absolute z-[9999] left-0 min-w-[280px] w-max max-w-xs bg-white border border-gray-200 rounded-xl shadow-2xl mt-1 max-h-64 overflow-y-auto">
          {rows.map((p, pi) => p.name ? (
            <li key={p.place_id} {...pickHandlers(() => handleSelect(p.place_id, p.description))} className={`px-4 py-2 text-sm text-gray-800 cursor-pointer hover:bg-primary-50 flex items-center gap-2 transition-colors ${pi === highlightIdx ? 'bg-primary-50' : ''}`}>
              {p.types?.some(t => LODGING_TYPES.includes(t)) ? (
                <Hotel size={12} className="text-primary-500 shrink-0" />
              ) : p.types?.some(t => FOOD_TYPES.includes(t)) ? (
                <UtensilsCrossed size={12} className="text-primary-500 shrink-0" />
              ) : (
                <Store size={12} className="text-primary-500 shrink-0" />
              )}
              <span className="min-w-0 flex flex-col leading-tight">
                <span className="truncate font-semibold">{p.name}</span>
                <span className="truncate text-xs text-gray-500">{p.address}</span>
              </span>
            </li>
          ) : (
            <li key={p.place_id} {...pickHandlers(() => handleSelect(p.place_id, p.description))} className={`px-4 py-2.5 text-sm text-gray-800 cursor-pointer hover:bg-primary-50 flex items-center gap-2 transition-colors ${pi === highlightIdx ? 'bg-primary-50' : ''}`}>
              {p.types?.includes('lodging') ? (
                <Hotel size={12} className="text-gray-400 shrink-0" />
              ) : p.types?.includes('airport') ? (
                <Plane size={12} className="text-primary-500 shrink-0" />
              ) : (
                <MapPin size={12} className="text-gray-400 shrink-0" />
              )}
              <span className="truncate">{p.description}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ─── Date-Time Picker with Popup ─── */
const MONTHS_DE = ['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember'];
const MONTHS_EN = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const MONTHS_TR = ['Ocak','Şubat','Mart','Nisan','Mayıs','Haziran','Temmuz','Ağustos','Eylül','Ekim','Kasım','Aralık'];
const DAYS_DE = ['Mo','Di','Mi','Do','Fr','Sa','So'];
const DAYS_EN = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const DAYS_TR = ['Pzt','Sal','Çar','Per','Cum','Cmt','Paz'];

const POPUP_WIDTH = 340;
const POPUP_MARGIN = 10;

export function DateTimeField({
  label, date, time, onDateChange, onTimeChange, minDate, locale, bare, stacked,
}: {
  label: string;
  date: string;
  time: string;
  onDateChange: (v: string) => void;
  onTimeChange: (v: string) => void;
  minDate: string;
  locale: string;
  /** Startseiten-Hero: transparenter Hintergrund, Gold-Icon, größere Schrift */
  bare?: boolean;
  /** Handy mit Hin- und Rückfahrt nebeneinander: Uhrzeit unter dem Datum, sonst ragt die Zeile über den Rand */
  stacked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pickerStep, setPickerStep] = useState<'date' | 'time'>('date');
  const [viewMonth, setViewMonth] = useState(() => {
    const d = date ? new Date(date + 'T00:00:00') : new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const ref = useRef<HTMLDivElement>(null);
  const [pendingHour, setPendingHour] = useState('10');
  const [pendingMinute, setPendingMinute] = useState('00');
  const hourColRef = useRef<HTMLDivElement>(null);
  const minuteColRef = useRef<HTMLDivElement>(null);

  // Das Fenster ist breiter als das halbe Handy: beim rechten Feld (Rückfahrt) so weit nach
  // links rücken, dass es ganz auf den Bildschirm passt.
  const [popLeft, setPopLeft] = useState(0);
  function placePopup() {
    if (!ref.current) return;
    const { left } = ref.current.getBoundingClientRect();
    const screen = document.documentElement.clientWidth;
    const width = Math.min(POPUP_WIDTH, screen - 2 * POPUP_MARGIN);
    setPopLeft(Math.min(0, Math.max(POPUP_MARGIN, screen - POPUP_MARGIN - width) - left));
  }
  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', placePopup);
    return () => window.removeEventListener('resize', placePopup);
  }, [open]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setPickerStep('date');
      }
    };
    // Use setTimeout to avoid the opening click from immediately closing
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handler);
    }, 10);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handler);
    };
  }, [open]);

  const months = locale === 'en' ? MONTHS_EN : locale === 'tr' ? MONTHS_TR : MONTHS_DE;
  const dayNames = locale === 'en' ? DAYS_EN : locale === 'tr' ? DAYS_TR : DAYS_DE;

  const daysInMonth = new Date(viewMonth.year, viewMonth.month + 1, 0).getDate();
  // Monday = 0
  const firstDayRaw = new Date(viewMonth.year, viewMonth.month, 1).getDay();
  const firstDay = firstDayRaw === 0 ? 6 : firstDayRaw - 1;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const minD = minDate ? new Date(minDate + 'T00:00:00') : today;
  const selectedDate = date ? new Date(date + 'T00:00:00') : null;

  function prevMonth() {
    setViewMonth(v => v.month === 0 ? { year: v.year - 1, month: 11 } : { ...v, month: v.month - 1 });
  }
  function nextMonth() {
    setViewMonth(v => v.month === 11 ? { year: v.year + 1, month: 0 } : { ...v, month: v.month + 1 });
  }
  function selectDay(day: number) {
    const m = String(viewMonth.month + 1).padStart(2, '0');
    const d = String(day).padStart(2, '0');
    onDateChange(`${viewMonth.year}-${m}-${d}`);
    const [th, tm] = (time || '10:00').split(':');
    const h = Math.min(23, Math.max(0, parseInt(th, 10) || 0));
    const rounded = (Math.round((parseInt(tm, 10) || 0) / 5) * 5) % 60;
    setPendingHour(String(h).padStart(2, '0'));
    setPendingMinute(String(rounded).padStart(2, '0'));
    setPickerStep('time');
  }
  function confirmTime() {
    onTimeChange(`${pendingHour}:${pendingMinute}`);
    setOpen(false);
    setPickerStep('date');
  }

  const hourOptions = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
  const minuteOptions = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));

  // Center the selected hour/minute when the time step opens
  useEffect(() => {
    if (!open || pickerStep !== 'time') return;
    const timer = setTimeout(() => {
      [hourColRef, minuteColRef].forEach(r => {
        const col = r.current;
        if (!col) return;
        const sel = col.querySelector<HTMLElement>('[data-selected="true"]');
        if (!sel) return;
        const offsetInCol = sel.getBoundingClientRect().top - col.getBoundingClientRect().top + col.scrollTop;
        col.scrollTop = offsetInCol - col.clientHeight / 2 + sel.clientHeight / 2;
      });
    }, 0);
    return () => clearTimeout(timer);
  }, [open, pickerStep]);

  const dateFormatted = date
    ? new Date(date + 'T00:00:00').toLocaleDateString(locale === 'en' ? 'en-GB' : locale === 'tr' ? 'tr-TR' : 'de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' })
    : '--.--.----';

  return (
    <div ref={ref} className="relative">
      {/* Button */}
      <button
        type="button"
        onClick={() => { setOpen(!open); if (!open) { setPickerStep('date'); placePopup(); } }}
        className={bare
          ? cn('flex items-center bg-transparent py-3 h-full hover:bg-black/[.03] transition-colors w-full text-left', stacked ? 'gap-2 px-3 sm:gap-3 sm:px-3.5' : 'gap-3 min-[1360px]:gap-4 px-3.5 min-[1360px]:px-6')
          : cn('flex items-center bg-white py-3 h-full hover:bg-gray-50 transition-colors w-full text-left', stacked ? 'gap-2 px-3 sm:gap-2.5 sm:px-4' : 'gap-2.5 px-4')}
      >
        <Calendar size={bare ? 24 : 18} strokeWidth={bare ? 1.6 : 2} className={cn('shrink-0', bare ? 'text-[#c9a052]' : 'text-gray-400', stacked && 'max-[349px]:hidden')} />
        <div>
          <div className={bare ? 'text-[12px] font-medium text-[#444] uppercase tracking-[.14em] leading-none' : 'text-[10px] font-semibold text-gray-400 uppercase tracking-wider leading-none'}>{label}</div>
          <div className={bare ? 'text-[16px] min-[1360px]:text-[18px] font-bold text-[#1c1e22] mt-1.5 whitespace-nowrap' : 'text-[15px] font-bold text-gray-800 mt-0.5 whitespace-nowrap'}>
            {stacked ? (
              <><span className="block sm:inline">{dateFormatted}</span><span className="hidden sm:inline"> - </span><span className="block sm:inline">{time}</span></>
            ) : <>{dateFormatted} - {time}</>}
          </div>
        </div>
      </button>

      {/* Popup */}
      {open && (
        <div
          className="absolute z-[9999] top-full mt-2 bg-white rounded-2xl shadow-2xl border border-gray-200" style={{ width: POPUP_WIDTH, maxWidth: `calc(100vw - ${2 * POPUP_MARGIN}px)`, left: popLeft }}
          onMouseDown={e => e.stopPropagation()}
        >
          {pickerStep === 'date' ? (
            /* ── Calendar ── */
            <div className="px-2 py-5 min-[350px]:px-5">
              <div className="flex items-center justify-between mb-4">
                <button type="button" onClick={prevMonth} className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-gray-100 transition-colors">
                  <span className="text-primary-600 text-lg font-bold">‹</span>
                </button>
                <span className="font-bold text-gray-800 text-base">{months[viewMonth.month]} {viewMonth.year}</span>
                <button type="button" onClick={nextMonth} className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-gray-100 transition-colors">
                  <span className="text-primary-600 text-lg font-bold">›</span>
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)' }} className="mb-2">
                {dayNames.map(d => (
                  <div key={d} className="text-center text-xs font-semibold text-gray-400 py-1">{d}</div>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', rowGap: '4px' }}>
                {Array.from({ length: firstDay }, (_, i) => <div key={`e-${i}`} />)}
                {Array.from({ length: daysInMonth }, (_, i) => {
                  const day = i + 1;
                  const thisDate = new Date(viewMonth.year, viewMonth.month, day);
                  const isPast = thisDate < minD;
                  const isSelected = selectedDate && thisDate.getTime() === selectedDate.getTime();
                  const isToday = thisDate.getTime() === today.getTime();
                  return (
                    <button
                      key={day}
                      type="button"
                      disabled={isPast}
                      onClick={() => selectDay(day)}
                      className={cn(
                        'w-10 h-10 mx-auto rounded-full text-sm font-medium transition-all',
                        isPast && 'text-gray-300 cursor-not-allowed',
                        !isPast && !isSelected && 'hover:bg-primary-50 text-gray-700',
                        isSelected && 'bg-primary-600 text-white',
                        isToday && !isSelected && 'ring-2 ring-primary-300 text-primary-600 font-bold',
                      )}
                    >
                      {day}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            /* ── Time ── */
            <div className="p-5">
              <div className="text-sm font-bold text-gray-600 mb-2">
                {locale === 'de' ? 'Uhrzeit wählen' : locale === 'tr' ? 'Saat seçin' : 'Select time'}
              </div>
              <div className="text-center text-3xl font-bold text-primary-600 mb-3 tabular-nums">
                {pendingHour}:{pendingMinute}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <div className="text-center text-[11px] font-semibold text-gray-400 uppercase tracking-wider mb-1.5">
                    {locale === 'de' ? 'Stunde' : locale === 'tr' ? 'Saat' : 'Hour'}
                  </div>
                  <div ref={hourColRef} className="flex flex-col gap-1.5 pr-1" style={{ maxHeight: '220px', overflowY: 'auto' }}>
                    {hourOptions.map(h => (
                      <button
                        key={h}
                        type="button"
                        data-selected={pendingHour === h ? 'true' : undefined}
                        onClick={() => setPendingHour(h)}
                        className={cn(
                          'py-2 rounded-lg text-sm font-semibold transition-colors shrink-0 tabular-nums',
                          pendingHour === h
                            ? 'bg-primary-600 text-white'
                            : 'bg-gray-50 text-gray-700 hover:bg-primary-50 hover:text-primary-700'
                        )}
                      >
                        {h}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="text-center text-[11px] font-semibold text-gray-400 uppercase tracking-wider mb-1.5">
                    {locale === 'de' ? 'Minute' : locale === 'tr' ? 'Dakika' : 'Minute'}
                  </div>
                  <div ref={minuteColRef} className="flex flex-col gap-1.5 pr-1" style={{ maxHeight: '220px', overflowY: 'auto' }}>
                    {minuteOptions.map(m => (
                      <button
                        key={m}
                        type="button"
                        data-selected={pendingMinute === m ? 'true' : undefined}
                        onClick={() => setPendingMinute(m)}
                        className={cn(
                          'py-2 rounded-lg text-sm font-semibold transition-colors shrink-0 tabular-nums',
                          pendingMinute === m
                            ? 'bg-primary-600 text-white'
                            : 'bg-gray-50 text-gray-700 hover:bg-primary-50 hover:text-primary-700'
                        )}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={confirmTime}
                className="mt-4 w-full py-2.5 rounded-lg bg-primary-600 text-white text-sm font-bold hover:bg-primary-700 transition-colors"
              >
                {locale === 'de' ? 'Bestätigen' : locale === 'tr' ? 'Onayla' : 'Confirm'}
              </button>
              <button
                type="button"
                onClick={() => setPickerStep('date')}
                className="mt-2 text-sm text-primary-600 hover:text-primary-700 font-medium"
              >
                ← {locale === 'de' ? 'Zurück zum Kalender' : locale === 'tr' ? 'Takvime dön' : 'Back to calendar'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ─── Main SearchBar ─── */
interface SearchBarProps {
  initialValues?: {
    pickup: string;
    dropoff: string;
    date: string;
    time: string;
    passengers: number;
    hasReturn: boolean;
    returnDate?: string;
    returnTime?: string;
    /** Rückfahrt mit anderer Adresse (leer = umgekehrte Hinfahrt) */
    returnPickup?: string;
    returnDropoff?: string;
  };
  onSearchComplete?: (params: URLSearchParams) => void;
  compact?: boolean;
  /**
   * City landing pages: the pre-filled texts (city name, "Flughafen München") are only hints. Both
   * addresses must still be picked from the suggestion list (street + house number, airport terminal),
   * exactly like on the home page. Default false: pre-filled values count as chosen (ergebnisse back-link).
   */
  requireSelection?: boolean;
  /** 'hero' = Startseiten-Design (cremefarbene Leiste, Gold-Icons, dunkler Suchen-Button) – nur Desktop */
  variant?: 'hero';
}

export default function SearchBar({ initialValues, onSearchComplete, compact, requireSelection, variant }: SearchBarProps = {}) {
  const locale = useLocale();
  const router = useRouter();
  const H = variant === 'hero';
  const searchParams = useSearchParams();

  // Read from URL params if no initialValues provided (e.g. returning from ergebnisse)
  const urlInit = !initialValues && searchParams.get('pickup') ? {
    pickup: searchParams.get('pickup') || '',
    dropoff: searchParams.get('dropoff') || '',
    date: searchParams.get('date') || '',
    time: searchParams.get('time') || '10:00',
    passengers: parseInt(searchParams.get('passengers') || '2', 10),
    hasReturn: searchParams.get('trip_type') === 'roundtrip',
    returnDate: searchParams.get('return_date') || undefined,
    returnTime: searchParams.get('return_time') || undefined,
    returnPickup: searchParams.get('return_pickup') || undefined,
    returnDropoff: searchParams.get('return_dropoff') || undefined,
  } : undefined;

  const init = initialValues || urlInit;

  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const defaultDate = tomorrow.toISOString().split('T')[0];
  const minDate = new Date().toISOString().split('T')[0];

  const [pickup, setPickup] = useState(init?.pickup || '');
  const [pickupVal, setPickupVal] = useState(requireSelection ? '' : init?.pickup || '');
  const [dropoff, setDropoff] = useState(init?.dropoff || '');
  const [dropoffVal, setDropoffVal] = useState(requireSelection ? '' : init?.dropoff || '');
  const [date, setDate] = useState(init?.date || defaultDate);
  const [time, setTime] = useState(init?.time || '10:00');
  const [passengers, setPassengers] = useState(init?.passengers || 2);
  const [searching, setSearching] = useState(false);
  const [formError, setFormError] = useState('');
  // Ursache des roten Hinweises — damit er verschwindet, sobald sie behoben ist (nicht erst beim nächsten "Suchen")
  const errKindRef = useRef<'from' | 'to' | 'date' | 'soon' | 'airport' | 'route' | 'retFrom' | 'retTo' | 'retAirport' | null>(null);
  const routeErrAtRef = useRef<{ p: string; d: string } | null>(null);
  // Zähler: erhöhen = betreffendes Adressfeld öffnet seine Vorschlagsliste (AddressField.openSignal)
  const [openFrom, setOpenFrom] = useState(0);
  const [openTo, setOpenTo] = useState(0);

  // Settings (stadtfahrt toggle + min advance hours)
  const [stadtfahrtEnabled, setStadtfahrtEnabled] = useState(false);
  const [returnAddressEnabled, setReturnAddressEnabled] = useState(false);
  const [minAdvanceHours, setMinAdvanceHours] = useState(1.5);
  useEffect(() => {
    fetch(`${API_URL}/settings`).then(r => r.json()).then(s => {
      if (s.stadtfahrt_enabled === '1') setStadtfahrtEnabled(true);
      if (s.min_advance_hours) setMinAdvanceHours(parseFloat(s.min_advance_hours));
      if (s.return_address_enabled === '1') setReturnAddressEnabled(true);
    }).catch(() => {});
  }, []);

  // Return trip
  const [hasReturn, setHasReturn] = useState(init?.hasReturn || false);
  const returnDefault = new Date();
  returnDefault.setDate(returnDefault.getDate() + 3);
  const [returnDate, setReturnDate] = useState(init?.returnDate || returnDefault.toISOString().split('T')[0]);
  const [returnTime, setReturnTime] = useState(init?.returnTime || '16:00');

  // Rückfahrt mit anderer Adresse (Admin-Schalter return_address_enabled): eigene Abhol-/Zieladresse
  const [customReturn, setCustomReturn] = useState(!!(init?.returnPickup && init?.returnDropoff));
  const [retPickup, setRetPickup] = useState(init?.returnPickup || '');
  const [retPickupVal, setRetPickupVal] = useState(requireSelection ? '' : init?.returnPickup || '');
  const [retDropoff, setRetDropoff] = useState(init?.returnDropoff || '');
  const [retDropoffVal, setRetDropoffVal] = useState(requireSelection ? '' : init?.returnDropoff || '');
  const [openRetFrom, setOpenRetFrom] = useState(0);
  const [openRetTo, setOpenRetTo] = useState(0);
  const showCustomReturn = hasReturn && returnAddressEnabled && customReturn;

  function openCustomReturn() {
    // Vorbelegt mit der umgekehrten Hinfahrt — der Kunde ändert nur, was anders ist
    setRetPickup(dropoff); setRetPickupVal(dropoffVal);
    setRetDropoff(pickup); setRetDropoffVal(pickupVal);
    setCustomReturn(true);
  }

  // Auto-correct return date/time: must be after departure
  useEffect(() => {
    if (!hasReturn || !date) return;
    if (returnDate < date) {
      // Set return date to departure date + 1 day
      const next = new Date(date + 'T00:00:00');
      next.setDate(next.getDate() + 1);
      setReturnDate(next.toISOString().split('T')[0]);
    } else if (returnDate === date && returnTime <= time) {
      // Same day: push return time to at least 1 hour after departure
      const [h, m] = time.split(':').map(Number);
      const newH = Math.min(h + 1, 23);
      setReturnTime(`${String(newH).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    }
  }, [date, time, hasReturn, returnDate, returnTime]);

  const labels: Record<string, {
    from: string; to: string; search: string; searching: string;
    errFrom: string; errTo: string; errPick: string; errDate: string; errRoute: string; errAirport: string;
    call: string;
    arrival: string; addReturn: string; returnFlight: string;
    swap: string; persons: string; person: string;
    otherReturn: string; retFrom: string; retTo: string; retPrefix: string; retClose: string;
  }> = {
    de: {
      from: 'Abholadresse...', to: 'Zieladresse...', search: 'Suchen', searching: 'Suchen...',
      errFrom: 'Bitte Abholadresse auswählen', errTo: 'Bitte Zieladresse auswählen',
      errPick: 'Bitte tippen Sie auf eine Adresse aus der Vorschlagsliste', call: 'Jetzt anrufen',
      errDate: 'Bitte Datum auswählen', errRoute: 'Route konnte nicht berechnet werden. Bitte wählen Sie eine Adresse aus der Vorschlagsliste.',
      errAirport: 'Wir bieten nur Flughafentransfers an. Bitte wählen Sie den Flughafen München oder eine Adresse in der Nähe (Oberding, Hallbergmoos, Freising) als Abhol- oder Zielort.',
      arrival: 'Hinfahrt', addReturn: 'Rückfahrt hinzufügen', returnFlight: 'Rückfahrt',
      swap: 'Adressen tauschen', persons: 'Personen', person: 'Person',
      otherReturn: 'Rückfahrt von einer anderen Adresse?', retFrom: 'Rückfahrt ab...', retTo: 'Rückfahrt nach...',
      retPrefix: 'Rückfahrt', retClose: 'Gleiche Strecke zurück',
    },
    en: {
      from: 'Pickup address...', to: 'Destination...', search: 'Search', searching: 'Searching...',
      errFrom: 'Please select a pickup address', errTo: 'Please select a destination',
      errPick: 'Please tap an address from the suggestion list', call: 'Call now',
      errDate: 'Please select a date', errRoute: 'Could not calculate route. Please pick an address from the suggestion list.',
      errAirport: 'We only offer airport transfers. Please select Munich Airport or a nearby address (Oberding, Hallbergmoos, Freising) as pickup or destination.',
      arrival: 'Flight arrival', addReturn: 'Add a return', returnFlight: 'Return flight',
      swap: 'Swap addresses', persons: 'Passengers', person: 'Passenger',
      otherReturn: 'Return from a different address?', retFrom: 'Return pickup...', retTo: 'Return destination...',
      retPrefix: 'Return', retClose: 'Same route back',
    },
    tr: {
      from: 'Alış adresi...', to: 'Varış adresi...', search: 'Ara', searching: 'Aranıyor...',
      errFrom: 'Lütfen alış adresi seçin', errTo: 'Lütfen varış adresi seçin',
      errPick: 'Lütfen öneri listesinden bir adrese dokunun', call: 'Hemen ara',
      errDate: 'Lütfen tarih seçin', errRoute: 'Rota hesaplanamadı. Lütfen öneri listesinden bir adres seçin.',
      errAirport: 'Sadece havalimanı transferi sunuyoruz. Lütfen Münih Havalimanı veya yakın bir adres (Oberding, Hallbergmoos, Freising) seçin.',
      arrival: 'Gidiş', addReturn: 'Dönüş ekle', returnFlight: 'Dönüş',
      swap: 'Adresleri değiştir', persons: 'Kişi', person: 'Kişi',
      otherReturn: 'Dönüş başka bir adresten mi?', retFrom: 'Dönüş alış adresi...', retTo: 'Dönüş varış adresi...',
      retPrefix: 'Dönüş', retClose: 'Aynı güzergahtan dönüş',
    },
  };
  const l = labels[locale] || labels.de;

  function isAirportArea(address: string): boolean {
    const lower = address.toLowerCase();
    const airportKeywords = ['flughafen münchen', 'munich airport', 'münchen-flughafen', 'munchen-flughafen', '85356'];
    const nearbyAreas = ['oberding', 'hallbergmoos', 'freising'];
    return [...airportKeywords, ...nearbyAreas].some(kw => lower.includes(kw));
  }

  function isTooSoon(tripDate: string, tripTime: string): boolean {
    if (!tripDate || !tripTime) return false;
    const tripDt = new Date(`${tripDate}T${tripTime}:00`);
    const minDt = new Date(Date.now() + minAdvanceHours * 3600 * 1000);
    return tripDt < minDt;
  }

  const advanceWarning = date && time && isTooSoon(date, time)
    ? (locale === 'tr'
        ? `Rezervasyon en az ${minAdvanceHours} saat önceden yapılmalıdır.`
        : locale === 'en'
          ? `Bookings must be made at least ${minAdvanceHours} hours in advance.`
          : `Buchungen müssen mindestens ${minAdvanceHours} Stunden im Voraus erfolgen.`)
    : '';

  // Roten Hinweis entfernen, sobald der Kunde die Ursache behoben hat (z. B. Adresse aus der Liste gewählt)
  useEffect(() => {
    if (!formError) return;
    const k = errKindRef.current;
    const fixed =
      (k === 'from' && !!pickupVal) ||
      (k === 'to' && !!dropoffVal) ||
      (k === 'date' && !!date) ||
      (k === 'soon' && !isTooSoon(date, time)) ||
      (k === 'airport' && (stadtfahrtEnabled || isAirportArea(pickupVal) || isAirportArea(dropoffVal))) ||
      (k === 'route' && !!routeErrAtRef.current && (routeErrAtRef.current.p !== pickupVal || routeErrAtRef.current.d !== dropoffVal)) ||
      (k === 'retFrom' && (!!retPickupVal || !showCustomReturn)) ||
      (k === 'retTo' && (!!retDropoffVal || !showCustomReturn)) ||
      (k === 'retAirport' && (!showCustomReturn || stadtfahrtEnabled || isAirportArea(retPickupVal) || isAirportArea(retDropoffVal)));
    if (fixed) { errKindRef.current = null; setFormError(''); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickupVal, dropoffVal, date, time, stadtfahrtEnabled, formError, retPickupVal, retDropoffVal, showCustomReturn]);

  async function handleSearch() {
    // pickupVal/dropoffVal are only set once an address has been resolved via
    // the suggestion list (mouse or keyboard) — never fall back to raw typed
    // text here, since Google's Distance Matrix can silently "resolve" vague
    // text to the wrong nearby place and produce a wrong fare.
    // Getippt, aber kein Vorschlag gewählt → Liste öffnen und genau das sagen.
    if (!pickupVal) { errKindRef.current = 'from'; setFormError(pickup.trim() ? `${l.errFrom}: ${l.errPick}` : l.errFrom); setOpenFrom(n => n + 1); return; }
    if (!dropoffVal) { errKindRef.current = 'to'; setFormError(dropoff.trim() ? `${l.errTo}: ${l.errPick}` : l.errTo); setOpenTo(n => n + 1); return; }
    if (!date) { errKindRef.current = 'date'; setFormError(l.errDate); return; }
    if (isTooSoon(date, time)) { errKindRef.current = 'soon'; setFormError(advanceWarning); return; }
    // At least one address must be airport or nearby area (unless stadtfahrt enabled)
    const isAirportTrip = isAirportArea(pickupVal) || isAirportArea(dropoffVal);
    if (!isAirportTrip && !stadtfahrtEnabled) {
      errKindRef.current = 'airport'; setFormError(l.errAirport); return;
    }
    // Rückfahrt mit anderer Adresse — gleiche Regeln wie für die Hinfahrt.
    // Unverändert (= umgekehrte Hinfahrt) zählt sie als normale Hin- & Rückfahrt.
    const useCustomReturn = showCustomReturn && !(retPickupVal === dropoffVal && retDropoffVal === pickupVal);
    if (useCustomReturn) {
      if (!retPickupVal) { errKindRef.current = 'retFrom'; setFormError(`${l.retPrefix}: ${retPickup.trim() ? `${l.errFrom}: ${l.errPick}` : l.errFrom}`); setOpenRetFrom(n => n + 1); return; }
      if (!retDropoffVal) { errKindRef.current = 'retTo'; setFormError(`${l.retPrefix}: ${retDropoff.trim() ? `${l.errTo}: ${l.errPick}` : l.errTo}`); setOpenRetTo(n => n + 1); return; }
      if (!stadtfahrtEnabled && !isAirportArea(retPickupVal) && !isAirportArea(retDropoffVal)) {
        errKindRef.current = 'retAirport'; setFormError(`${l.retPrefix}: ${l.errAirport}`); return;
      }
    }
    setFormError('');
    setSearching(true);
    try {
      // Rückfahrt mit anderer Adresse: beide Strecken gleichzeitig berechnen (nicht nacheinander)
      const retAirport = useCustomReturn && (isAirportArea(retPickupVal) || isAirportArea(retDropoffVal));
      const [res, rRes] = await Promise.all([
        fetch(`${API_URL}/maps/distance`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origin: pickupVal, destination: dropoffVal, language: locale, check_anfahrt: !isAirportTrip }),
        }),
        useCustomReturn ? fetch(`${API_URL}/maps/distance`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origin: retPickupVal, destination: retDropoffVal, language: locale, check_anfahrt: !retAirport }),
        }) : Promise.resolve(null),
      ]);
      const data = await res.json();
      if (!res.ok) throw new Error('Route not found');
      const params = new URLSearchParams({
        pickup: pickupVal, dropoff: dropoffVal,
        date, time,
        passengers: String(passengers),
        distance_km: String(data.distance_km),
        duration: String(data.duration_minutes),
        trip_type: hasReturn ? 'roundtrip' : 'oneway',
      });
      if (data.anfahrt_distance_km) {
        params.set('anfahrt_km', String(data.anfahrt_distance_km));
      }
      if (hasReturn) {
        params.set('return_date', returnDate);
        params.set('return_time', returnTime);
      }
      if (useCustomReturn && rRes) {
        const rData = await rRes.json();
        if (!rRes.ok) throw new Error('Return route not found');
        params.set('return_pickup', retPickupVal);
        params.set('return_dropoff', retDropoffVal);
        params.set('return_distance_km', String(rData.distance_km));
        params.set('return_duration', String(rData.duration_minutes));
        if (rData.anfahrt_distance_km) params.set('return_anfahrt_km', String(rData.anfahrt_distance_km));
      }
      if (onSearchComplete) {
        onSearchComplete(params);
      } else {
        const prefix = locale === 'de' ? '' : `/${locale}`;
        router.push(`${prefix}/ergebnisse?${params.toString()}`);
      }
    } catch {
      errKindRef.current = 'route'; routeErrAtRef.current = { p: pickupVal, d: dropoffVal };
      setFormError(l.errRoute);
    } finally {
      setSearching(false);
    }
  }

  function swapAddresses() {
    const tP = pickup; setPickup(dropoff); setDropoff(tP);
    const tV = pickupVal; setPickupVal(dropoffVal); setDropoffVal(tV);
  }

  return (
    <div className={H ? 'w-full' : 'w-full max-w-6xl mx-auto'}>
      {/* ─── DESKTOP ─── */}
      <div className="hidden lg:block">
        <div className={H
          ? 'border-2 border-[#e2c07c] rounded-[22px] overflow-visible bg-[#fbf6ec] shadow-[0_18px_50px_rgba(0,0,0,.45)]'
          : 'border-[3px] border-gold-400 rounded-2xl shadow-2xl overflow-visible bg-white'}>
          <div className={`flex items-stretch overflow-visible ${H ? 'rounded-[20px] h-[clamp(64px,10.2vh,88px)] py-[clamp(5px,1vh,8px)] pr-2' : 'rounded-xl'}`}>
            {/* From */}
            <div className="flex-1 min-w-0 overflow-visible rounded-l-xl">
              <AddressField
                bare={H}
                icon={H ? <MapPin size={24} strokeWidth={1.6} className="text-[#c9a052]" /> : <MapPin size={18} className="text-green-500" />}
                placeholder={l.from}
                value={pickup}
                onChange={setPickup}
                onValidSelect={setPickupVal}
                openSignal={openFrom}
                locale={locale}
                airportOnFocus={requireSelection}
              />
            </div>

            {/* Swap */}
            <button
              onClick={swapAddresses}
              title={l.swap}
              className={H
                ? 'shrink-0 w-12 min-[1360px]:w-[68px] my-1 flex items-center justify-center text-[#c9a052] hover:text-[#a8802f] transition-colors border-x border-[#e3d6bd]'
                : 'shrink-0 w-10 flex items-center justify-center bg-gray-50 hover:bg-gray-100 text-gray-400 hover:text-primary-600 transition-colors border-x border-gray-200'}
            >
              <ArrowLeftRight size={H ? 22 : 14} strokeWidth={H ? 1.6 : 2} />
            </button>

            {/* To */}
            <div className="flex-1 min-w-0 overflow-visible">
              <AddressField
                bare={H}
                icon={H ? <MapPin size={24} strokeWidth={1.6} className="text-[#c9a052]" /> : <MapPin size={18} className="text-red-400" />}
                placeholder={l.to}
                value={dropoff}
                onChange={setDropoff}
                onValidSelect={setDropoffVal}
                openSignal={openTo}
                locale={locale}
                airportOnFocus={requireSelection}
              />
            </div>

            {/* Divider */}
            <div className={H ? 'w-px my-1 bg-[#e3d6bd]' : 'w-px bg-gray-200'} />

            {/* Date/Time */}
            <div className="shrink-0">
              <DateTimeField
                bare={H}
                label={l.arrival}
                date={date}
                time={time}
                onDateChange={setDate}
                onTimeChange={setTime}
                minDate={minDate}
                locale={locale}
              />
            </div>

            {/* Divider */}
            <div className={H ? 'w-px my-1 bg-[#e3d6bd]' : 'w-px bg-gray-200'} />

            {/* Return or Add Return */}
            <div className="shrink-0">
              {hasReturn ? (
                <div className="flex items-center h-full">
                  <DateTimeField
                    bare={H}
                    label={l.returnFlight}
                    date={returnDate}
                    time={returnTime}
                    onDateChange={setReturnDate}
                    onTimeChange={setReturnTime}
                    minDate={date || minDate}
                    locale={locale}
                  />
                  <button
                    onClick={() => setHasReturn(false)}
                    className="mr-2 w-6 h-6 flex items-center justify-center rounded-full bg-gray-200 hover:bg-red-100 text-gray-500 hover:text-red-500 transition-colors shrink-0"
                  >
                    <X size={14} />
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setHasReturn(true)}
                  className={H
                    ? 'flex items-center gap-2.5 min-[1360px]:gap-3.5 bg-transparent px-3.5 min-[1360px]:px-6 py-3 h-full hover:bg-black/[.03] transition-colors'
                    : 'flex items-center gap-2 bg-white px-3 py-3 h-full hover:bg-gray-50 transition-colors'}
                >
                  <Calendar size={H ? 24 : 16} strokeWidth={H ? 1.6 : 2} className={H ? 'text-[#c9a052] shrink-0' : 'text-gray-400 shrink-0'} />
                  <span className={H ? 'text-[15px] min-[1360px]:text-[17px] text-[#3d3d3d] whitespace-nowrap' : 'text-sm font-medium text-gray-400 whitespace-nowrap'}>
                    {H ? <><span className="min-[1360px]:hidden">+ {l.returnFlight}</span><span className="hidden min-[1360px]:inline">{l.addReturn}</span></> : l.addReturn}
                  </span>
                </button>
              )}
            </div>

            {/* Divider */}
            <div className={H ? 'w-px my-1 bg-[#e3d6bd]' : 'w-px bg-gray-200'} />

            {/* Passengers */}
            {H ? (
            <label className="relative shrink-0 flex items-center gap-2 min-[1360px]:gap-3 px-3.5 min-[1360px]:px-6 cursor-pointer hover:bg-black/[.03] transition-colors">
              <User size={24} strokeWidth={1.6} className="text-[#c9a052] shrink-0" />
              <span className="text-[20px] font-bold text-[#1c1e22]">{passengers}</span>
              <ChevronDown size={18} strokeWidth={2.4} className="text-[#1c1e22]" />
              <select
                aria-label={locale === 'en' ? 'Passengers' : locale === 'tr' ? 'Yolcu' : 'Personen'}
                value={passengers}
                onChange={(e) => setPassengers(Number(e.target.value))}
                className="absolute inset-0 opacity-0 cursor-pointer"
              >
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            ) : (
            <div className="shrink-0 flex items-center gap-2 bg-white px-3 py-3">
              <Users size={16} className="text-gray-400 shrink-0" />
              <span className="text-sm font-bold text-gray-800 whitespace-nowrap">{passengers}</span>
              <div className="flex flex-col">
                <button onClick={() => setPassengers(p => Math.min(8, p + 1))} className="w-5 h-4 flex items-center justify-center text-gray-500 hover:text-primary-600 text-xs font-bold leading-none">▲</button>
                <button onClick={() => setPassengers(p => Math.max(1, p - 1))} className="w-5 h-4 flex items-center justify-center text-gray-500 hover:text-primary-600 text-xs font-bold leading-none">▼</button>
              </div>
            </div>
            )}

            {/* Search */}
            <button
              onClick={handleSearch}
              disabled={searching}
              className={H
                ? 'shrink-0 flex items-center gap-3 bg-[#1b1d21] hover:bg-black disabled:opacity-70 text-white font-semibold px-5 min-[1360px]:px-8 rounded-[14px] transition-colors text-[17px] min-[1360px]:text-[19px] shadow-md'
                : 'shrink-0 flex items-center gap-2 bg-primary-600 hover:bg-primary-700 disabled:opacity-70 text-white font-bold px-6 rounded-r-xl transition-colors text-[15px]'}
            >
              {searching ? <Loader2 size={20} className="animate-spin" /> : <Search size={H ? 24 : 20} strokeWidth={H ? 2.2 : 2} />}
              {l.search}
            </button>
          </div>

          {/* Rückfahrt mit anderer Adresse — zweite, schmale Zeile im selben Rahmen */}
          {showCustomReturn && (
            <div className="flex items-stretch overflow-visible border-t-[3px] border-gold-400 rounded-b-xl">
              <div className="shrink-0 flex items-center px-3 bg-gold-50 rounded-bl-xl">
                <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-amber-800 whitespace-nowrap">
                  <ArrowLeftRight size={13} /> {l.retPrefix}
                </span>
              </div>
              <div className="flex-1 min-w-0 overflow-visible border-l border-gray-200">
                <AddressField
                  icon={<MapPin size={18} className="text-green-500" />}
                  placeholder={l.retFrom}
                  value={retPickup}
                  onChange={setRetPickup}
                  onValidSelect={setRetPickupVal}
                  openSignal={openRetFrom}
                  locale={locale}
                />
              </div>
              <div className="flex-1 min-w-0 overflow-visible border-l border-gray-200">
                <AddressField
                  icon={<MapPin size={18} className="text-red-400" />}
                  placeholder={l.retTo}
                  value={retDropoff}
                  onChange={setRetDropoff}
                  onValidSelect={setRetDropoffVal}
                  openSignal={openRetTo}
                  locale={locale}
                />
              </div>
              <button
                onClick={() => setCustomReturn(false)}
                title={l.retClose}
                aria-label={l.retClose}
                className="shrink-0 w-12 flex items-center justify-center border-l border-gray-200 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-br-xl transition-colors"
              >
                <X size={16} />
              </button>
            </div>
          )}
        </div>
        {hasReturn && returnAddressEnabled && !customReturn && (
          <button
            onClick={openCustomReturn}
            className="mt-2 ml-1 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/90 hover:bg-white text-primary-700 text-xs font-semibold shadow transition-colors"
          >
            <ArrowLeftRight size={12} /> {l.otherReturn}
          </button>
        )}
      </div>

      {/* ─── MOBILE ─── */}
      <div className="lg:hidden">
        <div className={H ? 'bg-[#fbf6ec] border-2 border-[#e2c07c] rounded-[20px] shadow-[0_14px_40px_rgba(0,0,0,.45)] overflow-visible' : 'bg-gold-400 rounded-2xl p-1 shadow-2xl overflow-visible'}>
          <div className="flex flex-col overflow-visible">
            {/* From */}
            <div className="overflow-visible rounded-t-xl">
              <AddressField
                bare={H}
                icon={H ? <MapPin size={22} strokeWidth={1.6} className="text-[#c9a052]" /> : <MapPin size={18} className="text-green-500" />}
                placeholder={l.from}
                value={pickup}
                onChange={setPickup}
                onValidSelect={setPickupVal}
                openSignal={openFrom}
                locale={locale}
                airportOnFocus={requireSelection}
              />
            </div>

            {/* Swap */}
            {H ? (
            <div className="relative h-px mx-3.5 bg-[#e3d6bd]">
              <button
                onClick={swapAddresses}
                title={l.swap}
                aria-label={l.swap}
                className="absolute right-1 top-1/2 -translate-y-1/2 z-10 w-9 h-9 flex items-center justify-center rounded-full bg-[#fbf6ec] border border-[#e2c07c] text-[#c9a052] active:bg-[#f1e6cf]"
              >
                <ArrowLeftRight size={16} strokeWidth={1.8} className="rotate-90" />
              </button>
            </div>
            ) : (
            <div className="px-3 py-0.5 flex items-center bg-white">
              <button onClick={swapAddresses} className="flex items-center gap-1.5 text-gray-400 hover:text-primary-600 text-xs transition-colors">
                <ArrowLeftRight size={12} /> {l.swap}
              </button>
            </div>
            )}

            {/* To */}
            <div className={`overflow-visible ${H ? '' : 'border-t border-gray-100'}`}>
              <AddressField
                bare={H}
                icon={H ? <MapPin size={22} strokeWidth={1.6} className="text-[#c9a052]" /> : <MapPin size={18} className="text-red-400" />}
                placeholder={l.to}
                value={dropoff}
                onChange={setDropoff}
                onValidSelect={setDropoffVal}
                openSignal={openTo}
                locale={locale}
                airportOnFocus={requireSelection}
              />
            </div>

            {/* Date & Return row */}
            <div className={`flex border-t ${H ? 'border-[#e3d6bd]' : 'border-gray-100'}`}>
              {/* Departure Date/Time */}
              <div className={`flex-1 border-r ${H ? 'border-[#e3d6bd]' : 'border-gray-100'}`}>
                <DateTimeField
                  bare={H}
                  stacked={hasReturn}
                  label={l.arrival}
                  date={date}
                  time={time}
                  onDateChange={setDate}
                  onTimeChange={setTime}
                  minDate={minDate}
                  locale={locale}
                />
              </div>

              {/* Return */}
              <div className="flex-1">
                {hasReturn ? (
                  <div className={cn('flex items-center h-full', !H && 'bg-white')}>
                    <div className="flex-1 min-w-0">
                      <DateTimeField
                        bare={H}
                        stacked
                        label={l.returnFlight}
                        date={returnDate}
                        time={returnTime}
                        onDateChange={setReturnDate}
                        onTimeChange={setReturnTime}
                        minDate={date || minDate}
                        locale={locale}
                      />
                    </div>
                    <button
                      onClick={() => setHasReturn(false)}
                      className="mr-2 w-5 h-5 flex items-center justify-center rounded-full bg-gray-200 hover:bg-red-100 text-gray-500 hover:text-red-500 shrink-0"
                    >
                      <X size={10} />
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setHasReturn(true)}
                    className={H ? 'flex items-center gap-2.5 bg-transparent px-3.5 py-3 w-full h-full text-left' : 'flex items-center gap-2 bg-white px-3 min-[380px]:px-4 py-3 w-full h-full'}
                  >
                    <Calendar size={H ? 22 : 16} strokeWidth={H ? 1.6 : 2} className={H ? 'text-[#c9a052] shrink-0 max-[379px]:hidden' : 'text-gray-400 shrink-0 max-[379px]:hidden'} />
                    <span className={H ? 'text-[15px] leading-tight text-[#3d3d3d]' : 'text-sm text-gray-400'}>{l.addReturn}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Rückfahrt mit anderer Adresse */}
            {hasReturn && returnAddressEnabled && !customReturn && (
              <div className={`px-3 py-1.5 border-t ${H ? 'border-[#e3d6bd]' : 'bg-white border-gray-100'}`}>
                <button onClick={openCustomReturn} className="flex items-center gap-1.5 text-primary-700 text-xs font-semibold">
                  <ArrowLeftRight size={12} /> {l.otherReturn}
                </button>
              </div>
            )}
            {showCustomReturn && (
              <div className="overflow-visible border-t-[3px] border-gold-400">
                <div className="flex items-center justify-between px-3 py-1 bg-gold-50">
                  <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-amber-800">
                    <ArrowLeftRight size={12} /> {l.retPrefix}
                  </span>
                  <button
                    onClick={() => setCustomReturn(false)}
                    aria-label={l.retClose}
                    className="w-5 h-5 flex items-center justify-center rounded-full bg-gray-200 hover:bg-red-100 text-gray-500 hover:text-red-500"
                  >
                    <X size={10} />
                  </button>
                </div>
                <div className="overflow-visible">
                  <AddressField
                    icon={<MapPin size={18} className="text-green-500" />}
                    placeholder={l.retFrom}
                    value={retPickup}
                    onChange={setRetPickup}
                    onValidSelect={setRetPickupVal}
                    openSignal={openRetFrom}
                    locale={locale}
                  />
                </div>
                <div className="overflow-visible border-t border-gray-100">
                  <AddressField
                    icon={<MapPin size={18} className="text-red-400" />}
                    placeholder={l.retTo}
                    value={retDropoff}
                    onChange={setRetDropoff}
                    onValidSelect={setRetDropoffVal}
                    openSignal={openRetTo}
                    locale={locale}
                  />
                </div>
              </div>
            )}

            {/* Passengers & Search */}
            <div className={`flex border-t ${H ? 'border-[#e3d6bd] p-2 gap-2' : 'border-gray-100'}`}>
              <div className={H
                ? 'flex items-center gap-2 px-1.5 py-1 flex-1 min-w-0'
                : 'flex items-center gap-2 min-[420px]:gap-3 bg-white px-3 min-[420px]:px-4 py-3 flex-1 min-w-0 border-r border-gray-100 rounded-bl-xl'}>
                {H ? <User size={22} strokeWidth={1.6} className="text-[#c9a052] shrink-0" /> : <Users size={16} className="hidden min-[420px]:block text-gray-400" />}
                <span className={H ? 'text-[15px] font-bold text-[#1c1e22] flex-1 min-w-0 leading-tight' : 'text-sm font-bold text-gray-800 flex-1 min-w-0 leading-tight'}>{passengers} {passengers > 1 ? l.persons : l.person}</span>
                <button aria-label="−" onClick={() => setPassengers(p => Math.max(1, p - 1))} className={H ? 'w-8 h-8 shrink-0 rounded-full border border-[#e2c07c] text-[#a8802f] font-bold text-base' : 'w-8 h-8 shrink-0 rounded-full bg-gray-100 hover:bg-gray-200 font-bold text-gray-700 text-sm'}>−</button>
                <button aria-label="+" onClick={() => setPassengers(p => Math.min(8, p + 1))} className={H ? 'w-8 h-8 shrink-0 rounded-full border border-[#e2c07c] text-[#a8802f] font-bold text-base' : 'w-8 h-8 shrink-0 rounded-full bg-gray-100 hover:bg-gray-200 font-bold text-gray-700 text-sm'}>+</button>
              </div>
              <button
                onClick={handleSearch}
                disabled={searching}
                className={H
                  ? 'shrink-0 flex items-center gap-2 bg-[#1b1d21] active:bg-black disabled:opacity-70 text-white font-semibold px-5 py-3 rounded-[14px] transition-colors text-[16px] shadow-md'
                  : 'shrink-0 flex items-center gap-2 bg-primary-600 hover:bg-primary-700 disabled:opacity-70 text-white font-bold px-4 min-[420px]:px-6 py-3 rounded-br-xl transition-colors text-sm'}
              >
                {searching ? <Loader2 size={18} className="animate-spin" /> : <Search size={H ? 20 : 18} strokeWidth={H ? 2.2 : 2} />}
                {l.search}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Error */}
      {formError && formError !== advanceWarning && (
        /* data-field / data-field-error yalnız ölçüm içindir: BookingFunnelTracker bu iki
           attribute'u görünce field_error olayı yazar (arama kutusunda takılıp vazgeçen
           müşteriler ölçülebilsin). Hata mantığı değişmez. */
        <div
          data-field="Suche"
          data-field-error={formError}
          className="flex items-center gap-2 mt-3 px-4 py-2.5 bg-red-50 text-red-700 border border-red-200 text-sm rounded-xl"
        >
          <AlertCircle size={14} className="shrink-0" /> {formError}
        </div>
      )}

      {/* Advance booking warning — kurzfristige Kunden wollen JETZT ein Taxi: Anruf/WhatsApp
          prominent anbieten. Früher ersetzte die rote Fehlermeldung nach "Suchen" diesen Hinweis
          samt Telefonnummer (Replay-Analyse Okt. 2026: 25 von 35 solcher Sitzungen gingen verloren). */}
      {advanceWarning && (!formError || formError === advanceWarning) && (
        <div
          {...(formError === advanceWarning ? { 'data-field': 'Suche', 'data-field-error': formError } : {})}
          className={`mt-3 px-4 py-3 text-sm rounded-xl border ${formError ? 'bg-red-50 text-red-800 border-red-200' : 'bg-amber-50 text-amber-800 border-amber-200'}`}
        >
          <div className="flex items-start gap-3">
            <AlertCircle size={16} className="shrink-0 mt-0.5" />
            <span>
              {advanceWarning}{' '}
              {locale === 'tr'
                ? 'Acil yolculuklar için bizi hemen arayın veya WhatsApp yazın:'
                : locale === 'en'
                  ? 'For short-notice rides, call us or send a WhatsApp right now:'
                  : 'Für kurzfristige Fahrten rufen Sie uns jetzt an oder schreiben Sie per WhatsApp:'}
            </span>
          </div>
          <div className="flex flex-wrap gap-2 mt-2.5 sm:pl-7">
            <a href="tel:+4915141620000" className="inline-flex items-center gap-2 bg-primary-700 hover:bg-primary-800 text-white font-semibold px-4 py-2 rounded-lg">
              <Phone size={15} /> {l.call}<span className="hidden sm:inline"> · +49 151 41620000</span>
            </a>
            <a href="https://wa.me/4915141620000" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 bg-[#25D366] hover:brightness-95 text-white font-semibold px-4 py-2 rounded-lg">
              <MessageCircle size={15} /> WhatsApp
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
