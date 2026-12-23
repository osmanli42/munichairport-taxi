'use client';

// Dispo-Tab: Einstellungen, die für alle Tage gelten.
import { CalendarCheck2, CalendarOff } from 'lucide-react';
import type { DispoDay } from '@/lib/api';
import { cn } from '@/lib/utils';
import { BTN } from './parts';

const PLAIN = 'Google’ın trafiksiz süresi, iş saatlerinde %15 uzatılmış';
function trafficText(t: DispoDay['traffic']): string {
  if (!t) return `Kapalı. Süreler: ${PLAIN}.`;
  const used = `Bu ay ${t.asks.toLocaleString('de-DE')} / ${t.limit.toLocaleString('de-DE')} sorgu.`;
  if (t.known >= t.total) return `Süreler Google’ın o gün ve saat için kötü trafik tahmini. Yol açıksa şoför daha erken varır. ${used}`;
  return `${t.total} yolun ${t.known} tanesi Google’ın kötü trafik tahmini, kalanı ${PLAIN}. ${used}${t.asks >= t.limit ? ' Bu ayın ücretsiz sorguları bitti, ayın 1’inde yeniden başlar.' : ''}`;
}

export default function DispoSettings({ day, busy, onNames, onVans, onCalendar, onConnect, onShiftMax, onTraffic }: {
  day: DispoDay; busy: boolean; onNames: (names: string[]) => void; onVans: (vans: boolean[]) => void; onCalendar: (on: boolean) => void; onConnect: (on: boolean) => void; onShiftMax: (minutes: number) => void; onTraffic: (on: boolean) => void;
}) {
  const rename = (i: number, name: string) => {
    if (name.trim() !== day.cars[i]) onNames(day.cars.map((c, k) => (k === i ? name.trim() : c === `Araç ${k + 1}` ? '' : c)));
  };
  return (
    <section id="dispo-settings" aria-label="Dispo ayarları" className="grid grid-cols-1 gap-6 rounded-xl border border-gray-200 bg-white p-4 lg:grid-cols-3">
      <div className={cn('flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 lg:col-span-3', day.connected ? 'border-emerald-300 bg-emerald-50' : 'border-gray-200 bg-gray-50')}>
        {day.connected ? <CalendarCheck2 size={20} className="flex-shrink-0 text-emerald-800" aria-hidden /> : <CalendarOff size={20} className="flex-shrink-0 text-gray-500" aria-hidden />}
        <div className="min-w-0 flex-1 basis-52">
          <h3 className="text-sm font-bold text-gray-900">{day.connected ? 'Google takvimine bağlı' : 'Google takvimine bağlı değil'}</h3>
          <p className="text-xs text-gray-700">{day.connected ? 'Müşteri „Kabul etti“ dersen siparişte ve takvimde de saat değişir. „Geri al“ eski saati geri yazar.'
            : 'Müşteri „Kabul etti“ dersen saat sadece Dispo’da değişir. Sipariş ve takvim aynı kalır, istersen o satırda „Takvime yaz“ dersin.'} Fahrtlar ve şoförler her iki durumda da takvimden okunur.</p>
        </div>
        <button type="button" disabled={busy} onClick={() => onConnect(!day.connected)} className={day.connected ? BTN.plain : BTN.main}>{day.connected ? 'Bağlantıyı kes' : 'Takvime bağla'}</button>
      </div>
      <div>
        <h3 className="mb-2 text-sm font-bold text-gray-900">Araçlar</h3>
        <ul className="space-y-2">{day.cars.map((c, i) => (
          <li key={`${i}-${c}`} className="flex gap-2">
            <input defaultValue={c} maxLength={30} aria-label={`${i + 1}. aracın adı`} onBlur={e => rename(i, e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-gray-300 px-3 text-sm font-semibold text-gray-900" />
            <select aria-label={`${c} hangi fahrtları yapar`} value={day.vans[i] ? 'van' : 'kombi'} disabled={busy} onChange={e => onVans(day.vans.map((v, k) => (k === i ? e.target.value === 'van' : v)))} className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-2 text-sm text-gray-900">
              <option value="van">Van: her fahrt</option><option value="kombi">Kombi: Van işi almaz</option>
            </select>
          </li>
        ))}</ul>
        <label className="mt-3 flex min-h-[40px] cursor-pointer items-center gap-2 text-sm font-semibold text-gray-900"><input type="checkbox" checked={day.byCalendar} disabled={busy} onChange={e => onCalendar(e.target.checked)} className="h-4 w-4 accent-primary-600" /> Takvimdeki şoförü kullan</label>
        <p className="mt-1 text-xs text-gray-600">Takvimde şoför yazıyorsa fahrt onun aracına konur. Araç adına şoförlerini yaz, araya / koy. İki araçta adı geçen şoför hangisi uygunsa onu alır. Burada adı olmayan ve bizim şoförümüz olmayanlar Partner satırına gider.</p>
        <p className="mt-2 text-xs text-gray-600">Dispo’da şoför değiştirirsen takvim ancak sen „Takvime yaz“ deyince değişir.</p>
      </div>
      <div>
        <h3 id="dispo-shift" className="mb-2 text-sm font-bold text-gray-900">Müşteri saati en çok ne kadar kayabilir?</h3>
        <div role="radiogroup" aria-labelledby="dispo-shift" className="flex flex-wrap gap-1.5">{[0, 10, 15, 20, 30].map(m => (
          <button key={m} type="button" role="radio" aria-checked={day.shiftMax === m} disabled={busy} onClick={() => onShiftMax(m)}
            className={cn('min-h-[40px] rounded-lg border px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', day.shiftMax === m ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50')}>{m ? `${m} dk` : 'Kapalı'}</button>
        ))}</div>
        <p className="mt-2 text-xs text-gray-600">Plan, bu kadar öne ya da sona alınca bizde daha çok fahrt kalıyorsa hangi müşteriye sorulacağını gösterir. Uçakla gelenlere ve alışına 90 dakikadan az kalanlara sorulmaz.</p>
      </div>
      <div>
        <h3 className="mb-2 text-sm font-bold text-gray-900">Yol süreleri</h3>
        <label className="flex min-h-[40px] cursor-pointer items-center gap-2 text-sm font-semibold text-gray-900"><input type="checkbox" checked={!!day.traffic} disabled={busy} onChange={e => onTraffic(e.target.checked)} className="h-4 w-4 accent-primary-600" /> Google trafik tahminini kullan</label>
        <p className="mt-1 text-xs text-gray-600">{trafficText(day.traffic)}</p>
        <p className="mt-2 text-xs text-gray-600">İki fahrt arasındaki yol doğrudan ölçülür. Uçakla gelen müşteri için alış saatinden sonra 30 dakika pay var. Bir şoförün günü 10 saati geçmesin diye fahrtlar mümkünse araçlara bölünür.</p>
      </div>
    </section>
  );
}
