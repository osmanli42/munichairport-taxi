'use client';

// Sinema modu: kayıtlar arka arkaya, tam ekran. Solda sıra, ortada sahne, sağda "ne oldu, nerede bıraktı".
import { useSmallScreen } from '../useSmallScreen';
import { FormEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowRight, Check, ChevronLeft, ChevronRight, Clapperboard, ExternalLink, FastForward, Keyboard, Link2, MapPin, Maximize2, Minimize2, Pause, Play,
  RefreshCw, RotateCcw, RotateCw, SkipForward, Sparkles, Star, StickyNote, Trash2, X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import api from '@/lib/api';
import { smartLine } from '@/components/discount/format';
import { dayLabel } from '../../dashboard/shared';
import { Board, clock, deviceName, euro, flag, KIND, lost, Moment, Note, place, Row, SessionInfo, SRC, STAGE, STEP, span, when, WHY } from './model';
import { DeviceIcon, FOCUS, SrcIcon, StageTag, TagChip } from './ui';
import { loadRecording, PlayerPrefs, Seg, SPEEDS, useReplayer } from './useReplayer';

const PREFS = 'replay.board.player';
const readPrefs = (): PlayerPrefs => { try { return { speed: 2, skip: true, next: false, ...JSON.parse(localStorage.getItem(PREFS) || '{}') }; } catch { return { speed: 2, skip: true, next: false }; } };
const dark = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-400';
const icon = `inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-primary-100 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-30 ${dark}`;

type Props = {
  row: Row; run: number; list: Row[]; board: Board; token: string; from: number; onOpen: (id: string, sec: number) => void; onClose: () => void; onBooking: (id: number) => void;
  onOwn: (visitor: string, on: boolean) => void; onMark: (ids: string[], m: { watched?: boolean; starred?: boolean }) => void; onTag: (ids: string[], tag: number, on: boolean) => void; onNotes: (id: string, n: number) => void; say: (tone: 'good' | 'bad' | 'info', text: string) => void;
};

export default function Cinema({ row, run, list, board, token, from, onOpen, onClose, onBooking, onOwn, onMark, onTag, onNotes, say }: Props) {
  const root = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null), noteBox = useRef<HTMLInputElement>(null);
  const [prefs, setPrefs] = useState(readPrefs), [film, setFilm] = useState(false), [tab, setTab] = useState<'sum' | 'log' | 'visits'>('sum'), [info, setInfo] = useState<SessionInfo | null>(null), [infoError, setInfoError] = useState(false);
  const [ended, setEnded] = useState(false), [full, setFull] = useState(false), [help, setHelp] = useState(false), [box, setBox] = useState({ w: 800, h: 500 }), [clicks, setClicks] = useState(true);
  const at = list.findIndex(r => r.id === row.id), prev = at > 0 ? list[at - 1] : null, next = at >= 0 && at < list.length - 1 ? list[at + 1] : null;
  const setPref = (p: Partial<PlayerPrefs>) => setPrefs(o => { const n = { ...o, ...p }; try { localStorage.setItem(PREFS, JSON.stringify(n)); } catch { /* gizli pencere */ } return n; });

  // ---- Oturum bilgisi: olaylar, notlar, ziyaretler
  useEffect(() => {
    let gone = false;
    setInfo(null); setInfoError(false); setEnded(false);
    api.get(`/admin/replay/session/${encodeURIComponent(row.id)}`).then(r => { if (!gone) setInfo(r.data); }).catch(() => { if (!gone) setInfoError(true); });
    return () => { gone = true; };
  }, [row.id]);
  const moments = useMemo(() => info?.moments || [], [info]);

  // ---- Özet film: önemli anların çevresi + son 8 saniye
  const segs = useMemo<Seg[]>(() => {
    const len = Math.max(row.dur * 1000, 1), marks = moments.filter(m => KIND[m.k].major || m.k === 'field').map(m => ({ start: Math.max(0, m.at - 2500), end: Math.min(len, m.at + 4000) }));
    marks.push({ start: Math.max(0, len - 8000), end: len });
    const out: Seg[] = [];
    for (const s of marks.sort((a, b) => a.start - b.start)) { const l = out[out.length - 1]; if (l && s.start <= l.end + 1500) l.end = Math.max(l.end, s.end); else out.push({ ...s }); }
    return out;
  }, [moments, row.dur]);
  const filmLen = segs.reduce((n, s) => n + s.end - s.start, 0) / 1000, filmWorth = moments.length > 0 && row.dur > 30 && filmLen < row.dur * 0.8;
  useEffect(() => { if (!filmWorth && info) setFilm(false); }, [filmWorth, info]);

  const finish = useCallback(() => setEnded(true), []);
  const p = useReplayer({ id: row.id, token, from: from * 1000, prefs, film: film && filmWorth ? segs : null, onFinish: finish });
  const total = p.total || row.dur * 1000;
  useEffect(() => { if (p.status === 'ready') { if (!row.watched) onMark([row.id], { watched: true }); if (next) void loadRecording(next.id, token).catch(() => undefined); } }, [p.status, row.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const ran = useRef(run);
  useEffect(() => { if (ran.current !== run) { ran.current = run; if (p.status === 'ready') p.seek(from * 1000, true); } }, [run]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (p.playing) setEnded(false); }, [p.playing]);

  // ---- Pencere: odak, kaydırma kilidi, ölçü
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null, overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; root.current?.focus();
    const fs = () => setFull(document.fullscreenElement === root.current);
    document.addEventListener('fullscreenchange', fs);
    return () => { document.body.style.overflow = overflow; document.removeEventListener('fullscreenchange', fs); before?.focus?.(); };
  }, []);
  useEffect(() => {
    if (!stage.current) return;
    const ro = new ResizeObserver(([e]) => setBox({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(stage.current);
    return () => ro.disconnect();
  }, []);
  const small = useSmallScreen();
  const phone = row.device === 'mobile' || p.vp.width < 600, cw = small ? 0 : phone ? 42 : 26, ch = small ? 0 : phone ? 42 : 58, scale = Math.max(0.05, Math.min((box.w - cw) / p.vp.width, (box.h - ch) / p.vp.height, small ? 1.25 : 1));

  const go = (r: Row | null) => { if (r) onOpen(r.id, 0); };
  const jump = () => { const m = moments.find(x => KIND[x.k].major && x.at > p.time + 1500); if (m) p.seek(m.at - 1000, true); };
  const star = () => onMark([row.id], { starred: !row.star });
  const tag = (i: number) => { const t = board.tags[i]; if (t) onTag([row.id], t.id, !row.tags.includes(t.id)); };
  const screen = () => { if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined); else void root.current?.requestFullscreen?.().catch(() => undefined); };
  const speed = (d: number) => setPref({ speed: SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, SPEEDS.indexOf(prefs.speed) + d))] });
  const link = () => {
    const u = new URL(window.location.href); u.search = ''; u.searchParams.set('tab', 'replay'); u.searchParams.set('replay', row.id); u.searchParams.set('t', String(Math.floor(p.time / 1000)));
    void navigator.clipboard?.writeText(u.toString()).then(() => say('good', `Bağlantı kopyalandı, ${clock(p.time)} anında açılır`), () => window.prompt('Bağlantı:', u.toString()));
  };
  const startFilm = () => { const on = !film; setFilm(on); if (on) { setEnded(false); p.seek(segs[0]?.start || 0, true); } };

  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = e => {
    const el = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.fixed.inset-0:not([aria-modal])')) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) { if (e.key === 'Escape') el.blur(); return; }
    const k = e.key.toLowerCase(), run = (fn: () => void) => { e.preventDefault(); fn(); };
    if (k === ' ') run(p.toggle); else if (k === 'arrowleft') run(() => p.seek(p.time - (e.shiftKey ? 30_000 : 5000))); else if (k === 'arrowright') run(() => p.seek(p.time + (e.shiftKey ? 30_000 : 5000)));
    else if (k === 'e') run(jump); else if (k === 'n' || k === 'j') run(() => go(next)); else if (k === 'p' || k === 'k') run(() => go(prev)); else if (k === 'f') run(screen); else if (k === 's') run(star);
    else if (k === 'o') run(() => { if (filmWorth) startFilm(); }); else if (k === 'm') run(() => { setTab('sum'); setTimeout(() => noteBox.current?.focus(), 30); }); else if (k === '+' || k === '=') run(() => speed(1)); else if (k === '-') run(() => speed(-1));
    else if (/^[1-9]$/.test(k)) run(() => tag(Number(k) - 1)); else if (k === '?') run(() => setHelp(h => !h)); else if (k === 'escape' && !document.fullscreenElement) run(() => (help ? setHelp(false) : onClose()));
  };
  useEffect(() => { const h = (e: KeyboardEvent) => keys.current(e); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, []);

  const caption = p.status === 'ready' && !ended ? [...moments].reverse().find(m => m.k !== 'read' && m.at <= p.time + 150 && p.time - m.at < 3200 * Math.max(1, prefs.speed / 2)) : null;
  const pageNow = [...moments].reverse().find(m => m.k === 'page' && m.at <= p.time + 200);

  const show = (ms: number) => { p.seek(ms, true); root.current?.scrollTo({ top: 0, behavior: 'smooth' }); }; // telefonda sahne yukarıda kalır
  const booking = (id: number) => { if (p.playing) p.toggle(); onBooking(id); }; // pencere açıkken kayıt durur
  return (
    <div ref={root} role="dialog" aria-modal="true" aria-label="Kayıt oynatıcı" tabIndex={-1} className="cockpit fixed inset-0 z-50 !m-0 flex flex-col bg-primary-900 text-white outline-none max-lg:overflow-y-auto">
      {/* Üst satır */}
      <header className="flex shrink-0 items-center gap-2 border-b border-white/10 bg-primary-900 px-2 py-1.5 max-lg:sticky max-lg:top-0 max-lg:z-20 max-sm:flex-wrap max-sm:gap-y-0 sm:px-3">
        <button type="button" onClick={onClose} aria-label="Oynatıcıyı kapat" title="Kapat (Esc)" className={icon}><X size={20} /></button>
        <div className="min-w-0 flex-1 max-sm:order-last max-sm:basis-full max-sm:px-2 max-sm:pb-1">
          <p className="flex min-w-0 items-center gap-2 text-sm font-semibold sm:text-base"><span className="truncate">{row.trip ? `${place(row.trip.from)} → ${place(row.trip.to)}` : 'Yolculuk aramadı'}</span>{row.price !== null && <b className="shrink-0 tabular-nums text-gold-400">{euro(row.price)}</b>}<StageTag stage={row.stage} className="max-sm:hidden" /></p>
          <p className="truncate text-xs text-primary-100">{when(row.at, board.today)} · {span(row.dur)} · {row.city || 'Şehir yok'} · {deviceName(row.device)} · {SRC[row.src]}</p>
        </div>
        <button type="button" onClick={star} aria-pressed={row.star} aria-label={row.star ? 'Yıldızı kaldır' : 'Yıldızla'} title="Yıldızla (S). Yıldızlı kayıt otomatik silinmez." className={cn(icon, 'max-sm:ml-auto', row.star && 'text-gold-400 hover:text-gold-300')}><Star size={18} fill={row.star ? 'currentColor' : 'none'} /></button>
        <button type="button" onClick={link} aria-label="Bu anın bağlantısını kopyala" title="Bu anın bağlantısını kopyala" className={icon}><Link2 size={18} /></button>
        <button type="button" onClick={p.reload} aria-label="Kaydı yeniden yükle" title="Yeniden yükle" className={cn(icon, 'max-sm:hidden')}><RefreshCw size={17} /></button>
        <button type="button" onClick={() => setHelp(h => !h)} aria-expanded={help} aria-label="Klavye kısayolları" title="Klavye kısayolları (?)" className={cn(icon, 'max-lg:hidden')}><Keyboard size={18} /></button>
        <div className="flex items-center rounded-lg bg-white/10">
          <button type="button" onClick={() => go(prev)} disabled={!prev} aria-label="Önceki kayıt" title="Önceki (P)" className={icon}><ChevronLeft size={18} /></button>
          <span className="min-w-[56px] text-center text-xs font-semibold tabular-nums">{at + 1} / {list.length}</span>
          <button type="button" onClick={() => go(next)} disabled={!next} aria-label="Sonraki kayıt" title="Sonraki (N)" className={icon}><ChevronRight size={18} /></button>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 max-lg:flex-none lg:grid-cols-[minmax(0,1fr)_350px] xl:grid-cols-[248px_minmax(0,1fr)_370px]">
        <Queue list={list} at={at} today={board.today} onOpen={go} />

        <div className="flex min-h-0 min-w-0 flex-col">
          {/* Sahne */}
          <div ref={stage} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden max-lg:h-[62vh] max-lg:flex-none max-sm:h-[68vh]" style={{ backgroundImage: 'radial-gradient(circle at 1px 1px, rgba(148,163,184,0.16) 1px, transparent 0)', backgroundSize: '20px 20px' }}>
            <div className={small ? undefined : phone ? 'rounded-[1.6rem] bg-black p-[9px] shadow-2xl ring-1 ring-white/20' : 'overflow-hidden rounded-lg bg-primary-800 shadow-2xl ring-1 ring-white/20'} style={{ visibility: p.status === 'ready' ? 'visible' : 'hidden' }}>
              {!phone && !small && <div className="flex h-8 items-center gap-2 border-b border-white/10 px-3"><span className="flex gap-1.5" aria-hidden><i className="h-2.5 w-2.5 rounded-full bg-white/25" /><i className="h-2.5 w-2.5 rounded-full bg-white/25" /><i className="h-2.5 w-2.5 rounded-full bg-white/25" /></span><span className="min-w-0 flex-1 truncate rounded bg-primary-900/70 px-2 py-0.5 text-center text-xs text-primary-100">{row.site === 'fmt' ? 'flughafen-muenchen-taxi.de' : 'flughafen-muenchen.taxi'}{pageNow ? ` · ${pageNow.label}` : ''}</span></div>}
              <div className={cn('overflow-hidden bg-white', phone && !small && 'rounded-[1.1rem]')} style={{ width: p.vp.width * scale, height: p.vp.height * scale }}>
                <div ref={p.mount} className="[&_.replayer-wrapper]:!m-0 [&_iframe]:block [&_iframe]:border-0" style={{ width: p.vp.width, height: p.vp.height, transform: `scale(${scale})`, transformOrigin: 'top left' }} />
              </div>
            </div>
            {p.status === 'ready' && !ended && (
              <button type="button" onClick={p.toggle} aria-label={p.playing ? 'Durdur' : 'Oynat'} className={cn('group absolute inset-0', dark)}>
                {!p.playing && <span className="absolute left-1/2 top-1/2 grid h-16 w-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-gold-400 text-primary-900 shadow-xl transition-transform group-hover:scale-105"><Play size={28} className="ml-1" fill="currentColor" aria-hidden /></span>}
              </button>
            )}
            {(p.skipping || (film && filmWorth)) && !ended && <span className="absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-primary-900/90 px-3 py-1 text-xs font-semibold text-gold-400 ring-1 ring-white/20">{film ? <><Clapperboard size={13} aria-hidden />Özet film</> : <><FastForward size={13} aria-hidden />Boş kısım atlanıyor</>}</span>}
            {caption && (
              <div aria-live="polite" className="pointer-events-none absolute inset-x-3 bottom-3 flex justify-center">
                <p className="flex max-w-xl items-center gap-2 rounded-xl bg-primary-900/95 px-3.5 py-2 text-sm font-semibold shadow-xl ring-1 ring-white/20"><i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: KIND[caption.k].color }} aria-hidden /><span className="min-w-0"><Say m={caption} /></span></p>
              </div>
            )}
            {p.status === 'loading' && <div className="absolute inset-0 grid place-items-center"><div className="text-center"><RefreshCw size={28} className="mx-auto animate-spin text-gold-400" aria-hidden /><p className="mt-3 text-sm font-semibold">Kayıt iniyor</p><p className="mt-0.5 text-xs text-primary-100">{(row.bytes / 1048576).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB. Sağdaki özet şimdiden okunabilir.</p></div></div>}
            {p.status === 'error' && <div className="absolute inset-0 grid place-items-center p-6"><div className="max-w-sm text-center"><AlertTriangle className="mx-auto text-gold-400" aria-hidden /><p className="mt-2 text-sm font-semibold">{p.error}</p><div className="mt-3 flex justify-center gap-2"><button type="button" onClick={p.reload} className={cn('min-h-[40px] rounded-lg bg-white/15 px-3 text-sm font-semibold hover:bg-white/25', dark)}>Tekrar dene</button>{next && <button type="button" onClick={() => go(next)} className={cn('min-h-[40px] rounded-lg px-3 text-sm font-semibold hover:bg-white/10', dark)}>Sonraki kayıt</button>}</div></div></div>}
            {ended && <EndCard key={`${row.id}-${run}`} row={row} board={board} next={next} auto={prefs.next} onAgain={() => p.seek(film ? segs[0]?.start || 0 : 0, true)} onNext={() => go(next)} onTag={tag} onStop={() => setPref({ next: false })} />}
            {help && <Help onClose={() => setHelp(false)} />}
          </div>

          {/* Zaman çizelgesi ve düğmeler */}
          <div className="shrink-0 border-t border-white/10 bg-primary-800 px-3 pb-2 pt-1.5 sm:px-4">
            <Timeline total={total} time={p.time} row={row} moments={moments} idle={p.idle} notes={info?.notes || []} film={film && filmWorth ? segs : null} onSeek={ms => p.seek(ms)} />
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <button type="button" onClick={p.toggle} disabled={p.status !== 'ready'} aria-label={p.playing ? 'Durdur' : 'Oynat'} title="Oynat / durdur (Boşluk)" className={cn('inline-flex h-11 w-11 items-center justify-center rounded-full bg-gold-400 text-primary-900 hover:bg-gold-300 disabled:opacity-40', dark)}>{p.playing ? <Pause size={19} fill="currentColor" /> : <Play size={19} className="ml-0.5" fill="currentColor" />}</button>
              <button type="button" onClick={() => p.seek(p.time - 10_000)} aria-label="10 saniye geri" title="10 sn geri" className={icon}><RotateCcw size={17} /></button>
              <button type="button" onClick={() => p.seek(p.time + 10_000)} aria-label="10 saniye ileri" title="10 sn ileri" className={icon}><RotateCw size={17} /></button>
              <button type="button" onClick={jump} className={cn('inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-2.5 text-sm font-semibold text-primary-50 hover:bg-white/10', dark)} title="Sonraki önemli ana git (E)"><SkipForward size={16} aria-hidden />Sonraki an</button>
              <span className="px-1 text-sm tabular-nums text-primary-100"><b className="text-white">{clock(p.time)}</b> / {clock(total)}</span>
              <div className="ml-auto flex flex-wrap items-center gap-1">
                {filmWorth && <button type="button" onClick={startFilm} aria-pressed={film} title="Sadece önemli anları oynat (O)" className={cn('inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3 text-sm font-semibold', dark, film ? 'bg-gold-400 text-primary-900' : 'bg-white/10 text-white hover:bg-white/20')}><Clapperboard size={16} aria-hidden />Özet film, {span(filmLen)}</button>}
                <div role="group" aria-label="Hız" className="flex rounded-lg bg-white/10 p-0.5">{SPEEDS.filter(s => s >= 1).map(s => <button key={s} type="button" onClick={() => setPref({ speed: s })} aria-pressed={prefs.speed === s} className={cn('min-h-[36px] rounded-md px-2 text-xs font-semibold tabular-nums', dark, prefs.speed === s ? 'bg-white text-primary-900' : 'text-primary-100 hover:text-white', s === 16 && 'max-sm:hidden')}>{s}×</button>)}</div>
                <Check2 on={prefs.skip} onChange={v => setPref({ skip: v })} label="Boşluğu atla" /><Check2 on={prefs.next} onChange={v => setPref({ next: v })} label="Oto. sonraki" />
                <button type="button" onClick={screen} aria-label={full ? 'Tam ekrandan çık' : 'Tam ekran'} title="Tam ekran (F)" className={cn(icon, 'max-lg:hidden')}>{full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</button>
              </div>
            </div>
          </div>
        </div>

        {/* Bilgi paneli */}
        <aside aria-label="Kayıt bilgisi" className="flex min-h-0 flex-col bg-gray-50 text-gray-900">
          <div role="tablist" className="flex shrink-0 border-b border-gray-200 bg-white px-2">
            {([['sum', 'Özet'], ['log', `Olaylar${moments.length ? ` ${moments.length}` : ''}`], ['visits', `Ziyaretler${info ? ` ${info.visits.length}` : ''}`]] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn('min-h-[44px] flex-1 border-b-2 px-2 text-sm font-semibold', FOCUS, tab === k ? 'border-primary-600 text-primary-700' : 'border-transparent text-gray-600 hover:text-gray-900')}>{l}</button>)}
          </div>
          {infoError && <p className="m-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">Olaylar yüklenemedi. Kayıt yine de izlenebilir.</p>}
          {tab === 'sum' && <Summary row={row} board={board} info={info} time={p.time} noteBox={noteBox} onSeek={show} onTag={tag} onBooking={booking} onOwn={onOwn} onNote={n => { setInfo(i => (i ? { ...i, notes: n } : i)); onNotes(row.id, n.length); }} say={say} />}
          {tab === 'log' && <Log moments={moments} time={p.time} loading={!info && !infoError} clicks={clicks} onClicks={() => setClicks(c => !c)} onSeek={ms => show(Math.max(0, ms - 1000))} />}
          {tab === 'visits' && <Visits row={row} info={info} today={board.today} onOpen={onOpen} onBooking={booking} />}
        </aside>
      </div>
    </div>
  );
}

