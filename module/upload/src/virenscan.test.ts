import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, ladeKernel, Trockenlauf, type Host, type Kernel, type ModulManifest } from "@mylib/kernel";
import { testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { Client } from "pg";
import { z } from "zod";
import upload from "./index";

/**
 * Akzeptanztests A2v, Zusammenspiel upload + virenscan. Module importieren sich nicht gegenseitig (Strukturregel): ein Fake-Modul `virenscan` mit Port `pruefe`, dessen Ergebnis der Test steuert.
 * Die Jobs laufen über die echte Queue des Kernels; die Tests warten per Abfrage auf das Ergebnis.
 */
const gehoert: string[] = [];
const hoerer = defineModul({
  name: "hoerer", version: "0.1.0", zweck: "Test-Hörer.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
  events: { hoert: { "upload.hochgeladen": async (d) => { gehoert.push(z.object({ id: z.string() }).passthrough().parse(d).id); } } },
});
const portNutzer = defineModul({
  name: "portnutzer", version: "0.1.0", zweck: "Test-Nutzer des Ports upload.lesen.", braucht: [], nutzt: ["upload"], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
});

let modus: "sauber" | "infiziert" | "wirft" = "sauber";
const aufrufe: string[] = [];
const fakeScan = defineModul({
  name: "virenscan", version: "0.1.0", zweck: "Fake des Virenscan-Moduls für den upload-Test.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
  ports: { pruefe: {
    ein: z.object({ id: z.string(), bytes: z.instanceof(Buffer) }),
    aus: z.object({ ergebnis: z.enum(["sauber", "infiziert", "fehler"]), signatur: z.string().optional() }),
    fn: async (e: { id: string }) => {
      aufrufe.push(e.id);
      if (modus === "wirft") throw new Error("clamd nicht erreichbar");
      return modus === "infiziert" ? { ergebnis: "infiziert" as const, signatur: "Eicar-Test-Signature" } : { ergebnis: "sauber" as const };
    },
  } },
} as any) as ModulManifest;

const EICAR = "EICAR-PLATZHALTER";
const PDF_KOPF = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\n";
const PDF_ENDE = "trailer<</Root 1 0 R>>\n%%EOF\n";
const SAUBER = Buffer.from(PDF_KOPF + PDF_ENDE);
const INFIZIERT = Buffer.from(`${PDF_KOPF}% ${EICAR}\n${PDF_ENDE}`);
const ANNA = "9c8f5c1e-1111-4222-8333-444455556666";
const warte = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

interface Umgebung { basis: string; k: Kernel; verz: string; db: TestDb; zeile(id: string): Promise<any>; stop(): Promise<void> }

async function starte(name: string, manifeste: ModulManifest[], mitScan: boolean): Promise<Umgebung> {
  const wurzel = mkdtempSync(join(tmpdir(), `${name}-`));
  const verz = join(wurzel, "ablage");
  const db = await testDb(name, ["upload", "hoerer", "portnutzer", ...(mitScan ? ["virenscan"] : [])]);
  const module: Record<string, unknown> = {
    upload: { verzeichnis: verz, maxDateiBytes: 500_000, maxDateien: 2, maxFelder: 3, maxPixel: 1_000_000, formulare: { bewerbung: { endungen: ["pdf"] } } },
    hoerer: {}, portnutzer: {},
  };
  if (mitScan) module.virenscan = {};
  const k = await ladeKernel({ manifeste, tenant: { module }, env: {}, db: db.db, mailTransport: new Trockenlauf(), log: () => {} });
  const host: Host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => (req.headers["x-test"] === "anna" ? { id: ANNA, rechte: new Set(["upload.hochladen", "upload.lesen"]) } : null) });
  const basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  const mitDb = async <T>(url: string, sql: string, p: unknown[]): Promise<T> => {
    const c = new Client({ connectionString: url });
    await c.connect();
    try { return (await c.query(sql, p)).rows as T; } finally { await c.end(); }
  };
  return {
    basis, k, verz, db,
    zeile: async (id) => (await mitDb<any[]>(db.db.modulUrl.replace("://", "://mylib_migrator:mig@"), "SELECT * FROM upload.dateien WHERE id = $1", [id]))[0],
    stop: async () => { await host.stoppen(); await k.stoppen(); await db.abraeumen(); rmSync(wurzel, { recursive: true, force: true }); },
  };
}

