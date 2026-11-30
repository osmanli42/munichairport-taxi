// Spiegel von backend/src/utils/stopLeg.ts: Zwischenstopp auf Hinfahrt, Rückfahrt oder beiden.
// NULL = Altbuchung / Kundenseite → Halt auf der Hinfahrt.

export interface StopLegSource {
  zwischenstopp_address?: string | null;
  zwischenstopp_leg?: string | null;
  trip_type?: string | null;
}

export function stopLegs(b: StopLegSource): { hin: boolean; rueck: boolean } {
  if (!b.zwischenstopp_address) return { hin: false, rueck: false };
  if (b.trip_type !== 'roundtrip') return { hin: true, rueck: false };
  if (b.zwischenstopp_leg === 'rueck') return { hin: false, rueck: true };
  if (b.zwischenstopp_leg === 'beide') return { hin: true, rueck: true };
  return { hin: true, rueck: false };
}

export const STOP_LEG_LABEL: Record<string, string> = {
  hin: 'nur Hinfahrt',
  rueck: 'nur Rückfahrt',
  beide: 'Hin- & Rückfahrt',
};
