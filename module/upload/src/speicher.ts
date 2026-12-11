import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

/**
 * Dateien flach unter einem Ordner außerhalb des Webroots: `<wurzel>/<uuid>`. Der Name kommt nie aus der Anfrage.
 * Zwei Sperren gegen Pfad-Traversal: Schlüssel nur als UUID, aufgelöster Pfad muss unter der Wurzel liegen
 * (Muster aus module/medien/src/speicher.ts, Reusable backend/http-server/kundendateien-nur-aus-unterordner).
 */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class DateiSpeicher {
  readonly #wurzel: string;
  constructor(wurzel: string) {
    this.#wurzel = resolve(wurzel);
  }

  #pfad(id: string): string {
    if (!ID.test(id)) throw new Error(`Datei-ID ungültig: ${JSON.stringify(id)}`);
    const p = resolve(this.#wurzel, id);
    if (!p.startsWith(this.#wurzel + sep)) throw new Error("Pfad liegt außerhalb des Speichers");
    return p;
  }

  async schreiben(id: string, bytes: Buffer): Promise<void> {
    await mkdir(this.#wurzel, { recursive: true, mode: 0o700 });
    await writeFile(this.#pfad(id), bytes, { flag: "wx", mode: 0o600 });
  }

  /** null, wenn es die Datei nicht gibt. */
  async lesen(id: string): Promise<Buffer | null> {
    try {
      return await readFile(this.#pfad(id));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  /** Fehlende Dateien sind kein Fehler (idempotent). */
  async loeschen(ids: readonly string[]): Promise<void> {
    for (const id of ids) await rm(this.#pfad(id), { force: true });
  }

  async pruefe(): Promise<void> {
    await mkdir(this.#wurzel, { recursive: true, mode: 0o700 });
    const probe = join(this.#wurzel, `.smoke-${randomUUID()}`);
    await writeFile(probe, "ok");
    await rm(probe);
    if (!(await stat(this.#wurzel)).isDirectory()) throw new Error("Speicher ist kein Ordner");
  }
}
