// Replay "derin analiz": kayıtların içindeki tıklamalara bakıp müşterinin göremediğimiz sıkıntılarını bulur.
//   dead   = düğmeye / bağlantıya bastı, 2 saniye içinde sayfada hiçbir şey değişmedi
//            (ekranda zaten sitenin uyarısı duruyorsa sayılmaz: «Suchen»e ikinci kez basınca aynı uyarı kalır)
//   rage   = aynı yere art arda 3+ kez bastı ve sayfa tepki vermedi
//   active = gerçekten bir şey yaptığı saniyeler (boş bekleme hariç)
// Arka planda, sunucuyu yormayacak küçük partilerle çalışır; sonuç replay_insights tablosuna yazılır.

import { query, run } from '../db';
import { ensureReplayTables, replayNow } from './replayBoard';
import type { Hit } from './replayLeave';

const DAYS = 30, IDLE_S = 300, MAX_SESSION_BYTES = 25_000_000, BATCH_BYTES = 6_000_000, PART_BYTES = 2_000_000, TICK_MS = 60_000;
/** Bu süre içinde sayfada bir şey kıpırdarsa tıklama işe yaramıştır */
const REACT_MS = 2000;

/** Sitenin müşteriye yazdığı uyarı (adres, tarih, 1,5 saat kuralı, havalimanı dışı): «Bitte Zieladresse auswählen», «Please select a date», «Route konnte nicht berechnet werden» … */
const WARNING = /^((rückfahrt|return|dönüş)\s*:\s*)?((bitte|please|lütfen)\s.*(adress|address|adres|destination|pick-?up|ziel\b|\bdatum\b|\bdate\b|tarih|uhrzeit|\btime\b|saat|liste|\blist\b)|route konnte nicht|could not calculate|rota hesaplanamadı|buchungen müssen mindestens|bookings must be made|rezervasyon\S* en az|wir bieten nur|we only offer|sadece havaliman)/i;

/** Tepki beklenmeyen yer: ne "tepki yok" ne "üst üste" sayılır */
const QUIET = { label: '', stepper: true };
/** Sokağı yazdı, ev numarası yok: hata sayılmaz, yalnızca bilinir */
const NUMBER = /hausnummer eingeben|street and house number|ev numarası ile/i;
type El = { tag: string; a: Record<string, any>; parent: number; text: string };

/** Bir oturumun rrweb olaylarını okur. Olaylar parça parça verilebilir; düğüm ağacı aradaki değişikliklerle güncel tutulur. */
export class ClickReader {
  private els = new Map<number, El>();
  private clicks: Array<{ ts: number; x: number; y: number; label: string | null; stepper: boolean; answered: boolean }> = [];
  private warnings = new Set<number>(); private numbers: number[] = []; private now = 0;
  private lastTs = 0; private href = '';
  start = 0; activeMs = 0;

  private add(node: any, parent: number) {
    if (!node) return;
    // rrweb: 2 = eleman, 3 = yazı
    if (node.type === 2) this.els.set(node.id, { tag: node.tagName, a: node.attributes || {}, parent, text: '' });
    else if (node.type === 3) { this.els.set(node.id, { tag: '#text', a: {}, parent, text: String(node.textContent || '') }); this.noteWarning(node.id, String(node.textContent || '')); }
    for (const c of node.childNodes || []) this.add(c, node.id);
  }
  private noteWarning(id: number, text: string) {
    const t = text.trim();
    if (t.length < 200 && NUMBER.test(t) && this.numbers.length < 4 && !this.numbers.some((n) => this.now - n < 5000)) this.numbers.push(this.now);
    if (t.length < 200 && WARNING.test(t)) this.warnings.add(id); else this.warnings.delete(id);
  }
  /** Şu an ekranda duran bir uyarı var mı (silinen parçanın içindekiler <html>'e bağlı değildir) */
  private warned(): boolean {
    return Array.from(this.warnings).some((id) => { for (let i = 0, e = this.els.get(id); e && i < 80; i++, e = this.els.get(e.parent)) if (e.tag === 'html') return true; return false; });
  }
  /** Düğmenin o an görünen adı */
  private name(id: number): string {
    const e = this.els.get(id)!;
    let text = String(e.a['aria-label'] || '');
    if (!text) this.els.forEach((t, own) => { if (t.tag !== '#text' || text.length > 60) return; for (let i = 0, k = t.parent; i < 6; i++) { if (k === id) { text += ` ${t.text}`; return; } const up = this.els.get(k); if (!up) return; k = up.parent; } });
    return (text.trim() || String(e.a.title || '')).replace(/\s+/g, ' ').trim().slice(0, 40);
  }
  /** Tıklanan yerin en yakın düğmesi veya bağlantısı; tepkisi kayda girmeyenler (telefon, WhatsApp, yeni sekme, giriş alanı, zaten açık olan sayfa) QUIET, düğme olmayan yer null döner */
  private target(id: number): { label: string; stepper: boolean } | null {
    for (let i = 0, at = id, e = this.els.get(id); e && i < 8; i++, at = e.parent, e = this.els.get(at)) {
      if (/^(input|textarea|select|label|iframe|video|option|summary)$/.test(e.tag)) return QUIET;
      const button = e.tag === 'button' || e.a.role === 'button', link = e.tag === 'a' && e.a.href;
      if (!button && !link) continue;
      if (e.a.disabled != null && e.a.disabled !== false) return { label: `«${this.name(at)}» (kapalı düğme)`, stepper: false };
      if (link && (/^(tel:|mailto:|whatsapp:|sms:)|wa\.me|api\.whatsapp/i.test(String(e.a.href)) || e.a.target === '_blank' || bare(String(e.a.href)) === bare(this.href))) return QUIET;
      const n = this.name(at);
      // Dil düğmesi, ödeme kutusu, boş adresleri yer değiştirme: basmak sayfayı değiştirmeyebilir, sorun değildir
      return n && !/^(DE|EN|TR)$|^(barzahlung|kreditkarte|überweisung|cash|credit card|bank transfer|nakit|kredi kart|adressen tauschen|swap addresses|adresleri değiştir)/i.test(n) ? { label: `«${n}»`, stepper: /^[+−–\-▲▼‹›<>\d]{1,2}$/.test(n) } : QUIET;
    }
    return null;
  }

