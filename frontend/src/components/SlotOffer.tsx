'use client';

// Ergebnisseite: sind zur Wunschzeit alle eigenen Wagen unterwegs, die nächste freie Zeit vorschlagen. Der Server
// antwortet nur, wenn der Admin es im Dispo-Tab angeschaltet hat; der Gast darf immer bei seiner Zeit bleiben.
// Wer in diesem Browser als Admin angemeldet ist, sieht den Kasten schon in der Probe (preview).
import { useEffect, useState } from 'react';
import { Check, Clock, Eye } from 'lucide-react';

const BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';
const API_URL = BASE.endsWith('/api') ? BASE : `${BASE}/api`;
const KEPT = 'mt_slot_kept';

const TEXT = {
  de: {
    back: 'Rückfahrt: ', full: (t: string) => `Um ${t} Uhr sind unsere Fahrzeuge schon unterwegs.`, free: (t: string) => `Um ${t} Uhr ist noch eines frei.`,
    pick: (t: string) => `${t} Uhr wählen`, keep: (t: string) => `${t} Uhr behalten`, still: (t: string) => `Sie können auch um ${t} Uhr buchen.`, done: (t: string) => `Abholzeit geändert auf ${t} Uhr.`,
  },
  en: {
    back: 'Return trip: ', full: (t: string) => `At ${t} our vehicles are already on the road.`, free: (t: string) => `One is still free at ${t}.`,
    pick: (t: string) => `Choose ${t}`, keep: (t: string) => `Keep ${t}`, still: (t: string) => `You can also book ${t}.`, done: (t: string) => `Pickup time changed to ${t}.`,
  },
  tr: {
    back: 'Dönüş: ', full: (t: string) => `Saat ${t} için araçlarımız dolu.`, free: (t: string) => `Saat ${t} için boş aracımız var.`,
    pick: (t: string) => `${t} seç`, keep: (t: string) => `${t} kalsın`, still: (t: string) => `Saat ${t} için de sipariş verebilirsiniz.`, done: (t: string) => `Alış saati ${t} olarak değişti.`,
  },
};

export interface SlotTrip { date: string; time: string; from: string; to: string; minutes?: number; km?: number }
type Leg = 'out' | 'back';
interface Offer { leg: Leg; date: string; time: string; free: string }

const kept = (): string[] => { try { return JSON.parse(sessionStorage.getItem(KEPT) || '[]'); } catch { return []; } };
const idOf = (o: Offer) => `${o.leg}|${o.date}|${o.time}`;

export default function SlotOffer({ locale, out, back, passengers, onPick }: { locale: string; out: SlotTrip; back?: SlotTrip; passengers: number; onPick: (leg: Leg, time: string) => void }) {
  const t = TEXT[locale as keyof typeof TEXT] || TEXT.de;
  const question = JSON.stringify({ out, back, passengers });
  const [found, setFound] = useState<{ question: string; offers: Offer[]; preview: boolean } | null>(null);
  const [picked, setPicked] = useState<{ leg: Leg; date: string; time: string } | null>(null);

  useEffect(() => {
    let gone = false;
    // einen Takt später: beim allerersten Aufruf legt VisitorTracker die Besucher-ID im selben Durchgang an
    const start = setTimeout(() => {
      let visitor: string | null = null, admin: string | null = null;
      try { visitor = localStorage.getItem('mt_visitor_id'); admin = localStorage.getItem('admin_token'); } catch { /* ohne Speicher kein Vorschlag */ }
      if (!visitor && !admin) return;
      fetch(`${API_URL}/slots`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(admin && { Authorization: `Bearer ${admin}` }) }, body: JSON.stringify({ ...JSON.parse(question), visitor_id: visitor }) })
        .then(r => (r.ok ? r.json() : null))
        .then(d => { if (!gone && Array.isArray(d?.offers)) setFound({ question, preview: !!d.preview, offers: d.offers.filter((o: Offer) => d.preview || !kept().includes(idOf(o))) }); })
        .catch(() => {});
    }, 0);
    return () => { gone = true; clearTimeout(start); };
  }, [question]);

  const preview = !!found?.preview;
  function answer(o: Offer, choice: 'moved' | 'kept') {
    if (!preview) fetch(`${API_URL}/slots/answer`, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visitor_id: localStorage.getItem('mt_visitor_id'), date: o.date, leg: o.leg, time: o.time, answer: choice }) }).catch(() => {});
    setFound(f => f && { ...f, offers: f.offers.filter(x => x !== o) });
    if (choice === 'moved') { setPicked({ leg: o.leg, date: o.date, time: o.free }); onPick(o.leg, o.free); return; }
    if (!preview) try { sessionStorage.setItem(KEPT, JSON.stringify([...kept(), idOf(o)].slice(-20))); } catch { /* dann eben beim nächsten Laden noch einmal */ }
  }

  const offers = found?.question === question ? found.offers : [];
  const trip = picked?.leg === 'back' ? back : out;
  const changed = picked && trip?.time === picked.time && trip.date === picked.date;
  return (
    <div aria-live="polite">
      {changed && (
        <p className="mt-4 flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm font-semibold text-green-900">
          <Check size={18} className="shrink-0" aria-hidden /> {picked.leg === 'back' && t.back}{t.done(picked.time)}
        </p>
      )}
      {offers.map(o => (
        <div key={idOf(o)} data-slot-offer={o.leg} className="mt-4 flex flex-col gap-4 rounded-xl border border-gold-400 bg-white px-4 py-4 shadow-sm sm:px-5 lg:flex-row lg:items-center">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <Clock size={22} className="mt-0.5 shrink-0 text-primary-800" aria-hidden />
            <div>
              {preview && <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-primary-800"><Eye size={14} className="shrink-0" aria-hidden /> Deneme: bu kutuyu sadece sen görüyorsun.</p>}
              <p className="text-base font-bold leading-snug text-gray-900">{o.leg === 'back' && t.back}{t.full(o.time)} {t.free(o.free)}</p>
              <p className="mt-1 text-sm text-gray-600">{t.still(o.time)}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex lg:shrink-0">
            <button type="button" onClick={() => answer(o, 'moved')} className="min-h-[44px] rounded-lg bg-gold-400 px-2 text-sm font-bold text-primary-800 transition-colors hover:bg-[#f0b92b] sm:px-5">{t.pick(o.free)}</button>
            <button type="button" onClick={() => answer(o, 'kept')} className="min-h-[44px] rounded-lg border border-gray-300 bg-white px-2 text-sm font-semibold text-gray-800 transition-colors hover:bg-gray-50 sm:px-5">{t.keep(o.time)}</button>
          </div>
        </div>
      ))}
    </div>
  );
}
