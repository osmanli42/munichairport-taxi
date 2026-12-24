// Hintergrund-Jobs erst starten, wenn die Datenbank bereit ist — und so lange weiter versuchen, bis sie es ist.
// Am 24.12.2026 startete das Backend genau während eines MySQL-Updates neu: der einzige Versuch schlug fehl und
// alle Jobs (Kalender, Rechnungen, Erinnerungen, Alarme) blieben bis zum nächsten Neustart aus.
const RETRY_SECONDS = [5, 10, 20, 30, 60];

/** Ruft `init` bis zum Erfolg auf (5, 10, 20, 30, dann alle 60 s), danach genau einmal `onReady`. */
export async function startWhenDbReady(
  init: () => Promise<void>, onReady: () => void, retrySeconds: number[] = RETRY_SECONDS,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await init();
      if (attempt > 1) console.log(`Database reachable again (attempt ${attempt}).`);
      break;
    } catch (err: any) {
      const wait = retrySeconds[Math.min(attempt, retrySeconds.length) - 1];
      // ECONNREFUSED kommt als AggregateError ohne message → Code mit ausgeben
      const reason = [err?.code, err?.message].filter(Boolean).join(' ') || String(err);
      console.error(`Database init failed (attempt ${attempt}): ${reason} — background jobs not running yet, retry in ${wait}s`);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
  }
  onReady();
}
