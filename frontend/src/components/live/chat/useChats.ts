'use client';

// Posteingang, fertige Antworten und KI für den Live-Chat an einer Stelle. Senden läuft weiter über useLiveAssistAdmin (gleiche Prüfungen wie bisher).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { API } from '../board/model';
import type { CarPrice } from './quote';
import type { Greeting, GreetInput } from './GreetPicker';
import type { NightReply, NightReport } from './NightPanel';
import type { ChatFacts, Offer } from './WishStrip';
import type { AiState, Chat, ChatDay, ChatMessage, Context, Reply, Suggestions, TripCard } from './replies';

export class ChatError extends Error { constructor(message: string, public ai?: AiState) { super(message); } }
export type Draft = { body: string; key: string; tr: string; promo: string; trip?: TripCard | null };
export type ReplyInput = { cat: string; title: string; keywords: string; de: string; en: string; tr: string };

export function useChats(token: string, active: boolean, onIncoming: (c: Chat) => void) {
  const [chats, setChats] = useState<Chat[] | null>(null), [day, setDay] = useState<ChatDay | null>(null), [replies, setReplies] = useState<Reply[]>([]), [ai, setAi] = useState<AiState>('untested'), [failed, setFailed] = useState(false);
  const drafts = useRef(new Map<string, Draft>()), known = useRef<Map<string, string> | null>(null), incoming = useRef(onIncoming), busy = useRef(false);
  incoming.current = onIncoming;

  const call = useCallback(async (path: string, method = 'GET', body?: unknown, signal?: AbortSignal) => {
    const r = await fetch(`${API}/admin/live/chat${path}`, { method, signal, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { if (j.ai) setAi(j.ai); throw new ChatError(j.error || 'Bağlantı kurulamadı', j.ai); }
    return j;
  }, [token]);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const j = await call('/inbox'), list: Chat[] = j.chats;
      const before = known.current; // beim ersten Abruf nichts melden, das wären alte Nachrichten
      if (before) for (const c of list) if (c.last.from === 'visitor' && before.get(c.session_id) !== c.last_at) incoming.current(c);
      known.current = new Map(list.map(c => [c.session_id, c.last.from === 'visitor' ? c.last_at : before?.get(c.session_id) || '']));
      setChats(list); setDay(j.today); setFailed(false);
    } catch { setFailed(true); } finally { busy.current = false; }
  }, [call]);
  useEffect(() => { if (!active) return; void refresh(); const t = setInterval(() => void refresh(), 5000); return () => clearInterval(t); }, [active, refresh]);
  // Bibliothek und KI-Zustand einmal laden; war der Server gerade weg, beim nächsten Abruf noch einmal
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { if (!active || loaded || failed) return; Promise.all([call('/replies'), call('/ai')]).then(([r, a]) => { setReplies(r.replies); setAi(a.state); setLoaded(true); }).catch(() => undefined); }, [active, loaded, failed, chats, call]);

  return useMemo(() => ({
    chats, day, replies, ai, failed, drafts: drafts.current, refresh,
    thread: (id: string): Promise<{ messages: ChatMessage[]; context: Context | null }> => call(`/thread/${encodeURIComponent(id)}`),
    archive: async (q: string, days: number, signal: AbortSignal): Promise<Chat[]> => (await call(`/archive?${new URLSearchParams({ q, days: String(days) })}`, 'GET', undefined, signal)).chats,
    suggest: async (o: { session_id: string; lang: string; doing: string; auto?: boolean; fresh?: boolean; facts?: boolean; offer?: Offer | null }): Promise<Suggestions> => { const j = await call('/suggest', 'POST', o); setAi('ok'); return j; },
    /** Fahrtwunsch aus dem Chat mit geprüfter Adresse und Fahrtenplan */
    facts: async (id: string, auto: boolean): Promise<ChatFacts | null> => (await call('/facts', 'POST', { session_id: id, auto })).facts,
    night: (days: number): Promise<NightReport> => call(`/night?days=${days}`),
    nightTry: (messages: Array<{ from: 'visitor' | 'agent'; text: string; trip?: TripCard | null }>, shift: 'night' | 'day'): Promise<NightReply> => call('/night/try', 'POST', { messages, shift }),
    translate: async (text: string, to: string): Promise<string> => { const j = await call('/translate', 'POST', { text, to }); setAi('ok'); return j.text; },
    /** Streckenpreise so, wie dieser Besucher sie bekommt */
    prices: async (id: string, o: { pickup: string; dropoff: string; distance_km: number }): Promise<CarPrice[]> => (await call('/prices', 'POST', { session_id: id, ...o })).cars,
    saveReply: async (key: string | null, input: (ReplyInput & { hidden?: boolean }) | { hidden: boolean }): Promise<Reply> => { const j = await call(key ? `/replies/${key}` : '/replies', key ? 'PUT' : 'POST', input); setReplies(j.replies); return (j.replies as Reply[]).find(r => r.key === j.key)!; },
    resetReply: async (key: string) => { setReplies((await call(`/replies/${key}`, 'DELETE')).replies); },
    greetings: async (): Promise<Greeting[]> => (await call('/greetings')).greetings,
    saveGreeting: async (key: string | null, input: GreetInput): Promise<{ key: string; greetings: Greeting[] }> => call(key ? `/greetings/${key}` : '/greetings', key ? 'PUT' : 'POST', input),
    resetGreeting: async (key: string): Promise<Greeting[]> => (await call(`/greetings/${key}`, 'DELETE')).greetings,
    closeAtVisitor: async (id: string) => {
      const r = await fetch(`${API}/admin/live-assist/close`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ session_id: id }) });
      if (!r.ok) throw new ChatError('Müşteride kapatılamadı');
    },
    image: async (id: number): Promise<string> => { const r = await fetch(`${API}/admin/live-assist/file/${id}`, { headers: { Authorization: `Bearer ${token}` } }); if (!r.ok) throw new Error(String(r.status)); return URL.createObjectURL(await r.blob()); },
  }), [chats, day, replies, ai, failed, refresh, call, token]);
}
export type Chats = ReturnType<typeof useChats>;
