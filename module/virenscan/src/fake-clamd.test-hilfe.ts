import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Test-Hilfe: Fake-clamd auf einem Unix-Socket (clamd-Protokoll: INSTREAM mit Länge-präfixierten Chunks, PING, VERSION).
 * Quelle des Protokolls: clamd(8) / ClamAV-Doku "Clamd Protocol" (nur gelesen, kein Code übernommen).
 * EICAR-Teststring: öffentlich dokumentiert von eicar.org (harmloser Testwert, kein Virus).
 */
export const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
export const EICAR_KENNUNG = "EICAR-STANDARD-ANTIVIRUS-TEST-FILE";

/** `stumm`: nimmt INSTREAM an und antwortet nie; `unklar`: antwortet mit einer Fehlerzeile, die weder OK noch FOUND ist. */
export type FakeModus = "normal" | "stumm" | "unklar";
export interface FakeClamd { readonly socket: string; modus: FakeModus; stoppen(): Promise<void> }

export async function starteFakeClamd(pfad?: string, modus: FakeModus = "normal"): Promise<FakeClamd> {
  const wurzel = pfad ? undefined : mkdtempSync(join(tmpdir(), "fake-clamd-"));
  const socket = pfad ?? join(wurzel!, "clamd.sock");
  // Verzeichnis bleibt bis Prozessende, damit ein Neustart mit demselben Socket-Pfad geht.
  if (wurzel) process.once("exit", () => rmSync(wurzel, { recursive: true, force: true }));
  const zustand = { modus };
  const verbindungen = new Set<Socket>();
  const server: Server = createServer((c) => { verbindungen.add(c); c.on("close", () => verbindungen.delete(c)); c.on("error", () => {}); bediene(c, () => zustand.modus); });
  await new Promise<void>((ok, nein) => { server.once("error", nein); server.listen(socket, ok); });
  return {
    socket,
    get modus() { return zustand.modus; },
    set modus(m: FakeModus) { zustand.modus = m; },
    async stoppen() {
      for (const c of verbindungen) c.destroy();
      await new Promise<void>((ok) => server.close(() => ok()));
    },
  };
}

function bediene(c: Socket, modus: () => FakeModus): void {
  let puffer = Buffer.alloc(0);
  let befehl: string | null = null;
  let ende = "\0";
  let daten: Buffer[] = [];
  const antwort = (t: string) => c.write(t + ende);
  c.on("data", (d) => {
    puffer = Buffer.concat([puffer, d]);
    for (;;) {
      if (befehl === null) {
        const i = puffer.findIndex((b) => b === 0 || b === 10);
        if (i < 0) return;
        ende = puffer[i] === 0 ? "\0" : "\n";
        befehl = puffer.subarray(0, i).toString("latin1").replace(/^[zn]/, "").replace(/^\s+/, "");
        puffer = puffer.subarray(i + 1);
        if (befehl === "PING") { antwort("PONG"); befehl = null; continue; }
        if (befehl === "VERSION") { antwort("ClamAV fake-clamd"); befehl = null; continue; }
        if (befehl !== "INSTREAM") { antwort("UNKNOWN COMMAND"); befehl = null; continue; }
        daten = [];
      }
      if (puffer.length < 4) return;
      const len = puffer.readUInt32BE(0);
      if (len === 0) {
        puffer = puffer.subarray(4);
        if (modus() === "stumm") { befehl = null; continue; }
        if (modus() === "unklar") { antwort("stream: INSTREAM size limit exceeded. ERROR"); c.end(); befehl = null; continue; }
        const alles = Buffer.concat(daten).toString("latin1");
        antwort(alles.includes(EICAR_KENNUNG) ? "stream: Eicar-Test-Signature FOUND" : "stream: OK");
        c.end();
        befehl = null;
        continue;
      }
      if (puffer.length < 4 + len) return;
      daten.push(puffer.subarray(4, 4 + len));
      puffer = puffer.subarray(4 + len);
    }
  });
}
