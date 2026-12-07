import { zeigeToast, type ToastArt } from "./atome/toast.js";

/**
 * Browser-Seite des Echtzeit-Kanals (Handoff k08): EventSource auf GET /api/kernel/echtzeit.
 * Der Kernel schickt jede Nachricht als `data: {"event":"<modul>.<name>","daten":…}`; verteilt wird hier.
 * Reconnect mit Last-Event-ID macht der Browser selbst.
 */

export interface Quelle {
  onmessage: ((m: { data: string }) => void) | null;
  close(): void;
}

export type EchtzeitHoerer = (event: string, daten: unknown) => void;

export interface EchtzeitVerbindung {
  /** Hört auf alle Events. Liefert die Abmeldung. */
  auf(fn: EchtzeitHoerer): () => void;
  schliessen(): void;
}

export function verbindeEchtzeit(opt: { pfad?: string; quelle?: (url: string) => Quelle } = {}): EchtzeitVerbindung {
  const hoerer = new Set<EchtzeitHoerer>();
  const q = (opt.quelle ?? ((u) => new EventSource(u, { withCredentials: false }) as unknown as Quelle))(opt.pfad ?? "/api/kernel/echtzeit");
  q.onmessage = (m) => {
    let x: { event?: unknown; daten?: unknown };
    try { x = JSON.parse(m.data); } catch { return; }
    if (typeof x?.event !== "string") return;
    for (const h of hoerer) h(x.event, x.daten);
  };
  return {
    auf(fn) { hoerer.add(fn); return () => { hoerer.delete(fn); }; },
    schliessen() { hoerer.clear(); q.close(); },
  };
}

/**
 * Admin-Alarm (ersetzt S3 ShopAlertsGateway, Raum „admin“): ein Modul sendet
 * `ctx.echtzeit.an({ recht: "<modul>.admin" }, "<modul>.alarm", { text, art? })`. Liefert den Toast-Text oder null.
 */
export function alarmText(event: string, daten: unknown): { text: string; art: ToastArt } | null {
  const m = /^([a-z][a-z0-9-]*)\.alarm$/.exec(event);
  if (!m || typeof daten !== "object" || daten === null) return null;
  const { text, art } = daten as { text?: unknown; art?: unknown };
  if (typeof text !== "string" || !text.trim()) return null;
  return { text: `${m[1]}: ${text.slice(0, 300)}`, art: art === "fehler" ? "fehler" : "info" };
}

/** Zeigt jeden Alarm als Toast, der bleibt, bis er geschlossen wird. Liefert die Abmeldung. */
export function hoereAlarme(e: EchtzeitVerbindung, zeige: typeof zeigeToast = zeigeToast): () => void {
  return e.auf((event, daten) => {
    const a = alarmText(event, daten);
    if (a) zeige(a.text, { art: a.art, dauerMs: 0 });
  });
}
