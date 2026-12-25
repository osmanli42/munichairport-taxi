import { query } from '../db';
import { berlinDateSql } from './berlinTime';

/**
 * Freie Buchungsnummer MATJJMMTT-1234 (Berliner Kalendertag). Die vier Ziffern sind Zufall, deshalb erst nachsehen,
 * ob sie heute schon vergeben sind: sonst scheitert die Buchung des Kunden am UNIQUE-Schlüssel (25.12.2026 passiert).
 * Findet sich keine, dann mit sechs Ziffern statt eines Fehlers.
 */
export async function freeBookingNumber(random: () => number = Math.random): Promise<string> {
  const day = berlinDateSql(0).slice(2).replace(/-/g, '');
  for (let i = 0; i < 20; i++) {
    const n = `MAT${day}-${Math.floor(1000 + random() * 9000)}`;
    const [hit] = await query('SELECT id FROM bookings WHERE booking_number = ?', [n]);
    if (!hit) return n;
  }
  return `MAT${day}-${Math.floor(100_000 + Math.random() * 900_000)}`;
}