const Say = ({ m }: { m: Moment }) => <>{m.k === 'page' ? `${m.label} açıldı` : m.k === 'field' ? `${m.label} alanına girdi` : m.k === 'click' ? `${m.label}${/düğmesi$/.test(m.label) ? 'ne bastı' : ''}` : m.label}{m.n ? <span className="font-normal opacity-75"> ×{m.n}</span> : null}{m.detail && m.k !== 'tech' && <span className="block text-xs font-normal opacity-80">{m.detail}</span>}</>;
const Check2 = ({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) => <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className={cn('inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-primary-50 hover:bg-white/10', dark)}><span className={cn('relative h-4 w-7 rounded-full transition-colors', on ? 'bg-gold-400' : 'bg-white/25')}><i className={cn('absolute top-0.5 h-3 w-3 rounded-full transition-all', on ? 'left-[14px] bg-primary-900' : 'left-0.5 bg-white')} /></span>{label}</button>;

// ---- Sıra ------------------------------------------------------------------------------------

function Queue({ list, at, today, onOpen }: { list: Row[]; at: number; today: string; onOpen: (r: Row) => void }) {
  const cur = useRef<HTMLButtonElement>(null), from = Math.max(0, at - 30), part = list.slice(from, at + 60);
  useEffect(() => { cur.current?.scrollIntoView({ block: 'nearest' }); }, [at]);
  return (
    <nav aria-label="Sıradaki kayıtlar" className="hidden min-h-0 overflow-y-auto border-r border-white/10 py-1 xl:block">
      {part.map((r, i) => { const on = from + i === at; return (
        <button key={r.id} ref={on ? cur : undefined} type="button" onClick={() => onOpen(r)} aria-current={on} className={cn('flex w-full items-start gap-2 border-l-[3px] px-3 py-2 text-left', dark, on ? 'border-gold-400 bg-white/10' : 'border-transparent hover:bg-white/5', r.watched && !on && 'opacity-60')}>
          <i className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: STAGE[r.stage].dot }} aria-hidden />
          <span className="min-w-0 flex-1"><span className="flex items-center gap-1.5 text-xs text-primary-100"><span className="tabular-nums">{when(r.at, today)}</span><span className="tabular-nums">· {span(r.dur)}</span>{r.star && <Star size={11} className="text-gold-400" fill="currentColor" aria-label="yıldızlı" />}{r.watched && <Check size={12} className="ml-auto text-emerald-400" aria-label="izlendi" />}</span>
            <span className="flex items-baseline gap-1.5 text-sm font-medium"><span className="truncate">{r.trip ? `${place(r.trip.from).split(',')[0]} → ${place(r.trip.to).split(',')[0]}` : r.city || 'Arama yok'}</span>{r.price !== null && <b className="ml-auto shrink-0 tabular-nums text-gold-400">{euro(r.price)}</b>}</span>
            <span className="block truncate text-xs text-primary-100">{r.booking ? 'Rezervasyon yaptı' : r.left ? r.left.spot : STAGE[r.stage].label}</span></span>
        </button>); })}
    </nav>
  );
}

