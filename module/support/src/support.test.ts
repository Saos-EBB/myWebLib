import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, fkOhneIndex, ladeKernel, pruefeManifest, Trockenlauf, type AltchaAufgabe, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import support from "./index";

const ALTCHA = "k".repeat(40);
function loese(a: AltchaAufgabe): string {
  let n = 0;
  while (createHash("sha256").update(a.salt + n).digest("hex") !== a.challenge) n++;
  return Buffer.from(JSON.stringify({ algorithm: a.algorithm, challenge: a.challenge, number: n, salt: a.salt, signature: a.signature })).toString("base64");
}

describe("support ohne DB", () => {
  test("Manifest gültig, Kernel lädt es ohne DB", async () => {
    assert.deepEqual(pruefeManifest(support), []);
    const k = await ladeKernel({ manifeste: [support], tenant: { module: { support: {} } }, env: { KERNEL_ALTCHA_SCHLUESSEL: ALTCHA }, log: () => {} });
    assert.ok(k.module.some((m) => m.manifest.name === "support"));
    await k.stoppen();
  });
  test("ohne Altcha-Schlüssel startet der Kernel nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [support], tenant: { module: { support: {} } }, env: {}, log: () => {} }), /ALTCHA/i);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_support_test";

describe("support gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  const post = new Trockenlauf();
  const events: unknown[] = [];
  const hoerer = defineModul({
    name: "hoerer", version: "0.1.0", zweck: "Hört auf Support-Antworten.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: { "support.antwort": async (d) => { events.push(d); } } },
  });

  before(async () => {
    t = await testDb(DB, ["konto", "support", "hoerer"]);
    k = await ladeKernel({
      manifeste: [support, hoerer], log: () => {}, db: t.db, mailTransport: post, env: { KERNEL_ALTCHA_SCHLUESSEL: ALTCHA },
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 }, support: { ticketsProStunde: 8 }, hoerer: {} } },
    });
    host = erstelleHost({ router: k.router, altcha: k.altcha, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  // Neue Tickets brauchen eine Altcha-Lösung; jede gilt nur einmal.
  const senden = async (pfad: string, body?: unknown, cookie?: string, altcha = pfad === "/api/support") => fetch(url + pfad, {
    method: "POST",
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}),
      ...(altcha ? { "x-altcha": loese(await (await fetch(`${url}/api/kernel/altcha`)).json()) } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const holen = (pfad: string, cookie?: string) => fetch(url + pfad, { headers: cookie ? { cookie } : {} });
  async function konto(email: string): Promise<{ id: string; cookie: string }> {
    await senden("/api/konto/registrieren", { email, passwort: "langes-passwort-1" });
    const r = await senden("/api/konto/anmelden", { email, passwort: "langes-passwort-1" });
    assert.equal(r.status, 200);
    return { id: (await r.json()).nutzer.id, cookie: r.headers.get("set-cookie")!.split(";")[0]! };
  }
  const zahl = async (sql: string) => (await admin(sql, DB)).rows[0].n as number;
  let anna: { id: string; cookie: string };
  let ben: { id: string; cookie: string };
  let team: { id: string; cookie: string };
  let ticket = "";

  // Die Grenze zählt jeden Versuch pro IP, auch abgelehnte (ohne Altcha, falsche Kategorie): 9. Versuch bei 8 → 429.
  test("anlegen: Gast ohne ID, angemeldet mit ID, unbekannte Kategorie 400, Grenze pro Stunde 429", async () => {
    anna = await konto("anna@example.at");
    ben = await konto("ben@example.at");
    team = await konto("team@example.at");
    await admin(`INSERT INTO konto.rollen (name, rechte) VALUES ('support', '{support.bearbeiten}')`, DB);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${team.id}', 'support')`, DB);

    const neu = { email: " Anna@Example.at ", kategorie: "konto", betreff: "Login geht nicht", text: "Ich bin gesperrt." };
    const ohne = await senden("/api/support", neu, undefined, false);
    assert.equal(ohne.status, 400);
    assert.equal((await ohne.json()).fehler.code, "altcha");
    const g = await senden("/api/support", neu);
    assert.equal(g.status, 201);
    assert.deepEqual(await g.json(), { angelegt: true });
    assert.equal((await senden("/api/support", { ...neu, kategorie: "liebe" })).status, 400);
    assert.equal((await senden("/api/support", { ...neu, email: "kein-mail" })).status, 400);
    const a = await senden("/api/support", { ...neu, betreff: "Frage" }, anna.cookie);
    assert.equal(a.status, 201);
    ticket = (await a.json()).id;
    const z = (await admin(`SELECT user_id, email FROM support.tickets WHERE id = '${ticket}'`, DB)).rows[0];
    assert.deepEqual(z, { user_id: anna.id, email: "anna@example.at" });
    for (let i = 0; i < 3; i++) assert.equal((await senden("/api/support", neu)).status, 201);
    assert.equal((await senden("/api/support", neu)).status, 429);
  });

  test("lesen: nur eigene, fremd 404, Gast 401, alle nur mit Recht", async () => {
    const eigene = await (await holen("/api/support", anna.cookie)).json();
    assert.deepEqual(eigene.tickets.map((x: { id: string }) => x.id), [ticket]);
    assert.equal((await (await holen("/api/support", ben.cookie)).json()).tickets.length, 0);
    assert.equal((await holen("/api/support")).status, 401);
    assert.equal((await holen("/api/support?alle=1", ben.cookie)).status, 403);
    assert.equal((await (await holen("/api/support?alle=1", team.cookie)).json()).tickets.length, 5);
    assert.equal((await holen(`/api/support/${ticket}`, ben.cookie)).status, 404);
    assert.equal((await holen(`/api/support/${ticket}`)).status, 401);
    assert.equal((await holen("/api/support/kein-uuid", anna.cookie)).status, 404);
    const d = await (await holen(`/api/support/${ticket}`, anna.cookie)).json();
    assert.equal(d.ticket.betreff, "Frage");
    assert.deepEqual(d.nachrichten.map((n: { vomTeam: boolean; text: string }) => [n.vomTeam, n.text]), [[false, "Ich bin gesperrt."]]);
  });

  test("antworten und schließen: Status wechselt, fremd 404, geschlossen nimmt nichts an, Audit fürs Team", async () => {
    assert.equal((await senden(`/api/support/${ticket}/antwort`, { text: "hallo" }, ben.cookie)).status, 404);
    const r = await senden(`/api/support/${ticket}/antwort`, { text: "Wir schauen nach." }, team.cookie);
    assert.equal(r.status, 201);
    assert.deepEqual(await r.json(), { status: "beantwortet" });
    assert.deepEqual(await (await senden(`/api/support/${ticket}/antwort`, { text: "Danke" }, anna.cookie)).json(), { status: "offen" });
    assert.equal((await senden(`/api/support/${ticket}/schliessen`, undefined, ben.cookie)).status, 404);
    assert.equal((await senden(`/api/support/${ticket}/schliessen`, undefined, team.cookie)).status, 204);
    assert.equal((await senden(`/api/support/${ticket}/schliessen`, undefined, anna.cookie)).status, 204, "zweimal ändert nichts");
    assert.equal((await senden(`/api/support/${ticket}/antwort`, { text: "noch was" }, anna.cookie)).status, 400);
    const d = await (await holen(`/api/support/${ticket}`, anna.cookie)).json();
    assert.equal(d.ticket.status, "geschlossen");
    assert.equal(d.nachrichten.length, 3);
    const audit = (await admin("SELECT akteur, aktion, ziel FROM kernel.audit WHERE modul = 'support' ORDER BY id", DB)).rows;
    assert.deepEqual(audit, [{ akteur: team.id, aktion: "geantwortet", ziel: ticket }, { akteur: team.id, aktion: "geschlossen", ziel: ticket }]);
  });

  const warte = async (bis: () => boolean) => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !bis(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(bis(), "Zeitüberschreitung");
  };

  test("Team-Antwort: Mail an die Adresse im Ticket (auch Gast), Event nur mit Konto, eigene Antwort ohne Mail", async () => {
    await warte(() => post.gesendet.length >= 1 && events.length >= 1);
    assert.equal(post.gesendet.length, 1, "nur die Team-Antwort, nicht Annas eigene");
    assert.equal(post.gesendet[0]!.an, "anna@example.at");
    assert.equal(post.gesendet[0]!.betreff, "Antwort auf deine Anfrage: Frage");
    assert.match(post.gesendet[0]!.text, /Wir schauen nach\./);
    assert.match(post.gesendet[0]!.html ?? "", /Wir schauen nach\./);
    assert.deepEqual(events, [{ ticketId: ticket, userId: anna.id }]);

    const gast = (await admin("SELECT id FROM support.tickets WHERE user_id IS NULL ORDER BY erstellt LIMIT 1", DB)).rows[0].id as string;
    assert.equal((await senden(`/api/support/${gast}/antwort`, { text: "Bitte <b>neu</b> anmelden." }, team.cookie)).status, 201);
    await warte(() => post.gesendet.length >= 2);
    assert.equal(post.gesendet[1]!.an, "anna@example.at");
    assert.ok(!(post.gesendet[1]!.html ?? "").includes("<b>neu</b>"), "Text wird escapt");
    await k.queue!.verteilen();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(events.length, 1, "Gast-Ticket: kein Event");
  });

  test("Export, Aufräum-Job, Löschen, konto.geloescht, Smoke, FK-Index", async () => {
    const m = k.module.find((x) => x.manifest.name === "support")!;
    const e = await m.manifest.export!(anna.id, m.kontext) as { tickets: unknown[]; nachrichten: unknown[] };
    assert.equal(e.tickets.length, 1);
    assert.equal(e.nachrichten.length, 3);

    await admin(`UPDATE support.tickets SET geschlossen = now() - interval '400 days', erstellt = now() - interval '401 days' WHERE id = '${ticket}'`, DB);
    await m.manifest.jobs!["alte-tickets-loeschen"]!.handler({}, m.kontext);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM support.tickets WHERE id = '${ticket}'`), 0);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM support.nachrichten WHERE ticket_id = '${ticket}'`), 0);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM support.tickets"), 4, "offene Gast-Tickets bleiben");

    await admin(`INSERT INTO support.tickets (user_id, email, kategorie, betreff) VALUES ('${ben.id}', 'ben@example.at', 'technik', 'x')`, DB);
    await m.manifest.loeschen!(ben.id, m.kontext);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM support.tickets WHERE user_id = '${ben.id}'`), 0);

    await admin(`INSERT INTO support.tickets (user_id, email, kategorie, betreff) VALUES ('${anna.id}', 'a@b.at', 'konto', 'x')`, DB);
    const konto = k.module.find((x) => x.manifest.name === "konto")!;
    await konto.manifest.loeschen!(anna.id, konto.kontext);
    await k.queue!.verteilen();
    const weg = async () => await zahl(`SELECT count(*)::int AS n FROM support.tickets WHERE user_id = '${anna.id}'`) === 0;
    for (let i = 0; i < 150 && !(await weg()); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(await weg(), "konto.geloescht räumt auf");

    assert.ok((await k.smoke()).ok);
    const pg = await import("pg");
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["support"]), []); } finally { await c.end(); }
  });
});
