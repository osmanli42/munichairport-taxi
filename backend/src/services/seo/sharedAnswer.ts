/**
 * One shared answer for a public endpoint. However many visitors ask, the database is read at most once per `ms`
 * and by one reader at a time; while it is refreshed (or cannot be read) everybody gets the last answer.
 * Without this a slow database meant: website gives up after 1.5 s → next page asks again → the few database
 * connections, which bookings use too, stay occupied.
 */
const STUCK_MS = 15_000;

export function sharedAnswer<T>(ms: number, load: () => Promise<T>) {
  let last: { at: number; v: T } | null = null;
  let busy: { since: number; round: number; p: Promise<T> } | null = null;
  let round = 0;
  const read = (): Promise<T> => {
    if (busy && busy.round === round && Date.now() - busy.since < STUCK_MS) return busy.p;
    const mine = round;
    const p = load().then((v) => { if (mine === round) last = { at: Date.now(), v }; return v; }).finally(() => { if (busy?.p === p) busy = null; });
    busy = { since: Date.now(), round: mine, p };
    return p;
  };
  return {
    async get(): Promise<T> {
      if (last && last.at && Date.now() - last.at < ms) return last.v;
      if (last && last.at) { void read().catch(() => undefined); return last.v; }
      try { return await read(); } catch (e) { if (last) return last.v; throw e; }
    },
    /** After a change in the admin: the next visitor gets the new state. */
    clear() { round++; if (last) last.at = 0; },
  };
}
