import { query } from '../db';

const plzOf = (a?: string | null) => a?.match(/\b(\d{5})\b/)?.[1];

/**
 * Mindestpreis je PLZ (Admin → Preise → PLZ-Zuschläge): gilt je Strecke, für Abholung UND Ziel, vor Rabatten.
 * Liefert den kleinsten erlaubten Fahrpreis OHNE PLZ-Zuschlag — der Zuschlag der Abhol-PLZ kommt später dazu
 * und zählt mit. 0 = kein Mindestpreis.
 */
export async function plzFareFloor(pickup?: string | null, dropoff?: string | null): Promise<number> {
  const from = plzOf(pickup), to = plzOf(dropoff);
  if (!from && !to) return 0;
  const [on] = await query<{ setting_value: string }>("SELECT setting_value FROM settings WHERE setting_key = 'plz_surcharge_enabled'");
  if (on?.setting_value !== '1') return 0;
  const rows = await query<{ plz: string; surcharge: number; min_price: number }>(
    'SELECT plz, surcharge, min_price FROM plz_surcharges WHERE plz IN (?, ?)', [from || '', to || '']
  );
  const min = Math.max(0, ...rows.map(r => Number(r.min_price) || 0));
  return min > 0 ? Math.max(0, min - (Number(rows.find(r => r.plz === from)?.surcharge) || 0)) : 0;
}
