'use client';

// Karte: große Punkte sind gerade online, kleine waren heute da. Klick öffnet die Seitenleiste.
// Alles, was vom Besucher stammt (Ort, Seite, Quelle), kommt als Text in die Karte, nie als HTML.
import { useEffect, useRef, useState } from 'react';
import { doing, type Row } from './model';

const COLOR = { 1: '#6b9ad6', 2: '#3568b0', 3: '#1a365d', 4: '#059669' } as const;

export default function VisitorMap({ rows, openId, onOpen }: { rows: Row[]; openId: string | null; onOpen: (r: Row) => void }) {
  const box = useRef<HTMLDivElement>(null), ctx = useRef<{ map: any; L: any; layer: any } | null>(null), open = useRef(onOpen), fitted = useRef('');
  const [ready, setReady] = useState(false);
  open.current = onOpen;
  useEffect(() => {
    let gone = false;
    void import('leaflet').then(mod => {
      const L: any = (mod as any).default ?? mod;
      if (gone || !box.current || ctx.current || (box.current as any)._leaflet_id) return;
      const map = L.map(box.current, { center: [48.7, 11.2], zoom: 6, attributionControl: false });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18 }).addTo(map);
      L.control.attribution({ prefix: '© OpenStreetMap' }).addTo(map);
      ctx.current = { map, L, layer: L.layerGroup().addTo(map) }; setReady(true);
    });
    return () => { gone = true; ctx.current?.map.remove(); ctx.current = null; };
  }, []);
  useEffect(() => {
    if (!ready || !ctx.current) return;
    const { map, L, layer } = ctx.current, placed = rows.filter(r => r.lat && r.lng);
    layer.clearLayers();
    for (const r of [...placed].sort((a, b) => Number(!!a.live) - Number(!!b.live))) {
      const tip = document.createElement('div'), head = document.createElement('b');
      head.textContent = r.city || 'Konum bilinmiyor'; tip.append(head, document.createElement('br'), `${doing(r)} · ${r.source}`);
      L.circleMarker([r.lat, r.lng], { radius: r.session_id === openId ? 12 : r.live ? 9 : 5, color: r.session_id === openId ? '#f6c644' : '#ffffff', weight: r.live ? 3 : 1.5, fillColor: COLOR[r.stage], fillOpacity: r.live ? 1 : 0.55 })
        .bindTooltip(tip, { direction: 'top' }).on('click', () => open.current(r)).addTo(layer);
    }
    // Nur neu ausrichten, wenn sich die Orte geändert haben: sonst springt die Karte beim Lesen weg
    const key = placed.map(r => r.session_id).sort().join();
    if (placed.length && key !== fitted.current && !fitted.current) map.fitBounds(L.latLngBounds(placed.map(r => [r.lat, r.lng])), { padding: [40, 40], maxZoom: 9 });
    if (placed.length) fitted.current = key;
  }, [rows, openId, ready]);
  const missing = rows.filter(r => !r.lat || !r.lng).length;
  return (
    <div className="p-3">
      <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" crossOrigin="" />
      <div className="relative isolate z-0 overflow-hidden rounded-xl"><div ref={box} className="h-[440px] w-full bg-gray-100" role="application" aria-label="Ziyaretçi haritası" /></div>
      <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-xs text-gray-600">
        {([['#6b9ad6', 'Geziyor'], ['#3568b0', 'Fiyat gördü'], ['#1a365d', 'Formda'], ['#059669', 'Rezervasyon']] as const).map(([c, t]) => <span key={t} className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: c }} aria-hidden />{t}</span>)}
        <span>Büyük nokta: şu an sitede</span>{missing > 0 && <span>{missing} ziyaretçinin konumu bilinmiyor</span>}
      </p>
    </div>
  );
}
