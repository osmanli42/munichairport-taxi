// Zwischenstopp gilt für Hinfahrt, Rückfahrt oder beide (bookings.zwischenstopp_leg).
// NULL = Altbuchung / Kundenseite: Halt liegt auf der Hinfahrt, bei Hin & Rück
// wurde der Preis als „Hinfahrt × 2" berechnet, d. h. wie 'beide'.

export type StopLeg = 'hin' | 'rueck' | 'beide';

export interface StopLegSource {
  zwischenstopp_address?: string | null;
  zwischenstopp_leg?: string | null;
  trip_type?: string | null;
}

export function normalizeStopLeg(v: unknown): StopLeg | null {
  return v === 'hin' || v === 'rueck' || v === 'beide' ? v : null;
}

export function stopLegs(b: StopLegSource): { hin: boolean; rueck: boolean } {
  if (!b.zwischenstopp_address) return { hin: false, rueck: false };
  if (b.trip_type !== 'roundtrip') return { hin: true, rueck: false };
  const leg = normalizeStopLeg(b.zwischenstopp_leg);
  if (leg === 'rueck') return { hin: false, rueck: true };
  if (leg === 'beide') return { hin: true, rueck: true };
  // 'hin' oder NULL: Halt nur auf der Hinfahrt anzeigen (bisheriges Verhalten)
  return { hin: true, rueck: false };
}

export const STOP_LEG_LABEL: Record<StopLeg, string> = {
  hin: 'nur Hinfahrt',
  rueck: 'nur Rückfahrt',
  beide: 'Hin- & Rückfahrt',
};
