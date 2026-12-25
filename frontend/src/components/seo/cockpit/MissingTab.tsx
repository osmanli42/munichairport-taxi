'use client';

// Site sağlığı → Kayıp adresler: ziyaretçilerin ve Google'ın aradığı ama olmayan adresler, tek tıkla yönlendirme.
import { useMemo, useState } from 'react';
import { ArrowRight, Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { act } from './actions';
import { api, Box, BTN, CARD, Confirm, day, FOCUS, Loading, nf, Nothing, Problem, Spin, Tag, Toggle, useApi, useRun } from './lib';

type Missing = { path: string; visitors: number; engines: number; referrer: string | null; first_seen: string; last_seen: string; ignored: boolean; match: { to: string; sure: boolean } | null };
type Redirect = { from_path: string; to_path: string; hits: number; action_id: number | null; last_hit: string | null; created_at: string };
const INPUT = cn('min-h-[40px] w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900', FOCUS);

export default function MissingTab() {
  const { data: d, error, reload } = useApi<{ enabled: boolean; missing: Missing[]; redirects: Redirect[]; paths: string[] }>('/not-found');
  const { busy, run } = useRun();
  const [more, setMore] = useState(false);
  const [form, setForm] = useState({ from: '', to: '' });
  const [real, other] = useMemo(() => { const l = (d?.missing || []).filter((m) => !m.ignored); return [l.filter((m) => m.match), l.filter((m) => !m.match)]; }, [d]);
  if (!d) return error ? <Problem text={error} retry={reload} /> : <Loading h={420} />;
  const save = (from: string, to: string) => run(from, () => api('/not-found/redirect', 'POST', { from, to }), `${from} artık ${to} sayfasına gidiyor.`);
  const ignore = (m: Missing) => void run(`i${m.path}`, () => api('/not-found/ignore', 'PUT', { path: m.path, on: true }), 'Listeden çıkarıldı.');
  return (
    <div className="space-y-4">
      <datalist id="seo-pages">{d.paths.map((p) => <option key={p} value={p} />)}</datalist>
      <Box title={`Olmayan adresler${real.length ? ` (${real.length})` : ''}`} sub="Birileri bu adresleri açmaya çalıştı, sayfa yok. Doğru sayfaya gönderirsen ziyaretçi ve eski linklerin değeri kaybolmaz.">
        {!real.length ? <Nothing>Şu an yok. Biri olmayan bir adresi açınca burada görünür.</Nothing> : <ul className="divide-y divide-gray-100">{real.map((m) => <MissingRow key={m.path} m={m} paths={d.paths} busy={busy === m.path} onSave={(to) => void save(m.path, to)} onIgnore={() => ignore(m)} />)}</ul>}
        {other.length > 0 && <div className="border-t border-gray-100 px-4 py-3 sm:px-5"><button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="min-h-[36px] text-sm font-semibold text-primary-600 underline">{more ? 'Diğerlerini gizle' : `Siteyle ilgisi görünmeyen ${other.length} adres`}</button>{more && <ul className="mt-2 grid gap-x-6 gap-y-1 text-sm text-gray-700 sm:grid-cols-2">{other.map((m) => <li key={m.path} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate" title={m.path}>{m.path}</span><span className="shrink-0 text-xs tabular-nums text-gray-600">{m.visitors + m.engines} kez</span><button type="button" onClick={() => ignore(m)} aria-label={`${m.path} adresini listeden çıkar`} className={cn('inline-flex h-9 w-9 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100', FOCUS)}><X size={14} /></button></li>)}</ul>}</div>}
      </Box>

      <Box title="Yönlendirmeler" sub="Eski adres kalıcı olarak yeni sayfaya gider (301/308). Google bunu birkaç hafta içinde öğrenir." right={<span className="flex items-center gap-2 text-sm font-semibold text-gray-800">{d.enabled ? 'Açık' : 'Kapalı'}<Toggle on={d.enabled} label="Yönlendirmeler" onChange={(redirects) => void run('sw', () => api('/switches', 'PUT', { redirects }), redirects ? 'Yönlendirmeler açık.' : 'Yönlendirmeler kapalı.')} /></span>}>
        <form onSubmit={(e) => { e.preventDefault(); void save(form.from, form.to).then((r) => r && setForm({ from: '', to: '' })); }} className="flex flex-wrap items-end gap-2 px-4 pb-4 sm:px-5">
          <label className="min-w-[180px] flex-1"><span className="mb-1 block text-sm font-semibold text-gray-800">Eski adres</span><input value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} placeholder="/taxi-freising" className={INPUT} /></label>
          <label className="min-w-[180px] flex-1"><span className="mb-1 block text-sm font-semibold text-gray-800">Yeni sayfa</span><input value={form.to} list="seo-pages" onChange={(e) => setForm({ ...form, to: e.target.value })} placeholder="/blog/…" className={INPUT} /></label>
          <button type="submit" disabled={!form.from.trim() || !form.to.startsWith('/') || busy === form.from} className={BTN.main}>{busy === form.from && form.from ? <Spin on /> : <Plus size={15} aria-hidden />}Ekle</button>
        </form>
        {d.redirects.length > 0 && <ul className={cn('divide-y divide-gray-100 border-t border-gray-100', !d.enabled && 'opacity-60')}>{d.redirects.map((r) => (
          <li key={r.from_path} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5"><div className="min-w-[220px] flex-1"><p className="flex flex-wrap items-center gap-x-2 break-all text-sm font-semibold text-gray-900">{r.from_path}<ArrowRight size={14} className="text-gray-500" aria-label="gider" />{r.to_path}</p><p className="text-xs text-gray-600">{r.hits ? `${nf(r.hits)} kez kullanıldı, son ${day(r.last_hit)}` : `${day(r.created_at)} eklendi, henüz kullanılmadı`}</p></div>
            {r.action_id && <Confirm label="Geri al" question="Bu yönlendirme kaldırılsın mı? Eski adres yeniden hata sayfası gösterir." yes="Evet, kaldır" className={BTN.plain} busy={busy === `r${r.from_path}`} onYes={() => void run(`r${r.from_path}`, () => act(r.action_id!, 'revert'), 'Yönlendirme kaldırıldı.')} />}</li>))}</ul>}
      </Box>
      <p className={cn(CARD, 'px-4 py-3 text-sm text-gray-600 sm:px-5')}>Sadece adres ve sayaç kaydedilir, ziyaretçiye ait bilgi tutulmaz. Güvenlik açığı arayan botların denediği adresler listeye alınmaz.</p>
    </div>
  );
}

function MissingRow({ m, paths, busy, onSave, onIgnore }: { m: Missing; paths: string[]; busy: boolean; onSave: (to: string) => void; onIgnore: () => void }) {
  const [to, setTo] = useState(m.match?.to || '');
  const ok = paths.includes(to);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5">
      <div className="min-w-[200px] flex-1"><p className="break-all text-[15px] font-semibold text-gray-900">{m.path}</p><p className="flex flex-wrap items-center gap-x-2 text-xs text-gray-600">{m.engines > 0 && <Tag tone="warn">{nf(m.engines)} arama motoru</Tag>}{m.visitors > 0 && <span>{nf(m.visitors)} ziyaretçi</span>}<span>son {day(m.last_seen)}</span>{m.referrer && <span className="break-all">link veren: {m.referrer}</span>}</p></div>
      <div className="flex w-full items-center gap-2 sm:w-auto sm:flex-[1.2]"><ArrowRight size={16} className="shrink-0 text-gray-500" aria-hidden /><input value={to} list="seo-pages" onChange={(e) => setTo(e.target.value)} aria-label={`${m.path} için yeni sayfa`} className={INPUT} /><button type="button" disabled={!ok || busy} onClick={() => onSave(to)} className={cn(BTN.main, 'shrink-0')}><Spin on={busy} />Yönlendir</button><button type="button" onClick={onIgnore} aria-label={`${m.path} adresini listeden çıkar`} title="Listeden çıkar" className={cn(BTN.icon, 'shrink-0')}><X size={16} /></button></div>
    </li>
  );
}