// ---- Zaman çizelgesi ----------------------------------------------------------------------------

/** Uzun boşluklar çizelgede daraltılır: iki saatlik bir ziyarette asıl olaylar kenarda sıkışmasın */
function axis(total: number, idle: Seg[]) {
  const parts: Array<{ a: number; z: number; from: number; w: number }> = [];
  let at = 0, sum = 0;
  const add = (a: number, z: number, w: number) => { if (z > a) { parts.push({ a, z, from: sum, w }); sum += w; } };
  for (const s of idle) { add(at, s.start, s.start - at); add(s.start, s.end, Math.min(s.end - s.start, 6000 + (s.end - s.start) * 0.01)); at = s.end; }
  add(at, total, total - at);
  return {
    pos: (ms: number) => { const p = parts.find(q => ms <= q.z) || parts[parts.length - 1]; return !p || !sum ? 0 : Math.min(100, Math.max(0, ((p.from + ((Math.max(ms, p.a) - p.a) / (p.z - p.a)) * p.w) / sum) * 100)); },
    time: (share: number) => { const v = share * sum, p = parts.find(q => v <= q.from + q.w) || parts[parts.length - 1]; return p ? Math.min(p.z, p.a + ((v - p.from) / p.w) * (p.z - p.a)) : 0; },
  };
}

