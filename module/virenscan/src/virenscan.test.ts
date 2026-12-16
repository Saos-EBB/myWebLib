import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { defineModul, ladeKernel, Trockenlauf, type Kernel, type MailNachricht } from "@mylib/kernel";
import { testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { Client } from "pg";
import virenscan from "./index";
import { EICAR, starteFakeClamd, type FakeClamd } from "./fake-clamd.test-hilfe";

/**
 * Akzeptanztests A2v, Port virenscan.pruefe. clamd ist ein Fake auf einem Unix-Socket (./fake-clamd.ts),
 * optional zusätzlich der echte clamd, wenn CLAMD_SOCKET gesetzt ist.
 */
const MELDEN_AN = "admin@example.at";
const nutzer = defineModul({
  name: "scannutzer", version: "0.1.0", zweck: "Test-Nutzer des Ports virenscan.pruefe.", braucht: [], nutzt: ["virenscan"], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
});
const GEHEIM = "GEHEIMER-DATEIINHALT-4711";

test("Manifest gültig", async () => {
  const { pruefeManifest } = await import("@mylib/kernel");
  assert.deepEqual(pruefeManifest(virenscan), []);
});

describe("virenscan gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let clamd: FakeClamd | undefined;
  let socketPfad: string;
  const trocken = new Trockenlauf();

  before(async () => {
    clamd = await starteFakeClamd();
    socketPfad = clamd.socket;
    t = await testDb("virenscan_test", ["virenscan", "scannutzer"]);
    k = await ladeKernel({
      manifeste: [virenscan, nutzer], tenant: { module: { virenscan: { socket: socketPfad, meldenAn: MELDEN_AN, timeoutMs: 3000 }, scannutzer: {} } },
      env: {}, db: t.db, queue: false, mailTransport: trocken, log: () => {},
    });
  });
  after(async () => {
    await k?.stoppen();
    await clamd?.stoppen();
    await t?.abraeumen();
  });

  const pruefe = (e: unknown) => ((k.module.find((m) => m.manifest.name === "scannutzer")!.kontext as any).ports.virenscan.pruefe as (e: unknown) => Promise<any>)(e);
  async function mailsAnAdmin(): Promise<MailNachricht[]> {
    await k.mail.versand!.versenden();
    return trocken.gesendet.filter((m) => m.an === MELDEN_AN);
  }
  async function audit(aktion: string, id: string): Promise<number> {
    const c = new Client({ connectionString: t.db.kernelUrl });
    await c.connect();
    try { return (await c.query("SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'virenscan' AND aktion = $1 AND ziel = $2", [aktion, id])).rows[0].n; } finally { await c.end(); }
  }

  test("harmlose Bytes → sauber, keine Mail, kein Audit", async () => {
    const id = randomUUID();
    const vorher = (await mailsAnAdmin()).length;
    const r = await pruefe({ id, bytes: Buffer.from("Hallo Welt, nichts Böses.") });
    assert.equal(r.ergebnis, "sauber");
    assert.equal((await mailsAnAdmin()).length, vorher);
    assert.equal(await audit("infiziert", id), 0);
    assert.equal(await audit("scan_fehler", id), 0);
  });

  test("große harmlose Datei über mehrere Chunks → sauber", async () => {
    const r = await pruefe({ id: randomUUID(), bytes: Buffer.alloc(3_000_000, 0x41) });
    assert.equal(r.ergebnis, "sauber");
  });

  test("EICAR → infiziert mit Signatur, Mail an meldenAn ohne Dateiinhalt, Audit infiziert", async () => {
    const id = randomUUID();
    const vorher = (await mailsAnAdmin()).length;
    const r = await pruefe({ id, bytes: Buffer.from(`${GEHEIM}\n${EICAR}\n`) });
    assert.equal(r.ergebnis, "infiziert");
    assert.match(String(r.signatur), /Eicar-Test-Signature/);
    const neu = (await mailsAnAdmin()).slice(vorher);
    assert.equal(neu.length, 1);
    const alles = `${neu[0]!.betreff}\n${neu[0]!.text}\n${neu[0]!.html ?? ""}`;
    assert.ok(!alles.includes(GEHEIM), "Mail enthält Dateiinhalt");
    assert.ok(!alles.includes("X5O!P%@AP"), "Mail enthält Dateiinhalt");
    assert.equal(neu[0]!.anhaenge?.length ?? 0, 0);
    assert.equal(await audit("infiziert", id), 1);
  });

  test("ungültige Eingabe (keine UUID) → Fehler", async () => {
    await assert.rejects(() => pruefe({ id: "keine-uuid", bytes: Buffer.from("x") }));
  });

  describe("clamd aus", () => {
    before(async () => { await clamd!.stoppen(); clamd = undefined; });
    after(async () => { clamd = await starteFakeClamd(socketPfad); });

    test("Socket weg → fehler, Mail an meldenAn ohne Dateiinhalt, Audit scan_fehler", async () => {
      const id = randomUUID();
      const vorher = (await mailsAnAdmin()).length;
      const r = await pruefe({ id, bytes: Buffer.from(`${GEHEIM}\n${EICAR}`) });
      assert.equal(r.ergebnis, "fehler");
      const neu = (await mailsAnAdmin()).slice(vorher);
      assert.equal(neu.length, 1);
      const alles = `${neu[0]!.betreff}\n${neu[0]!.text}\n${neu[0]!.html ?? ""}`;
      assert.ok(!alles.includes(GEHEIM), "Mail enthält Dateiinhalt");
      assert.equal(await audit("scan_fehler", id), 1);
      assert.equal(await audit("infiziert", id), 0);
    });
  });

  test("clamd schweigt → fehler innerhalb timeoutMs plus Puffer, Mail und Audit scan_fehler", async () => {
    const id = randomUUID();
    const vorher = (await mailsAnAdmin()).length;
    clamd!.modus = "stumm";
    try {
      const start = Date.now();
      const r = await pruefe({ id, bytes: Buffer.from("x") });
      assert.equal(r.ergebnis, "fehler");
      assert.ok(Date.now() - start < 3000 + 2500, "dauerte zu lange");
    } finally { clamd!.modus = "normal"; }
    assert.equal((await mailsAnAdmin()).slice(vorher).length, 1);
    assert.equal(await audit("scan_fehler", id), 1);
  });

  test("unklare Antwort → fehler, nie sauber", async () => {
    const id = randomUUID();
    clamd!.modus = "unklar";
    try {
      const r = await pruefe({ id, bytes: Buffer.from("x") });
      assert.equal(r.ergebnis, "fehler");
    } finally { clamd!.modus = "normal"; }
    assert.equal(await audit("scan_fehler", id), 1);
  });

  test("höchstens eine Mail je Datei und Art", async () => {
    const eicar = Buffer.from(EICAR);
    const idF = randomUUID();
    const vorher = (await mailsAnAdmin()).length;
    assert.equal((await pruefe({ id: idF, bytes: eicar })).ergebnis, "infiziert");
    assert.equal((await pruefe({ id: idF, bytes: eicar })).ergebnis, "infiziert");
    assert.equal((await mailsAnAdmin()).slice(vorher).length, 1, "fund doppelt gemailt");
    const idE = randomUUID();
    const v2 = (await mailsAnAdmin()).length;
    clamd!.modus = "unklar";
    try {
      await pruefe({ id: idE, bytes: eicar });
      await pruefe({ id: idE, bytes: eicar });
    } finally { clamd!.modus = "normal"; }
    assert.equal((await mailsAnAdmin()).slice(v2).length, 1, "scan-fehler doppelt gemailt");
  });

  describe("Smoke", () => {
    const nurVirenscan = async () => (await k.smoke(4000)).ergebnisse.find((e) => e.modul === "virenscan")!;
    test("clamd läuft → grün, keine Mail, kein Audit", async () => {
      const vorher = (await mailsAnAdmin()).length;
      const auditAnzahl = async () => {
        const c = new Client({ connectionString: t.db.kernelUrl });
        await c.connect();
        try { return (await c.query("SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'virenscan'")).rows[0].n as number; } finally { await c.end(); }
      };
      const a0 = await auditAnzahl();
      const e = await nurVirenscan();
      assert.equal(e.ok, true, e.fehler);
      assert.equal((await mailsAnAdmin()).length, vorher);
      assert.equal(await auditAnzahl(), a0);
    });
    test("Fake schweigt → rot", async () => {
      clamd!.modus = "stumm";
      try { assert.equal((await nurVirenscan()).ok, false); } finally { clamd!.modus = "normal"; }
    });
    test("Fake antwortet unklar → rot", async () => {
      clamd!.modus = "unklar";
      try { assert.equal((await nurVirenscan()).ok, false); } finally { clamd!.modus = "normal"; }
    });
    describe("clamd aus", () => {
      before(async () => { await clamd!.stoppen(); clamd = undefined; });
      after(async () => { clamd = await starteFakeClamd(socketPfad); });
      test("→ rot, Meldung ohne Socket-Pfad", async () => {
        const vorher = (await mailsAnAdmin()).length;
        const e = await nurVirenscan();
        assert.equal(e.ok, false);
        assert.ok(!String(e.fehler).includes(socketPfad), "Meldung nennt Socket-Pfad");
        assert.equal((await mailsAnAdmin()).length, vorher);
      });
    });
  });

  test("nach Neustart von clamd wieder sauber (kein dauerhafter Zustand)", async () => {
    assert.equal((await pruefe({ id: randomUUID(), bytes: Buffer.from("ok") })).ergebnis, "sauber");
  });
});

