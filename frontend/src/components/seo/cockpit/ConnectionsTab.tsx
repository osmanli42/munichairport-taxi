'use client';

// SEO kokpiti: bağlantılar. API anahtarı girişi, test, aylık sınır ve kullanım.
// Anahtar sadece kaydederken sunucuya gider; geri gelmez, ekranda en çok son 4 hanesi görünür.
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, Lock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Connect } from '../Extras';
import { api, Box, BTN, CARD, Confirm, dayTime, FOCUS, Loading, nf, Problem, Spin, Tag, Toggle, usd, useApi, useRun, useSeo } from './lib';

type Provider = {
  id: string; name: string; tagline: string; can: Array<{ key: string; label: string }>; price: string; site: string; steps: string[]; fields: Array<{ key: 'login' | 'key'; label: string; placeholder: string }>; recommended?: string; reportsCost: boolean;
  connected: boolean; enabled: boolean; from_server: boolean; hint: string | null; cap: number; tested_at: string | null; test_ok: boolean | null; test_message: string | null; usage: { calls: number; units: number; cost: number; errors: number };
};
const UNLOCKS: Record<string, string> = {
  serp: 'Kelimelerde gerçek sıra, ilk 10 rakip, insanların sorduğu sorular', metrics: 'Ayda kaç kez arandığı, zorluğu ve tıklama fiyatı', backlinks: 'Sana link veren siteler, yeni ve kaybolan linkler', ai: 'Google başlığı ve açıklaması için hazır metin', bing: 'Bing, DuckDuckGo ve Ecosia\'da çıktığın aramalar',
};
const LABEL: Record<string, string> = { serp: 'Canlı Google sırası', metrics: 'Arama hacmi ve zorluk', backlinks: 'Backlink takibi', ai: 'Yapay zekâ önerileri', bing: 'Bing verileri' };

export default function ConnectionsTab({ target }: { target?: string }) {
  const { data: d, error, reload } = useApi<{ providers: Provider[]; caps: Record<string, string | null> }>('/connections');
  const { data: bing } = useApi<{ rows: any[] | null }>(d?.caps.bing ? '/bing' : null);
  const [openId, setOpenId] = useState<string | null>(target || null);
  useEffect(() => { if (target) setOpenId(target); }, [target]);
  const seen = useRef(false);
  useEffect(() => { if (d && target && !seen.current) { seen.current = true; document.getElementById(`p-${target}`)?.scrollIntoView({ block: 'center' }); } }, [d, target]);
  if (!d) return error ? <Problem text={error} retry={reload} /> : <Loading h={520} />;
  const name = (id: string | null) => d.providers.find((p) => p.id === id)?.name;
  return (
    <div className="space-y-4">
      <Box title="Ne açık, ne eksik?" sub="Hiçbiri zorunlu değil. Bağladığın servis ilgili düğmeleri ve otopilot kurallarını açar.">
        <ul className="grid gap-px bg-gray-100 sm:grid-cols-2 xl:grid-cols-5">{Object.keys(LABEL).map((k) => <li key={k} className="bg-white px-4 py-3"><p className="flex items-center justify-between gap-2 text-sm font-semibold text-gray-900">{LABEL[k]}{d.caps[k] && <Tag tone="good"><Check size={12} aria-hidden />{name(d.caps[k])}</Tag>}</p><p className="mt-1 text-sm text-gray-600">{UNLOCKS[k]}</p>{!d.caps[k] && <p className="mt-1.5 text-xs text-gray-600">{d.providers.filter((p) => p.can.some((c) => c.key === k)).map((p) => p.name).join(', ')} ile açılır</p>}</li>)}</ul>
      </Box>
      <div className="space-y-2">{d.providers.map((p) => <Card key={p.id} p={p} open={openId === p.id} onToggle={() => setOpenId(openId === p.id ? null : p.id)} />)}</div>
      <p className="flex items-start gap-2 px-1 text-sm text-gray-600"><Lock size={15} className="mt-0.5 shrink-0" aria-hidden />Anahtarlar şifreli saklanır ve bu ekrana geri gelmez, sadece son 4 hanesi görünür. Birden fazla servis aynı işi yapıyorsa en ucuzu kullanılır.</p>
      {bing?.rows && bing.rows.length > 0 && <Box title="Bing'de çıktığın aramalar" sub="Bing Webmaster verisi"><div className="max-h-80 overflow-y-auto"><table className="w-full text-sm"><thead className="sticky top-0 bg-white text-left text-gray-600"><tr><th className="px-5 py-2 font-semibold">Kelime</th><th className="px-2 py-2 text-right font-semibold">Tıklama</th><th className="px-2 py-2 text-right font-semibold">Gösterim</th><th className="px-5 py-2 text-right font-semibold">Sıra</th></tr></thead><tbody className="divide-y divide-gray-100">{bing.rows.map((r) => <tr key={r.query}><td className="px-5 py-1.5 text-gray-900">{r.query}</td><td className="px-2 py-1.5 text-right tabular-nums">{nf(r.clicks)}</td><td className="px-2 py-1.5 text-right tabular-nums">{nf(r.impressions)}</td><td className="px-5 py-1.5 text-right tabular-nums">{nf(r.position, 1)}</td></tr>)}</tbody></table></div></Box>}
      <Connect onConnected={reload} />
    </div>
  );
}