function Timeline({ total, time, row, moments, idle, notes, film, onSeek }: { total: number; time: number; row: Row; moments: Moment[]; idle: Seg[]; notes: Note[]; film: Seg[] | null; onSeek: (ms: number) => void }) {
  const bar = useRef<HTMLDivElement>(null), drag = useRef(false), [hover, setHover] = useState<{ x: number; ms: number } | null>(null);
  const map = useMemo(() => axis(total, idle), [total, idle]), x = (ms: number) => `${map.pos(ms)}%`, wide = (a: number, z: number) => `${Math.max(0, map.pos(z) - map.pos(a))}%`, at = (cx: number) => { const b = bar.current!.getBoundingClientRect(); return map.time(Math.min(1, Math.max(0, (cx - b.left) / b.width))); };
  const majors = useMemo(() => moments.filter(m => KIND[m.k].major && m.k !== 'page'), [moments]), minors = useMemo(() => moments.filter(m => !KIND[m.k].major && m.k !== 'read'), [moments]);
  const off = (m: Moment) => Math.abs(map.pos(m.at) - map.pos(hover!.ms)), near = hover && [...majors, ...minors].filter(m => off(m) < 1.2).sort((a, b) => off(a) - off(b))[0], step = hover && [...row.steps].reverse().find(s => s[1] * 1000 <= hover.ms);
  return (
    <div ref={bar} role="slider" tabIndex={0} aria-label="Zaman çizelgesi" aria-valuemin={0} aria-valuemax={Math.round(total / 1000)} aria-valuenow={Math.round(time / 1000)} aria-valuetext={clock(time)} className={cn('relative h-12 cursor-pointer touch-none select-none rounded', dark)}
      onPointerDown={e => { if (!total) return; drag.current = true; e.currentTarget.setPointerCapture?.(e.pointerId); onSeek(at(e.clientX)); }} onPointerMove={e => { if (!total) return; const ms = at(e.clientX); setHover({ x: e.clientX - bar.current!.getBoundingClientRect().left, ms }); if (drag.current) onSeek(ms); }}
      onPointerUp={() => { drag.current = false; }} onPointerCancel={() => { drag.current = false; }} onPointerLeave={() => setHover(null)}>
      {/* Bölümler: hangi sayfadaydı */}
      <div className="absolute inset-x-0 top-0 h-4 text-[11px] font-semibold leading-4">{row.steps.map((s, i) => { const end = (row.steps[i + 1]?.[1] ?? total / 1000) * 1000, w = map.pos(end) - map.pos(s[1] * 1000); return w > 6 ? <span key={i} className="absolute truncate pr-1 text-primary-100" style={{ left: x(s[1] * 1000), width: `${w}%` }}>{STEP[s[0]].label}</span> : null; })}</div>
      <div className="absolute inset-x-0 top-[19px] h-3 overflow-hidden rounded-full bg-white/10">
        {row.steps.map((s, i) => { const end = (row.steps[i + 1]?.[1] ?? total / 1000) * 1000; return <i key={i} className="absolute inset-y-0 border-r border-primary-800" style={{ left: x(s[1] * 1000), width: wide(s[1] * 1000, end), background: STEP[s[0]].color, opacity: 0.85 }} />; })}
        {idle.map((s, i) => <i key={i} className="absolute inset-y-0" style={{ left: x(s.start), width: wide(s.start, s.end), backgroundImage: 'repeating-linear-gradient(45deg, rgba(11,25,46,0.55) 0 3px, transparent 3px 6px)' }} />)}
        {film && [...film.map((s, i) => ({ start: i ? film[i - 1].end : 0, end: s.start })), { start: film[film.length - 1]?.end || 0, end: total }].map((s, i) => s.end > s.start && <i key={`f${i}`} className="absolute inset-y-0 bg-primary-900/80" style={{ left: x(s.start), width: wide(s.start, s.end) }} />)}
      </div>
      {majors.map((m, i) => <i key={i} className="absolute top-[17px] h-4 w-4 -translate-x-1/2 rounded-full border-2 border-primary-800" style={{ left: x(m.at), background: KIND[m.k].color }} />)}
      {minors.map((m, i) => <i key={i} className="absolute top-[36px] h-2 w-0.5 -translate-x-1/2 rounded" style={{ left: x(m.at), background: KIND[m.k].color }} />)}
      {notes.map(n => <StickyNote key={n.id} size={13} className="absolute top-[34px] -translate-x-1/2 text-gold-400" style={{ left: x(n.at) }} aria-hidden />)}
      <i className="pointer-events-none absolute top-[14px] h-[22px] w-1 -translate-x-1/2 rounded-full bg-white shadow-[0_0_0_2px_#10233e]" style={{ left: x(time) }} />
      {hover && total > 0 && <div className="pointer-events-none absolute bottom-full z-10 mb-1 max-w-[280px] -translate-x-1/2 truncate rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-gray-900 shadow-lg" style={{ left: Math.min(Math.max(hover.x, 90), (bar.current?.clientWidth || 0) - 90) }}><b className="tabular-nums">{clock(hover.ms)}</b> {near ? near.label : step ? STEP[step[0]].label : ''}</div>}
    </div>
  );
}

