/** Bilder, Blickwinkel und Texte der interaktiven Fahrzeugkarten auf /vehicles.
 *  Namen, Personen und Ausstattung kommen weiter aus messages/*.json; hier steht nur,
 *  was die Innenraum-Ansicht zusätzlich braucht. */

export type VehicleType = 'kombi' | 'van' | 'grossraumtaxi';
export type ViewId = 'aussen' | 'innenraum' | 'cockpit' | 'kofferraum' | 'kindersitz';

/** Woher der Text eines Punktes kommt: Personenzahl, Ausstattungszeile 0–2 oder Kindersitz-Hinweis. */
export type PinText = 'persons' | 0 | 1 | 2 | 'child';

export type View = {
  id: ViewId;
  src: string;
  /** kleine Fassung für Vorschau, Lupe und als sofort sichtbarer Platzhalter */
  small: string;
  w: number;
  h: number;
  /** Punkte im Bild, Position in Prozent der Bildfläche */
  pins: { x: number; y: number; text: PinText }[];
  /** Koffer bzw. Sitze zum Durchzählen (Mitte in Prozent) mit gemeinsamer Beschriftung */
  count?: { text: PinText; at: [number, number][] };
  /** Umdrehen im Auto: Knopf im Bild, der zur anderen Blickrichtung wechselt */
  turn?: ViewId;
};

const D = '/images/fahrzeuge/';
const view = (name: string, id: ViewId, w: number, h: number, pins: View['pins'] = [], count?: View['count']): View => ({
  id, src: `${D}${name}.webp`, small: `${D}${name}-640.webp`, w, h, pins, count,
});

export type VehicleMedia = {
  /** Bild auf der Karte */
  card: string;
  /** Punkt (Prozent), auf den die Kamera beim Einsteigen zufährt: das Seitenfenster */
  door: { x: number; y: number };
  /** Koffer, die laut Ausstattungszeile hineinpassen (für die Symbolreihe) */
  bags: number;
  views: View[];
};

/** Innenraum von Van und Großraumtaxi: zwei Fotos, über "turn" verbunden (hinten sitzen, nach vorne schauen und zurück) */
const mercedesInnen: View[] = [
  { ...view('van-innenraum-2', 'innenraum', 1600, 1200, [{ x: 37, y: 34, text: 'persons' }]), turn: 'cockpit' },
  { ...view('van-cockpit', 'cockpit', 1290, 1180, [{ x: 61, y: 64.5, text: 0 }]), turn: 'innenraum' },
];

export const media: Record<VehicleType, VehicleMedia> = {
  kombi: {
    card: '/images/kombi.webp',
    door: { x: 78, y: 28 },
    bags: 4,
    views: [
      { id: 'aussen', src: `${D}kombi-aussen.webp`, small: '/images/kombi.webp', w: 1563, h: 672, pins: [] },
      view('kombi-innenraum-2', 'innenraum', 1280, 960, [
        { x: 29, y: 45, text: 'persons' },
        { x: 69, y: 45, text: 1 },
      ]),
      view('kombi-kofferraum-4', 'kofferraum', 1280, 960, [], {
        text: 2, at: [[33.5, 34.5], [31, 57.5], [59, 49], [74, 47]],
      }),
    ],
  },
  van: {
    card: '/images/van.webp',
    door: { x: 73, y: 26 },
    bags: 8,
    views: [
      { id: 'aussen', src: `${D}van-aussen.webp`, small: '/images/van.webp', w: 1563, h: 672, pins: [] },
      ...mercedesInnen,
      view('van-gepaeck', 'kofferraum', 1280, 960, [], {
        text: 2, at: [[24.5, 28], [43, 28.5], [56, 27.5], [72.5, 27.5], [27, 51], [44.5, 60], [62, 60], [74, 47]],
      }),
      view('van-kindersitz-2', 'kindersitz', 1600, 1200, [{ x: 30, y: 63, text: 'child' }]),
    ],
  },
  grossraumtaxi: {
    card: '/images/grossraumtaxi.webp',
    door: { x: 73, y: 27 },
    bags: 10,
    views: [
      { id: 'aussen', src: '/images/grossraumtaxi.webp', small: '/images/grossraumtaxi.webp', w: 800, h: 344, pins: [] },
      ...mercedesInnen,
      view('grossraumtaxi-gepaeck', 'kofferraum', 1280, 960, [], {
        text: 2, at: [[33, 18.7], [50, 18.7], [66, 18.7], [32.7, 31.5], [53, 31.5], [70, 31.5], [27.5, 52], [44.5, 47], [59, 60], [70.5, 47]],
      }),
    ],
  },
};

