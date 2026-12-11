import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { ladeKernel } from "./kernel";
import { defineModul } from "./manifest";
import { Trockenlauf } from "./mail";
import { admin, testDb, TEST_PG, type TestDb } from "./testdb";

const DB = "kernel_mail_oq_test";
const modul = defineModul({
  name: "mailoq", version: "0.1.0", zweck: "Test-Sender.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
  mails: { hallo: { daten: z.object({ n: z.number() }), erstelle: (d: { n: number }) => ({ betreff: `Hallo ${d.n}`, text: "Text" }) } },
});

describe("Mail-Versand mit queue:false", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  before(async () => { t = await testDb(DB, ["mailoq"]); });
  after(async () => { await t?.abraeumen(); });
  const laden = (extra: object) => ladeKernel({ manifeste: [modul], tenant: { module: { mailoq: {} } }, env: {}, db: t.db, queue: false, log: () => {}, ...extra });

  test("mit eigenem Transport: Mail wird versendet", async () => {
    const trocken = new Trockenlauf();
    const k = await laden({ mailTransport: trocken });
    try {
      assert.ok(k.mail.versand, "Versand läuft");
      const ctx = k.module.find((m) => m.manifest.name === "mailoq")!.kontext;
      await ctx.db!.tx(null, (c) => ctx.mail.senden(c, "hallo", "a@example.at", { n: 1 }, { schluessel: "oq-1" }));
      await k.mail.versand!.versenden();
      assert.deepEqual(trocken.gesendet.map((m) => [m.an, m.betreff]), [["a@example.at", "Hallo 1"]]);
    } finally { await k.stoppen(); }
  });

  test("ohne Transport: kein Versand, Mail bleibt in der Outbox", async () => {
    const k = await laden({});
    try {
      assert.equal(k.mail.versand, undefined);
      const ctx = k.module.find((m) => m.manifest.name === "mailoq")!.kontext;
      await ctx.db!.tx(null, (c) => ctx.mail.senden(c, "hallo", "b@example.at", { n: 2 }, { schluessel: "oq-2" }));
      await new Promise((r) => setTimeout(r, 300));
      const { rows } = await admin("SELECT status FROM kernel.mail_outbox WHERE schluessel = 'oq-2'", DB);
      assert.deepEqual(rows, [{ status: "wartet" }]);
    } finally { await k.stoppen(); }
  });
});
