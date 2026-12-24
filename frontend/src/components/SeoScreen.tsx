'use client';

// SEO sekmesi: yeni kokpit veya eski görünüm. Seçim bu tarayıcıda hatırlanır.
import { useEffect, useState } from 'react';
import { BTN } from './dispo/parts';
import SeoCockpit from './seo/cockpit/SeoCockpit';
import SeoTab from './SeoTab';

const KEY = 'seo_view';
export default function SeoScreen({ token, onRemindersChange }: { token?: string; onRemindersChange?: () => void }) {
  const [classic, setClassic] = useState<boolean | null>(null);
  useEffect(() => { let v = ''; try { v = localStorage.getItem(KEY) || ''; } catch { /* ignore */ } setClassic(v === 'classic'); }, []);
  const choose = (c: boolean) => { try { localStorage.setItem(KEY, c ? 'classic' : 'new'); } catch { /* ignore */ } setClassic(c); };
  if (classic === null) return null;
  if (!classic) return <SeoCockpit onClassic={() => choose(true)} onRemindersChange={onRemindersChange} />;
  return <><div className="mb-3 flex justify-end"><button type="button" onClick={() => choose(false)} className={BTN.main}>Yeni görünüme geç</button></div><SeoTab token={token} onRemindersChange={onRemindersChange} /></>;
}