const hoch = (u: Umgebung, inhalt: Buffer) => {
  const f = new FormData();
  f.append("datei", new Blob([new Uint8Array(inhalt)], { type: "application/pdf" }), "cv.pdf");
  return fetch(`${u.basis}/api/upload/bewerbung`, { method: "POST", headers: { "x-test": "anna" }, body: f });
};
const lade = (u: Umgebung, id: string) => fetch(`${u.basis}/api/upload/dateien/${id}`, { headers: { "x-test": "anna" } });
const lesen = (u: Umgebung, id: string) => ((u.k.module.find((m) => m.manifest.name === "portnutzer")!.kontext as any).ports.upload.lesen as (e: unknown) => Promise<any>)({ id });
const dateien = (u: Umgebung) => (existsSync(u.verz) ? readdirSync(u.verz, { recursive: true }) : []);
async function hochgeladen(u: Umgebung, inhalt: Buffer): Promise<string> {
  const r = await hoch(u, inhalt);
  assert.equal(r.status, 201);
  return (await r.json()).dateien[0].id;
}
/** Wartet, bis die Bedingung erfüllt ist (Queue-Job läuft asynchron). */
async function bis(f: () => Promise<boolean>, was: string, ms = 20_000) {
  for (let t = 0; t < ms; t += 100) { if (await f()) return; await warte(100); }
  assert.fail(`Zeitüberschreitung: ${was}`);
}

describe("upload + virenscan gebucht", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("upload_scan_test", [upload, fakeScan, hoerer, portNutzer], true); });
  after(async () => { await u?.stop(); });

  test("infizierte Datei → scan infiziert, Datei gelöscht, Zeile bleibt, Download 404, lesen null, kein Event", async () => {
    modus = "infiziert";
    const vorher = dateien(u).length;
    const id = await hochgeladen(u, INFIZIERT);
    await bis(async () => (await u.zeile(id))?.scan === "infiziert", "scan = infiziert");
    assert.equal(dateien(u).length, vorher, "Datei im Verzeichnis gelöscht");
    assert.ok(await u.zeile(id), "DB-Zeile bleibt");
    assert.equal((await lade(u, id)).status, 404);
    assert.equal(await lesen(u, id), null);
    await warte(1000);
    assert.ok(!gehoert.includes(id), "Event upload.hochgeladen darf nicht kommen");
  });

  test("saubere Datei → scan sauber, Download 200, lesen liefert Bytes, Event gesendet", async () => {
    modus = "sauber";
    const id = await hochgeladen(u, SAUBER);
    await bis(async () => (await u.zeile(id))?.scan === "sauber", "scan = sauber");
    const r = await lade(u, id);
    assert.equal(r.status, 200);
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(SAUBER));
    assert.ok((await lesen(u, id)).bytes.equals(SAUBER));
    await bis(async () => gehoert.includes(id), "Event upload.hochgeladen");
  });

  test("Scan schlägt fehl (clamd aus) → scan bleibt ungeprueft, Download 404, lesen null, kein Event", async () => {
    modus = "wirft";
    const id = await hochgeladen(u, SAUBER);
    assert.equal((await lade(u, id)).status, 404, "fail closed schon direkt nach dem Upload");
    await bis(async () => aufrufe.includes(id), "Port pruefe aufgerufen");
    await warte(500);
    assert.equal((await u.zeile(id)).scan, "ungeprueft");
    assert.equal((await lade(u, id)).status, 404);
    assert.equal(await lesen(u, id), null);
    assert.ok(!gehoert.includes(id));
    modus = "sauber";
  });
});

describe("upload ohne gebuchtes virenscan", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("upload_ohnescan_test", [upload, hoerer, portNutzer], false); });
  after(async () => { await u?.stop(); });

  test("scan NULL, Download sofort 200, lesen liefert Bytes, Event wie in A2", async () => {
    const id = await hochgeladen(u, SAUBER);
    assert.equal((await u.zeile(id)).scan, null);
    assert.equal((await lade(u, id)).status, 200);
    assert.ok((await lesen(u, id)).bytes.equals(SAUBER));
    await bis(async () => gehoert.includes(id), "Event upload.hochgeladen");
  });

  test("auch eine EICAR-Datei wird ohne Scan ausgeliefert (Scan ist ein Zusatzmodul)", async () => {
    const id = await hochgeladen(u, INFIZIERT);
    assert.equal((await u.zeile(id)).scan, null);
    assert.equal((await lade(u, id)).status, 200);
  });
});
