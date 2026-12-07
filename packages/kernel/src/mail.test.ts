import assert from "node:assert/strict";
import { describe, test } from "node:test";
import nodemailer from "nodemailer";
import { z } from "zod";
import { pruefeManifest, type ModulManifest } from "./manifest";
import { SmtpTransport, smtpOptionen, transportAusUmgebung, Trockenlauf } from "./mail";

describe("Mail-Transport (k10)", () => {
  test("im Test-Runner immer Trockenlauf, auch mit SMTP-Host; ohne Host Trockenlauf; mit Host außerhalb SMTP", () => {
    assert.ok(process.env.NODE_TEST_CONTEXT, "läuft unter node --test");
    assert.ok(transportAusUmgebung({ KERNEL_SMTP_HOST: "smtp.example.at", KERNEL_MAIL_VON: "a@b.at", NODE_TEST_CONTEXT: "child" }) instanceof Trockenlauf);
    assert.ok(transportAusUmgebung({}) instanceof Trockenlauf);
    assert.equal(transportAusUmgebung({ KERNEL_SMTP_HOST: "localhost", KERNEL_SMTP_PORT: "1025", KERNEL_MAIL_VON: "a@b.at" }).art, "smtp");
    assert.throws(() => transportAusUmgebung({ KERNEL_SMTP_HOST: "smtp.example.at" }), /KERNEL_MAIL_VON fehlt/);
  });

  test("TLS-Pflicht außer lokal (Mailpit)", () => {
    assert.deepEqual([smtpOptionen({ host: "smtp.example.at", port: 587 }).requireTLS, smtpOptionen({ host: "localhost", port: 1025 }).ignoreTLS, smtpOptionen({ host: "x", port: 465 }).secure], [true, true, true]);
  });

  test("SMTP-Transport baut die Nachricht (nodemailer streamTransport, nichts geht raus)", async () => {
    const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
    const gesendet: string[] = [];
    const orig = t.sendMail.bind(t);
    (t as any).sendMail = async (m: any) => { const info: any = await orig(m); gesendet.push(info.message.toString()); return info; };
    await new SmtpTransport({ host: "x", port: 587 }, "Laden <laden@example.at>", t).senden({ an: "eva@example.at", betreff: "Bestellung 7", text: "Danke." });
    assert.match(gesendet[0]!, /^From: Laden <laden@example.at>$/m);
    assert.match(gesendet[0]!, /^To: eva@example.at$/m);
    assert.match(gesendet[0]!, /^Subject: Bestellung 7$/m);
    assert.match(gesendet[0]!, /Danke\./);
  });

  test("Manifest: mails brauchen zod-Schema und erstelle()", () => {
    const m = (mails: unknown) => ({ name: "aa", version: "0.1.0", zweck: "x", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {}, mails }) as unknown as ModulManifest;
    assert.deepEqual(pruefeManifest(m({ gruss: { daten: z.object({}), erstelle: () => ({ betreff: "a", text: "b" }) } })), []);
    const f = pruefeManifest(m({ Gruss: { daten: {}, erstelle: 1 } })).join("\n");
    assert.match(f, /mails\.Gruss/);
  });
});
