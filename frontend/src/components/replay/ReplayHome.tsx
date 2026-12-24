'use client';

// Replay sekmesi: yeni ekran veya önceki ekran. Seçim bu tarayıcıda hatırlanır.
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import ReplayBoard from './board/ReplayBoard';

const ReplayTab = dynamic(() => import('../ReplayTab'), { ssr: false });
const KEY = 'replay_view';

export default function ReplayHome({ token, onOpenBooking, onOpenLive }: { token: string; onOpenBooking: (id: number) => void; onOpenLive: () => void }) {
  const [old, setOld] = useState(false);
  useEffect(() => { try { setOld(localStorage.getItem(KEY) === 'classic'); } catch { /* gizli pencere */ } }, []);
  const show = (classic: boolean) => { setOld(classic); try { localStorage.setItem(KEY, classic ? 'classic' : 'new'); } catch { /* gizli pencere */ } };
  if (!old) return <ReplayBoard token={token} onOpenBooking={onOpenBooking} onOpenLive={onOpenLive} onOldView={() => show(true)} />;
  return (
    <div className="space-y-3">
      <button type="button" onClick={() => show(false)} className="min-h-[40px] rounded-lg bg-primary-600 px-4 text-sm font-semibold text-white hover:bg-primary-700">Yeni görünüme dön</button>
      <ReplayTab token={token} />
    </div>
  );
}