// ---- Bitiş kartı ------------------------------------------------------------------------------------

function EndCard({ row, board, next, auto, onAgain, onNext, onTag, onStop }: { row: Row; board: Board; next: Row | null; auto: boolean; onAgain: () => void; onNext: () => void; onTag: (i: number) => void; onStop: () => void }) {
  const [left, setLeft] = useState(6), go = useRef(onNext); go.current = onNext;
  useEffect(() => { if (!auto || !next) return; if (left <= 0) { go.current(); return; } const t = setTimeout(() => setLeft(n => n - 1), 1000); return () => clearTimeout(t); }, [auto, next, left]);
  return (
    <div className="absolute inset-0 grid place-items-center overflow-y-auto bg-primary-900/90 p-4">
      <div className="w-full max-w-lg animate-slide-up rounded-2xl bg-white p-5 text-gray-900 shadow-2xl motion-reduce:animate-none">
        <p className="text-sm font-semibold text-gray-600">Kayıt bitti</p>
        <p className="mt-1 text-lg font-bold leading-snug">{row.booking ? `Rezervasyon yaptı: ${euro(row.booking.price)}` : row.left ? `${row.left.page}: ${row.left.spot}` : STAGE[row.stage].label}</p>
        {!row.booking && row.why && <p className="mt-1 text-sm text-gray-700">Olası sebep: <b>{WHY[row.why].label}</b></p>}
        {!row.booking && board.tags.length > 0 && <><p className="mb-1.5 mt-4 text-sm font-semibold">Sence neden gitti?</p><div className="flex flex-wrap gap-1.5">{board.tags.map((t, i) => { const on = row.tags.includes(t.id); return <button key={t.id} type="button" onClick={() => { onTag(i); onStop(); }} aria-pressed={on} className={cn('rounded-lg', FOCUS)}><TagChip tag={t} className={cn('px-2.5 py-1.5 text-sm', on && 'ring-2 ring-primary-600')} /></button>; })}</div></>}
        <div className="mt-5 flex flex-wrap gap-2">
          {next && <button type="button" onClick={onNext} className={cn('inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-primary-600 px-4 text-sm font-semibold text-white hover:bg-primary-700', FOCUS)}>Sonraki kayıt{auto ? ` (${left})` : ''}<ArrowRight size={16} aria-hidden /></button>}
          <button type="button" onClick={onAgain} className={cn('inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-gray-300 px-4 text-sm font-semibold hover:bg-gray-50', FOCUS)}><RotateCcw size={16} aria-hidden />Baştan izle</button>
          {auto && next && <button type="button" onClick={onStop} className={cn('min-h-[44px] rounded-lg px-3 text-sm font-semibold text-gray-700 hover:bg-gray-100', FOCUS)}>Bekle</button>}
        </div>
      </div>
    </div>
  );
}

