import { test } from "node:test";
import assert from "node:assert/strict";
import nodemailer from "nodemailer";
import { blocks, layout, toText, LogMailer, SmtpMailer, smtpOptions, type MailBrand } from "./index";

const brand: MailBrand = { name: "Halde", legalName: "Halde GmbH", address: "Weg 1\n1010 Wien", email: "hallo@halde.example",
  colors: { bg: "#efede8", card: "#fff", ink: "#1b1f1d", muted: "#727873", accent: "#2f5d62", accentInk: "#fff", line: "#dbd8d0" } };

test("Layout escaped Inhalte und nutzt Theme-Farben", () => {
  const b = blocks(brand);
  const html = layout(brand, { lang: "de", preheader: "x", title: "<b>Hi</b>", body: b.button("https://a.example/?a=1&b=2", "Los"), reason: "Grund" });
  assert.match(html, /&lt;b&gt;Hi&lt;\/b&gt;/);
  assert.match(html, /background:#2f5d62/);
  assert.match(html, /href="https:\/\/a.example\/\?a=1&amp;b=2"/);
  assert.match(html, /Weg 1, 1010 Wien/);
});

test("Textfassung enthält Links und Werte", () => {
  const b = blocks(brand);
  const t = toText(layout(brand, { lang: "de", preheader: "vor", title: "Titel", body: b.p("Hallo &amp; so") + b.facts([["Summe", "53,90 €"]]) + b.button("https://x.example/y", "Ansehen"), reason: "Grund" }));
  assert.match(t, /Hallo & so/);
  assert.match(t, /Summe  53,90 €/);
  assert.match(t, /Ansehen: https:\/\/x.example\/y/);
  assert.doesNotMatch(t, /vor/);
});

test("LogMailer schickt nichts, merkt sich die Mail", async () => {
  const lines: string[] = [];
  const m = new LogMailer((l) => lines.push(l));
  await m.send({ to: "a@b.de", subject: "Test", html: "<p>x</p>", text: "x" });
  assert.equal(m.sent.length, 1);
  assert.match(lines[0], /nicht gesendet.*a@b.de/);
});

test("SmtpMailer setzt Absender, Antwortadresse und Textteil", async () => {
  const transport = nodemailer.createTransport({ jsonTransport: true });
  const sent: any[] = [];
  const orig = transport.sendMail.bind(transport);
  transport.sendMail = (async (o: any) => { const r: any = await orig(o); sent.push(JSON.parse(r.message)); return r; }) as any;
  const m = new SmtpMailer({ host: "x", port: 587 }, "Halde <hallo@halde.example>", "owner@halde.example", transport);
  await m.send({ to: "a@b.de", subject: "Test", html: "<p>x</p>", text: "x" });
  assert.equal(sent[0].from.address, "hallo@halde.example");
  assert.equal(sent[0].replyTo[0].address, "owner@halde.example");
  assert.equal(sent[0].text, "x");
  assert.throws(() => new SmtpMailer({ host: "x", port: 587 }, "", "o@x.de", transport), /MAIL_FROM/);
});

test("SMTP: TLS Pflicht außer lokal", () => {
  assert.equal(smtpOptions({ host: "smtp.example.at", port: 587 }).requireTLS, true);
  assert.equal(smtpOptions({ host: "smtp.example.at", port: 465 }).secure, true);
  const local = smtpOptions({ host: "mailpit", port: 1025 });
  assert.equal(local.requireTLS, false);
  assert.equal(local.auth, undefined);
  assert.deepEqual(smtpOptions({ host: "h", port: 587, user: "u", pass: "p" }).auth, { user: "u", pass: "p" });
});
