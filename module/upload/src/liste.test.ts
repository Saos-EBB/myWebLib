import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, ladeKernel, Trockenlauf, type Host, type Kernel, type ModulManifest } from "@mylib/kernel";
import { testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { z } from "zod";
import upload from "./index";

/** Akzeptanztests F-upload: Dateiliste für die Verwaltung (GET /api/upload/dateien) und `scan` in der Upload-Antwort. */
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 10 10]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");
const ANNA = "9c8f5c1e-1111-4222-8333-444455556666";
const nutzer: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
  anna: { id: ANNA, rechte: new Set(["upload.hochladen"]) },
  prueferin: { id: "4c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["upload.lesen"]) },
};
let modus: "sauber" | "infiziert" = "sauber";
const fakeScan = defineModul({
  name: "virenscan", version: "0.1.0", zweck: "Fake des Virenscan-Moduls für den upload-Test.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
  ports: { pruefe: {
    ein: z.object({ id: z.string(), bytes: z.instanceof(Buffer) }),
    aus: z.object({ ergebnis: z.enum(["sauber", "infiziert", "fehler"]), signatur: z.string().optional() }),
    fn: async () => (modus === "infiziert" ? { ergebnis: "infiziert" as const, signatur: "Test" } : { ergebnis: "sauber" as const }),
  } },
} as any) as ModulManifest;

interface Umgebung { basis: string; db: TestDb; stop(): Promise<void> }
async function starte(name: string, mitScan: boolean): Promise<Umgebung> {
  const wurzel = mkdtempSync(join(tmpdir(), `${name}-`));
  const db = await testDb(name, ["upload", ...(mitScan ? ["virenscan"] : [])]);
  const module: Record<string, unknown> = {
    upload: { verzeichnis: join(wurzel, "ablage"), maxDateiBytes: 500_000, maxDateien: 3, formulare: { bewerbung: { endungen: ["pdf"] }, beleg: { endungen: ["pdf"] } } },
  };
  if (mitScan) module.virenscan = {};
  const k: Kernel = await ladeKernel({ manifeste: mitScan ? [upload, fakeScan] : [upload], tenant: { module }, env: {}, db: db.db, mailTransport: new Trockenlauf(), log: () => {} });
  const host: Host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => nutzer[String(req.headers["x-test"])] ?? null });
  const basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  return { basis, db, stop: async () => { await host.stoppen(); await k.stoppen(); await db.abraeumen(); rmSync(wurzel, { recursive: true, force: true }); } };
}
const hoch = (u: Umgebung, formular: string, name = "cv.pdf") => {
  const f = new FormData();
  f.append("datei", new Blob([new Uint8Array(PDF)], { type: "application/pdf" }), name);
  return fetch(`${u.basis}/api/upload/${formular}`, { method: "POST", headers: { "x-test": "anna" }, body: f });
};
const liste = (u: Umgebung, wer: string | null, query = "") => fetch(`${u.basis}/api/upload/dateien${query}`, { headers: wer ? { "x-test": wer } : {} });
const warte = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

test("Manifest: live, UI-Seiten und Admin angemeldet", () => {
  assert.equal(upload.status, "live");
  assert.equal(upload.ui.seiten, "./ui/seiten");
  assert.equal(upload.ui.admin, "./ui/admin");
});

describe("upload: Liste ohne Virenscan", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  const ids: string[] = [];
  before(async () => {
    u = await starte("upload_liste_test", false);
    for (const [formular, name] of [["bewerbung", "a.pdf"], ["beleg", "b.pdf"], ["bewerbung", "<c>.pdf"]] as const) {
      const r = await hoch(u, formular, name);
      assert.equal(r.status, 201);
      const j = await r.json();
      assert.equal(j.dateien[0].scan, null, "ohne virenscan scan: null");
      ids.push(j.dateien[0].id);
      await warte(15);
    }
  });
  after(async () => { await u?.stop(); });

  test("ohne Login 401, ohne upload.lesen 403", async () => {
    assert.equal((await liste(u, null)).status, 401);
    assert.equal((await liste(u, "anna")).status, 403);
  });

  test("mit Recht: neueste zuerst, nur Metadaten, Formular-Filter", async () => {
    const r = await liste(u, "prueferin");
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual(j.dateien.map((d: any) => d.id), [ids[2], ids[1], ids[0]]);
    assert.equal(j.weiter, null);
    assert.deepEqual(Object.keys(j.dateien[0]).sort(), ["besitzer", "erstellt", "formular", "groesse", "id", "name", "scan", "typ"]);
    assert.equal(j.dateien[0].besitzer, ANNA);
    assert.equal(j.dateien[0].name, "<c>.pdf");
    const f = await (await liste(u, "prueferin", "?formular=beleg")).json();
    assert.deepEqual(f.dateien.map((d: any) => d.id), [ids[1]]);
  });

  test("limit + vor blättern lückenlos ohne Doppelte", async () => {
    const s1 = await (await liste(u, "prueferin", "?limit=2")).json();
    assert.deepEqual(s1.dateien.map((d: any) => d.id), [ids[2], ids[1]]);
    assert.ok(s1.weiter);
    const s2 = await (await liste(u, "prueferin", `?limit=2&vor=${s1.weiter}`)).json();
    assert.deepEqual(s2.dateien.map((d: any) => d.id), [ids[0]]);
    assert.equal(s2.weiter, null);
  });

  test("ungültige Query → 400", async () => {
    for (const q of ["?limit=0", "?limit=201", "?vor=kein-uuid", "?formular=../x", "?formular=A", "?unbekannt=1"]) {
      assert.equal((await liste(u, "prueferin", q)).status, 400, q);
    }
  });
});

describe("upload: Liste mit Virenscan", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("upload_liste_scan_test", true); });
  after(async () => { await u?.stop(); });

  test("Upload meldet scan ungeprueft; infizierte Datei steht mit scan infiziert in der Liste, Download 404", async () => {
    modus = "infiziert";
    const r = await hoch(u, "bewerbung");
    assert.equal(r.status, 201);
    const d = (await r.json()).dateien[0];
    assert.equal(d.scan, "ungeprueft");
    let eintrag: any;
    for (let i = 0; i < 200 && eintrag?.scan !== "infiziert"; i++) {
      await warte(100);
      eintrag = (await (await liste(u, "prueferin")).json()).dateien.find((x: any) => x.id === d.id);
    }
    assert.equal(eintrag?.scan, "infiziert");
    assert.equal((await fetch(`${u.basis}/api/upload/dateien/${d.id}`, { headers: { "x-test": "prueferin" } })).status, 404);
  });
});