const KEYS: Array<[string, string]> = [['Boşluk', 'Oynat / durdur'], ['← →', '5 saniye (Shift: 30)'], ['E', 'Sonraki önemli an'], ['O', 'Özet film'], ['N / P', 'Sonraki / önceki kayıt'], ['+ −', 'Hız'], ['1–9', 'Etiketle'], ['M', 'Bu ana not yaz'], ['S', 'Yıldızla'], ['F', 'Tam ekran'], ['Esc', 'Kapat']];
export const KeyList = () => <dl className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-sm">{KEYS.map(([k, v]) => <div key={k} className="contents"><dt><kbd className="inline-block min-w-[52px] rounded border border-gray-300 bg-gray-50 px-1.5 py-0.5 text-center text-xs font-semibold text-gray-800">{k}</kbd></dt><dd className="text-gray-800">{v}</dd></div>)}</dl>;
const Help = ({ onClose }: { onClose: () => void }) => <div className="absolute right-3 top-3 z-10 w-72 rounded-2xl bg-white p-4 text-gray-900 shadow-2xl"><div className="mb-2 flex items-center justify-between"><b>Klavye kısayolları</b><button type="button" onClick={onClose} aria-label="Kapat" className={cn('rounded-lg p-1.5 text-gray-600 hover:bg-gray-100', FOCUS)}><X size={16} /></button></div><KeyList /></div>;

// ---- Panel: özet ---------------------------------------------------------------------------------------

const Box = ({ title, right, children, className }: { title?: string; right?: ReactNode; children: ReactNode; className?: string }) => <section className={cn('rounded-xl bg-white p-3.5 ring-1 ring-gray-200/80', className)}>{title && <div className="mb-1.5 flex items-center justify-between gap-2"><h3 className="text-sm font-bold text-gray-900">{title}</h3>{right}</div>}{children}</section>;
const Fact = ({ k, children }: { k: string; children: ReactNode }) => <div className="flex gap-3 py-0.5 text-sm"><dt className="w-[92px] shrink-0 text-gray-600">{k}</dt><dd className="min-w-0 flex-1 break-words font-medium text-gray-900">{children}</dd></div>;

