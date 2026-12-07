import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { erstelleHost, ladeKernel, modulImporte, pruefeManifest, Trockenlauf, type AltchaAufgabe, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import newsletter, { versende, type NewsletterConfig } from "./index";

const ALTCHA = "k".repeat(40);
const BASIS = "https://beispiel.example";

/** Löst die Aufgabe wie das Widget (aus packages/kernel/src/http/formularschutz.test.ts). */
function loese(a: AltchaAufgabe): string {
  let n = 0;
  while (createHash("sha256").update(a.salt + n).digest("hex") !== a.challenge) n++;
  return Buffer.from(JSON.stringify({ algorithm: a.algorithm, challenge: a.challenge, number: n, salt: a.salt, signature: a.signature })).toString("base64");
}

describe("newsletter ohne DB", () => {
  test("Manifest gültig, kein Import aus anderen Modulen", () => {
    assert.deepEqual(pruefeManifest(newsletter), []);
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });

  test("Config: basisUrl Pflicht und nur https (lokal http://localhost)", async () => {
    const env = { KERNEL_ALTCHA_SCHLUESSEL: ALTCHA };
    const lade = (cfg: unknown) => ladeKernel({ manifeste: [newsletter], tenant: { module: { newsletter: cfg } }, env, log: () => {} });
    await assert.rejects(lade({}), /newsletter[^\n]*basisUrl/);
    await assert.rejects(lade({ basisUrl: "http://beispiel.example" }), /https/);
    const k = await lade({ basisUrl: "http://localhost:5173/" });
    assert.equal((k.module.find((m) => m.manifest.name === "newsletter")!.kontext.config as { basisUrl: string }).basisUrl, "http://localhost:5173");
    await k.stoppen();
  });
});

describe("newsletter gegen Postgres", { skip: TEST_PG ? false : "KERNEL_TEST_PG fehlt" }, () => {
  const DB = "modul_newsletter_test";
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let ip = 0;

  before(async () => {
    t = await testDb(DB, ["konto", "dsgvo", "newsletter"]);
    k = await ladeKernel({
      manifeste: [newsletter], log: () => {}, db: t.db, queue: false, env: { KERNEL_ALTCHA_SCHLUESSEL: ALTCHA },
      tenant: { module: { konto: { hibp: false, cookieUnsicher: true }, newsletter: { basisUrl: BASIS } } },
    });
    host = erstelleHost({ router: k.router, altcha: k.altcha, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const anmelden = async (email: string, altcha = true) => {
    const h: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.0.0.${++ip}` };
    if (altcha) h["x-altcha"] = loese(await (await fetch(`${url}/api/kernel/altcha`, { headers: { "x-forwarded-for": h["x-forwarded-for"]! } })).json());
    return fetch(`${url}/api/newsletter/anmelden`, { method: "POST", headers: h, body: JSON.stringify({ email }) });
  };
  const mails = async () => (await admin("SELECT an, vorlage, daten->>'link' AS link FROM kernel.mail_outbox WHERE modul = 'newsletter' ORDER BY id", DB)).rows;
  const zeile = async (email: string) => (await admin(`SELECT status, bestaetigt_am IS NOT NULL AS bestaetigt, abmelde_token FROM newsletter.abonnenten WHERE email = '${email}'`, DB)).rows[0];

  test("anmelden: ohne Altcha 400; mit Altcha 202, Zeile wartet, Bestätigungsmail mit Link", async () => {
    assert.equal((await anmelden("anna@example.at", false)).status, 400);
    const r = await anmelden(" Anna@Example.at ");
    assert.equal(r.status, 202);
    assert.deepEqual(await r.json(), { ok: true });
    assert.deepEqual({ ...(await zeile("anna@example.at")), abmelde_token: undefined }, { status: "wartet", bestaetigt: false, abmelde_token: undefined });
    const m = await mails();
    assert.equal(m.length, 1);
    assert.equal(m[0].an, "anna@example.at");
    assert.equal(m[0].vorlage, "bestaetigen");
    assert.match(m[0].link, /^https:\/\/beispiel\.example\/api\/newsletter\/bestaetigen\/[0-9a-f]{64}$/);
  });

  test("erneut anmelden innerhalb von 10 Minuten: gleiche Antwort, keine zweite Mail", async () => {
    assert.equal((await anmelden("anna@example.at")).status, 202);
    assert.equal((await mails()).length, 1);
  });

  test("Bestätigungsmail: Knopf mit Link, Betreff", async () => {
    const ctx = k.module.find((m) => m.manifest.name === "newsletter")!.kontext;
    const v = newsletter.mails!.bestaetigen!;
    const m = await v.erstelle(v.daten.parse({ link: `${BASIS}/api/newsletter/bestaetigen/${"a".repeat(64)}` }), ctx as never);
    assert.equal(m.betreff, "Bitte bestätige deine Newsletter-Anmeldung");
    assert.match(m.html!, new RegExp(`href="${BASIS}/api/newsletter/bestaetigen/a{64}"`));
  });

  test("bestätigen: GET zeigt nur eine Seite mit Knopf (Mail-Scanner), POST bestätigt einmal", async () => {
    const link = (await mails())[0].link.replace(BASIS, url);
    const post = (l: string, body = "bestaetigen=ja") => fetch(l, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
    assert.equal((await fetch(`${url}/api/newsletter/bestaetigen/kurz`)).status, 400);
    const g = await fetch(link);
    assert.equal(g.status, 200);
    assert.match(g.headers.get("content-type")!, /text\/html/);
    assert.match(await g.text(), /<form method="post"><input type="hidden" name="bestaetigen" value="ja"><button type="submit">Anmeldung bestätigen<\/button><\/form>/);
    assert.equal((await zeile("anna@example.at")).status, "wartet", "GET ändert nichts");
    assert.equal((await post(`${url}/api/newsletter/bestaetigen/${"0".repeat(64)}`)).status, 410);
    assert.equal((await post(`${url}/api/newsletter/bestaetigen/kurz`)).status, 400);
    const r = await post(link);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /Anmeldung bestätigt/);
    assert.deepEqual({ ...(await zeile("anna@example.at")), abmelde_token: undefined }, { status: "bestaetigt", bestaetigt: true, abmelde_token: undefined });
    const ev = (await admin("SELECT daten FROM kernel.outbox WHERE name = 'newsletter.angemeldet'", DB)).rows;
    assert.equal(ev.length, 1);
    assert.equal((await post(link)).status, 410);
  });

  test("schon bestätigt: anmelden gibt 202, keine neue Mail, Status bleibt", async () => {
    await admin("UPDATE newsletter.abonnenten SET angefragt = now() - interval '1 hour'", DB);
    assert.equal((await anmelden("anna@example.at")).status, 202);
    assert.equal((await mails()).length, 1);
    assert.equal((await zeile("anna@example.at")).status, "bestaetigt");
  });

  test("abgelaufener Link (älter als bestaetigenStunden) → 410, bleibt wartend", async () => {
    assert.equal((await anmelden("bert@example.at")).status, 202);
    const link = (await mails()).at(-1)!.link.replace(BASIS, url);
    await admin("UPDATE newsletter.abonnenten SET angefragt = now() - interval '73 hours' WHERE email = 'bert@example.at'", DB);
    assert.equal((await fetch(link, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "bestaetigen=ja" })).status, 410);
    assert.equal((await zeile("bert@example.at")).status, "wartet");
  });

  test("abmelden (RFC 8058): ohne One-Click 400, JSON 415, richtig 200 und Zeile weg, wiederholt 200", async () => {
    const { abmelde_token } = await zeile("anna@example.at");
    const post = (body: string, typ = "application/x-www-form-urlencoded") =>
      fetch(`${url}/api/newsletter/abmelden/${abmelde_token}`, { method: "POST", headers: { "content-type": typ }, body });
    assert.equal((await post("x=1")).status, 400);
    assert.equal((await post('{"a":1}', "application/json")).status, 415);
    const seite = await fetch(`${url}/api/newsletter/abmelden/${abmelde_token}`);
    assert.match(await seite.text(), /name="List-Unsubscribe" value="One-Click"/, "Seite für Menschen schickt dasselbe Feld");
    assert.ok(await zeile("anna@example.at"), "GET meldet nicht ab");
    assert.equal((await post("List-Unsubscribe=One-Click")).status, 200);
    assert.equal(await zeile("anna@example.at"), undefined);
    assert.equal((await post("List-Unsubscribe=One-Click")).status, 200);
  });

  test("export/loeschen über nutzer_id; Modul-Rolle liest kein fremdes Schema; smoke grün", async () => {
    const id = "9c8f5c1e-1111-4222-8333-444455556666";
    await admin(`UPDATE newsletter.abonnenten SET nutzer_id = '${id}' WHERE email = 'bert@example.at'`, DB);
    const ctx = k.module.find((m) => m.manifest.name === "newsletter")!.kontext as never;
    assert.deepEqual(((await newsletter.export!(id, ctx)) as { abonnements: { email: string }[] }).abonnements.map((a) => a.email), ["bert@example.at"]);
    await newsletter.loeschen!(id, ctx);
    await newsletter.loeschen!(id, ctx);
    assert.equal(await zeile("bert@example.at"), undefined);
    await assert.rejects(admin("SET ROLE newsletter; SELECT * FROM konto.nutzer", DB), /permission denied/);
    assert.equal((await k.smoke()).ok, true);
  });
});

describe("newsletter: Ausgaben und Versand (Queue an)", { skip: TEST_PG ? false : "KERNEL_TEST_PG fehlt" }, () => {
  const DB = "modul_newsletter_versand_test";
  const TOKEN = "a".repeat(64);
  const trocken = new Trockenlauf();
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let cookie = "";

  const warte = async (f: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); }
    throw new Error("Zeit abgelaufen");
  };

  before(async () => {
    t = await testDb(DB, ["konto", "dsgvo", "newsletter"]);
    k = await ladeKernel({
      manifeste: [newsletter], log: () => {}, db: t.db, mailTransport: trocken, env: { KERNEL_ALTCHA_SCHLUESSEL: ALTCHA, SETUP_TOKEN: TOKEN },
      tenant: { module: { konto: { hibp: false, cookieUnsicher: true }, newsletter: { basisUrl: BASIS, stapel: 2 } } },
    });
    host = erstelleHost({ router: k.router, altcha: k.altcha, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const r = await fetch(`${url}/api/konto/setup`, {
      method: "POST", headers: { "content-type": "application/json", "x-setup-token": TOKEN }, body: JSON.stringify({ email: "owner@example.at", passwort: "owner-passwort-1" }),
    });
    cookie = r.headers.get("set-cookie")!.split(";")[0]!;
    // 5 bestätigte, 1 wartende Adresse
    const werte = ["a", "b", "c", "d", "e"].map((x, i) => `('${x}@example.at', 'bestaetigt', now(), '${String(i).repeat(64)}')`).join(", ");
    await admin(`INSERT INTO newsletter.abonnenten (email, status, bestaetigt_am, abmelde_token) VALUES ${werte}`, DB);
    await admin(`INSERT INTO newsletter.abonnenten (email, abmelde_token) VALUES ('wartet@example.at', '${"f".repeat(64)}')`, DB);
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  test("Ausgabe: nur mit newsletter.senden; Versand an alle Bestätigten in Stapeln, mit List-Unsubscribe-Headern", async () => {
    const body = JSON.stringify({ betreff: "Ausgabe 1", text: "Hallo.\n\nNeues aus der Werkstatt." });
    assert.equal((await fetch(`${url}/api/newsletter/ausgaben`, { method: "POST", headers: { "content-type": "application/json" }, body })).status, 401);
    const r = await fetch(`${url}/api/newsletter/ausgaben`, { method: "POST", headers: { "content-type": "application/json", cookie }, body });
    assert.equal(r.status, 202);
    const { id } = await r.json();
    await warte(async () => trocken.gesendet.filter((m) => m.betreff === "Ausgabe 1").length === 5);
    const an = trocken.gesendet.filter((m) => m.betreff === "Ausgabe 1").map((m) => m.an).sort();
    assert.deepEqual(an, ["a@example.at", "b@example.at", "c@example.at", "d@example.at", "e@example.at"], "unbestätigte Adresse bekommt nichts");
    const m = trocken.gesendet.find((x) => x.an === "c@example.at")!;
    assert.deepEqual(m.header, { "List-Unsubscribe": `<${BASIS}/api/newsletter/abmelden/${"2".repeat(64)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    assert.match(m.text, /Neues aus der Werkstatt/);
    await warte(async () => (await admin(`SELECT empfaenger FROM newsletter.ausgaben WHERE id = '${id}'`, DB)).rows[0].empfaenger === 5);
    const liste = await (await fetch(`${url}/api/newsletter/ausgaben`, { headers: { cookie } })).json();
    assert.equal(liste.ausgaben[0].empfaenger, 5);
    const audit = (await admin("SELECT aktion, ziel FROM kernel.audit WHERE modul = 'newsletter'", DB)).rows;
    assert.deepEqual(audit, [{ aktion: "ausgabe_angelegt", ziel: id }]);

    // Doppelter Versand-Job: Mail-Schlüssel je Empfänger → keine neue Zeile, keine zweite Mail
    const ctx = k.module.find((x) => x.manifest.name === "newsletter")!.kontext as ModulKontext<NewsletterConfig>;
    const zeilen = async () => (await admin("SELECT count(*)::int AS n FROM kernel.mail_outbox WHERE modul = 'newsletter'", DB)).rows[0].n;
    const vorher = await zeilen();
    assert.equal(await versende(id, ctx), 5);
    assert.equal(await zeilen(), vorher);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(trocken.gesendet.filter((x) => x.betreff === "Ausgabe 1").length, 5);
  });

  test("Abonnenten-Liste nur mit Recht; Betreff ohne Zeilenumbruch", async () => {
    assert.equal((await fetch(`${url}/api/newsletter/abonnenten`)).status, 401);
    const l = await (await fetch(`${url}/api/newsletter/abonnenten`, { headers: { cookie } })).json();
    assert.equal(l.abonnenten.length, 6);
    assert.equal(l.bestaetigt, 5);
    const r = await fetch(`${url}/api/newsletter/ausgaben`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ betreff: "A\nBcc: x@y.at", text: "x" }) });
    assert.equal(r.status, 400);
  });
});
