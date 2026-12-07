import assert from "node:assert/strict";
import { describe, test } from "node:test";
import nodemailer from "nodemailer";
import { z } from "zod";
import { pruefeManifest, type ModulManifest } from "./manifest";
import { MAIL_ANHANG_MAX, pruefeAnhaenge, pruefeHeader, SmtpTransport, smtpOptionen, transportAusUmgebung, Trockenlauf } from "./mail";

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

  test("Header aus Vorlagen: nur List-Unsubscribe(-Post), kein CR/LF oder Steuerzeichen, nicht leer", () => {
    const ok = { "List-Unsubscribe": "<https://a.example/api/newsletter/abmelden/abc>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
    assert.deepEqual(pruefeHeader(ok), ok);
    assert.equal(pruefeHeader(undefined), undefined);
    assert.throws(() => pruefeHeader({ Bcc: "x@y.at" }), /Header 'Bcc' ist nicht erlaubt/);
    assert.throws(() => pruefeHeader({ "list-unsubscribe": "<https://a>" }), /nicht erlaubt/, "Groß-/Kleinschreibung exakt");
    assert.throws(() => pruefeHeader({ "List-Unsubscribe": "<https://a>\r\nBcc: x@y.at" }), /Zeilenumbruch/);
    assert.throws(() => pruefeHeader({ "List-Unsubscribe": "<https://a>\nBcc: x@y.at" }), /Zeilenumbruch/);
    assert.throws(() => pruefeHeader({ "List-Unsubscribe": "a\u0000b" }), /Steuerzeichen/);
    assert.throws(() => pruefeHeader({ "List-Unsubscribe": "" }), /fehlt/);
    assert.throws(() => pruefeHeader({ "List-Unsubscribe": 1 }), /fehlt/);
    assert.throws(() => pruefeHeader(["x"]), /Objekt/);
  });

  test("SMTP-Transport schreibt erlaubte Header in die Nachricht", async () => {
    const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
    let roh = "";
    const orig = t.sendMail.bind(t);
    (t as any).sendMail = async (m: any) => { const info: any = await orig(m); roh = info.message.toString(); return info; };
    await new SmtpTransport({ host: "x", port: 587 }, "Laden <laden@example.at>", t).senden({
      an: "eva@example.at", betreff: "Ausgabe 1", text: "Hallo.",
      header: { "List-Unsubscribe": "<https://a.example/api/newsletter/abmelden/abc>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
    assert.match(roh, /^List-Unsubscribe: <https:\/\/a\.example\/api\/newsletter\/abmelden\/abc>$/m);
    assert.match(roh, /^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m);
  });

  test("Anhänge: Liste, höchstens 10 Stück und 10 MiB, nur erlaubte Typen, sichere Namen, nicht leer", () => {
    const pdf = { name: "RE-2026-00001.pdf", typ: "application/pdf", inhalt: Buffer.from("%PDF-1.7") };
    assert.equal(pruefeAnhaenge(undefined), undefined);
    assert.deepEqual(pruefeAnhaenge([]), []);
    assert.equal(pruefeAnhaenge([pdf, { name: "Übersicht März (2).csv", typ: "text/csv", inhalt: Buffer.from("a;b") }])!.length, 2);
    assert.throws(() => pruefeAnhaenge(pdf), /Liste/);
    assert.throws(() => pruefeAnhaenge(Array(MAIL_ANHANG_MAX.anzahl + 1).fill(pdf)), /Höchstens 10/);
    assert.throws(() => pruefeAnhaenge([null]), /Objekt/);
    for (const name of ["../etc/passwd.pdf", "a/b.pdf", "a\\b.pdf", ".versteckt.pdf", "ohne-endung", "a\r\nBcc: x.pdf", 'a"b.pdf', "x".repeat(101) + ".pdf", ""]) {
      assert.throws(() => pruefeAnhaenge([{ ...pdf, name }]), /Name/, name);
    }
    for (const typ of ["text/html", "application/octet-stream", "application/x-msdownload", "image/svg+xml", undefined]) {
      assert.throws(() => pruefeAnhaenge([{ ...pdf, typ }]), /Typ/, String(typ));
    }
    assert.throws(() => pruefeAnhaenge([{ ...pdf, inhalt: Buffer.alloc(0) }]), /keinen Inhalt/);
    assert.throws(() => pruefeAnhaenge([{ ...pdf, inhalt: "%PDF" }]), /keinen Inhalt/);
    const halb = Buffer.alloc(MAIL_ANHANG_MAX.bytes / 2);
    assert.equal(pruefeAnhaenge([{ ...pdf, inhalt: halb }, { ...pdf, inhalt: halb }])!.length, 2);
    assert.throws(() => pruefeAnhaenge([{ ...pdf, inhalt: halb }, { ...pdf, inhalt: Buffer.alloc(MAIL_ANHANG_MAX.bytes / 2 + 1) }]), /über/);
  });

  test("SMTP-Transport hängt Anhänge an (base64, Dateiname, Typ)", async () => {
    const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
    let roh = "";
    const orig = t.sendMail.bind(t);
    (t as any).sendMail = async (m: any) => { const info: any = await orig(m); roh = info.message.toString(); return info; };
    const inhalt = Buffer.from("%PDF-1.7 Testinhalt");
    await new SmtpTransport({ host: "x", port: 587 }, "Laden <laden@example.at>", t).senden({
      an: "eva@example.at", betreff: "Rechnung", text: "Anbei.", anhaenge: [{ name: "RE-2026-00001.pdf", typ: "application/pdf", inhalt }],
    });
    assert.match(roh, /^Content-Type: application\/pdf; name=RE-2026-00001\.pdf$/m);
    assert.match(roh, /^Content-Disposition: attachment; filename=RE-2026-00001\.pdf$/m);
    assert.ok(roh.includes(inhalt.toString("base64")));
  });

  test("Manifest: mails brauchen zod-Schema und erstelle()", () => {
    const m = (mails: unknown) => ({ name: "aa", version: "0.1.0", zweck: "x", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {}, mails }) as unknown as ModulManifest;
    assert.deepEqual(pruefeManifest(m({ gruss: { daten: z.object({}), erstelle: () => ({ betreff: "a", text: "b" }) } })), []);
    const f = pruefeManifest(m({ Gruss: { daten: {}, erstelle: 1 } })).join("\n");
    assert.match(f, /mails\.Gruss/);
  });
});