  push(events: any[]) {
    for (const ev of events) {
      const ts = Number(ev?.timestamp);
      if (!ts) continue;
      if (!this.start) this.start = ts;
      this.now = ts;
      const d = ev.data || {};
      if (ev.type === 2) { this.els.clear(); this.warnings.clear(); this.add(d.node, 0); this.react(ts); }
      else if (ev.type === 4) { this.href = String(d.href || ''); this.react(ts); } // yeni sayfa
      else if (ev.type === 3) {
        if (d.source === 0) {
          for (const x of d.removes || []) { this.els.delete(x.id); this.warnings.delete(x.id); }
          for (const a of d.adds || []) this.add(a.node, a.parentId);
          for (const t of d.texts || []) { const own = this.els.get(t.id); if (own) { own.text = String(t.value || ''); this.noteWarning(t.id, String(t.value || '')); } }
          for (const a of d.attributes || []) { const e = this.els.get(a.id); if (e) Object.assign(e.a, a.attributes); }
          this.react(ts);
        } else if (d.source === 3 || d.source === 5 || d.source === 8 || d.source === 13) this.react(ts); // kaydırma, yazma, stil
        else if (d.source === 2 && (d.type === 5 || d.type === 6)) this.react(ts, true); // odak
        else if (d.source === 2 && d.type === 2) {
          const t = this.target(d.id);
          this.clicks.push({ ts, x: Number(d.x) || 0, y: Number(d.y) || 0, label: t?.label || null, stepper: !!t?.stepper, answered: this.warned() });
        }
        // Kullanıcının kendi hareketi: fare, dokunma, kaydırma, yazma
        if ([1, 2, 3, 5, 6].includes(d.source)) { if (this.lastTs && ts > this.lastTs) this.activeMs += Math.min(ts - this.lastTs, 5000); this.lastTs = ts; }
      }
    }
  }
  /** Sayfa tepki verdi: son saniyelerdeki tıklamalar cevaplandı. Odak değişimi tıklamanın kendisinden gelir, düğme için cevap sayılmaz. */
  private react(ts: number, focusOnly = false) {
    if (focusOnly) return;
    for (let i = this.clicks.length - 1; i >= 0 && ts - this.clicks[i].ts <= REACT_MS; i--) if (ts >= this.clicks[i].ts) this.clicks[i].answered = true;
  }

