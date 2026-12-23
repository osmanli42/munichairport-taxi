// Stündliches Wetter am Flughafen München für die Zeitachse im Dashboard: Daten des Deutschen Wetterdienstes
// über Bright Sky (kostenlos, ohne Schlüssel). Gesendet werden nur die Koordinaten des Flughafens und das Datum.
// Rein informativ: bei Fehlern bleibt der letzte Stand bzw. die Zeile leer, nichts anderes hängt daran.
import { berlinDateSql } from '../utils/berlinTime';

export type WeatherHour = { t: string; temp: number; icon: string; slick: boolean };
type Raw = { timestamp: string; temperature: number | null; precipitation: number | null; relative_humidity: number | null; condition: string | null; icon: string | null };

const KEEP_MS = 30 * 60_000, RETRY_MS = 5 * 60_000, TIMEOUT_MS = 5_000;
let cache: { at: number; hours: WeatherHour[] } = { at: 0, hours: [] };
let running: Promise<void> | null = null;

/** Glätte möglich: Schnee(regen), Nässe in den letzten 6 Stunden bei ≤ 1 °C oder Reif bei Frost und feuchter Luft. */
export function toHours(rows: Raw[]): WeatherHour[] {
  return rows.map((r, i) => {
    const temp = r.temperature ?? NaN;
    const wet = rows.slice(Math.max(0, i - 6), i + 1).some((x) => (x.precipitation ?? 0) >= 0.1);
    return {
      t: r.timestamp.slice(0, 16), temp: Math.round(temp), icon: r.icon || r.condition || '',
      slick: ['snow', 'sleet', 'hail'].includes(r.condition || '') || (temp <= 1 && wet) || (temp <= 0 && (r.relative_humidity ?? 0) >= 95),
    };
  }).filter((h) => Number.isFinite(h.temp));
}

async function refresh(): Promise<void> {
  const url = `https://api.brightsky.dev/weather?lat=48.354&lon=11.786&tz=Europe/Berlin&date=${berlinDateSql(0)}&last_date=${berlinDateSql(7)}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { weather } = await res.json() as { weather: Raw[] };
    cache = { at: Date.now(), hours: toHours(weather || []) };
  } catch (e: any) {
    console.error('[weather]', e?.message || e);
    cache = { at: Date.now() - KEEP_MS + RETRY_MS, hours: cache.hours };
  }
}

export async function weatherHours(): Promise<WeatherHour[]> {
  if (Date.now() - cache.at > KEEP_MS) {
    running ??= refresh().finally(() => { running = null; });
    await running;
  }
  return cache.hours;
}
