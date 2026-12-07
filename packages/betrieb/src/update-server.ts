/*
 * Update-Server für selbst gehostete Kunden: Lizenz-Key rein, signiertes Image (per Digest) raus.
 *
 * Handoff:  docs/kernel/betrieb/updates.md, Schritt 4. Anleitung: docs/betrieb.md „Selbst gehostete Kunden“.
 * Ablauf:   GET /v1/update mit `Authorization: Bearer <key>`. Der Server sucht sha256(key) in lizenzen.json,
 *           prüft `bis` und antwortet mit dem Image des Kanals aus releases.json. Der Kunde zieht selbst
 *           (bin/update-selbst.sh) und prüft dort die Signatur: der Server muss also nicht vertrauenswürdig sein,
 *           er sagt nur, welches Image dran ist.
 * Dateien:  lizenzen.json  { "<sha256 hex des Keys>": { "kunde": "<slug>", "kanal": "security"|"voll", "bis": "YYYY-MM-DD" } }
 *           releases.json  { "security": "<name>@sha256:…", "voll": "<name>@sha256:…" }
 *           Beide werden bei jeder Anfrage neu gelesen: Lizenz oder Release ändern = Datei ändern, kein Neustart.
 *           Keys stehen nur gehasht in der Datei.
 * Antwort:  200 { kunde, kanal, image, bis } | 401 Key fehlt/unbekannt | 403 abgelaufen | 404 sonst | 500 Datei kaputt
 * Aufruf:   node packages/betrieb/dist/update-server.js serve <ordner> [port]   (Standard 8090, nur 127.0.0.1)
 *           node packages/betrieb/dist/update-server.js key                    neuer Key + Zeile für lizenzen.json
 * Herkunft: eigener Code, plain node:http wie der Kernel (docs/kernel/README.md).
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface Lizenz { kunde: string; kanal: "security" | "voll"; bis: string }
const DIGEST = /^[a-z0-9.:/_-]+@sha256:[0-9a-f]{64}$/;

export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

export function neuerKey(): { key: string; hash: string } {
  const key = "lz_" + randomBytes(24).toString("base64url");
  return { key, hash: hashKey(key) };
}

/** Entscheidet für einen Key. heute = YYYY-MM-DD (UTC). Wirft bei kaputten Dateien. */
export function antwort(ordner: string, key: string | undefined, heute: string): { status: number; body: object } {
  if (!key) return { status: 401, body: { fehler: "Lizenz-Key fehlt" } };
  const lizenzen = JSON.parse(readFileSync(join(ordner, "lizenzen.json"), "utf8")) as Record<string, Lizenz>;
  const l = Object.hasOwn(lizenzen, hashKey(key)) ? lizenzen[hashKey(key)] : undefined;
  if (!l) return { status: 401, body: { fehler: "Lizenz unbekannt" } };
  if (!/^\d{4}-\d\d-\d\d$/.test(l.bis) || (l.kanal !== "security" && l.kanal !== "voll")) throw new Error(`Lizenz von ${l.kunde} kaputt`);
  if (l.bis < heute) return { status: 403, body: { fehler: "Lizenz abgelaufen", bis: l.bis } };
  const releases = JSON.parse(readFileSync(join(ordner, "releases.json"), "utf8")) as Record<string, string>;
  const image = releases[l.kanal];
  if (typeof image !== "string" || !DIGEST.test(image)) throw new Error(`releases.json: ${l.kanal} fehlt oder ohne Digest`);
  return { status: 200, body: { kunde: l.kunde, kanal: l.kanal, image, bis: l.bis } };
}

export function updateServer(ordner: string): Server {
  return createServer((req, res) => {
    const senden = (status: number, body: object) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
    };
    if (req.method !== "GET" || req.url !== "/v1/update") return senden(404, { fehler: "unbekannt" });
    const m = /^Bearer (\S{10,200})$/.exec(req.headers.authorization ?? "");
    try {
      const a = antwort(ordner, m?.[1], new Date().toISOString().slice(0, 10));
      senden(a.status, a.body);
    } catch (e) {
      console.error("update-server:", (e as Error).message);
      senden(500, { fehler: "Server-Konfiguration kaputt" });
    }
  });
}

if (require.main === module) {
  const [cmd, ordner, port] = process.argv.slice(2);
  if (cmd === "key") {
    const { key, hash } = neuerKey();
    console.log(`Key (an den Kunden, nicht speichern): ${key}`);
    console.log(`lizenzen.json:  "${hash}": { "kunde": "<slug>", "kanal": "security", "bis": "YYYY-MM-DD" }`);
  } else if (cmd === "serve" && ordner) {
    const p = Number(port ?? 8090);
    updateServer(ordner).listen(p, "127.0.0.1", () => console.log(`Update-Server auf 127.0.0.1:${p}, Dateien in ${ordner}`));
  } else {
    console.error("Aufruf: update-server.js serve <ordner> [port] | key");
    process.exit(2);
  }
}
