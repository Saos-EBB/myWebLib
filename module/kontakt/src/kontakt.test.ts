import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, ladeKernel, modulImporte, PortFehler, pruefeManifest, type AltchaAufgabe, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { pruefeBloecke } from "./bloecke";
import kontakt, { loescheAbgelaufene, type KontaktConfig } from "./index";

const portNutzer = defineModul({
  name: "portnutzer", version: "0.1.0", zweck: "Test-Nutzer des Ports kontakt.anfrage_lesen.", braucht: [], nutzt: ["kontakt"], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
});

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

  test("Port bloecke_pruefen (U-s3): Formular mit Beschriftungen ok, Tippfehler und fremde Typen mit Pfad", async () => {
    assert.deepEqual(pruefeBloecke([{ typ: "kontakt.formular", daten: {} }, { typ: "kontakt.formular", daten: { titel: "Wunschstück", platzhalter: "z. B. in Grün", knopf: "Senden" } }]), { ok: true });
    assert.deepEqual(pruefeBloecke([{ typ: "kontakt.formular", daten: undefined }]), { ok: true });
    const f = pruefeBloecke([{ typ: "kontakt.formular", daten: { platzhaler: "x" } }, { typ: "kontakt.formular", daten: { knopf: "" } }, { typ: "newsletter.anmelden", daten: {} }]);
    assert.equal(f.ok, false);
    assert.deepEqual(!f.ok && f.fehler.map((x) => x.pfad), ["0.daten", "1.daten.knopf", "2.typ"]);
    const k = await ladeKernel({ manifeste: [kontakt, portNutzer], tenant: { module: { kontakt: { empfaenger: EMPF }, portnutzer: {} } }, env: { KERNEL_ALTCHA_SCHLUESSEL: ALTCHA }, log: () => {} });
    const r = await (k.module.find((m) => m.manifest.name === "portnutzer")!.kontext as any).ports.kontakt.bloecke_pruefen({ bloecke: [{ typ: "kontakt.formular", daten: { x: 1 } }] });
    assert.equal(r.ok, false);
    await k.stoppen();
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
    t = await testDb(DB, ["konto", "dsgvo", "kontakt", "portnutzer"]);
    k = await ladeKernel({
      manifeste: [kontakt, portNutzer], log: () => {}, db: t.db, queue: false, env: { SETUP_TOKEN: TOKEN, KERNEL_ALTCHA_SCHLUESSEL: ALTCHA },
      tenant: { module: { konto: { hibp: false, cookieUnsicher: true }, kontakt: { empfaenger: EMPF, telefonPflicht: false }, portnutzer: {} } },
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

  /** Das Lösen im Testprozess blockiert die Event-Loop (derselbe Prozess hostet); der Lastschutz antwortet danach kurz mit 503. Darum warten und neu holen. */
  const holeAufgabe = async (xff: string): Promise<AltchaAufgabe> => {
    for (let i = 0; i < 20; i++) {
      const r = await fetch(`${url}/api/kernel/altcha`, { headers: { "x-forwarded-for": xff } });
      if (r.status !== 503) return (await r.json()) as AltchaAufgabe;
      await new Promise((ok) => setTimeout(ok, 200));
    }
    throw new Error("altcha: dauerhaft 503");
  };

  /** Jede Anfrage von einer eigenen Adresse, damit das Rate-Limit nur dort greift, wo es getestet wird. */
  const senden = async (body: unknown, opt: { altcha?: boolean; cookie?: string; ip?: string } = {}) => {
    const h: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": opt.ip ?? `10.0.0.${++ip}` };
    if (opt.altcha !== false) h["x-altcha"] = loese(await holeAufgabe(h["x-forwarded-for"]!));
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

  test("Admin: Liste nur mit kontakt.lesen, Filter nach Status", async () => {
    assert.equal((await fetch(`${url}/api/kontakt/anfragen`)).status, 401);
    const r = await fetch(`${url}/api/kontakt/anfragen`, { headers: { cookie } });
    assert.equal(r.status, 200);
    const { anfragen } = await r.json();
    assert.ok(anfragen.length >= 6);
    assert.deepEqual(anfragen[0].angebote, []);
    const neu = await (await fetch(`${url}/api/kontakt/anfragen?status=abgeschlossen`, { headers: { cookie } })).json();
    assert.deepEqual(neu.anfragen, []);
    assert.equal((await fetch(`${url}/api/kontakt/anfragen?status=quatsch`, { headers: { cookie } })).status, 400);
  });

  test("Angebot: Mail an die anfragende Person, Status beantwortet, Audit; Entscheidung schließt ab, Event nur bei angenommen", async () => {
    const json = { "content-type": "application/json", cookie };
    const anfragen = (await (await fetch(`${url}/api/kontakt/anfragen?status=neu`, { headers: { cookie } })).json()).anfragen as { id: string; email: string }[];
    const [a1, a2] = anfragen;
    assert.equal((await fetch(`${url}/api/kontakt/anfragen/kaputt/angebot`, { method: "POST", headers: json, body: '{"text":"x"}' })).status, 400);
    assert.equal((await fetch(`${url}/api/kontakt/anfragen/${crypto.randomUUID()}/angebot`, { method: "POST", headers: json, body: '{"text":"x"}' })).status, 404);
    const r = await fetch(`${url}/api/kontakt/anfragen/${a1!.id}/angebot`, { method: "POST", headers: json, body: JSON.stringify({ text: "Hocker aus Eiche, 6 Wochen.", betragCent: 48000 }) });
    assert.equal(r.status, 201);
    const { id: g1 } = await r.json();
    const mail = (await admin(`SELECT an, vorlage, daten FROM kernel.mail_outbox WHERE schluessel = 'angebot-${g1}'`, DB)).rows;
    assert.deepEqual(mail, [{ an: a1!.email, vorlage: "angebot", daten: { name: "Anna Muster", text: "Hocker aus Eiche, 6 Wochen.", betragCent: 48000 } }]);
    assert.equal((await admin(`SELECT status FROM kontakt.anfragen WHERE id = '${a1!.id}'`, DB)).rows[0].status, "beantwortet");

    const g2 = (await (await fetch(`${url}/api/kontakt/anfragen/${a2!.id}/angebot`, { method: "POST", headers: json, body: JSON.stringify({ text: "Ohne Preis." }) })).json()).id;
    const entscheide = (id: string, status: string) => fetch(`${url}/api/kontakt/angebote/${id}/entscheidung`, { method: "PUT", headers: json, body: JSON.stringify({ status }) });
    assert.equal((await entscheide(g1, "vielleicht")).status, 400);
    assert.equal((await entscheide(g1, "angenommen")).status, 200);
    assert.equal((await entscheide(g1, "abgelehnt")).status, 404, "schon entschieden");
    assert.equal((await entscheide(g2, "abgelehnt")).status, 200);
    const st = (await admin(`SELECT id, status FROM kontakt.anfragen WHERE id IN ('${a1!.id}', '${a2!.id}')`, DB)).rows;
    assert.deepEqual(st.map((x) => x.status), ["abgeschlossen", "abgeschlossen"]);
    assert.equal((await fetch(`${url}/api/kontakt/anfragen/${a1!.id}/angebot`, { method: "POST", headers: json, body: '{"text":"nochmal"}' })).status, 404, "abgeschlossen");
    const ev = (await admin("SELECT daten FROM kernel.outbox WHERE name = 'kontakt.angebot_angenommen'", DB)).rows;
    assert.deepEqual(ev.map((e) => e.daten), [{ angebot: g1, anfrage: a1!.id }]);
    const audit = (await admin("SELECT aktion, ziel, akteur::text AS akteur FROM kernel.audit WHERE modul = 'kontakt' ORDER BY id", DB)).rows;
    assert.deepEqual(audit.map((x) => [x.aktion, x.ziel, x.akteur]), [
      ["angebot_gesendet", a1!.id, ownerId], ["angebot_gesendet", a2!.id, ownerId],
      ["angebot_angenommen", a1!.id, ownerId], ["angebot_abgelehnt", a2!.id, ownerId],
    ]);
    const liste = (await (await fetch(`${url}/api/kontakt/anfragen?status=abgeschlossen`, { headers: { cookie } })).json()).anfragen;
    assert.equal(liste.find((x: { id: string }) => x.id === a1!.id).angebote[0].status, "angenommen");
  });

  test("Angebots-Mail: Betrag in Euro, ohne Betrag keine Zeile, HTML escaped", async () => {
    const ctx = k.module.find((m) => m.manifest.name === "kontakt")!.kontext;
    const v = kontakt.mails!.angebot!;
    const mit = await v.erstelle(v.daten.parse({ name: "Anna <i>", text: "Text", betragCent: 48000 }), ctx as never);
    assert.match(mit.text, /480,00/);
    assert.match(mit.html!, /Anna &lt;i&gt;/);
    const ohne = await v.erstelle(v.daten.parse({ name: "Anna", text: "Text", betragCent: null }), ctx as never);
    assert.doesNotMatch(ohne.text, /Betrag/);
  });

  test("Fristen-Job: löscht nur Anfragen, deren letzte Änderung älter als die Frist ist, samt Angeboten; Audit; zweiter Lauf 0", async () => {
    const ctx = k.module.find((m) => m.manifest.name === "kontakt")!.kontext as ModulKontext<KontaktConfig>;
    const alle = (await admin("SELECT id FROM kontakt.anfragen ORDER BY erstellt", DB)).rows.map((r) => r.id as string);
    const [alt, grenze] = alle;
    // alt: 366 Tage, grenze: 364 Tage seit der letzten Änderung; die mit Angebot (abgeschlossen) ebenfalls alt
    await admin(`UPDATE kontakt.anfragen SET aktualisiert = now() - interval '366 days' WHERE id = '${alt}'`, DB);
    await admin(`UPDATE kontakt.anfragen SET aktualisiert = now() - interval '364 days' WHERE id = '${grenze}'`, DB);
    const mitAngebot = (await admin("SELECT anfrage_id FROM kontakt.angebote LIMIT 1", DB)).rows[0].anfrage_id as string;
    await admin(`UPDATE kontakt.anfragen SET aktualisiert = now() - interval '400 days' WHERE id = '${mitAngebot}'`, DB);
    const vorher = alle.length;
    assert.equal(await loescheAbgelaufene(ctx), 2);
    const rest = (await admin("SELECT id FROM kontakt.anfragen", DB)).rows.map((r) => r.id);
    assert.equal(rest.length, vorher - 2);
    assert.ok(!rest.includes(alt) && !rest.includes(mitAngebot) && rest.includes(grenze));
    assert.equal((await admin(`SELECT count(*)::int AS n FROM kontakt.angebote WHERE anfrage_id = '${mitAngebot}'`, DB)).rows[0].n, 0);
    assert.equal(await loescheAbgelaufene(ctx), 0);
    const audit = (await admin("SELECT akteur, details FROM kernel.audit WHERE aktion = 'abgelaufene_geloescht'", DB)).rows;
    assert.deepEqual(audit, [{ akteur: null, details: { anzahl: 2, tage: 365 } }]);
    assert.deepEqual(Object.keys(kontakt.jobs!), ["fristen-loeschen"]);
  });

  test("Status-Änderung setzt aktualisiert neu", async () => {
    const id = (await admin("SELECT id FROM kontakt.anfragen WHERE status = 'neu' LIMIT 1", DB)).rows[0].id;
    await admin(`UPDATE kontakt.anfragen SET aktualisiert = now() - interval '300 days' WHERE id = '${id}'`, DB);
    const r = await fetch(`${url}/api/kontakt/anfragen/${id}/angebot`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: '{"text":"x"}' });
    assert.equal(r.status, 201);
    assert.equal((await admin(`SELECT aktualisiert > now() - interval '1 minute' AS frisch FROM kontakt.anfragen WHERE id = '${id}'`, DB)).rows[0].frisch, true);
  });

  test("Port anfrage_lesen: nur die Nachricht, unbekannte ID → null, falsche Eingabe → PortFehler", async () => {
    const lesen = (k.module.find((m) => m.manifest.name === "portnutzer")!.kontext as any).ports.kontakt.anfrage_lesen as (e: unknown) => Promise<unknown>;
    const { id } = (await admin("SELECT id FROM kontakt.anfragen WHERE nachricht = 'Bitte um Rückruf.' LIMIT 1", DB)).rows[0];
    assert.deepEqual(await lesen({ id }), { nachricht: "Bitte um Rückruf." });
    assert.equal(await lesen({ id: "00000000-0000-4000-8000-000000000000" }), null);
    for (const ein of [{ id: "x" }, {}, { id, mehr: 1 }]) await assert.rejects(lesen(ein), PortFehler, JSON.stringify(ein));
  });

  test("Modul-Rolle liest kein fremdes Schema; smoke grün", async () => {
    await assert.rejects(admin("SET ROLE kontakt; SELECT * FROM konto.nutzer", DB), /permission denied/);
    assert.equal((await k.smoke()).ok, true);
  });
});