function Card({ p, open, onToggle }: { p: Provider; open: boolean; onToggle: () => void }) {
  const { say } = useSeo();
  const { busy, run } = useRun();
  const [form, setForm] = useState<{ login: string; key: string }>({ login: '', key: '' });
  const [cap, setCap] = useState(String(p.cap));
  const [edit, setEdit] = useState(false);
  useEffect(() => setCap(String(p.cap)), [p.cap]);
  const result = (r: any) => say(r.test.ok ? 'good' : 'bad', `${p.name}: ${r.test.message}`);
  const save = () => void run('save', () => api(`/connections/${p.id}/key`, 'PUT', form), (r) => { setForm({ login: '', key: '' }); setEdit(false); result(r); });
  const ready = p.fields.every((f) => form[f.key].trim());
  const tag = !p.connected ? null : !p.enabled ? <Tag tone="quiet">Duraklatıldı</Tag> : p.test_ok === false ? <Tag tone="bad">Çalışmıyor</Tag> : <Tag tone="good"><Check size={12} aria-hidden />Bağlı</Tag>;
  const input = cn('min-h-[42px] w-full rounded-lg border border-gray-300 bg-white px-3 text-[15px]', FOCUS);
  return (
    <section id={`p-${p.id}`} className={cn(CARD, 'scroll-mt-24', p.connected && p.enabled && p.test_ok !== false && 'ring-emerald-300')}>
      <button type="button" aria-expanded={open} onClick={onToggle} className={cn('flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left sm:px-5', FOCUS)}>
        <span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-2 text-base font-bold text-gray-900">{p.name}{tag}{!p.connected && p.recommended && <Tag tone="info">{p.recommended}</Tag>}</span><span className="block text-sm text-gray-600">{p.tagline}</span></span>
        {p.connected && p.usage.calls > 0 && <span className="hidden shrink-0 text-right text-sm tabular-nums text-gray-700 sm:block">{p.reportsCost ? usd(p.usage.cost) : `${nf(p.usage.calls)} sorgu`}<span className="block text-xs text-gray-600">bu ay</span></span>}
        <ChevronDown size={18} className={cn('shrink-0 text-gray-500 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && <div className="grid gap-5 border-t border-gray-100 px-4 py-4 sm:px-5 lg:grid-cols-2">
        <div className="space-y-3 text-sm">
          <div><p className="font-semibold text-gray-900">Ücret</p><p className="text-gray-700">{p.price}</p></div>
          <div><p className="font-semibold text-gray-900">Anahtarı nasıl alırsın?</p><ol className="mt-1 list-decimal space-y-1 pl-5 text-gray-700">{p.steps.map((s) => <li key={s}>{s}</li>)}</ol></div>
          <a href={p.site} target="_blank" rel="noopener noreferrer" className={BTN.plain}>{p.name} sayfasını aç<ArrowUpRight size={14} aria-hidden /></a>
        </div>
        <div className="space-y-4">
          {p.connected && !edit ? <>
            <div className="rounded-xl bg-gray-50 p-3 text-sm"><p className="font-semibold text-gray-900">{p.from_server ? 'Sunucudaki anahtar kullanılıyor' : `Anahtar ${p.hint}`}</p>{p.test_message && <p className={p.test_ok ? 'text-gray-700' : 'font-medium text-red-700'}>{p.test_message}{p.tested_at && <span className="text-gray-600">, {dayTime(p.tested_at)}</span>}</p>}<p className="mt-1 text-gray-600">Bu ay {nf(p.usage.calls)} sorgu{p.reportsCost && `, ${usd(p.usage.cost)}`}{p.usage.errors > 0 && `, ${p.usage.errors} hata`}</p></div>
            {!p.from_server && p.reportsCost && <form onSubmit={(e) => { e.preventDefault(); void run('cap', () => api(`/connections/${p.id}`, 'PATCH', { cap: Number(cap.replace(',', '.')) }), 'Aylık sınır kaydedildi.'); }} className="flex flex-wrap items-end gap-2"><label className="text-sm font-semibold text-gray-800">Aylık sınır ($)<input inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} className={cn(input, 'mt-1 w-28 tabular-nums')} /></label><button type="submit" disabled={busy === 'cap' || cap === String(p.cap)} className={BTN.plain}><Spin on={busy === 'cap'} />Kaydet</button><p className="w-full text-xs text-gray-600">Sınıra gelince sorgu gönderilmez, bir sonraki ay kendiliğinden devam eder.</p></form>}
            {!p.reportsCost && <p className="text-sm text-gray-600">Harcama bu servisin kendi planından düşer, sınırı orada ayarlanır.</p>}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={!!busy} onClick={() => void run('test', () => api(`/connections/${p.id}/test`, 'POST', {}), result)} className={BTN.plain}><Spin on={busy === 'test'} />Test et</button>
              {!p.from_server && <><button type="button" onClick={() => setEdit(true)} className={BTN.plain}>Anahtarı değiştir</button><Confirm label="Sil" question={`${p.name} anahtarı silinsin mi? Kullanan kurallar durur.`} yes="Evet, sil" className={BTN.plain} busy={busy === 'del'} onYes={() => void run('del', () => api(`/connections/${p.id}`, 'DELETE'), `${p.name} anahtarı silindi.`)} /><span className="ml-auto inline-flex items-center gap-2 text-sm text-gray-700">Açık<Toggle on={p.enabled} label={`${p.name} açık`} onChange={(enabled) => void run('on', () => api(`/connections/${p.id}`, 'PATCH', { enabled }), enabled ? `${p.name} açık.` : `${p.name} duraklatıldı.`)} /></span></>}
              {p.from_server && <button type="button" onClick={() => setEdit(true)} className={BTN.plain}>Kendi anahtarını gir</button>}
            </div>
          </> : <form autoComplete="off" onSubmit={(e) => { e.preventDefault(); save(); }} className="space-y-3">
            {p.fields.map((f) => <label key={f.key} className="block text-sm font-semibold text-gray-800">{f.label}<input name={`seo-${p.id}-${f.key}`} type={f.key === 'key' ? 'password' : 'text'} autoComplete={f.key === 'key' ? 'new-password' : 'off'} data-1p-ignore data-lpignore="true" spellCheck={false} value={form[f.key]} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} placeholder={f.placeholder} className={cn(input, 'mt-1 font-normal')} /></label>)}
            <div className="flex flex-wrap gap-2"><button type="submit" disabled={!ready || busy === 'save'} className={BTN.main}><Spin on={busy === 'save'} />Kaydet ve test et</button>{edit && <button type="button" onClick={() => setEdit(false)} className={BTN.plain}>Vazgeç</button>}</div>
            <p className="text-xs text-gray-600">Test ücretsizdir, sadece hesabı sorar.</p>
          </form>}
        </div>
      </div>}
    </section>
  );
}
