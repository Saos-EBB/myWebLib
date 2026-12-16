/**
 * Reiner Zustand der Chat-Seiten (ohne React, darum einzeln testbar): Nachrichtenliste mit optimistischem Senden.
 * Muster: Reusable frontend/echtzeit/chat-scroll-und-optimistisches-senden (Herkunft; neu geschrieben für die
 * Kernel-API: eine vorläufige Nachricht mit eigener Kennung, bei Erfolg durch die echte ersetzt, bei Fehler markiert).
 */

export interface Bild { readonly id: string; readonly varianten: Readonly<Record<string, string>> }

export interface Nachricht {
  readonly id: string;
  readonly unterhaltungId: string;
  readonly absenderId: string;
  readonly inhalt: string | null;
  readonly bild: Bild | null;
  readonly gesendet: string;
  readonly geloescht: boolean;
}

export type Eintrag = Nachricht & { readonly zustand?: "sendet" | "fehler" };

export interface Teilnehmer { readonly id: string; readonly anzeigename: string | null; readonly bild: Bild | null }

export interface Unterhaltung {
  readonly id: string;
  readonly art: "direkt" | "gruppe";
  readonly titel: string | null;
  readonly erstellt: string;
  readonly letzteNachrichtAm: string | null;
  readonly teilnehmer: readonly Teilnehmer[];
  readonly letzteNachricht: Nachricht | null;
}

/** Vorläufige Nachricht: die Kennung beginnt mit `lokal-`, damit sie nie mit einer echten kollidiert. */
export function optimistisch(liste: readonly Eintrag[], lokalId: string, text: string, ich: string, unterhaltungId: string, jetzt: Date = new Date()): Eintrag[] {
  return [...liste, { id: `lokal-${lokalId}`, unterhaltungId, absenderId: ich, inhalt: text, bild: null, gesendet: jetzt.toISOString(), geloescht: false, zustand: "sendet" }];
}

/** Echte Nachricht anhängen, ohne Dublette (kommt per SSE und per Antwort, in beliebiger Reihenfolge). */
export function anhaengen(liste: readonly Eintrag[], n: Nachricht): Eintrag[] {
  return liste.some((x) => x.id === n.id) ? [...liste] : [...liste, n];
}

/** Antwort des Servers: die vorläufige durch die echte ersetzen; hat SSE sie schon gebracht, nur die vorläufige entfernen. */
export function bestaetigt(liste: readonly Eintrag[], lokalId: string, echt: Nachricht): Eintrag[] {
  const ohne = liste.filter((x) => x.id !== `lokal-${lokalId}`);
  return ohne.some((x) => x.id === echt.id) ? ohne : [...liste.map((x) => (x.id === `lokal-${lokalId}` ? echt : x))];
}

export function fehlgeschlagen(liste: readonly Eintrag[], lokalId: string): Eintrag[] {
  return liste.map((x) => (x.id === `lokal-${lokalId}` ? { ...x, zustand: "fehler" as const } : x));
}

export const verwerfen = (liste: readonly Eintrag[], lokalId: string): Eintrag[] => liste.filter((x) => x.id !== `lokal-${lokalId}`);

/** Gelöscht: Inhalt und Bild weg, die Zeile bleibt als Hinweis. */
export function alsGeloescht(liste: readonly Eintrag[], id: string): Eintrag[] {
  return liste.map((x) => (x.id === id ? { ...x, inhalt: null, bild: null, geloescht: true } : x));
}

/** Ältere Seite (älteste zuerst) vor die Liste setzen, ohne Dubletten. */
export function aelterVoran(liste: readonly Eintrag[], seite: readonly Nachricht[]): Eintrag[] {
  const da = new Set(liste.map((x) => x.id));
  return [...seite.filter((n) => !da.has(n.id)), ...liste];
}

/** Scroll unten halten nur, wenn man schon unten war (sonst springt die Ansicht, während man älteres liest). */
export const warUnten = (scrollHoehe: number, scrollTop: number, clientHoehe: number, toleranz = 24): boolean =>
  scrollHoehe - scrollTop - clientHoehe <= toleranz;

const FORMAT = new Intl.DateTimeFormat("de-AT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Vienna" });
/** Anzeige in der Zeitzone des Kernels; gespeichert wird UTC. */
export const zeitText = (iso: string): string => FORMAT.format(new Date(iso));

/** Name der Unterhaltung: Titel der Gruppe, sonst die anderen Teilnehmer. */
export function titelVon(u: Pick<Unterhaltung, "titel" | "teilnehmer">, ich: string | null): string {
  if (u.titel) return u.titel;
  const namen = u.teilnehmer.filter((t) => t.id !== ich).map((t) => t.anzeigename ?? "Unbekannt");
  return namen.length ? namen.join(", ") : "Unterhaltung";
}

/** Vorschau der letzten Nachricht für die Liste. */
export function vorschau(n: Nachricht | null): string {
  if (!n) return "Noch keine Nachrichten";
  if (n.geloescht) return "Nachricht gelöscht";
  return n.inhalt ?? "Bild";
}

export const bildUrl = (b: Bild | null): string | null => (b ? b.varianten.klein ?? Object.values(b.varianten)[0] ?? null : null);

/**
 * Event des Echtzeit-Kanals auf die Liste einer Unterhaltung anwenden. Fremde Unterhaltungen und unbekannte Events
 * ändern nichts (gleiche Liste zurück).
 */
export function wendeEchtzeitAn(liste: readonly Eintrag[], unterhaltungId: string, event: string, daten: unknown): readonly Eintrag[] {
  const d = daten as { unterhaltungId?: unknown; nachricht?: Nachricht; nachrichtId?: unknown } | null;
  if (typeof d !== "object" || d === null || d.unterhaltungId !== unterhaltungId) return liste;
  if (event === "chat.nachricht" && d.nachricht && typeof d.nachricht.id === "string") return anhaengen(liste, d.nachricht);
  if (event === "chat.geloescht" && typeof d.nachrichtId === "string") return alsGeloescht(liste, d.nachrichtId);
  return liste;
}
