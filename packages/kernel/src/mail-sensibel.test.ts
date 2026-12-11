import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { ladeKernel } from "./kernel";
import { defineModul } from "./manifest";
import type { MailNachricht } from "./mail";
import { admin, testDb, TEST_PG, type TestDb } from "./testdb";

const DB = "kernel_mail_sens_test";
// `sensibel` steht (noch) nicht im Typ: per any, damit der Test zur Laufzeit statt beim Übersetzen scheitert.
const sens = (v: object) => ({ ...v, sensibel: true }) as any;
const text = (d: { geheim: string }) => ({ betreff: "B", text: `Link ${d.geheim}` });
const daten = z.object({ geheim: z.string() });
const modul = defineModul({
  name: "mailsens", version: "0.1.0", zweck: "Test-Sender.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
  mails: {
    geheim: sens({ daten, erstelle: text }),
    offen: { daten, erstelle: text },
    kaputt: sens({ daten, erstelle: (d: { geheim: string }) => ({ ...text(d), anhaenge: [{ name: "x.exe", typ: "application/x-msdownload", inhalt: Buffer.from("x") }] }) }),
  },
});

describe("Mail-Schwärzung (MailVorlage.sensibel)", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  const gesendet: MailNachricht[] = [];
  let ausfaelle = 0;
  const transport = { art: "trockenlauf" as const, senden: async (m: MailNachricht) => { if (ausfaelle > 0) { ausfaelle--; throw new Error("SMTP 421"); } gesendet.push(m); } };
  before(async () => { t = await testDb(DB, ["mailsens"]); });
  after(async () => { await t?.abraeumen(); });

  const zeile = async (schluessel: string) => (await admin(`SELECT status, daten FROM kernel.mail_outbox WHERE schluessel = '${schluessel}'`, DB)).rows[0];

  test("sensibel: nach Versand daten = {}, Mail kam mit den echten Daten an; nicht sensibel: daten bleiben; wartet: daten bleiben; tot: {}", async () => {
    const k = await ladeKernel({ manifeste: [modul], tenant: { module: { mailsens: {} } }, env: {}, db: t.db, queue: false, mailTransport: transport, log: () => {} });
    try {
      const ctx = k.module.find((m) => m.manifest.name === "mailsens")!.kontext;
      const senden = (vorlage: string, schluessel: string, geheim: string) => ctx.db!.tx(null, (c) => ctx.mail.senden(c, vorlage, `${schluessel}@example.at`, { geheim }, { schluessel }));

      await senden("geheim", "s1", "TOKEN-EINS");
      await senden("offen", "o1", "TOKEN-OFFEN");
      await k.mail.versand!.versenden();
      assert.ok(gesendet.some((m) => m.an === "s1@example.at" && m.text.includes("TOKEN-EINS")), "Transport bekommt die echten Daten");
      assert.deepEqual(await zeile("s1"), { status: "gesendet", daten: {} });
      assert.deepEqual(await zeile("o1"), { status: "gesendet", daten: { geheim: "TOKEN-OFFEN" } });

      // vorübergehender Fehler: wartet, Daten bleiben für den nächsten Versuch; danach gesendet und geschwärzt
      ausfaelle = 1;
      await senden("geheim", "s2", "TOKEN-ZWEI");
      await k.mail.versand!.versenden();
      assert.deepEqual(await zeile("s2"), { status: "wartet", daten: { geheim: "TOKEN-ZWEI" } });
      await admin("UPDATE kernel.mail_outbox SET naechster = now() WHERE schluessel = 's2'", DB);
      await k.mail.versand!.versenden();
      assert.ok(gesendet.some((m) => m.an === "s2@example.at" && m.text.includes("TOKEN-ZWEI")));
      assert.deepEqual(await zeile("s2"), { status: "gesendet", daten: {} });

      // endgültig aufgegeben (MailFehler: unzulässiger Anhang): tot und geschwärzt
      await senden("kaputt", "s3", "TOKEN-DREI");
      await k.mail.versand!.versenden();
      assert.deepEqual(await zeile("s3"), { status: "tot", daten: {} });
    } finally { await k.stoppen(); }
  });
});