function Summary({ row, board, info, time, noteBox, onSeek, onTag, onBooking, onOwn, onNote, say }: { onOwn: Props['onOwn']; row: Row; board: Board; info: SessionInfo | null; time: number; noteBox: React.RefObject<HTMLInputElement>; onSeek: (ms: number) => void; onTag: (i: number) => void; onBooking: (id: number) => void; onNote: (n: Note[]) => void; say: Props['say'] }) {
  const [text, setText] = useState(''), [busy, setBusy] = useState(false), l = row.left, t = row.trip, b = row.booking || row.later, bad = row.errors.filter(e => !e.minor);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || !info || busy) return;
    setBusy(true);
    try { const { data } = await api.post(`/admin/replay/session/${encodeURIComponent(row.id)}/notes`, { at: Math.round(time), text: text.trim() }); onNote([...info.notes, data].sort((a, c) => a.at - c.at)); setText(''); } catch { say('bad', 'Not kaydedilemedi'); } finally { setBusy(false); }
  };
  const drop = async (id: number) => { if (!info) return; try { await api.delete(`/admin/replay/notes/${id}`); onNote(info.notes.filter(n => n.id !== id)); } catch { say('bad', 'Not silinemedi'); } };
  return (
    <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
      {row.booking ? <Box className="bg-emerald-50 ring-emerald-200"><p className="flex items-center gap-1.5 text-base font-bold text-emerald-900"><Check size={18} aria-hidden />Rezervasyon yaptı</p><p className="mt-0.5 text-sm text-emerald-900">{row.booking.no}, {row.booking.name}, {euro(row.booking.price)}{row.match === 'visitor' ? ' (aynı cihazdan)' : ''}</p></Box>
        : l && <Box className={cn(lost(row) ? 'bg-amber-50 ring-amber-200' : '')}>
          <p className="flex items-center gap-1.5 text-sm font-semibold text-gray-700"><MapPin size={15} aria-hidden />Tam burada bıraktı</p>
          <p className="mt-1 text-base font-bold leading-snug text-gray-900">{l.page}</p><p className="text-sm leading-snug text-gray-900">{l.spot[0].toLocaleUpperCase('tr')}{l.spot.slice(1)}</p>
          <dl className="mt-2 border-t border-black/5 pt-2">
            {l.last && <Fact k="Son işlemi">{l.last}{l.idle !== null && <span className="font-normal text-gray-600">, {span(l.idle)} sonra çıktı</span>}</Fact>}
            {l.afterPrice !== null && row.stage !== 'landing' && <Fact k="Fiyattan">{span(l.afterPrice)} sonra çıktı{row.price !== null && <span className="font-normal text-gray-600"> ({euro(row.price)} gördü)</span>}</Fact>}
            <Fact k="Son sayfada">{span(l.stay)} kaldı</Fact>
            {row.why && <Fact k="Olası sebep">{WHY[row.why].label}<span className="block text-xs font-normal text-gray-600">{WHY[row.why].hint}</span></Fact>}
          </dl></Box>}
      {row.later && <Box className="bg-emerald-50 ring-emerald-200"><p className="text-sm font-semibold text-emerald-900">Sonradan rezervasyon yaptı: {row.later.no}, {euro(row.later.price)}</p></Box>}
      {bad.length > 0 && <Box title="Yaşadığı sorunlar"><ul className="space-y-0.5">{bad.map((e, i) => <li key={i}><button type="button" onClick={() => onSeek(Math.max(0, e.at * 1000 - 2000))} className={cn('flex w-full items-start gap-2 rounded-lg px-1.5 py-1 text-left text-sm hover:bg-gray-50', FOCUS)}><b className="w-9 shrink-0 tabular-nums text-primary-700">{clock(e.at * 1000)}</b><span className={e.t === 'rule' ? 'text-gray-700' : 'text-red-800'}>{e.label}</span></button></li>)}</ul></Box>}

      <Box title="Notlar">
        {info?.notes.map(n => <div key={n.id} className="group flex items-start gap-2 py-1 text-sm"><button type="button" onClick={() => onSeek(n.at)} className={cn('shrink-0 rounded bg-primary-50 px-1.5 text-xs font-bold leading-5 tabular-nums text-primary-700 hover:bg-primary-100', FOCUS)}>{clock(n.at)}</button><span className="min-w-0 flex-1 break-words">{n.text}</span><button type="button" onClick={() => void drop(n.id)} aria-label="Notu sil" className={cn('rounded p-1 text-gray-500 opacity-0 hover:bg-gray-100 focus-visible:opacity-100 group-hover:opacity-100', FOCUS)}><Trash2 size={13} /></button></div>)}
        {row.note && <p className="py-1 text-sm text-gray-700"><span className="text-gray-500">Eski not: </span>{row.note}</p>}
        <form onSubmit={e => void add(e)} className="mt-1 flex gap-1.5"><input ref={noteBox} value={text} onChange={e => setText(e.target.value)} maxLength={500} placeholder={`${clock(time)} anına not yaz`} aria-label="Bu ana not" className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-gray-300 px-2.5 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500" /><button type="submit" disabled={!text.trim() || busy} className={cn('min-h-[40px] rounded-lg bg-primary-600 px-3 text-sm font-semibold text-white disabled:opacity-40', FOCUS)}>Ekle</button></form>
      </Box>
      {board.tags.length > 0 && <Box title="Etiketler"><div className="flex flex-wrap gap-1.5">{board.tags.map((g, i) => { const on = row.tags.includes(g.id); return <button key={g.id} type="button" onClick={() => onTag(i)} aria-pressed={on} title={`Tuş ${i + 1}`} className={cn('rounded-md transition-opacity', FOCUS, !on && 'opacity-60 hover:opacity-100')}><TagChip tag={g} className={cn('py-1', on && 'ring-2 ring-primary-600')} /></button>; })}</div></Box>}

      {t && <Box title="Aradığı yolculuk"><dl><Fact k="Nereden">{t.from.replace(/, (Deutschland|Germany)$/, '')}</Fact><Fact k="Nereye">{t.to.replace(/, (Deutschland|Germany)$/, '')}</Fact><Fact k="Fiyat">{row.price !== null ? euro(row.price) : 'Bu kayıtta yok'}{t.km ? `, ${Math.round(t.km)} km` : ''}{t.vehicle ? `, ${t.vehicle}` : ''}</Fact>{t.date && <Fact k="Ne zaman">{dayLabel(t.date, { day: '2-digit', month: '2-digit', year: 'numeric' })}{t.time ? `, ${t.time}` : ''}{t.pax ? `, ${t.pax} kişi` : ''}{t.round ? ', gidiş dönüş' : ''}</Fact>}{row.routes > 1 && <Fact k="Denedi">{row.routes} farklı yol</Fact>}</dl></Box>}
      <Box title="Ziyaretçi"><dl>
        <Fact k="Cihaz"><DeviceIcon device={row.device} className="mr-1 inline" />{deviceName(row.device)}{row.os ? `, ${row.os}` : ''}{row.browser ? `, ${row.browser}` : ''}</Fact><Fact k="Yer">{row.city || 'Bilinmiyor'} {flag(row.country)}</Fact>
        <Fact k="Kaynak"><SrcIcon src={row.src} className="mr-1 inline" />{row.from}{row.campaign && <span className="block text-xs font-normal text-gray-600">Kampanya: {row.campaign}</span>}{row.keyword && <span className="block text-xs font-normal text-gray-600">Anahtar kelime: {row.keyword}</span>}</Fact>
        {row.active !== null && <Fact k="Aktif süre">{span(Math.min(row.active, row.dur))} / {span(row.dur)}</Fact>}<Fact k="Ziyaret">{row.visits > 1 ? `Toplam ${row.visits} ziyaret` : 'İlk ziyareti'}{row.before ? ', daha önce müşterimiz' : ''}</Fact>{row.variant && <Fact k="A/B">{row.variant}</Fact>}
        {info?.smart && <Fact k="İndirim">{smartLine(info.smart)}</Fact>}<Fact k="Kayıt no"><span className="text-xs font-normal text-gray-600">{row.id}</span></Fact></dl>
        {row.visitor && <button type="button" onClick={() => onOwn(row.visitor!, !row.own)} className={cn('mt-1.5 min-h-[36px] rounded-lg px-2 text-sm font-semibold text-primary-700 hover:bg-primary-50', FOCUS)}>{row.own ? 'Bizim cihazımız değil, yeniden say' : 'Bu bizim cihazımız, sayma'}</button>}</Box>
      <div className="flex flex-wrap gap-2 pb-2">
        {b && <button type="button" onClick={() => onBooking(b.id)} className={cn('inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-primary-600 px-3 text-sm font-semibold text-white hover:bg-primary-700', FOCUS)}><Sparkles size={15} aria-hidden />Rezervasyonu aç</button>}
        {info?.search && <a href={info.search} target="_blank" rel="noopener noreferrer" className={cn('inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 text-sm font-semibold text-gray-800 hover:bg-gray-50', FOCUS)}><ExternalLink size={15} aria-hidden />Aynı aramayı sitede aç</a>}
      </div>
    </div>
  );
}

