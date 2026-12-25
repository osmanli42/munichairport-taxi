'use client';

// Dispo-Tab: Einstellungen, die für alle Tage gelten.
import { useState } from 'react';
import { CalendarCheck2, CalendarOff, Check, Clock, PlaneLanding } from 'lucide-react';
import type { DispoDay, SlotMode, SlotSettings } from '@/lib/api';
import { cn } from '@/lib/utils';
import { BTN } from './parts';
import { addDays, berlinDate, dayName } from './plan';

const PLAIN = 'Google’ın trafiksiz süresi, iş saatlerinde %5 uzatılmış';
function trafficText(t: DispoDay['traffic']): string {
  if (!t) return `Kapalı. Süreler: ${PLAIN}.`;
  const used = `Bu ay ${t.asks.toLocaleString('de-DE')} / ${t.limit.toLocaleString('de-DE')} sorgu.`;
  if (t.known >= t.total) return `Süreler Google’ın o gün ve saat için normal trafik tahmini. ${used}`;
  return `${t.total} yolun ${t.known} tanesi Google’ın o saat için trafik tahmini, kalanı ${PLAIN}. ${used}${t.asks >= t.limit ? ' Bu ayın ücretsiz sorguları bitti, ayın 1’inde yeniden başlar.' : ''}`;
}

/** Flug-API an/aus mit Zähler. */
function Flights({ flights: { on, quota }, busy, onFlights }: { flights: DispoDay['flights']; busy: boolean; onFlights: (on: boolean) => void }) {
  const reset = quota && new Date(quota.resetAt).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', timeZone: 'Europe/Berlin' });
  return (
    <div className={cn('rounded-lg border px-4 py-3 lg:col-span-3', on ? 'border-emerald-300 bg-emerald-50' : 'border-gray-200 bg-gray-50')}>
      <div className="flex flex-wrap items-center gap-3">
        <PlaneLanding size={20} className={cn('flex-shrink-0', on ? 'text-emerald-700' : 'text-gray-500')} aria-hidden />
        <div className="min-w-0 flex-1 basis-60">
          <h3 className="text-sm font-bold text-gray-900">Uçuş sorgulama {on ? 'açık' : 'kapalı'}</h3>
          <p className="text-xs text-gray-700">{on ? 'Sadece bugünün ve yarının uçuşları sorulur, o da siparişte iniş saati yoksa. Bulunan uçuş bir daha sorulmaz, bulunamayan en çok 2 kez sorulur: bir gün önce ve fahrt günü.' : 'Yeni sorgu yapılmaz. Bilinen iniş saatleri kullanılır, yoksa alış saati geçerli.'}</p>
        </div>
        <button type="button" disabled={busy} onClick={() => onFlights(!on)} className={on ? BTN.plain : BTN.main}>{on ? 'Sorgulamayı kapat' : 'Sorgulamayı aç'}</button>
      </div>
      {quota
        ? <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2 border-t border-gray-900/10 pt-3">
          {([['Dispo’nun sorguları', quota.dispo], ['Dashboard ve şoför takibi', quota.other], ['Sitedeki müşteriler', quota.customer], ['Kalan sorgu', quota.left]] as const).map(([label, n]) => (
            <div key={label}><dt className="text-xs text-gray-600">{label}</dt><dd className="text-lg font-bold tabular-nums text-gray-900">{n.toLocaleString('de-DE')}</dd></div>))}
        </dl>
        : <p className="mt-2 text-xs text-gray-600">Sorgu sayısı ilk sorgudan sonra görünür.</p>}
      {quota && <p className="mt-1 text-xs text-gray-600">{quota.free > 0 ? `Kalanın ${quota.free.toLocaleString('de-DE')} tanesini Dispo kullanabilir, gerisi sitedeki müşterilere ayrılı.` : 'Kalan sorgular sitedeki müşterilere ayrılı, Dispo şu an sormaz.'} Sayaç {reset} günü sıfırlanır.</p>}
    </div>
  );
}

