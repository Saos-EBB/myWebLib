/*
 * Alarm aufs Handy über ntfy, ohne Inhalt: nur Mandant, Art, Zeit.
 *
 * Handoff:  docs/kernel/betrieb/monitoring.md, Schritte 2 und 3 (Abnahme: Meldung enthält keinen Inhalt).
 * Regel:    melde() kennt nur feste Arten und nimmt als Mandant nur einen Slug. Es gibt keinen Parameter für
 *           freien Text, also kann kein Inhalt (Mail-Text, Name, Eingabe) in die Meldung geraten. Details stehen
 *           im Log beim Mandanten. Ein Fehler beim Melden stoppt nichts (Timeout 5 s, nur loggen).
 * Flut:     gleiche Art + Mandant höchstens alle 10 Minuten.
 * Herkunft: Reusable devops/betrieb-monitoring/alarm-aufs-handy-ntfy (eigener Code, Stand
 *           main). ntfy (binwiederhier/ntfy, Apache-2.0 oder GPLv2, hier Apache-2.0) wird nur
 *           betrieben, nicht ausgeliefert.
 * Env:      NTFY_URL, NTFY_TOPIC (Standard alarme), NTFY_TOKEN (tk_…, nur Schreibrecht auf das Topic)
 * Nutzer:   der Kernel (k04: Events `llm.missbrauch_verdacht` u. a. → melde). Shell-Skripte nehmen bin/alarm.sh
 *           (gleiche Arten, gleiches Format).
 */

export const ARTEN = {
  "update-zurueckgerollt": { titel: "Update zurueckgerollt", prio: 4 },
  "signatur-ungueltig": { titel: "Signatur ungueltig", prio: 5 },
  "smoke-rot": { titel: "Smoke-Test rot", prio: 4 },
  "backup-fehlt": { titel: "Backup fehlt", prio: 4 },
  "missbrauch-verdacht": { titel: "Missbrauchsverdacht", prio: 5 },
} as const;
export type Art = keyof typeof ARTEN;

export interface NtfyZiel { url: string; topic: string; token: string }

const SLUG = /^[a-z0-9-]{1,40}$/;
const zuletzt = new Map<string, number>();

/** Ziel aus der Umgebung, oder undefined, wenn NTFY_URL fehlt (dann wird nicht gemeldet). */
export function zielAusEnv(env: NodeJS.ProcessEnv = process.env): NtfyZiel | undefined {
  if (!env.NTFY_URL) return undefined;
  return { url: env.NTFY_URL, topic: env.NTFY_TOPIC || "alarme", token: env.NTFY_TOKEN ?? "" };
}

/** Titel und Text der Meldung. Enthält nur Mandant, Art und Zeit. */
export function nachricht(art: Art, mandant: string, zeit: Date): { titel: string; text: string } {
  if (!(art in ARTEN)) throw new Error(`Art unbekannt: ${art}`);
  if (!SLUG.test(mandant)) throw new Error("Mandant muss ein Slug sein"); // kein freier Text
  const t = ARTEN[art].titel;
  return { titel: `${mandant}: ${t}`, text: `${t} bei ${mandant} um ${zeit.toISOString()}. Details im Log des Mandanten.` };
}

/** Meldet an ntfy. true = zugestellt, false = gesperrt (Flut) oder nicht zustellbar. Wirft nur bei falscher Art/Slug. */
export async function melde(ziel: NtfyZiel, art: Art, mandant: string, sperreMs = 10 * 60_000): Promise<boolean> {
  const jetzt = new Date();
  const { titel, text } = nachricht(art, mandant, jetzt);
  const schluessel = `${art}:${mandant}`;
  if (jetzt.getTime() - (zuletzt.get(schluessel) ?? -Infinity) < sperreMs) return false;
  zuletzt.set(schluessel, jetzt.getTime());
  try {
    const res = await fetch(`${ziel.url.replace(/\/$/, "")}/${encodeURIComponent(ziel.topic)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ziel.token}`,
        "X-Title": titel, // Header nur ASCII: Titel ohne Umlaute, Slug ist ASCII
        "X-Priority": String(ARTEN[art].prio),
        "X-Tags": art === "missbrauch-verdacht" ? "rotating_light" : "warning",
      },
      body: text,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.error("ntfy antwortet", res.status);
    return res.ok;
  } catch (e) {
    console.error("ntfy nicht erreichbar:", (e as Error).message);
    return false;
  }
}

