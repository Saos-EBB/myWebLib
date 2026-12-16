import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { erstelleHost, fkOhneIndex, HttpFehler, ladeKernel, modulImporte, pruefeManifest, defineModul, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import orgs from "./index";

/** Stand-in für `profil` (Module importieren sich nicht): sendet profil.geaendert wie das echte Modul. */
const profil = defineModul({
  name: "profil", version: "0.1.0", zweck: "Stand-in für den Test.", braucht: [], rechte: [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "profil.geaendert": z.object({ id: z.uuid(), anzeigename: z.string(), bildMedienId: z.uuid().nullable(), sichtbarkeit: z.string() }).strict() } },
  routen: (ctx) => [{
    methode: "PUT", pfad: "/api/profil", oeffentlich: true, body: z.object({ anzeigename: z.string() }).strict(),
    handler: async ({ body, nutzer }) => {
      if (!nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
      await ctx.db!.tx(nutzer.id, (c) => ctx.events.senden(c, "profil.geaendert", { id: nutzer.id, anzeigename: body.anzeigename, bildMedienId: null, sichtbarkeit: "angemeldet" }));
      return { ok: true };
    },
  }],
});

describe("orgs ohne DB", () => {
  test("Manifest gültig, Kernel lädt profil + orgs ohne DB", async () => {
    assert.deepEqual(pruefeManifest(orgs), []);
    const k = await ladeKernel({ manifeste: [profil, orgs], tenant: { module: { profil: {}, orgs: {} } }, log: () => {} });
    assert.ok(k.module.some((m) => m.manifest.name === "orgs"));
    await k.stoppen();
  });

  test("orgs ohne profil → Kernel startet nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [orgs], tenant: { module: { orgs: {} } }, log: () => {} }));
  });

  test("Config falsch → Kernel startet nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [profil, orgs], tenant: { module: { profil: {}, orgs: { care: "ja" } } }, log: () => {} }));
    await assert.rejects(ladeKernel({ manifeste: [profil, orgs], tenant: { module: { profil: {}, orgs: { sonst: 1 } } }, log: () => {} }));
  });

  test("Strukturtest: kein Modul importiert ein anderes", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_orgs_test";
type Konto = { id: string; cookie: string };

describe("orgs gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let k2: Kernel;
  let host2: Host;
  let url2 = "";
  const hinzu: unknown[] = [];
  const hoerer = defineModul({
    name: "hoerer", version: "0.1.0", zweck: "Hört auf Org-Events.", braucht: [], rechte: [], routen: () => [],
    migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: { "orgs.mitglied_hinzugefuegt": async (d) => { hinzu.push(d); } } },
  });
  const konten = { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 };

  before(async () => {
    t = await testDb(DB, ["konto", "profil", "orgs", "hoerer"]);
    k = await ladeKernel({ manifeste: [profil, orgs, hoerer], log: () => {}, db: t.db, tenant: { module: { konto: konten, profil: {}, orgs: { care: true }, hoerer: {} } } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const senden = (basis: string, methode: string, pfad: string, body?: unknown, cookie?: string) => fetch(basis + pfad, {
    method: methode,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const api = (m: string, p: string, body?: unknown, c?: Konto) => senden(url, m, p, body, c?.cookie);
  async function konto(email: string): Promise<Konto> {
    await api("POST", "/api/konto/registrieren", { email, passwort: "langes-passwort-1" });
    const r = await api("POST", "/api/konto/anmelden", { email, passwort: "langes-passwort-1" });
    assert.equal(r.status, 200);
    return { id: (await r.json()).nutzer.id, cookie: r.headers.get("set-cookie")!.split(";")[0]! };
  }
  const warte = async (bis: () => boolean | Promise<boolean>) => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !(await bis()); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(await bis(), "Zeitüberschreitung");
  };
  const zaehle = async (sql: string) => (await admin(sql, DB)).rows[0].n as number;

  let chef: Konto, anna: Konto, ben: Konto, cora: Konto, dora: Konto;
  let org = "";

  test("Org anlegen: ohne Sitzung 401, ohne Recht 403, mit Recht 201, Ersteller ist admin, Audit", async () => {
    chef = await konto("chef@example.at"); anna = await konto("anna@example.at"); ben = await konto("ben@example.at");
    cora = await konto("cora@example.at"); dora = await konto("dora@example.at");
    await admin(`INSERT INTO konto.rollen (name, rechte) VALUES ('plattform', '{orgs.verwalten}')`, DB);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${chef.id}', 'plattform')`, DB);
    assert.equal((await api("POST", "/api/orgs", { name: "Verein" })).status, 401);
    assert.equal((await api("POST", "/api/orgs", { name: "Verein" }, anna)).status, 403);
    assert.equal((await api("POST", "/api/orgs", { name: "V" }, chef)).status, 400, "Name zu kurz");
    assert.equal((await api("POST", "/api/orgs", { name: "Verein", extra: 1 }, chef)).status, 400, "strict");
    const r = await api("POST", "/api/orgs", { name: " Verein ", beschreibung: "Für alle" }, chef);
    assert.equal(r.status, 201);
    org = (await r.json()).id;
    assert.equal((await admin(`SELECT rolle AS n FROM orgs.mitgliedschaften WHERE org_id = '${org}' AND user_id = '${chef.id}'`, DB)).rows[0].n, "admin");
    const audit = (await admin("SELECT akteur, aktion, ziel FROM kernel.audit WHERE modul = 'orgs' ORDER BY id", DB)).rows;
    assert.deepEqual(audit, [{ akteur: chef.id, aktion: "org_angelegt", ziel: org }]);
  });

  test("Mitglieder hinzufügen: nur Org-Admin", async () => {
    const pfad = `/api/orgs/${org}/mitglieder`;
    assert.equal((await api("POST", pfad, { nutzerId: anna.id })).status, 401);
    assert.equal((await api("POST", pfad, { nutzerId: anna.id }, anna)).status, 404, "Nichtmitglied");
    assert.equal((await api("POST", pfad, { nutzerId: anna.id, rolle: "chef" }, chef)).status, 400);
    assert.equal((await api("POST", pfad, { nutzerId: "kein-uuid" }, chef)).status, 400);
    assert.equal((await api("POST", pfad, { nutzerId: anna.id, x: 1 }, chef)).status, 400);
    const r = await api("POST", pfad, { nutzerId: anna.id }, chef);
    assert.equal(r.status, 201);
    assert.equal((await api("POST", pfad, { nutzerId: anna.id }, chef)).status, 409, "doppelt");
    await warte(() => hinzu.length > 0);
    assert.deepEqual(hinzu, [{ orgId: org, nutzerId: anna.id, rolle: "mitglied" }]);
    assert.equal((await api("POST", pfad, { nutzerId: ben.id }, anna)).status, 403, "einfaches Mitglied");
    // Inhaber von orgs.verwalten ohne Admin-Rolle in einer fremden Org: 404 wie jeder Nichtmitglied
    const fremd = await (await api("POST", "/api/orgs", { name: "Andere" }, chef)).json();
    await api("POST", `/api/orgs/${fremd.id}/mitglieder`, { nutzerId: ben.id, rolle: "admin" }, chef);
    await admin(`UPDATE orgs.mitgliedschaften SET rolle = 'mitglied' WHERE org_id = '${fremd.id}' AND user_id = '${chef.id}'`, DB);
    assert.equal((await api("POST", `/api/orgs/${fremd.id}/mitglieder`, { nutzerId: cora.id }, chef)).status, 403, "Plattformrecht ersetzt keine Admin-Rolle");
    assert.equal((await api("POST", `/api/orgs/00000000-0000-4000-8000-000000000000/mitglieder`, { nutzerId: ben.id }, chef)).status, 404);
    assert.equal((await api("POST", `/api/orgs/kein-uuid/mitglieder`, { nutzerId: ben.id }, chef)).status, 404);
    const audit = (await admin("SELECT aktion FROM kernel.audit WHERE modul = 'orgs' ORDER BY id", DB)).rows.map((x) => x.aktion);
    assert.deepEqual(audit, ["org_angelegt", "mitglied_hinzugefuegt", "org_angelegt", "mitglied_hinzugefuegt"]);
    await admin(`DELETE FROM orgs.organisationen WHERE id = '${fremd.id}'`, DB);
  });

  test("Entfernen: Admin 204, sich selbst 409, einfaches Mitglied 403", async () => {
    await api("POST", `/api/orgs/${org}/mitglieder`, { nutzerId: ben.id }, chef);
    assert.equal((await api("DELETE", `/api/orgs/${org}/mitglieder/${ben.id}`, undefined, anna)).status, 403);
    assert.equal((await api("DELETE", `/api/orgs/${org}/mitglieder/${chef.id}`, undefined, chef)).status, 409);
    assert.equal((await api("DELETE", `/api/orgs/${org}/mitglieder/${ben.id}`, undefined, chef)).status, 204);
    assert.equal((await api("DELETE", `/api/orgs/${org}/mitglieder/${ben.id}`, undefined, chef)).status, 404, "schon weg");
    assert.equal((await api("DELETE", `/api/orgs/${org}/mitglieder/${ben.id}`)).status, 401);
    assert.equal(await zaehle(`SELECT count(*)::int AS n FROM orgs.mitgliedschaften WHERE user_id = '${ben.id}'`), 0);
    assert.ok((await admin("SELECT 1 FROM kernel.audit WHERE modul = 'orgs' AND aktion = 'mitglied_entfernt'", DB)).rowCount === 1);
  });

  test("Lesen: nur eigene Orgs, Nichtmitglied 404, Namen aus Snapshot (fehlend null)", async () => {
    const liste = await (await api("GET", "/api/orgs", undefined, anna)).json();
    assert.deepEqual(liste.map((o: { name: string; rolle: string; mitglieder: number }) => [o.name, o.rolle, o.mitglieder]), [["Verein", "mitglied", 2]]);
    assert.ok(!("betreuungen" in liste[0]) === false, "mit care: Zähler da");
    assert.deepEqual(await (await api("GET", "/api/orgs", undefined, ben)).json(), []);
    assert.equal((await api("GET", "/api/orgs")).status, 401);
    assert.equal((await api("GET", `/api/orgs/${org}`, undefined, ben)).status, 404);
    assert.equal((await api("GET", `/api/orgs/${org}`)).status, 401);
    assert.equal((await api("GET", "/api/orgs/kein-uuid", undefined, anna)).status, 404);
    // Name kommt, sobald das Profil gespeichert wurde (Event profil.geaendert)
    assert.equal((await api("PUT", "/api/profil", { anzeigename: "Anna A." }, anna)).status, 200);
    const n = async () => (await (await api("GET", `/api/orgs/${org}`, undefined, anna)).json()).mitglieder.map((m: { anzeigename: string | null }) => m.anzeigename);
    await warte(async () => (await n()).includes("Anna A."));
    const o = await (await api("GET", `/api/orgs/${org}`, undefined, anna)).json();
    assert.equal(o.name, "Verein");
    assert.equal(o.rolle, "mitglied");
    assert.deepEqual(o.mitglieder.map((m: { nutzerId: string; anzeigename: string | null; rolle: string }) => [m.nutzerId, m.anzeigename, m.rolle]),
      [[chef.id, null, "admin"], [anna.id, "Anna A.", "mitglied"]]);
  });

  test("profil.geaendert legt und ändert namen, doppelt zugestellt gleich", async () => {
    const m = k.module.find((x) => x.manifest.name === "orgs")!;
    const h = m.manifest.events!.hoert!["profil.geaendert"]!;
    const d = { id: ben.id, anzeigename: "Ben", bildMedienId: null, sichtbarkeit: "privat" };
    await h(d, m.kontext); await h(d, m.kontext);
    await h({ ...d, anzeigename: "Benno" }, m.kontext);
    assert.deepEqual((await admin(`SELECT anzeigename FROM orgs.namen WHERE user_id = '${ben.id}'`, DB)).rows, [{ anzeigename: "Benno" }]);
    await assert.rejects(h({ id: "x" }, m.kontext));
  });

  test("Care: einladen, annehmen nur durch Betreute, Sonderfälle, beenden", async () => {
    assert.equal((await api("POST", "/api/orgs/betreuung", { nutzerId: cora.id })).status, 401);
    assert.equal((await api("POST", "/api/orgs/betreuung", { nutzerId: anna.id }, anna)).status, 400, "sich selbst");
    assert.equal((await api("POST", "/api/orgs/betreuung", { nutzerId: cora.id, ablauf: "2000-01-01T00:00:00Z" }, anna)).status, 400, "Vergangenheit");
    assert.equal((await api("POST", "/api/orgs/betreuung", { nutzerId: cora.id, ablauf: "morgen" }, anna)).status, 400);
    assert.equal((await api("POST", "/api/orgs/betreuung", { nutzerId: cora.id, orgId: org }, dora)).status, 403, "fremde Org");
    const r = await api("POST", "/api/orgs/betreuung", { nutzerId: cora.id, orgId: org }, anna);
    assert.equal(r.status, 201);
    const id = (await r.json()).id;
    assert.equal((await api("POST", "/api/orgs/betreuung", { nutzerId: cora.id }, anna)).status, 409, "Paar doppelt");

    assert.equal((await api("POST", `/api/orgs/betreuung/${id}/annehmen`, undefined, anna)).status, 404, "Betreuer nimmt nicht an");
    assert.equal((await api("POST", `/api/orgs/betreuung/${id}/annehmen`, undefined, dora)).status, 404);
    assert.equal((await api("POST", `/api/orgs/betreuung/${id}/annehmen`)).status, 401);
    assert.equal((await api("POST", `/api/orgs/betreuung/kein-uuid/annehmen`, undefined, cora)).status, 404);
    const liste = await (await api("GET", "/api/orgs/betreuung", undefined, cora)).json();
    assert.equal(liste.alsBetreut.length, 1);
    assert.equal(liste.alsBetreut[0].angenommen, null);
    assert.equal(liste.alsBetreuer.length, 0);
    assert.equal((await api("POST", `/api/orgs/betreuung/${id}/annehmen`, undefined, cora)).status, 200);
    assert.equal((await api("POST", `/api/orgs/betreuung/${id}/annehmen`, undefined, cora)).status, 409, "schon angenommen");
    const angenommen = await (await api("GET", "/api/orgs/betreuung", undefined, anna)).json();
    assert.equal(angenommen.alsBetreuer.length, 1);
    assert.ok(angenommen.alsBetreuer[0].angenommen);
    const o = await (await api("GET", `/api/orgs/${org}`, undefined, chef)).json();
    assert.equal(o.betreuungen.length, 1, "Org-Seite zeigt Betreuungen");

    // Abgelaufene ist unsichtbar, nicht annehmbar und blockiert keine neue
    const abl = await (await api("POST", "/api/orgs/betreuung", { nutzerId: dora.id, ablauf: new Date(Date.now() + 60_000).toISOString() }, anna)).json();
    await admin(`UPDATE orgs.betreuung SET ablauf = now() - interval '1 minute' WHERE id = '${abl.id}'`, DB);
    assert.equal((await (await api("GET", "/api/orgs/betreuung", undefined, dora)).json()).alsBetreut.length, 0);
    assert.equal((await api("POST", `/api/orgs/betreuung/${abl.id}/annehmen`, undefined, dora)).status, 404);
    assert.equal((await api("POST", "/api/orgs/betreuung", { nutzerId: dora.id }, anna)).status, 201, "neu anlegen nach Ablauf");

    // Beenden: nur die beiden Seiten, andere 404
    assert.equal((await api("DELETE", `/api/orgs/betreuung/${id}`, undefined, dora)).status, 404);
    assert.equal((await api("DELETE", `/api/orgs/betreuung/${id}`, undefined, cora)).status, 204, "Betreute beendet");
    const neu = await (await api("POST", "/api/orgs/betreuung", { nutzerId: cora.id }, anna)).json();
    assert.equal((await api("DELETE", `/api/orgs/betreuung/${neu.id}`, undefined, anna)).status, 204, "Betreuer beendet");
    assert.equal(await zaehle(`SELECT count(*)::int AS n FROM orgs.betreuung WHERE betreut_id = '${cora.id}'`), 0);
  });

  test("Care aus: alle Betreuungsrouten 404, Org-Antworten ohne Betreuung", async () => {
    k2 = await ladeKernel({ manifeste: [profil, orgs, hoerer], log: () => {}, db: t.db, tenant: { module: { konto: konten, profil: {}, orgs: {}, hoerer: {} } } });
    host2 = erstelleHost({ router: k2.router, log: () => {}, authentifiziere: k2.authentifiziere });
    url2 = `http://127.0.0.1:${(await host2.starten(0)).port}`;
    const ohne = (m: string, p: string, body?: unknown) => senden(url2, m, p, body, anna.cookie);
    const id = "00000000-0000-4000-8000-000000000000";
    assert.equal((await ohne("GET", "/api/orgs/betreuung")).status, 404);
    assert.equal((await ohne("POST", "/api/orgs/betreuung", { nutzerId: cora.id })).status, 404);
    assert.equal((await ohne("POST", `/api/orgs/betreuung/${id}/annehmen`)).status, 404);
    assert.equal((await ohne("DELETE", `/api/orgs/betreuung/${id}`)).status, 404);
    const o = await (await ohne("GET", `/api/orgs/${org}`)).json();
    assert.ok(!("betreuungen" in o));
    assert.ok(!("betreuungen" in (await (await ohne("GET", "/api/orgs")).json())[0]));
    // Zweiter Kernel nur für diese Prüfung: danach aus, damit nur einer die Events verteilt.
    await host2.stoppen(); await k2.stoppen();
  });

  test("Export, Löschen, konto.geloescht entfernt alles der Person; Schema ohne FK ohne Index", async () => {
    const m = k.module.find((x) => x.manifest.name === "orgs")!;
    await api("POST", "/api/orgs/betreuung", { nutzerId: anna.id, orgId: org }, chef);
    const ex = await m.manifest.export!(anna.id, m.kontext) as { mitgliedschaften: { orgId: string; name: string; rolle: string }[]; betreuungen: unknown[]; anzeigename: string | null };
    assert.deepEqual(ex.mitgliedschaften.map((x) => [x.orgId, x.name, x.rolle]), [[org, "Verein", "mitglied"]]);
    assert.equal(ex.betreuungen.length, 2, "als Betreuerin von dora und als Betreute von chef");
    assert.equal(ex.anzeigename, "Anna A.");

    await m.manifest.loeschen!(chef.id, m.kontext);
    assert.equal(await zaehle(`SELECT count(*)::int AS n FROM orgs.mitgliedschaften WHERE user_id = '${chef.id}'`), 0);
    assert.equal(await zaehle(`SELECT count(*)::int AS n FROM orgs.betreuung WHERE betreuer_id = '${chef.id}'`), 0);

    const kk = k.module.find((x) => x.manifest.name === "konto")!;
    await kk.manifest.loeschen!(anna.id, kk.kontext);
    const leer = async () => (await zaehle(`SELECT ((SELECT count(*) FROM orgs.mitgliedschaften WHERE user_id = '${anna.id}') + (SELECT count(*) FROM orgs.betreuung WHERE betreut_id = '${anna.id}' OR betreuer_id = '${anna.id}') + (SELECT count(*) FROM orgs.namen WHERE user_id = '${anna.id}'))::int AS n`)) === 0;
    await warte(leer);
    // zweimal zugestellt ohne Fehler
    await m.manifest.events!.hoert!["konto.geloescht"]!({ id: anna.id }, m.kontext);

    const s = await k.smoke();
    assert.ok(s.ok, JSON.stringify(s));
    const pg = await import("pg");
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["orgs"]), []); } finally { await c.end(); }
    const fremd = await admin("SELECT table_name FROM information_schema.tables WHERE table_schema = 'orgs' ORDER BY 1", DB);
    assert.deepEqual(fremd.rows.map((r) => r.table_name), ["betreuung", "mitgliedschaften", "namen", "organisationen"]);
  });
});