export type ShowcaseText = {
  views: Record<ViewId, string>;
  look: string;
  close: string;
  zoomIn: string;
  zoomOut: string;
  zoomReset: string;
  hintMouse: string;
  hintTouch: string;
  lookFront: string;
  lookBack: string;
  chooseVehicle: string;
  chooseView: string;
  child: string;
  note: string;
};

export const showcaseText: Record<string, ShowcaseText> = {
  de: {
    views: { aussen: 'Außen', innenraum: 'Innenraum', cockpit: 'Cockpit', kofferraum: 'Kofferraum', kindersitz: 'Kindersitz' },
    look: 'Innenraum ansehen',
    close: 'Ansicht schließen',
    zoomIn: 'Vergrößern',
    zoomOut: 'Verkleinern',
    zoomReset: 'Zoom zurücksetzen',
    hintMouse: 'Klicken zum Vergrößern, ziehen zum Umsehen',
    hintTouch: 'Tippen zum Vergrößern, wischen zum Umsehen',
    lookFront: 'Nach vorne schauen',
    lookBack: 'Nach hinten schauen',
    chooseVehicle: 'Fahrzeug wählen',
    chooseView: 'Ansicht wählen',
    child: 'Kindersitz auf Anfrage, kostenlos',
    note: 'Beispielbilder. Farbe und Ausstattung können je nach Fahrzeug abweichen.',
  },
  en: {
    views: { aussen: 'Exterior', innenraum: 'Interior', cockpit: 'Cockpit', kofferraum: 'Trunk', kindersitz: 'Child seat' },
    look: 'View interior',
    close: 'Close view',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    zoomReset: 'Reset zoom',
    hintMouse: 'Click to zoom, drag to look around',
    hintTouch: 'Tap to zoom, swipe to look around',
    lookFront: 'Look to the front',
    lookBack: 'Look to the back',
    chooseVehicle: 'Choose a vehicle',
    chooseView: 'Choose a view',
    child: 'Child seat on request, free of charge',
    note: 'Example images. Colour and equipment may vary by vehicle.',
  },
  tr: {
    views: { aussen: 'Dış görünüm', innenraum: 'İç mekân', cockpit: 'Ön taraf', kofferraum: 'Bagaj', kindersitz: 'Çocuk koltuğu' },
    look: 'İç mekânı gör',
    close: 'Görünümü kapat',
    zoomIn: 'Yakınlaştır',
    zoomOut: 'Uzaklaştır',
    zoomReset: 'Yakınlaştırmayı sıfırla',
    hintMouse: 'Yakınlaştırmak için tıklayın, gezinmek için sürükleyin',
    hintTouch: 'Yakınlaştırmak için dokunun, gezinmek için kaydırın',
    lookFront: 'Öne bak',
    lookBack: 'Arkaya bak',
    chooseVehicle: 'Araç seçin',
    chooseView: 'Görünüm seçin',
    child: 'Talep üzerine çocuk koltuğu, ücretsiz',
    note: 'Örnek görsellerdir. Renk ve donanım araca göre değişebilir.',
  },
};

export type VehicleInfo = {
  type: VehicleType;
  name: string;
  persons: string;
  description: string;
  features: string[];
  featured?: boolean;
};

export function pinLabel(v: VehicleInfo, tx: ShowcaseText, text: PinText): string {
  if (text === 'persons') return v.persons;
  if (text === 'child') return tx.child;
  return v.features[text];
}
