// Ruhiges Bild beim Zuschauen (Canlı izle, Kaydı izle, Replay). Skripte der Seite bleiben unsichtbar (hush).
// Zwei Dinge ließen es zittern:
//  1. Beim Scrollen klappt Safari/Chrome auf dem Handy die Adressleiste ein und aus: die Fensterhöhe springt
//     (z. B. 647 ↔ 731 px) und das ganze Bild wurde jedes Mal neu skaliert. Hier gilt je Breite die größte Höhe.
//  2. rrweb startet alle 150 ms eine neue „smooth“-Bewegung, bevor die alte fertig ist: vor, zurück, vor.
//     Hier bewegen wir die Seite selbst, in jedem Bild genau an die Stelle zwischen zwei Aufnahmen.
type Spot = { ts: number; x: number; y: number; jump?: boolean };
const PHONE_W = 600, STEP_MS = 200; // aufgenommen wird höchstens alle 150 ms

// rrweb zeichnet Skripte als <noscript> mit dem Text „SCRIPT_PLACEHOLDER“ auf und versteckt sie nur per
// Stylesheet. Greift das nicht (iPhone), stand der Text unter der Seite. Darum: Text leer, Element fest versteckt.
function hush(n: any): any {
  if (n?.textContent === 'SCRIPT_PLACEHOLDER') return { ...n, textContent: '' };
  if (!n?.childNodes) return n;
  const off = n.tagName === 'script' || n.tagName === 'noscript';
  return { ...n, ...(off && { attributes: { ...n.attributes, style: 'display:none !important' } }), childNodes: n.childNodes.map(hush) };
}

export class Steady {
  private doc = -1;
  private spots: Spot[] = [];
  private tall = new Map<number, number>();

  /** Neue Seite oder Neuaufbau: Scrollweg vergessen, gemerkte Fensterhöhen behalten */
  reset() { this.doc = -1; this.spots = []; }

  /** Ereignisse (zeitlich sortiert) für rrweb vorbereiten. Die Originale bleiben unverändert. */
  prepare(events: any[]): any[] {
    const size = (e: any) => (e?.type === 4 || (e?.type === 3 && e.data?.source === 4)) && e.data?.width > 0 && e.data.width < PHONE_W && e.data?.height > 0;
    for (const e of events) if (size(e)) this.tall.set(e.data.width, Math.max(e.data.height, this.tall.get(e.data.width) || 0));
    return events.map(e => {
      if (size(e)) return { ...e, data: { ...e.data, height: this.tall.get(e.data.width) } };
      if (e?.type === 2) {
        this.doc = e.data?.node?.id ?? -1;
        this.spots.push({ ts: e.timestamp, x: e.data?.initialOffset?.left || 0, y: e.data?.initialOffset?.top || 0, jump: true });
        return { ...e, data: { ...e.data, node: hush(e.data?.node) } };
      } else if (e?.type === 3 && e.data?.source === 0 && e.data.adds?.length) {
        return { ...e, data: { ...e.data, adds: e.data.adds.map((a: any) => ({ ...a, node: hush(a.node) })) } };
      } else if (e?.type === 3 && e.data?.source === 3 && this.doc !== -1 && e.data.id === this.doc) {
        this.spots.push({ ts: e.timestamp, x: e.data.x || 0, y: e.data.y || 0 });
        return { ...e, data: { ...e.data, id: -1 } }; // rrweb überspringt -1, zählt es aber weiter als Aktivität
      }
      return e;
    });
  }

  /** Wo die Seite zu diesem Zeitpunkt (Uhr des Besuchers) stand */
  at(ts: number): { x: number; y: number } | null {
    const s = this.spots;
    if (!s.length) return null;
    let lo = 0, hi = s.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (s[mid].ts <= ts) lo = mid; else hi = mid - 1; }
    const a = s[lo], b = s[lo + 1];
    if (!b || b.jump) return a;
    const from = Math.max(a.ts, b.ts - STEP_MS), k = Math.min(1, Math.max(0, (ts - from) / Math.max(1, b.ts - from)));
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  }

  /** Seite in jedem Bild nachführen; gibt die Funktion zum Beenden zurück */
  follow(replayer: any, now: () => number): () => void {
    let id = 0;
    const step = () => {
      id = requestAnimationFrame(step);
      const w: Window | null = replayer?.iframe?.contentWindow || null, p = w && this.at(now());
      if (!w || !p || (Math.abs(w.scrollX - p.x) < 0.5 && Math.abs(w.scrollY - p.y) < 0.5)) return;
      w.scrollTo({ left: p.x, top: p.y, behavior: 'instant' as ScrollBehavior });
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }
}