describe("Config-Pflichtfelder", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  const lade = async (cfg: unknown) => {
    const t = await testDb("virenscan_cfg_test", ["virenscan", "scannutzer"]);
    try {
      const k = await ladeKernel({ manifeste: [virenscan, nutzer], tenant: { module: { virenscan: cfg, scannutzer: {} } }, env: {}, db: t.db, queue: false, mailTransport: new Trockenlauf(), log: () => {} });
      await k.stoppen();
    } finally { await t.abraeumen(); }
  };
  test("socket fehlt → Kernel lädt nicht", async () => { await assert.rejects(() => lade({ meldenAn: MELDEN_AN })); });
  test("meldenAn fehlt → Kernel lädt nicht", async () => { await assert.rejects(() => lade({ socket: "/tmp/x.sock" })); });
  test("meldenAn keine Adresse → Kernel lädt nicht", async () => { await assert.rejects(() => lade({ socket: "/tmp/x.sock", meldenAn: "kein-mail" })); });
});

describe("echter clamd (nur mit CLAMD_SOCKET)", { skip: (!process.env.CLAMD_SOCKET || !TEST_PG) && "CLAMD_SOCKET oder KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  before(async () => {
    t = await testDb("virenscan_echt_test", ["virenscan", "scannutzer"]);
    k = await ladeKernel({
      manifeste: [virenscan, nutzer], tenant: { module: { virenscan: { socket: process.env.CLAMD_SOCKET!, meldenAn: MELDEN_AN, timeoutMs: 10_000 }, scannutzer: {} } },
      env: {}, db: t.db, queue: false, mailTransport: new Trockenlauf(), log: () => {},
    });
  });
  after(async () => { await k?.stoppen(); await t?.abraeumen(); });
  test("EICAR → infiziert, harmlos → sauber", async () => {
    const p = (k.module.find((m) => m.manifest.name === "scannutzer")!.kontext as any).ports.virenscan.pruefe;
    assert.equal((await p({ id: randomUUID(), bytes: Buffer.from(EICAR) })).ergebnis, "infiziert");
    assert.equal((await p({ id: randomUUID(), bytes: Buffer.from("harmlos") })).ergebnis, "sauber");
  });
});