const SLOT_MODES: { mode: SlotMode; label: string; text: string }[] = [
  { mode: 'off', label: 'Kapalı', text: 'Hiçbir şey hesaplanmaz.' },
  { mode: 'trial', label: 'Deneme', text: 'Müşteri bir şey görmez, sadece aşağıda sayılır. Bu tarayıcıda admin girişin açıkken kutuyu sitede sadece sen görürsün, senin aramaların sayılmaz.' },
  { mode: 'on', label: 'Açık', text: 'O saatte 3 aracımız da doluysa müşteriye en yakın boş saat gösterilir. Kendi saatinde kalıp sipariş verebilir.' },
];
function Choices<T extends string | number>({ label, value, options, busy, onPick }: { label: string; value: T; options: { value: T; label: string }[]; busy: boolean; onPick: (value: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">{options.map(o => (
      <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={busy} onClick={() => value !== o.value && onPick(o.value)}
        className={cn('min-h-[40px] rounded-lg border px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', value === o.value ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50')}>{o.label}</button>
    ))}</div>
  );
}
const SOON = 14; // so viele Tage stehen zum Antippen da, spätere über das Datumsfeld
/** Tage, an denen Gästen eine freie Zeit vorgeschlagen wird. */
function SlotDays({ days, busy, onDays }: { days: string[]; busy: boolean; onDays: (days: string[]) => void }) {
  const [later, setLater] = useState('');
  const today = berlinDate(0), last = addDays(today, 365), soon = Array.from({ length: SOON }, (_, i) => addDays(today, i));
  const name = (d: string) => `${d === today ? 'Bugün' : d === soon[1] ? 'Yarın' : dayName(d, { weekday: 'short' })} ${d.slice(8)}.${d.slice(5, 7)}`;
  const canAdd = later >= today && later <= last && !days.includes(later);
  return (
    <div className="space-y-2">
      <div role="group" aria-label="Öneri günleri" className="flex flex-wrap gap-1.5">{[...soon, ...days.filter(d => !soon.includes(d))].map(d => {
        const on = days.includes(d);
        return <button key={d} type="button" aria-pressed={on} disabled={busy} onClick={() => onDays(on ? days.filter(x => x !== d) : [...days, d])}
          className={cn('inline-flex min-h-[40px] items-center gap-1 rounded-lg border px-2.5 text-sm font-semibold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500', on ? 'border-primary-600 bg-primary-600 text-white' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50')}>{on && <Check size={14} aria-hidden />}{name(d)}</button>;
      })}</div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm text-gray-800">Başka gün <input type="date" value={later} min={today} max={last} onChange={e => setLater(e.target.value)} className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-2 text-sm" /></label>
        <button type="button" disabled={busy || !canAdd} onClick={() => { onDays([...days, later]); setLater(''); }} className={BTN.plain}>Ekle</button>
      </div>
      {!days.length && <p className="text-xs font-semibold text-amber-900">Henüz gün seçmedin, müşteriye hiçbir gün önerilmez.</p>}
      <p className="text-xs text-gray-700">Seçmediğin günlerde müşteri bir şey görmez, sadece sayılır.</p>
    </div>
  );
}
/** Freie Zeit auf der Ergebnisseite vorschlagen: aus, Probe oder an; immer oder nur an ausgewählten Tagen. */
function Slots({ slots: { mode, max, always, days, stats }, cars, busy, onSlots }: { slots: DispoDay['slots']; cars: number; busy: boolean; onSlots: (change: Partial<SlotSettings>) => void }) {
  const counts: [string, number][] = [['Dolu saate arama', stats.full], ['Boş saat bulundu', stats.free], ['Saati değiştirdi', stats.moved], ['Kendi saatinde kaldı', stats.kept], ['Sipariş verdi', stats.booked]];
  return (
    <div className={cn('space-y-3 rounded-lg border px-4 py-3 lg:col-span-3', mode === 'on' ? 'border-emerald-300 bg-emerald-50' : 'border-gray-200 bg-gray-50')}>
      <div className="flex flex-wrap items-center gap-3">
        <Clock size={20} className={cn('flex-shrink-0', mode === 'on' ? 'text-emerald-800' : 'text-gray-500')} aria-hidden />
        <div className="min-w-0 flex-1 basis-60">
          <h3 className="text-sm font-bold text-gray-900">Sitede dolu saate boş saat öner</h3>
          <p className="text-xs text-gray-700">{SLOT_MODES.find(m => m.mode === mode)!.text.replace('3 aracımız', `${cars} aracımız`).replace(/^O saatte/, always ? 'O saatte' : 'Seçtiğin günlerde o saatte')}</p>
        </div>
        <Choices label="Boş saat önerisi" value={mode} busy={busy} onPick={m => onSlots({ mode: m })} options={SLOT_MODES.map(m => ({ value: m.mode, label: m.label }))} />
      </div>
      {mode !== 'off' && <>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-sm font-semibold text-gray-900">Hangi günler önerilsin?</span>
          <Choices label="Hangi günler önerilsin" value={always ? 'always' : 'days'} busy={busy} onPick={v => onSlots({ always: v === 'always' })} options={[{ value: 'always', label: 'Her zaman' }, { value: 'days', label: 'Seçtiğim günler' }]} />
        </div>
        {!always && <SlotDays days={days} busy={busy} onDays={d => onSlots({ days: d })} />}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-sm font-semibold text-gray-900">En çok ne kadar kaysın?</span>
          <Choices label="En çok ne kadar kaysın" value={max} busy={busy} onPick={m => onSlots({ max: m })} options={[15, 30, 45, 60].map(m => ({ value: m, label: `${m} dk` }))} />
        </div>
        <p className="text-xs text-gray-700">Havalimanına gidişte daha erken, havalimanından alışta daha geç saat önerilir. Aracı olmayan saate gelen siparişte sana gelen e-posta ve WhatsApp’ta „Partner nötig“ yazar.</p>
        <div className="border-t border-gray-300 pt-3">
          <p className="mb-1 text-xs font-semibold text-gray-900">Son 30 gün</p>
          <dl className="flex flex-wrap gap-x-8 gap-y-2">{counts.map(([label, n]) => <div key={label}><dt className="text-xs text-gray-700">{label}</dt><dd className="text-lg font-bold tabular-nums text-gray-900">{n}</dd></div>)}</dl>
        </div>
      </>}
    </div>
  );
}

export default function DispoSettings({ day, busy, onNames, onVans, onCalendar, onConnect, onShiftMax, onTraffic, onFlights, onSlots }: {
  day: DispoDay; busy: boolean; onNames: (names: string[]) => void; onVans: (vans: boolean[]) => void; onCalendar: (on: boolean) => void; onConnect: (on: boolean) => void; onShiftMax: (minutes: number) => void; onTraffic: (on: boolean) => void; onFlights: (on: boolean) => void; onSlots: (change: Partial<SlotSettings>) => void;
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
      <Slots slots={day.slots} cars={day.cars.length} busy={busy} onSlots={onSlots} />
      <Flights flights={day.flights} busy={busy} onFlights={onFlights} />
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
        <p className="mt-2 text-xs text-gray-600">İki fahrt arasındaki yol doğrudan ölçülür, her fahrta 5 dakika biniş eklenir. Bir şoförün günü 10 saati geçmesin diye fahrtlar mümkünse araçlara bölünür.</p>
        <p className="mt-2 text-xs text-gray-600">Havalimanında müşterinin verdiği alış saati geçerli. Alış, inişten sonra Schengen uçuşunda 20, diğerlerinde 45 dakikadan erkense aradaki fark eklenir.</p>
      </div>
    </section>
  );
}
