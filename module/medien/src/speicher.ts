import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

/**
 * Wo die Dateien liegen. Schlüssel = Medien-ID + Variante, nie ein Name aus der Anfrage.
 * Heute nur `datei`, `s3` (aws4fetch) kommt in Schritt 3.
 */
export interface Speicher {
  schreiben(id: string, variante: string, bytes: Buffer): Promise<void>;
  /** null, wenn es die Datei nicht gibt. */
  lesen(id: string, variante: string): Promise<Buffer | null>;
  /** Löscht die genannten Varianten, die anderen bleiben; fehlende sind kein Fehler (idempotent). */
  loeschen(id: string, varianten: readonly string[]): Promise<void>;
  /** Für smoke: Speicher erreichbar und beschreibbar, sonst Fehler. */
  pruefe(): Promise<void>;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VARIANTE = /^[a-z0-9][a-z0-9-]{0,30}$/;

export function pruefeSchluessel(id: string, variante: string): void {
  if (!ID.test(id)) throw new Error(`Medien-ID ungültig: ${JSON.stringify(id)}`);
  if (!VARIANTE.test(variante)) throw new Error(`Variante ungültig: ${JSON.stringify(variante)}`);
}

/**
 * Dateien unter einem Wurzelordner: `<wurzel>/<id>/<variante>`. Zwei Sperren gegen Pfad-Traversal:
 * Schlüssel nur aus festen Zeichen, und der aufgelöste Pfad muss unter der Wurzel liegen
 * (Reusable backend/http-server/kundendateien-nur-aus-unterordner).
 */
export class DateiSpeicher implements Speicher {
  readonly #wurzel: string;
  constructor(wurzel: string) {
    this.#wurzel = resolve(wurzel);
  }

  #pfad(id: string, variante?: string): string {
    pruefeSchluessel(id, variante ?? "x");
    const p = resolve(this.#wurzel, id, ...(variante ? [variante] : []));
    if (!p.startsWith(this.#wurzel + sep)) throw new Error("Pfad liegt außerhalb des Speichers");
    return p;
  }

  async schreiben(id: string, variante: string, bytes: Buffer): Promise<void> {
    const ziel = this.#pfad(id, variante);
    await mkdir(this.#pfad(id), { recursive: true });
    // Erst fertig schreiben, dann umbenennen: niemand liest eine halbe Datei.
    const tmp = `${ziel}.${randomUUID()}.tmp`;
    await writeFile(tmp, bytes, { flag: "wx" });
    await rename(tmp, ziel);
  }

  async lesen(id: string, variante: string): Promise<Buffer | null> {
    try {
      return await readFile(this.#pfad(id, variante));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  async loeschen(id: string, varianten: readonly string[]): Promise<void> {
    for (const v of varianten) await rm(this.#pfad(id, v), { force: true });
    // Ordner nur weg, wenn leer: andere Varianten bleiben.
    await rmdir(this.#pfad(id)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT" && e.code !== "ENOTEMPTY") throw e;
    });
  }

  async pruefe(): Promise<void> {
    await mkdir(this.#wurzel, { recursive: true });
    const probe = join(this.#wurzel, `.smoke-${randomUUID()}`);
    await writeFile(probe, "ok");
    await rm(probe);
    if (!(await stat(this.#wurzel)).isDirectory()) throw new Error("Speicher ist kein Ordner");
  }
}
