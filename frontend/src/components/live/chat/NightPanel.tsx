'use client';

// Assistent (nachts und wenn tagsüber niemand frei ist): ein- und ausschalten, Zeiten und Grenzen, Bericht der Nacht und ein Probegespräch, das niemand sonst sieht.
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { MapPin, RotateCcw, Send, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { LiveAssistState } from '../../LiveAssistAdmin';
import { FOCUS, Segmented, Tag } from '../../bookings/parts';
import { BTN } from '../../dispo/parts';
import { clock, dayOf, flag, spot } from '../board/model';
import type { TripCard } from './replies';
import type { Chats } from './useChats';

type Kind = 'answer' | 'urgent' | 'human' | 'error' | 'limit';
export type NightReply = { kind: Kind; body: string; tr: string; note: string; trip: TripCard | null; usd: number };
export type NightRow = NightReply & { id: number; session_id: string; mode: 'trial' | 'live'; sent_id: number | null; at: string; question: string | null; city: string | null; country: string | null; booking: string | null; shift: Shift };
type Shift = 'night' | 'day';
export type NightReport = { duty: { shift: Shift; mode: 'trial' | 'live'; instant: boolean } | null; usd: number; rows: NightRow[] };
type Mode = 'off' | 'trial' | 'live';
type Turn = { from: 'visitor' | 'agent'; text: string; reply?: NightReply };

const KIND: Record<Kind, [string, 'good' | 'bad' | 'warn' | 'quiet']> = { answer: ['Cevaplandı', 'good'], urgent: ['Acil yolculuk', 'bad'], human: ['Seni bekliyor', 'warn'], error: ['Yapay zekâ cevap veremedi', 'bad'], limit: ['Sınır doldu', 'warn'] };
const MODE: Record<Mode, string> = { off: 'Kapalı, cevap vermez.', trial: 'Deneme: cevabı yazar ama müşteriye göndermez, sen burada okursun.', live: 'Açık: müşteriye kendisi cevap verir ve yapay zekâ olduğunu söyler. Sen yazınca o sohbette bir saat susar.' };
const SHIFT: Record<Shift, string> = { night: 'Gece', day: 'Gündüz' };
const TELL = [['alert', 'Acil yolculuk', 'Yolculuk çok yakın, müşteriden aramasını ister'], ['human', 'Asistanın çözemediği konu', 'Müşteri senden cevap bekliyor'], ['answer', 'Asistanın cevapladığı her soru', 'Müşterinin sorusu ve asistanın cevabı']] as const;
const FIELD = 'h-10 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-primary-600 focus:outline-none focus:ring-1 focus:ring-primary-600';
const cents = (usd: number) => (usd <= 0 ? '0 cent' : usd < 0.01 ? '1 centten az' : usd < 1 ? `${Math.round(usd * 100)} cent` : `${usd.toFixed(2).replace('.', ',')} $`);

function Card({ t }: { t: TripCard }) {
  return <p className="mt-1.5 rounded-lg bg-gray-100 px-2.5 py-1.5 text-sm text-gray-900"><span className="flex items-center gap-1.5 font-bold"><MapPin size={14} aria-hidden />Yolculuk kartı</span>{spot(t.pickup)} → {spot(t.dropoff)}, {t.date.split('-').reverse().join('.')} {t.time}, {t.passengers} kişi</p>;
}
const Turkish = ({ r }: { r: NightReply }) => (r.tr && r.tr !== r.body ? <p className="mt-1 text-sm text-gray-700"><span className="font-semibold">Türkçesi:</span> {r.tr}</p> : null);

export default function NightPanel({ la, chats, today, say, onOpen, onClose }: { la: LiveAssistState; chats: Chats; today: string; say: (tone: 'good' | 'bad' | 'info', text: string) => void; onOpen: (id: string) => void; onClose: () => void }) {
  const [tab, setTab] = useState<'report' | 'try' | 'set'>('report'), [days, setDays] = useState(1), [report, setReport] = useState<NightReport | null>(null), [failed, setFailed] = useState(false), [sure, setSure] = useState<Shift | null>(null), [part, setPart] = useState<Shift>('day');
  const [talk, setTalk] = useState<Turn[]>([]), [text, setText] = useState(''), [busy, setBusy] = useState(false), end = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null);
  const s = la.settings, mode: Record<Shift, Mode> = { night: (s?.night_mode || 'off') as Mode, day: (s?.day_mode || 'off') as Mode }, anyOn = mode.night !== 'off' || mode.day !== 'off', wait = Number(s?.day_wait || 0), load = useRef(chats.night), close = useRef(onClose);
  load.current = chats.night; close.current = onClose;
  useEffect(() => { box.current?.focus(); const f = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close.current(); } }; window.addEventListener('keydown', f, true); return () => window.removeEventListener('keydown', f, true); }, []);
  const fetchReport = useCallback(() => { setFailed(false); load.current(days).then(setReport).catch(() => setFailed(true)); }, [days]);
  useEffect(() => { if (tab !== 'report') return; setReport(null); fetchReport(); const t = setInterval(fetchReport, 20_000); return () => clearInterval(t); }, [tab, fetchReport]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [talk, busy]);

  const save = async (o: Record<string, string>, ok = 'Kaydedildi.') => { const e = await la.save(o); say(e ? 'bad' : 'good', e || ok); };
  const pick = (k: Shift, m: Mode) => { setSure(null); if (m === mode[k]) return; if (m === 'live') { setSure(k); return; } void save({ [`${k}_mode`]: m }, m === 'off' ? `${SHIFT[k]} asistanı kapatıldı.` : `${SHIFT[k]} asistanı deneme modunda.`); };
  const ask = async (e: FormEvent) => {
    e.preventDefault();
    const q = text.trim();
    if (!q || busy) return;
    const next: Turn[] = [...talk, { from: 'visitor', text: q }];
    setTalk(next); setText(''); setBusy(true);
    try { const r = await chats.nightTry(next.map(t => ({ from: t.from, text: t.text, trip: t.reply?.trip })), part); setTalk([...next, { from: 'agent', text: r.body, reply: r }]); }
    catch (err) { setTalk(talk); setText(q); say('bad', err instanceof Error ? err.message : 'Cevap alınamadı'); } finally { setBusy(false); }
  };

  const rows = report?.rows || [], people = new Set(rows.map(r => r.session_id)).size, need = new Set(rows.filter(r => r.kind !== 'answer').map(r => r.session_id)).size, booked = new Set(rows.map(r => r.booking).filter(Boolean)).size;
  const Stat = ({ n, l }: { n: string | number; l: string }) => <div className="rounded-xl bg-gray-50 px-3 py-2"><p className="text-lg font-bold tabular-nums text-gray-900">{n}</p><p className="text-sm text-gray-600">{l}</p></div>;
  const Num = ({ k, l, min, max }: { k: string; l: string; min: number; max: number }) => <label className="flex items-center justify-between gap-3 text-sm text-gray-900">{l}<input key={s?.[k]} type="number" min={min} max={max} defaultValue={s?.[k]} onBlur={e => { if (e.target.value !== s?.[k]) void save({ [k]: e.target.value }); }} className={cn(FIELD, 'w-24 tabular-nums')} /></label>;
  const Time = ({ k, l }: { k: string; l: string }) => <label className="block text-sm font-semibold text-gray-900">{l}<input key={s?.[k]} type="time" defaultValue={s?.[k]} onBlur={e => { if (e.target.value && e.target.value !== s?.[k]) void save({ [k]: e.target.value }); }} className={cn(FIELD, 'mt-1 block w-32 font-normal tabular-nums')} /></label>;

  return (
    <div className="fixed inset-0 z-[44] flex items-stretch justify-center bg-gray-900/50 sm:items-center sm:p-6" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Yapay zekâ asistanı" className="flex w-full max-w-2xl flex-col overflow-hidden bg-white outline-none sm:h-[min(760px,90vh)] sm:rounded-2xl">
        <header className="flex items-start gap-3 border-b border-gray-200 px-4 py-3">
          <div className="mr-auto min-w-0"><h2 className="text-lg font-bold text-gray-900">Yapay zekâ asistanı</h2><p className="text-sm text-gray-600">Sen uyurken ya da meşgulken müşterinin sorularını cevaplar.</p></div>
          <button type="button" onClick={onClose} aria-label="Kapat" className={BTN.icon}><X size={17} /></button>
        </header>
        <div className="space-y-2 border-b border-gray-200 px-4 py-3">
          {(['night', 'day'] as const).map(k => <div key={k} className="grid gap-x-3 gap-y-1 sm:grid-cols-[110px_auto_minmax(0,1fr)] sm:items-center">
            <p className="text-sm font-bold text-gray-900">{SHIFT[k]}<span className="block text-xs font-normal text-gray-600">{k === 'night' ? `${s?.night_from}–${s?.night_to}` : wait ? `Meşgulken hemen, yoksa ${wait} dk sonra` : 'Yalnızca meşgulken'}</span></p>
            <Segmented label={`${SHIFT[k]} çalışma şekli`} value={mode[k]} onChange={m => pick(k, m)} options={[['off', 'Kapalı'], ['trial', 'Deneme'], ['live', 'Açık']]} />
            <p className="text-sm text-gray-700">{MODE[mode[k]]}</p>
          </div>)}
          {sure && mode[sure] !== 'live' && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900"><span className="mr-auto">{SHIFT[sure]} müşterilere sana sormadan cevap verecek. Açılsın mı?</span><button type="button" onClick={() => { const k = sure; setSure(null); void save({ [`${k}_mode`]: 'live' }, `${SHIFT[k]} asistanı açıldı.`); }} className={BTN.main}>Aç</button><button type="button" onClick={() => setSure(null)} className={BTN.plain}>Vazgeç</button></div>}
          {anyOn && s?.enabled !== '1' && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">Canlı Asistan kapalı olduğu için asistan da çalışmaz.</p>}
          {anyOn && /^(no_key|bad_key|no_credit)$/.test(chats.ai) && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">Claude anahtarı ya da bakiyesi hazır değil, asistan cevap veremez.</p>}
        </div>
        <div className="px-4 pt-3"><Segmented label="Bölüm" value={tab} onChange={setTab} options={[['report', 'Rapor'], ['try', 'Kendin dene'], ['set', 'Ayarlar']]} /></div>

        {tab === 'report' && <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div className="mb-3 flex items-center justify-between gap-2"><p className="text-sm text-gray-700">{!report ? '' : !report.duty ? 'Şu an çalışmıyor' : `${report.duty.instant ? 'Şu an hemen cevaplıyor' : `Şu an ${wait} dakika seni bekliyor, sonra cevaplıyor`}${report.duty.mode === 'trial' ? ' (deneme)' : ''}`}</p><select aria-label="Zaman aralığı" value={days} onChange={e => setDays(Number(e.target.value))} className={FIELD}><option value={1}>Son 24 saat</option><option value={7}>Son 7 gün</option><option value={30}>Son 30 gün</option></select></div>
          {failed ? <p className="py-6 text-center text-sm text-red-700">Rapor yüklenemedi. <button type="button" onClick={fetchReport} className="font-semibold underline">Tekrar dene</button></p> : !report ? <p className="py-6 text-center text-sm text-gray-600">Yükleniyor</p> : <>
            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4"><Stat n={people} l="Müşteri" /><Stat n={need} l="Seni bekleyen" /><Stat n={booked} l="Sonradan rezervasyon" /><Stat n={cents(report.usd)} l="Yapay zekâ masrafı" /></div>
            {!rows.length && <p className="py-6 text-center text-sm text-gray-600">Bu aralıkta asistanın cevapladığı mesaj yok. Nasıl cevap verdiğini “Kendin dene” bölümünde görebilirsin.</p>}
            <ul className="space-y-3">{rows.map(r => (
              <li key={r.id} className="rounded-xl p-3 ring-1 ring-gray-200">
                <div className="flex flex-wrap items-center gap-2"><b className="text-sm text-gray-900">{flag(r.country)} {r.city || 'Konum bilinmiyor'}</b><span className="text-xs tabular-nums text-gray-600">{new Date(r.at).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }) === today ? '' : `${dayOf(new Date(r.at).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }), { day: 'numeric', month: 'short' })} `}{clock(r.at)}</span><Tag tone={KIND[r.kind][1]}>{KIND[r.kind][0]}</Tag><Tag tone="quiet">{SHIFT[r.shift]}</Tag>{!r.sent_id && <Tag tone="quiet">Gönderilmedi</Tag>}{r.booking && <Tag tone="good">Rezervasyon {r.booking}</Tag>}<button type="button" onClick={() => onOpen(r.session_id)} className={cn('ml-auto min-h-[36px] text-sm font-semibold text-primary-700 underline', FOCUS)}>Sohbeti aç</button></div>
                {r.note && <p className="mt-1 text-sm font-semibold text-gray-900">{r.note}</p>}
                <p className="mt-2 whitespace-pre-line break-words text-sm text-gray-700"><span className="font-semibold">Müşteri:</span> {r.question || 'Resim gönderdi'}</p>
                <p className="mt-1 whitespace-pre-line break-words text-sm text-gray-900"><span className="font-semibold">Asistan:</span> {r.body}</p>
                <Turkish r={r} />{r.trip && <Card t={r.trip} />}
              </li>))}</ul>
          </>}
        </div>}

        {tab === 'try' && <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-3">
            <Segmented label="Hangi durumda" value={part} onChange={v => { setPart(v); setTalk([]); }} options={[['day', 'Gündüz, meşgulken'], ['night', 'Gece']]} />
            {!talk.length && <p className="text-sm text-gray-700">Müşteri gibi yaz, asistanın vereceği cevabı gör. Kimseye bir şey gitmez, rezervasyon oluşmaz. Her deneme birkaç cent harcar.</p>}
            {talk.map((t, i) => t.from === 'visitor' ? <p key={i} className="ml-auto w-fit max-w-[85%] whitespace-pre-line break-words rounded-2xl rounded-br-md bg-primary-600 px-3.5 py-2 text-sm text-white">{t.text}</p> : (
              <div key={i} className="max-w-[90%]"><div className="rounded-2xl rounded-bl-md bg-white px-3.5 py-2 text-sm text-gray-900 ring-1 ring-gray-200"><p className="whitespace-pre-line break-words">{t.text}</p>{t.reply?.trip && <Card t={t.reply.trip} />}</div>
                {t.reply && <><Turkish r={t.reply} /><p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-600"><Tag tone={KIND[t.reply.kind][1]}>{KIND[t.reply.kind][0]}</Tag>{t.reply.note}<span className="tabular-nums">{cents(t.reply.usd)}</span></p></>}</div>))}
            {busy && <p role="status" className="text-sm text-gray-600">Asistan yazıyor</p>}<div ref={end} />
          </div>
          <form onSubmit={ask} className="flex items-center gap-2 border-t border-gray-200 p-3">
            {talk.length > 0 && <button type="button" onClick={() => setTalk([])} disabled={busy} aria-label="Baştan başla" title="Baştan başla" className={BTN.icon}><RotateCcw size={16} /></button>}
            <input value={text} onChange={e => setText(e.target.value)} maxLength={1000} placeholder="Müşterinin mesajı" aria-label="Müşterinin mesajı" className={cn(FIELD, 'min-w-0 flex-1 max-sm:text-base')} />
            <button type="submit" disabled={busy || !text.trim()} className={BTN.main}><Send size={15} aria-hidden />Sor</button>
          </form>
        </div>}

        {tab === 'set' && <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4">
          <div className="space-y-3"><h3 className="text-sm font-bold text-gray-900">Gece</h3><div className="flex flex-wrap gap-4">{Time({ k: 'night_from', l: 'Başlangıç' })}{Time({ k: 'night_to', l: 'Bitiş' })}</div>
            <p className="text-sm text-gray-700">Bitişten sonraki bir buçuk saate kadar olan yolculuklar acil sayılır: asistan kart göndermez, müşteriden aramasını ister.</p></div>
          <div className="space-y-3"><h3 className="text-sm font-bold text-gray-900">Gündüz</h3>
            <label className="flex items-center justify-between gap-3 text-sm text-gray-900">Cevap vermezsem devreye girsin<select value={s?.day_wait} disabled={!s} onChange={e => void save({ day_wait: e.target.value })} className={cn(FIELD, 'w-40')}>{[0, 1, 2, 3, 5, 10, wait].filter((n, i, a) => a.indexOf(n) === i).sort((a, b) => a - b).map(n => <option key={n} value={n}>{n ? `${n} dakika sonra` : 'Hayır'}</option>)}</select></label>
            {Num({ k: 'day_rush_hours', l: 'Kaç saat içindeki yolculuk acil sayılsın', min: 1, max: 12 })}
            <p className="text-sm text-gray-700">“Meşgulüm” düğmesine basınca beklemeden cevaplar. Live sayfası kapalıyken ve meşgul değilken yeni müşteri yine WhatsApp ve geri arama seçeneklerini görür.</p></div>
          <div className="space-y-3"><h3 className="text-sm font-bold text-gray-900">Haber verme</h3>
            <table className="w-full text-sm"><thead><tr className="text-gray-600"><th className="pb-1 text-left font-normal">Asistan devredeyken</th><th className="w-20 pb-1 font-normal">E-posta</th><th className="w-20 pb-1 font-normal">WhatsApp</th></tr></thead>
              <tbody className="divide-y divide-gray-200">{TELL.map(([key, l, t]) => <tr key={key}><td className="py-2 pr-2"><span className="block font-semibold text-gray-900">{l}</span><span className="block text-gray-600">{t}</span></td>{(['email', 'whatsapp'] as const).map(c => { const k = `night_${key}_${c}`; return <td key={c} className="p-0 text-center"><label className="inline-flex h-11 w-11 cursor-pointer items-center justify-center"><input type="checkbox" aria-label={`${l}: ${c === 'email' ? 'E-posta' : 'WhatsApp'}`} checked={s?.[k] === '1'} disabled={!s} onChange={e => void save({ [k]: e.target.checked ? '1' : '0' })} className="h-4 w-4 accent-primary-600" /></label></td>; })}</tr>)}</tbody></table>
            <p className="text-sm text-gray-600">WhatsApp gece de telefonunu çaldırabilir. Asistan devrede değilken gelen sorular için Live sayfasının altındaki Canlı Asistan ayarları geçerlidir.</p></div>
          <div className="space-y-3"><h3 className="text-sm font-bold text-gray-900">Masraf sınırı</h3>{Num({ k: 'night_max_chat', l: 'Bir sohbette en çok cevap', min: 3, max: 50 })}{Num({ k: 'night_max_total', l: 'Bir gecede toplam en çok cevap', min: 10, max: 500 })}{Num({ k: 'day_max_total', l: 'Bir gündüzde toplam en çok cevap', min: 5, max: 500 })}<p className="text-sm text-gray-600">Sınır dolunca müşteriye telefon numarası verilir.</p></div>
        </div>}
      </div>
    </div>
  );
}