// ---- Panel: olaylar --------------------------------------------------------------------------------------

function Log({ moments, time, loading, clicks, onClicks, onSeek }: { moments: Moment[]; time: number; loading: boolean; clicks: boolean; onClicks: () => void; onSeek: (ms: number) => void }) {
  const list = useMemo(() => moments.filter(m => clicks || KIND[m.k].major || m.k === 'field'), [moments, clicks]), box = useRef<HTMLOListElement>(null), over = useRef(false);
  const cur = list.reduce((n, m, i) => (m.at <= time + 200 ? i : n), -1);
  useEffect(() => { const el = box.current?.children[cur] as HTMLElement | undefined; if (el && !over.current) box.current!.scrollTo({ top: Math.max(0, el.offsetTop - box.current!.clientHeight / 3), behavior: 'smooth' }); }, [cur]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <label className="flex min-h-[40px] shrink-0 cursor-pointer items-center gap-2 border-b border-gray-200 bg-white px-4 text-sm text-gray-700"><input type="checkbox" checked={clicks} onChange={onClicks} className="h-4 w-4 accent-primary-600" />Tıklamaları ve okumayı da göster</label>
      <ol ref={box} onMouseEnter={() => { over.current = true; }} onMouseLeave={() => { over.current = false; }} className="relative min-h-0 flex-1 overflow-y-auto py-1.5">
        {loading && <li className="px-4 py-6 text-sm text-gray-600">Olaylar yükleniyor</li>}{!loading && !list.length && <li className="px-4 py-6 text-sm text-gray-600">Bu kayıtta işaretli olay yok.</li>}
        {list.map((m, i) => (
          <li key={i}><button type="button" onClick={() => onSeek(m.at)} aria-current={i === cur} className={cn('flex w-full items-start gap-2.5 border-l-[3px] px-3 py-1.5 text-left text-sm', FOCUS, i === cur ? 'border-primary-600 bg-primary-50' : 'border-transparent hover:bg-white', i < cur && 'text-gray-600')}>
            <span className="w-9 shrink-0 pt-px text-xs font-semibold tabular-nums text-gray-600">{clock(m.at)}</span><i className={cn('mt-1.5 h-2 w-2 shrink-0', m.k === 'page' ? 'rounded-sm' : 'rounded-full')} style={{ background: m.k === 'page' && m.step ? STEP[m.step].color : KIND[m.k].color }} aria-hidden />
            <span className={cn('min-w-0 flex-1 break-words', m.k === 'page' && 'font-bold text-gray-900', ['error', 'tech', 'rage', 'dead'].includes(m.k) && 'font-semibold text-red-800')}><Say m={m} />{m.k === 'tech' && m.detail && <span className="block text-xs font-normal text-gray-600">{m.detail}</span>}</span>
          </button></li>))}
      </ol>
    </div>
  );
}

// ---- Panel: aynı kişinin bütün ziyaretleri ------------------------------------------------------------------

function Visits({ row, info, today, onOpen, onBooking }: { row: Row; info: SessionInfo | null; today: string; onOpen: (id: string, sec: number) => void; onBooking: (id: number) => void }) {
  if (!info) return <p className="p-4 text-sm text-gray-600">Ziyaretler yükleniyor</p>;
  const items = [...info.visits.map(v => ({ at: v.at, v, b: null })), ...info.bookings.map(b => ({ at: b.at, v: null, b }))].sort((a, b) => b.at - a.at);
  if (!items.length) return <p className="p-4 text-sm text-gray-600">Bu cihazın başka ziyareti yok.</p>;
  return (
    <ol className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
      {items.map(({ v, b }) => b ? (
        <li key={`b${b.id}`} className="rounded-xl bg-emerald-50 p-3 ring-1 ring-emerald-200"><button type="button" onClick={() => onBooking(b.id)} className={cn('w-full text-left', FOCUS)}><span className="flex items-baseline justify-between gap-2 text-sm font-bold text-emerald-900"><span>Rezervasyon {b.no}</span><span className="tabular-nums">{euro(b.price)}</span></span><span className="block text-sm text-emerald-900">{b.name}, {place(b.pickup)} → {place(b.dropoff)}</span><span className="block text-xs text-emerald-800">{when(b.at, today)}{b.status === 'cancelled' ? ', iptal edildi' : ''}</span></button></li>
      ) : v && (
        <li key={v.id}><button type="button" disabled={!v.recorded || v.id === row.id} onClick={() => onOpen(v.id, 0)} className={cn('w-full rounded-xl bg-white p-3 text-left ring-1 transition-shadow enabled:hover:shadow-sm', FOCUS, v.id === row.id ? 'ring-2 ring-primary-600' : 'ring-gray-200/80')}>
          <span className="flex items-baseline justify-between gap-2 text-sm"><b>{when(v.at, today)}</b><span className="text-xs font-semibold text-primary-700">{v.id === row.id ? 'Bu kayıt' : v.recorded ? 'İzle' : 'Kaydı yok'}</span></span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-gray-600"><span className="inline-flex items-center gap-1"><DeviceIcon device={v.device} size={12} />{span(v.dur)}</span><span className="inline-flex items-center gap-1"><SrcIcon src={v.src} size={12} />{v.from}</span></span>
          {v.trip && <span className="mt-1 block text-sm text-gray-900">{place(v.trip.from)} → {place(v.trip.to)}{v.trip.price ? <b className="tabular-nums"> {euro(v.trip.price)}</b> : ''}</span>}
          <span className="mt-1.5 flex flex-wrap items-center gap-1">{v.steps.slice(0, 8).map((s, i) => <span key={i} className="inline-flex items-center gap-1 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-700"><i className="h-1.5 w-1.5 rounded-full" style={{ background: STEP[s].color }} aria-hidden />{STEP[s].label}</span>)}{v.steps.length > 8 && <span className="text-xs text-gray-600">+{v.steps.length - 8}</span>}</span>
        </button></li>))}
    </ol>
  );
}
