// Maut je Fahrt, dieselbe Rechnung wie frontend/src/lib/utils.ts (calculateTripToll). Ändern sich dort die Tarife, müssen sie auch hier geändert werden.
const VIGNETTE: Record<string, { vignette: number; tunnelOneWay: number }> = {
  CH: { vignette: 43.15, tunnelOneWay: 0 }, IT: { vignette: 12.8, tunnelOneWay: 17.5 }, FR: { vignette: 0, tunnelOneWay: 15 }, CZ: { vignette: 12.3, tunnelOneWay: 0 },
  PL: { vignette: 0, tunnelOneWay: 6 }, DK: { vignette: 0, tunnelOneWay: 27.45 },
};
const COUNTRY: Array<[string, RegExp]> = [
  ['AT', /(österreich|austria)\s*$/i], ['CH', /(schweiz|switzerland|suisse|svizzera)\s*$/i], ['IT', /(italien|italy|italia)\s*$/i], ['FR', /(frankreich|france)\s*$/i],
  ['CZ', /(tschechien|tschechische republik|czech republic|česká republika)\s*$/i], ['PL', /(polen|poland|polska)\s*$/i], ['DK', /(dänemark|denmark|danmark)\s*$/i],
  ['BE', /(belgien|belgium|belgique|belgië)\s*$/i], ['NL', /(niederlande|netherlands|nederland)\s*$/i], ['LU', /(luxemburg|luxembourg)\s*$/i],
];
const countryOf = (a: string) => COUNTRY.find(([, r]) => r.test(a))?.[0] || 'DE';
function toll(country: string, address: string): number {
  if (country === 'AT') return /^[89]/.test(address.match(/\b(\d{4})\b/)?.[1] || '') ? 12.8 + 15 * 2 : 12.8; // Steiermark, Kärnten: Tauerntunnel hin und leer zurück
  const r = VIGNETTE[country];
  return r ? r.vignette + r.tunnelOneWay * 2 : 0;
}
export function tripToll(pickup: string, dropoff: string): number {
  const a = countryOf(pickup), b = countryOf(dropoff), x = toll(a, pickup), y = toll(b, dropoff);
  return a === b ? Math.max(x, y) : x + y;
}
