'use client';

// Replay → Ayarlar: kayıt, saklama, derin analiz, etiketler, depolama, elle temizlik, kısayollar.
import { ReactNode, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import api from '@/lib/api';
import { BTN } from '../../dispo/parts';
import { fmtBytes, type RecSettings, type Stats } from '../lib';
import { Board, devices, num, TagDef, TAG_DOT } from './model';
import { KeyList } from './Cinema';
import { CARD, FOCUS, Switch } from './ui';

type Conf = RecSettings & { analyze?: number };
const Row = ({ title, desc, children }: { title: string; desc: string; children: ReactNode }) => <div className="flex items-center justify-between gap-4 py-3"><div className="min-w-0"><p className="text-sm font-semibold text-gray-900">{title}</p><p className="text-sm text-gray-600">{desc}</p></div><div className="shrink-0">{children}</div></div>;
const Panel = ({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) => <section aria-label={title} className={cn(CARD, 'p-4 sm:p-5')}><h2 className="text-base font-bold text-gray-900">{title}</h2>{hint && <p className="text-sm text-gray-600">{hint}</p>}{children}</section>;
const select = 'min-h-[40px] rounded-lg border border-gray-300 bg-white px-2 text-sm font-semibold text-gray-800 focus:border-primary-500 focus:outline-none';

export default function Settings({ board, say, onOwn, onTags, onReload }: { onOwn: (visitor: string, on: boolean) => void; board: Board; say: (tone: 'good' | 'bad' | 'info', text: string) => void; onTags: (t: TagDef[]) => void; onReload: () => void }) {
  const [s, setS] = useState<Conf | null>(null), [failed, setFailed] = useState(false), [stats, setStats] = useState<Stats | null>(null), [ask, setAsk] = useState<number | 'all' | null>(null), [busy, setBusy] = useState(false);
  const loadStats = () => api.get('/admin/recordings/stats', { params: { days: 30 }, timeout: 60_000 }).then(r => setStats(r.data)).catch(() => undefined);
  useEffect(() => { api.get('/admin/recordings/settings').then(r => setS(r.data)).catch(() => setFailed(true)); void loadStats(); }, []);
  const save = async (patch: Partial<Conf>) => {
    if (!s) return;
    const old = s;
    setS({ ...s, ...patch });
    try { setS((await api.put('/admin/recordings/settings', patch)).data); say('good', 'Ayar kaydedildi'); } catch { setS(old); say('bad', 'Kaydedilemedi, eski ayar geri kondu'); }
  };
  const clean = async (what: number | 'all') => {
    setBusy(true);
    try { const { data } = await api.delete('/admin/recordings/bulk', { data: what === 'all' ? { all: true } : { older_than_days: what }, timeout: 90_000 }); setAsk(null); say('good', data.continuing ? 'Silme arka planda sürüyor, birkaç dakika sonra yenile' : 'Eski kayıtlar silindi'); void loadStats(); onReload(); } catch { say('bad', 'Silinemedi, tekrar dene'); } finally { setBusy(false); }
  };
  const daily = (stats?.daily || []).slice().reverse(), max = Math.max(1, ...daily.map(d => Number(d.bytes) || 0)), avg = daily.length ? daily.reduce((n, d) => n + (Number(d.bytes) || 0), 0) / daily.length : 0;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <Panel title="Kayıt">
          {failed && <p className="mt-2 text-sm text-red-800">Ayarlar yüklenemedi, sayfayı yenile.</p>}{!s && !failed && <p className="mt-2 text-sm text-gray-600">Yükleniyor</p>}
          {s && <div className="divide-y divide-gray-100">
            <Row title="Ziyaretçileri kaydet" desc="Kapalıyken yeni kayıt alınmaz. Mevcut kayıtlar durur."><Switch on={!!s.enabled} label="Ziyaretçileri kaydet" onChange={v => void save({ enabled: v ? 1 : 0 })} /></Row>
            <Row title={`Ziyaretlerin %${s.sample_pct} kadarı kaydedilir`} desc="Yer kazanmak için düşürebilirsin. Bir ziyaret ya tam kaydedilir ya hiç."><input type="range" min={5} max={100} step={5} value={s.sample_pct} disabled={!s.enabled} aria-label="Kaydedilen ziyaret yüzdesi" onChange={e => setS({ ...s, sample_pct: Number(e.target.value) })} onPointerUp={e => void save({ sample_pct: Number(e.currentTarget.value) })} onKeyUp={e => void save({ sample_pct: Number(e.currentTarget.value) })} className="w-36 accent-primary-600" /></Row>
            <Row title="Tıklama analizi" desc={`Site tepki vermeyen düğmeleri ve gerçek aktif süreyi arka planda bulur.${s.analyze && board.analysis.pending ? ` Sırada ${num(board.analysis.pending)} kayıt var.` : ''}`}><Switch on={!!s.analyze} label="Tıklama analizi" onChange={v => void save({ analyze: v ? 1 : 0 })} /></Row>
            <Row title="Eski kayıtları kendiliğinden sil" desc="Her 6 saatte bir kontrol edilir."><select value={s.retention_days} aria-label="Otomatik silme" onChange={e => void save({ retention_days: Number(e.target.value) })} className={select}><option value={0}>Kapalı, hepsini sakla</option>{[14, 30, 60, 90, 180].map(d => <option key={d} value={d}>{d} günden eski</option>)}{![0, 14, 30, 60, 90, 180].includes(s.retention_days) && <option value={s.retention_days}>{s.retention_days} günden eski</option>}</select></Row>
            <Row title="Yıldızlı kayıtlar kalsın" desc="Otomatik silme yıldızlılara dokunmaz."><Switch on={!!s.keep_starred} disabled={!s.retention_days} label="Yıldızlı kayıtlar kalsın" onChange={v => void save({ keep_starred: v ? 1 : 0 })} /></Row>
            <Row title="Rezervasyonla biten kayıtlar kalsın" desc="Otomatik silme bunlara dokunmaz."><Switch on={!!s.keep_booked} disabled={!s.retention_days} label="Rezervasyonla biten kayıtlar kalsın" onChange={v => void save({ keep_booked: v ? 1 : 0 })} /></Row>
          </div>}
          <p className="mt-3 flex items-start gap-2 rounded-xl bg-gray-50 p-3 text-sm text-gray-700"><ShieldCheck size={16} className="mt-0.5 shrink-0 text-emerald-700" aria-hidden />Şifre ve kart alanları maskelenir, diğer form alanları kayda girer. Admin sayfaları kaydedilmez.</p>
        </Panel>
        <Panel title="Bizim cihazlarımız" hint="«Bizim» dediğin cihazların kayıtları listede ve sayılarda yer almaz.">
          <ul className="mt-2 divide-y divide-gray-100">{devices(board.rows).map(d => <li key={d.visitor} className="flex items-center justify-between gap-3 py-2 text-sm"><span className="min-w-0"><span className="block truncate font-semibold text-gray-900">{d.name}</span><span className="text-gray-600">{num(d.visits)} ziyaret, bu dönemde {num(d.recorded)} kayıt{d.booked ? ', rezervasyon yaptı' : ''}</span></span><button type="button" onClick={() => onOwn(d.visitor, !d.own)} className={cn(d.own ? BTN.plain : BTN.main, 'shrink-0 whitespace-nowrap')}>{d.own ? 'Yeniden say' : 'Bizim, sayma'}</button></li>)}{!devices(board.rows).length && <li className="py-3 text-sm text-gray-600">20 ziyaretten fazla gelen cihaz yok. Oynatıcıdan da işaretleyebilirsin.</li>}</ul>
        </Panel>
        <Tags tags={board.tags} used={board.rows} say={say} onTags={onTags} />
      </div>
      <div className="space-y-4">
        <Panel title="Depolama" hint={stats ? `Toplam ${fmtBytes(Number(stats.total_bytes) || 0)}, ${num(Number(stats.sessions) || 0)} kayıt` : 'Yükleniyor'}>
          <div className="mt-3 flex h-28 items-end gap-[3px]">{daily.map(d => <span key={d.day} title={`${new Date(d.day).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}: ${d.sessions} kayıt, ${fmtBytes(Number(d.bytes))}`} className="flex h-full flex-1 items-end rounded hover:bg-gray-50"><i className="w-full rounded-t bg-primary-600" style={{ height: `${Math.max(2, ((Number(d.bytes) || 0) / max) * 100)}%` }} /></span>)}{stats && !daily.length && <p className="m-auto text-sm text-gray-600">Son 30 günde yeni kayıt yok</p>}</div>
          <dl className="mt-3 grid grid-cols-3 gap-2 text-center">{([['Günlük ortalama', stats ? fmtBytes(avg) : '–'], ['Aylık tahmin', stats ? fmtBytes(avg * 30) : '–'], ['Kayıt başına', stats?.sessions ? fmtBytes((Number(stats.total_bytes) || 0) / stats.sessions) : '–']] as const).map(([k, v]) => <div key={k} className="rounded-lg bg-gray-50 px-1 py-2"><dd className="text-sm font-bold tabular-nums text-gray-900">{v}</dd><dt className="text-xs text-gray-600">{k}</dt></div>)}</dl>
        </Panel>
        <Panel title="Elle temizlik" hint="Yıldızlı kayıtlar kalır. Rezervasyonlara dokunulmaz.">
          <div className="mt-3 flex flex-wrap gap-2">{[7, 14, 30].map(d => <button key={d} type="button" onClick={() => setAsk(d)} aria-pressed={ask === d} className={BTN.warn}><Trash2 size={15} aria-hidden />Son {d} gün kalsın</button>)}<button type="button" onClick={() => setAsk('all')} aria-pressed={ask === 'all'} className={cn(BTN.plain, 'border-red-300 text-red-800 hover:bg-red-50')}><Trash2 size={15} aria-hidden />Hepsini sil</button></div>
          {ask !== null && <div role="alertdialog" aria-label="Silme onayı" className="mt-3 rounded-xl bg-red-50 p-3 ring-1 ring-red-200"><p className="text-sm font-semibold text-red-900">{ask === 'all' ? `Yıldızlılar dahil bütün kayıtlar${stats ? ` (${num(Number(stats.sessions))})` : ''} silinsin mi?` : `${ask} günden eski kayıtlar silinsin mi?`}</p><p className="text-sm text-red-900">Bu geri alınamaz.</p><div className="mt-2 flex gap-2"><button type="button" disabled={busy} onClick={() => void clean(ask)} className={cn(BTN.main, 'bg-red-700 hover:bg-red-800')}>{busy ? 'Siliniyor' : 'Evet, sil'}</button><button type="button" autoFocus disabled={busy} onClick={() => setAsk(null)} className={BTN.plain}>Vazgeç</button></div></div>}
        </Panel>
        <Panel title="Klavye kısayolları" hint="Listede: J / K satır, Enter izle, X seç, / arama."><div className="mt-3"><KeyList /></div></Panel>
      </div>
    </div>
  );
}

function Tags({ tags, used, say, onTags }: { tags: TagDef[]; used: Board['rows']; say: (tone: 'good' | 'bad', text: string) => void; onTags: (t: TagDef[]) => void }) {
  const [list, setList] = useState(tags), [busy, setBusy] = useState(false), dirty = JSON.stringify(list) !== JSON.stringify(tags);
  useEffect(() => { setList(tags); }, [tags]);
  const set = (i: number, p: Partial<TagDef>) => setList(l => l.map((t, k) => (k === i ? { ...t, ...p } : t))), move = (i: number, d: number) => setList(l => { const n = [...l], [x] = n.splice(i, 1); n.splice(i + d, 0, x); return n; });
  const gone = tags.filter(t => !list.some(x => x.id === t.id)).map(t => ({ t, n: used.filter(r => r.tags.includes(t.id)).length })).filter(x => x.n);
  const save = async () => { setBusy(true); try { const { data } = await api.put('/admin/replay/tag-defs', { tags: list }); onTags(data.tags); say('good', 'Etiketler kaydedildi'); } catch { say('bad', 'Etiketler kaydedilemedi'); } finally { setBusy(false); } };
  return (
    <Panel title="Etiketler" hint="Oynatıcıda 1–9 tuşlarıyla basılır, sıra tuş numarasıdır.">
      <fieldset disabled={busy} className="min-w-0">
      <ol className="mt-3 space-y-1.5">{list.map((t, i) => (
        <li key={t.id || `n${i}`} className="flex items-center gap-1.5"><kbd className="w-6 shrink-0 text-center text-sm font-bold text-gray-600">{i + 1}</kbd>
          <input value={t.label} maxLength={40} aria-label={`${i + 1}. etiketin adı`} onChange={e => set(i, { label: e.target.value })} className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-gray-300 px-2.5 text-sm focus:border-primary-500 focus:outline-none" />
          <span className="flex shrink-0 gap-0.5 max-sm:hidden" role="group" aria-label="Renk">{Object.entries(TAG_DOT).map(([c, hex]) => <button key={c} type="button" onClick={() => set(i, { color: c })} aria-label={c} aria-pressed={t.color === c} className={cn('grid h-7 w-6 place-items-center rounded', FOCUS)}><i className={cn('h-4 w-4 rounded-full', t.color === c && 'ring-2 ring-primary-800 ring-offset-2')} style={{ background: hex }} /></button>)}</span>
          <button type="button" disabled={!i} onClick={() => move(i, -1)} aria-label="Yukarı" className={cn('rounded p-1.5 text-gray-600 hover:bg-gray-100 disabled:opacity-30', FOCUS)}><ArrowUp size={14} /></button><button type="button" disabled={i === list.length - 1} onClick={() => move(i, 1)} aria-label="Aşağı" className={cn('rounded p-1.5 text-gray-600 hover:bg-gray-100 disabled:opacity-30', FOCUS)}><ArrowDown size={14} /></button><button type="button" onClick={() => setList(l => l.filter((_, k) => k !== i))} aria-label={`${t.label} etiketini sil`} className={cn('rounded p-1.5 text-gray-600 hover:bg-red-50 hover:text-red-700', FOCUS)}><Trash2 size={14} /></button></li>))}</ol>
      {gone.length > 0 && <p className="mt-2 text-sm text-amber-900">{gone.map(g => `«${g.t.label}» ${g.n} kayıttan`).join(', ')} da silinecek.</p>}
      <div className="mt-3 flex flex-wrap gap-2"><button type="button" disabled={list.length >= 9} onClick={() => setList(l => [...l, { id: 0, label: '', color: 'gray' }])} className={BTN.plain}><Plus size={15} aria-hidden />Etiket ekle</button>{dirty && <><button type="button" disabled={busy || list.some(t => !t.label.trim())} onClick={() => void save()} className={BTN.main}>{busy ? 'Kaydediliyor' : 'Kaydet'}</button><button type="button" onClick={() => setList(tags)} className={cn('min-h-[40px] rounded-lg px-3 text-sm font-semibold text-gray-700 hover:bg-gray-100', FOCUS)}>Vazgeç</button></>}</div>
      </fieldset>
    </Panel>
  );
}
