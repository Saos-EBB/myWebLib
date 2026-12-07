import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { erstelleHost, ladeKernel, modulImporte, pruefeManifest, type AltchaAufgabe, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import kontakt from "./index";

const ALTCHA = "k".repeat(40);
const EMPF = "buero@example.at";

/** Löst die Aufgabe wie das Widget (aus packages/kernel/src/http/formularschutz.test.ts). */
function loese(a: AltchaAufgabe): string {
  let n = 0;
  while (createHash("sha256").update(a.salt + n).digest("hex") !== a.challenge) n++;
  return Buffer.from(JSON.stringify({ algorithm: a.algorithm, challenge: a.challenge, number: n, salt: a.salt, signature: a.signature })).toString("base64");
}

describe("kontakt ohne DB", () => {
  test("Manifest gültig, kein Import aus anderen Modulen", () => {
    assert.deepEqual(pruefeManifest(kontakt), []);
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });

  test("Config: Empfänger Pflicht; ohne Altcha-Schlüssel startet der Kernel nicht", async () => {
    const env = { KERNEL_ALTCHA_SCHLUESSEL: ALTCHA };
    await assert.rejects(ladeKernel({ manifeste: [kontakt], tenant: { module: { kontakt: {} } }, env, log: () => {} }), /kontakt[^\n]*empfaenger/);
    await assert.rejects(ladeKernel({ manifeste: [kontakt], tenant: { module: { kontakt: { empfaenger: EMPF } } }, env: {}, log: () => {} }), /ALTCHA/i);
  });

  test("Mail-Vorlage: Betreff mit Name, Felder escaped im HTML, Text ohne Telefonzeile", async () => {
    const k = await ladeKernel({ manifeste: [kontakt], tenant: { module: { kontakt: { empfaenger: EMPF } } }, env: { KERNEL_ALTCHA_SCHLUESSEL: ALTCHA }, log: () => {} });
    const ctx = k.module.find((m) => m.manifest.name === "kontakt")!.kontext;
    const v = kontakt.mails!["neue-anfrage"]!;
    const d = { id: "9c8f5c1e-1111-4222-8333-444455556666", name: "Anna <b>", email: "anna@example.at", telefon: null, nachricht: "Hallo\n\nzweiter Absatz" };
    const m = await v.erstelle(v.daten.parse(d), ctx as never);
    assert.equal(m.betreff, "Neue Anfrage von Anna <b>");
    assert.match(m.html!, /Anna &lt;b&gt;/);
    assert.doesNotMatch(m.html!, /<b>/);
    assert.match(m.text, /anna@example\.at/);
    assert.match(m.text, /zweiter Absatz/);
    assert.doesNotMatch(m.text, /Telefon/);
    await k.stoppen();
  });
});

describe("kontakt gegen Postgres", { skip: TEST_PG ? false : "KERNEL_TEST_PG fehlt" }, () => {
  const DB = "modul_kontakt_test";
  const TOKEN = "a".repeat(64);
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let cookie = "";
  let ownerId = "";
  let ip = 0;

  before(async () => {
    t = await testDb(DB, ["konto", "dsgvo", "kontakt"]);
    k = await ladeKernel({
      manifeste: [kontakt], log: () => {}, db: t.db, queue: false, env: { SETUP_TOKEN: TOKEN, KERNEL_ALTCHA_SCHLUESSEL: ALTCHA },
      tenant: { module: { konto: { hibp: false, cookieUnsicher: true }, kontakt: { empfaenger: EMPF, telefonPflicht: false } } },
    });
    host = erstelleHost({ router: k.router, altcha: k.altcha, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const r = await fetch(`${url}/api/konto/setup`, {
      method: "POST", headers: { "content-type": "application/json", "x-setup-token": TOKEN }, body: JSON.stringify({ email: "owner@example.at", passwort: "owner-passwort-1" }),
    });
    assert.equal(r.status, 201);
    cookie = r.headers.get("set-cookie")!.split(";")[0]!;
    ownerId = (await r.json()).nutzer.id;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  /** Jede Anfrage von einer eigenen Adresse, damit das Rate-Limit nur dort greift, wo es getestet wird. */
  const senden = async (body: unknown, opt: { altcha?: boolean; cookie?: string; ip?: string } = {}) => {
    const h: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": opt.ip ?? `10.0.0.${++ip}` };
    if (opt.altcha !== false) h["x-altcha"] = loese(await (await fetch(`${url}/api/kernel/altcha`, { headers: { "x-forwarded-for": h["x-forwarded-for"]! } })).json());
    if (opt.cookie) h.cookie = opt.cookie;
    return fetch(`${url}/api/kontakt`, { method: "POST", headers: h, body: JSON.stringify(body) });
  };
  const anna = { name: "Anna Muster", email: "anna@example.at", telefon: "+43 1 234", nachricht: "Bitte um Rückruf." };

  test("ohne Altcha 400, mit Altcha 202: Zeile, Event ohne Personendaten, Mail an den Empfänger", async () => {
    const ohne = await senden(anna, { altcha: false });
    assert.equal(ohne.status, 400);
    assert.equal((await ohne.json()).fehler.code, "altcha");
    const r = await senden(anna);
    assert.equal(r.status, 202);
    assert.deepEqual(await r.json(), { ok: true });
    const zeilen = (await admin("SELECT id, name, email, telefon, nachricht, nutzer_id, status FROM kontakt.anfragen", DB)).rows;
    assert.equal(zeilen.length, 1);
    const { id, ...rest } = zeilen[0];
    assert.deepEqual(rest, { name: "Anna Muster", email: "anna@example.at", telefon: "+43 1 234", nachricht: "Bitte um Rückruf.", nutzer_id: null, status: "neu" });
    const ev = (await admin("SELECT daten FROM kernel.outbox WHERE name = 'kontakt.anfrage_eingegangen'", DB)).rows;
    assert.deepEqual(ev.map((e) => e.daten), [{ id }]);
    const mail = (await admin("SELECT modul, schluessel, vorlage, an, daten FROM kernel.mail_outbox", DB)).rows;
    assert.deepEqual(mail, [{ modul: "kontakt", schluessel: `anfrage-${id}`, vorlage: "neue-anfrage", an: EMPF, daten: { id, ...rest, nutzer_id: undefined, status: undefined } }].map((m) => JSON.parse(JSON.stringify(m))));
  });

  test("ungültige Eingaben → 400 ohne Zeile: Mail, Zeilenumbruch im Namen, Telefon mit Buchstaben, unbekanntes Feld", async () => {
    for (const b of [{ ...anna, email: "kein-mail" }, { ...anna, name: "Anna\nBcc: x@y" }, { ...anna, telefon: "ruf an" }, { ...anna, website: "x" }, { ...anna, nachricht: " " }]) {
      assert.equal((await senden(b)).status, 400, JSON.stringify(b));
    }
    assert.equal((await admin("SELECT count(*)::int AS n FROM kontakt.anfragen", DB)).rows[0].n, 1);
  });

  test("Rate-Limit: 6. Anfrage derselben Adresse in 10 Minuten → 429", async () => {
    const st: number[] = [];
    for (let i = 0; i < 6; i++) st.push((await senden({ ...anna, telefon: undefined }, { ip: "10.9.9.9" })).status);
    assert.deepEqual(st, [202, 202, 202, 202, 202, 429]);
  });

  test("angemeldet: nutzer_id gespeichert; export nur eigene; loeschen entfernt nur eigene und ist wiederholbar", async () => {
    assert.equal((await senden({ ...anna, name: "Owner" }, { cookie })).status, 202);
    const m = k.module.find((x) => x.manifest.name === "kontakt")!;
    const ex = await kontakt.export!(ownerId, m.kontext as never) as { anfragen: { name: string }[] };
    assert.deepEqual(ex.anfragen.map((a) => a.name), ["Owner"]);
    const vorher = (await admin("SELECT count(*)::int AS n FROM kontakt.anfragen", DB)).rows[0].n;
    await kontakt.loeschen!(ownerId, m.kontext as never);
    await kontakt.loeschen!(ownerId, m.kontext as never);
    assert.equal((await admin("SELECT count(*)::int AS n FROM kontakt.anfragen", DB)).rows[0].n, vorher - 1);
    assert.deepEqual(((await kontakt.export!(ownerId, m.kontext as never)) as { anfragen: unknown[] }).anfragen, []);
  });

  test("Modul-Rolle liest kein fremdes Schema; smoke grün", async () => {
    await assert.rejects(admin("SET ROLE kontakt; SELECT * FROM konto.nutzer", DB), /permission denied/);
    assert.equal((await k.smoke()).ok, true);
  });
});