  result(end: number): { rage: number; dead: number; active: number; hits: Hit[] } {
    const hits: Hit[] = [], used = new Set<number>(), c = this.clicks;
    for (let i = 0; i < c.length; i++) {
      if (used.has(i)) continue;
      let j = i;
      while (j + 1 < c.length && c[j + 1].ts - c[j].ts <= 1200 && Math.hypot(c[j + 1].x - c[i].x, c[j + 1].y - c[i].y) < 40) j++;
      const group = c.slice(i, j + 1);
      if (group.length >= 3 && !group.some((g) => g.stepper) && group.filter((g) => !g.answered).length >= 2) {
        hits.push({ k: 'rage', at: group[0].ts - this.start, label: group.find((g) => g.label)?.label || 'Boş alan' });
        for (let n = i; n <= j; n++) used.add(n);
        i = j;
      }
    }
    // Kaydın son 2 saniyesindeki tıklama çoğunlukla sayfadan çıkıştır: tepki kayda yetişmemiştir
    c.forEach((x, i) => { if (!used.has(i) && x.label && !x.stepper && !x.answered && end - x.ts > REACT_MS + 500) hits.push({ k: 'dead', at: x.ts - this.start, label: x.label }); });
    hits.sort((a, b) => a.at - b.at);
    const numbers: Hit[] = this.numbers.map((n) => ({ k: 'number', at: n - this.start, label: 'Ev numarası istendi' }));
    return { rage: hits.filter((h) => h.k === 'rage').length, dead: hits.filter((h) => h.k === 'dead').length, active: Math.round(this.activeMs / 1000), hits: [...hits.slice(0, 12), ...numbers] };
  }
}
const bare = (url: string) => url.replace(/^https?:\/\/[^/]+/, '').replace(/[?#].*$/, '').replace(/\/$/, '');

/** Bir oturumu birkaç MB'lık parçalar halinde okuyup çözer (kaydın tamamı aynı anda belleğe alınmaz) */
export async function analyseSession(sessionId: string): Promise<{ rage: number; dead: number; active: number; hits: Hit[] }> {
  const chunks = await query<{ id: number; bytes: number }>('SELECT id, bytes FROM session_recordings WHERE session_id = ? ORDER BY first_event_ts, id', [sessionId]);
  const reader = new ClickReader();
  let end = 0;
  for (let i = 0; i < chunks.length;) {
    const part: number[] = [];
    for (let size = 0; i < chunks.length && (!part.length || size + Number(chunks[i].bytes) < PART_BYTES); i++) { part.push(chunks[i].id); size += Number(chunks[i].bytes); }
    const rows = await query<any>(`SELECT id, events_json, last_event_ts FROM session_recordings WHERE id IN (${part.map(() => '?').join(',')})`, part);
    for (const row of rows.sort((x: any, y: any) => part.indexOf(x.id) - part.indexOf(y.id))) {
      try { reader.push(JSON.parse(row.events_json)); } catch { /* bozuk parça */ }
      end = Math.max(end, Number(row.last_event_ts) || 0);
    }
  }
  return reader.result(end);
}

// ---- Arka plan işi ----------------------------------------------------------------------------

let pending: number | null = null, busy = false;
export const analysisState = () => ({ pending });

/** Bitmiş (5 dk'dır yeni parça gelmeyen) ve daha önce okunmamış kayıtlardan bir parti */
async function runBatch(): Promise<number> {
  await ensureReplayTables();
  const now = replayNow(), sql = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  const todo = await query<any>(`SELECT r.session_id, r.last_id, r.bytes FROM (
        SELECT session_id, MAX(id) AS last_id, SUM(bytes) AS bytes, MAX(created_at) AS until FROM session_recordings WHERE created_at >= ? AND created_at < ? GROUP BY session_id) r
      LEFT JOIN replay_insights i ON i.session_id = r.session_id
      WHERE r.until < ? AND (i.session_id IS NULL OR i.last_chunk_id < r.last_id) ORDER BY r.last_id DESC`, [sql(now - DAYS * 86_400_000), sql(now), sql(now - IDLE_S * 1000)]);
  pending = todo.length;
  let bytes = 0, done = 0;
  for (const t of todo) {
    if (bytes > BATCH_BYTES) break;
    // Çok uzun kayıtlar (saatlerce açık kalan sekme) belleği zorlar: boş sonuçla işaretlenir
    const big = Number(t.bytes) > MAX_SESSION_BYTES, r = big ? { rage: 0, dead: 0, active: null, hits: [] } : await analyseSession(t.session_id);
    await run(`INSERT INTO replay_insights (session_id, last_chunk_id, rage, dead, active_s, detail) VALUES (?, ?, ?, ?, ?, ?)
               ON DUPLICATE KEY UPDATE last_chunk_id = VALUES(last_chunk_id), rage = VALUES(rage), dead = VALUES(dead), active_s = VALUES(active_s), detail = VALUES(detail), analysed_at = NOW()`,
      [t.session_id, t.last_id, r.rage, r.dead, r.active, r.hits.length ? JSON.stringify(r.hits) : null]);
    bytes += big ? 0 : Number(t.bytes); done++;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  pending = todo.length - done;
  return done;
}

export function startReplayAnalysisJob(enabled: () => Promise<boolean>): void {
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { if (await enabled()) await runBatch(); } catch (e: any) { console.error('[replay-analysis]', e.message); } finally { busy = false; }
  };
  setTimeout(tick, 90_000).unref();
  setInterval(tick, TICK_MS).unref();
}
export { runBatch as runReplayAnalysis };
