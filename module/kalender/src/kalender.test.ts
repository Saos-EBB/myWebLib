import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, KernelStartFehler, ladeKernel, modulImporte, PortFehler, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import kalender, { KalenderConfig, kalenderModul } from "./index";
import { falte, icalKalender, icalText, icalZeit } from "./ical";

describe("kalender: iCal", () => {
  test("Zeit in UTC, Text escapt, Steuerzeichen weg", () => {
    assert.equal(icalZeit(new Date("2026-12-07T06:15:00+01:00")), "20261207T051500Z");
    assert.equal(icalText("a,b;c\\d\r\ne\u0007"), "a\\,b\\;c\\\\d\\ne");
  });

  test("Faltung: höchstens 75 Bytes je Zeile, Umlaute nicht zerschnitten, entfaltet = Original", () => {
    const zeile = "SUMMARY:" + "äöü€x".repeat(40);
    const gefaltet = falte(zeile);
    for (const z of gefaltet.split("\r\n")) assert.ok(Buffer.byteLength(z) <= 75, z);
    assert.equal(gefaltet.replace(/\r\n /g, ""), zeile);
    assert.ok(!gefaltet.includes("�"));
  });

  test("Kalender mit CRLF, UID je Termin, ohne leeren Ort", () => {
    const t = { id: "a", titel: "Zahnarzt", ort: "", beschreibung: "", beginn: new Date("2026-01-01T10:00:00Z"), ende: new Date("2026-01-01T11:00:00Z"), geaendert: new Date("2026-01-01T00:00:00Z") };
    const ics = icalKalender("K", [t]);
    assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"));
    assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
    assert.match(ics, /\r\nUID:a@kalender\.mylib\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20260101T100000Z\r\nDTEND:20260101T110000Z\r\nSUMMARY:Zahnarzt\r\nEND:VEVENT/);
    assert.ok(!ics.replace(/\r\n/g, "").includes("\n"), "nur CRLF");
  });
});

const portNutzer = defineModul({
  name: "portnutzer", version: "0.1.0", zweck: "Test-Nutzer des Ports kalender.verfuegbar.", braucht: [], nutzt: ["kalender"], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
});

describe("kalender: Manifest", () => {
  test("gültig, live, lädt ohne DB und ohne CalDAV-Secrets, Strukturtest leer", async () => {
    assert.deepEqual(pruefeManifest(kalender), []);
    assert.equal(kalender.status, "live");
    assert.deepEqual(kalender.secrets ?? [], []);
    await ladeKernel({ manifeste: [kalender], tenant: { module: { kalender: {} } }, env: {}, log: () => {} });
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

describe("kalender gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;
  let ctx: ModulKontext<any>;
  const ANNA = "9c8f5c1e-1111-4222-8333-444455556666";
  const BERT = "2c8f5c1e-1111-4222-8333-444455556666";

  before(async () => {
    t = await testDb("kalender_test", ["kalender", "portnutzer"]);
    k = await ladeKernel({ manifeste: [kalender, portNutzer], tenant: { module: { kalender: {}, portnutzer: {} } }, env: {}, db: t.db, queue: false, log: () => {} });
    ctx = k.module.find((m) => m.manifest.name === "kalender")!.kontext;
    const nutzer: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
      anna: { id: ANNA, rechte: new Set(["kalender.verwalten"]) },
      bert: { id: BERT, rechte: new Set(["kalender.verwalten"]) },
      gast: { id: "3c8f5c1e-1111-4222-8333-444455556666", rechte: new Set() },
    };
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => nutzer[String(req.headers["x-test"])] ?? null });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const api = (wer: string, pfad: string, method = "GET", body?: unknown) =>
    fetch(`${basis}${pfad}`, { method, headers: { "x-test": wer, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });

  test("smoke grün", async () => {
    assert.equal((await k.smoke()).ok, true);
  });

  test("Termin anlegen, lesen, ändern, löschen; Event in derselben tx; fremde 404; ohne Recht 403", async () => {
    const r = await api("anna", "/api/kalender/termine", "POST", { titel: "Zahnarzt", ort: "Wien, 1. Bezirk", beginn: "2027-02-01T09:00:00+01:00", ende: "2027-02-01T10:00:00+01:00" });
    assert.equal(r.status, 201);
    const { id } = await r.json();
    // Ohne Queue bleibt das Event in der Outbox: es wurde in derselben tx geschrieben.
    const { rows } = await admin("SELECT name, daten FROM kernel.outbox", "kalender_test");
    assert.deepEqual(rows.map((z: any) => [z.name, z.daten.id]), [["kalender.termin_angelegt", id]]);

    let l = await (await api("anna", "/api/kalender/termine?von=2027-01-01T00:00:00Z&bis=2027-03-01T00:00:00Z")).json();
    assert.deepEqual(l.termine.map((x: any) => [x.titel, x.beginn]), [["Zahnarzt", "2027-02-01T08:00:00.000Z"]]);
    assert.deepEqual((await (await api("bert", "/api/kalender/termine?von=2027-01-01T00:00:00Z")).json()).termine, []);

    assert.equal((await api("bert", `/api/kalender/termine/${id}`, "PUT", { titel: "X", beginn: "2027-02-01T09:00:00Z", ende: "2027-02-01T09:00:00Z" })).status, 404);
    assert.equal((await api("bert", `/api/kalender/termine/${id}`, "DELETE")).status, 404);
    assert.equal((await api("anna", `/api/kalender/termine/${id}`, "PUT", { titel: "Zahnarzt neu", beginn: "2027-02-01T11:00:00+01:00", ende: "2027-02-01T12:00:00+01:00" })).status, 204);
    l = await (await api("anna", "/api/kalender/termine?von=2027-01-01T00:00:00Z")).json();
    assert.deepEqual(l.termine.map((x: any) => [x.titel, x.ort]), [["Zahnarzt neu", ""]]);
    assert.equal((await api("anna", `/api/kalender/termine/${id}`, "DELETE")).status, 204);
    assert.equal((await api("anna", `/api/kalender/termine/nicht-uuid`, "DELETE")).status, 404);
    assert.equal((await api("gast", "/api/kalender/termine")).status, 403);
  });

  test("Eingabe: ende vor beginn, ohne Zeitzone, fremdes Feld → 400", async () => {
    for (const b of [
      { titel: "a", beginn: "2027-02-01T10:00:00Z", ende: "2027-02-01T09:00:00Z" },
      { titel: "a", beginn: "2027-02-01T10:00:00", ende: "2027-02-01T11:00:00" },
      { titel: "a", beginn: "2027-02-01T10:00:00Z", ende: "2027-02-01T11:00:00Z", besitzer: BERT },
      { titel: " ", beginn: "2027-02-01T10:00:00Z", ende: "2027-02-01T11:00:00Z" },
    ]) assert.equal((await api("anna", "/api/kalender/termine", "POST", b)).status, 400, JSON.stringify(b));
  });

  test("iCal-Abo: Token nur einmal sichtbar, neuer ersetzt alten, Sommerzeit-Doppelstunde eindeutig, widerrufen → 404", async () => {
    // 25.10.2026 in Wien: 02:30 gibt es zweimal (Sommerzeit +02:00, dann Winterzeit +01:00).
    await api("anna", "/api/kalender/termine", "POST", { titel: "Früh", beginn: "2026-10-25T02:30:00+02:00", ende: "2026-10-25T02:45:00+02:00" });
    await api("anna", "/api/kalender/termine", "POST", { titel: "Spät; mit, Zeichen", beginn: "2026-10-25T02:30:00+01:00", ende: "2026-10-25T02:45:00+01:00" });
    const { pfad } = await (await api("anna", "/api/kalender/abo", "POST")).json();
    assert.match(pfad, /^\/api\/kalender\/ics\/[A-Za-z0-9_-]{43}$/);
    const r = await fetch(`${basis}${pfad}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "text/calendar; charset=utf-8");
    const ics = await r.text();
    assert.match(ics, /DTSTART:20261025T003000Z\r\nDTEND:20261025T004500Z\r\nSUMMARY:Früh\r\n/);
    assert.match(ics, /DTSTART:20261025T013000Z\r\nDTEND:20261025T014500Z\r\nSUMMARY:Spät\\; mit\\, Zeichen\r\n/);
    assert.ok(!ics.includes("Zahnarzt"), "gelöschter Termin fehlt");

    const neu = (await (await api("anna", "/api/kalender/abo", "POST")).json()).pfad;
    assert.equal((await fetch(`${basis}${pfad}`)).status, 404);
    assert.equal((await fetch(`${basis}${neu}`)).status, 200);
    assert.equal((await fetch(`${basis}/api/kalender/ics/${"A".repeat(43)}`)).status, 404);
    assert.equal((await fetch(`${basis}/api/kalender/ics/kurz`)).status, 404);
    assert.equal((await api("anna", "/api/kalender/abo", "DELETE")).status, 204);
    assert.equal((await api("anna", "/api/kalender/abo", "DELETE")).status, 204);
    assert.equal((await fetch(`${basis}${neu}`)).status, 404);
    // Audit (k07): erstellt, ersetzt, widerrufen (einmal, der zweite DELETE fand nichts); nie der Token
    const audit = await admin("SELECT modul, akteur, aktion, ziel, details::text AS d FROM kernel.audit ORDER BY id", "kalender_test");
    assert.deepEqual(audit.rows.map((r: any) => [r.modul, r.akteur, r.aktion, r.ziel]),
      [["kalender", ANNA, "ical_abo_erstellt", ANNA], ["kalender", ANNA, "ical_abo_ersetzt", ANNA], ["kalender", ANNA, "ical_abo_widerrufen", ANNA]]);
    for (const r of audit.rows) for (const p of [pfad, neu]) assert.ok(!String(r.d).includes(p.split("/").pop()!));
  });

  async function faellig(id: string): Promise<string[]> {
    const { rows } = await admin(`SELECT faellig FROM kalender.erinnerungen WHERE termin_id = '${id}' ORDER BY faellig`, "kalender_test");
    return rows.map((r: { faellig: Date }) => r.faellig.toISOString());
  }

  test("Erinnerungen: Tage nach Ortszeit über die Zeitumstellung, Minuten absolut, Standard aus der Config", async () => {
    // 29.03.2026: Wien springt um 02:00 auf 03:00. 1 Tag vor So 10:00 (+02:00) ist Sa 10:00 (+01:00) = 23 Stunden.
    let r = await api("anna", "/api/kalender/termine", "POST", { titel: "So", beginn: "2026-03-29T10:00:00+02:00", ende: "2026-03-29T11:00:00+02:00", erinnerungen: [{ tage: 1 }, { minuten: 60 }] });
    let id = (await r.json()).id;
    assert.deepEqual(await faellig(id), ["2026-03-28T09:00:00.000Z", "2026-03-29T07:00:00.000Z"]);
    // 25.10.2026 zurück: 1 Tag vor Mo 26.10. 10:00 (+01:00) ist So 10:00 (+01:00) = 24 h; 2 Tage vor Mo 10:00 ist Sa 10:00 (+02:00) = 49 h.
    r = await api("anna", "/api/kalender/termine", "POST", { titel: "Mo", beginn: "2026-10-26T10:00:00+01:00", ende: "2026-10-26T11:00:00+01:00", erinnerungen: [{ tage: 2 }] });
    id = (await r.json()).id;
    assert.deepEqual(await faellig(id), ["2026-10-24T08:00:00.000Z"]);
    r = await api("anna", "/api/kalender/termine", "POST", { titel: "Std", beginn: "2027-05-01T10:00:00Z", ende: "2027-05-01T11:00:00Z" });
    id = (await r.json()).id;
    assert.deepEqual(await faellig(id), ["2027-05-01T09:30:00.000Z"]);
    // Verschieben plant neu.
    await api("anna", `/api/kalender/termine/${id}`, "PUT", { titel: "Std", beginn: "2027-05-02T10:00:00Z", ende: "2027-05-02T11:00:00Z", erinnerungen: [] });
    assert.deepEqual(await faellig(id), []);
    await ctx.db!.tx(null, (c) => c.query("DELETE FROM termine"));
    await admin("DELETE FROM kernel.outbox", "kalender_test");
  });

  test("Erinnerung genau einmal: zwei Läufe gleichzeitig, danach nichts mehr; begonnene Termine nur abgehakt", async () => {
    const jetzt = Date.now();
    const iso = (ms: number) => new Date(jetzt + ms).toISOString();
    const bald = (await (await api("anna", "/api/kalender/termine", "POST", { titel: "Bald", beginn: iso(10 * 60_000), ende: iso(20 * 60_000), erinnerungen: [{ minuten: 30 }, { minuten: 15 }] })).json()).id;
    const vorbei = (await (await api("anna", "/api/kalender/termine", "POST", { titel: "Vorbei", beginn: iso(-60_000), ende: iso(60_000), erinnerungen: [{ minuten: 5 }] })).json()).id;
    const spaeter = (await (await api("anna", "/api/kalender/termine", "POST", { titel: "Später", beginn: iso(3 * 3600_000), ende: iso(4 * 3600_000) })).json()).id;
    const job = kalender.jobs!.erinnern!.handler;
    await Promise.all([job({}, ctx), job({}, ctx), job({}, ctx)]);
    await job({}, ctx);
    const { rows } = await admin("SELECT daten FROM kernel.outbox WHERE name = 'kalender.erinnerung'", "kalender_test");
    assert.deepEqual(rows.map((r: any) => r.daten.termin), [bald, bald]);
    assert.equal(rows[0].daten.titel, "Bald");
    const offen = await admin("SELECT termin_id FROM kalender.erinnerungen WHERE gesendet IS NULL", "kalender_test");
    assert.deepEqual(offen.rows.map((r: any) => r.termin_id), [spaeter]);
    assert.ok(vorbei);
  });

  test("Config: unbekannte Zeitzone → Kernel startet nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [kalender], tenant: { module: { kalender: { zeitzone: "Mars/Olymp" } } }, env: {}, log: () => {} }), /Zeitzone/);
  });

  test("Export und konto.geloescht: nur die eigenen Termine und das Abo", async () => {
    await api("bert", "/api/kalender/termine", "POST", { titel: "Bert", beginn: "2027-01-01T10:00:00Z", ende: "2027-01-01T11:00:00Z" });
    await api("anna", "/api/kalender/abo", "POST");
    const ex = await kalender.export!(ANNA, ctx) as { termine: { titel: string }[]; icalAbo: unknown };
    assert.deepEqual(ex.termine.map((x) => x.titel).sort(), ["Bald", "Später", "Vorbei"]);
    assert.ok(ex.icalAbo);
    await kalender.events!.hoert!["konto.geloescht"]!({ id: ANNA }, ctx);
    await kalender.events!.hoert!["konto.geloescht"]!({ id: ANNA }, ctx);
    assert.deepEqual(await kalender.export!(ANNA, ctx), { termine: [], icalAbo: null, caldavKopien: 0 });
    assert.equal(((await kalender.export!(BERT, ctx)) as { termine: unknown[] }).termine.length, 1);
  });

  test("GET /termine/:id und GET /abo; Liste nennt die Zeitzone", async () => {
    await ctx.db!.tx(null, (c) => c.query("DELETE FROM termine"));
    await ctx.db!.tx(null, (c) => c.query("DELETE FROM ical_abos"));
    const id = (await (await api("anna", "/api/kalender/termine", "POST", { titel: "Einzeln", beginn: "2027-06-01T10:00:00Z", ende: "2027-06-01T11:00:00Z" })).json()).id;
    const r = await api("anna", `/api/kalender/termine/${id}`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).titel, "Einzeln");
    assert.equal((await api("bert", `/api/kalender/termine/${id}`)).status, 404);
    assert.equal((await api("anna", "/api/kalender/termine/00000000-0000-4000-8000-000000000000")).status, 404);
    assert.equal((await api("anna", "/api/kalender/termine/keine-uuid")).status, 404);
    assert.equal((await api("gast", `/api/kalender/termine/${id}`)).status, 403);
    assert.equal((await (await api("anna", "/api/kalender/termine?von=2027-01-01T00:00:00Z")).json()).zeitzone, "Europe/Vienna");

    assert.deepEqual(await (await api("anna", "/api/kalender/abo")).json(), { aktiv: false, erstellt: null });
    const { pfad } = await (await api("anna", "/api/kalender/abo", "POST")).json();
    const a = await (await api("anna", "/api/kalender/abo")).json();
    assert.equal(a.aktiv, true);
    assert.match(a.erstellt, /^\d{4}-/);
    assert.ok(!JSON.stringify(a).includes(pfad.split("/").pop()), "Token nie wieder");
    assert.equal((await (await api("bert", "/api/kalender/abo")).json()).aktiv, false);
    await api("anna", "/api/kalender/abo", "DELETE");
    assert.equal((await (await api("anna", "/api/kalender/abo")).json()).aktiv, false);
    assert.equal((await api("gast", "/api/kalender/abo")).status, 403);
  });

  describe("Port kalender.verfuegbar", () => {
    const frei = (ein: unknown) => (k.module.find((m) => m.manifest.name === "portnutzer")!.kontext as any).ports.kalender.verfuegbar(ein) as Promise<{ verfuegbar: boolean }>;
    before(async () => {
      await ctx.db!.tx(null, (c) => c.query("DELETE FROM termine"));
      await api("anna", "/api/kalender/termine", "POST", { titel: "Block", beginn: "2027-07-01T10:00:00+02:00", ende: "2027-07-01T11:00:00+02:00" });
    });
    test("Überschneidung belegt, angrenzend frei, andere Person frei", async () => {
      assert.deepEqual(await frei({ person: ANNA, von: "2027-07-01T10:30:00+02:00", bis: "2027-07-01T12:00:00+02:00" }), { verfuegbar: false });
      assert.deepEqual(await frei({ person: ANNA, von: "2027-07-01T07:00:00Z", bis: "2027-07-01T08:00:00Z" }), { verfuegbar: true }); // endet genau mit dem Beginn
      assert.deepEqual(await frei({ person: ANNA, von: "2027-07-01T09:00:00Z", bis: "2027-07-01T10:00:00Z" }), { verfuegbar: true }); // beginnt genau mit dem Ende
      assert.deepEqual(await frei({ person: ANNA, von: "2027-07-01T00:00:00Z", bis: "2027-07-02T00:00:00Z" }), { verfuegbar: false }); // Termin liegt darin
      assert.deepEqual(await frei({ person: BERT, von: "2027-07-01T00:00:00Z", bis: "2027-07-02T00:00:00Z" }), { verfuegbar: true });
    });
    test("ungültige Eingabe → PortFehler", async () => {
      for (const ein of [
        { person: ANNA, von: "2027-07-01T10:00:00Z", bis: "2027-07-01T10:00:00Z" },
        { person: ANNA, von: "2027-07-01T11:00:00Z", bis: "2027-07-01T10:00:00Z" },
        { person: ANNA, von: "2027-07-01T10:00:00", bis: "2027-07-01T11:00:00" },
        { person: ANNA, von: "2027-07-01T10:00:00Z", bis: "2027-09-30T10:00:00Z" },
        { person: "keine-uuid", von: "2027-07-01T10:00:00Z", bis: "2027-07-01T11:00:00Z" },
        null,
      ]) await assert.rejects(() => frei(ein), (e: unknown) => e instanceof PortFehler, JSON.stringify(ein));
    });
    test("Port nur für Module mit nutzt: kalender sichtbar", () => {
      assert.equal((k.module.find((m) => m.manifest.name === "kalender")!.kontext as any).ports.kalender, undefined);
    });
  });

  test("Aufräumen: Termin mit Ende vor 366 Tagen weg (samt Erinnerungen), vor 364 Tagen bleibt", async () => {
    await ctx.db!.tx(null, (c) => c.query("DELETE FROM termine"));
    const tage = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();
    const alt = (await (await api("anna", "/api/kalender/termine", "POST", { titel: "Alt", beginn: tage(367), ende: tage(366), erinnerungen: [{ minuten: 5 }] })).json()).id;
    const neu = (await (await api("anna", "/api/kalender/termine", "POST", { titel: "Neu", beginn: tage(365), ende: tage(364) })).json()).id;
    await kalender.jobs!.aufraeumen!.handler({}, ctx);
    await kalender.jobs!.aufraeumen!.handler({}, ctx);
    const { rows } = await admin("SELECT id FROM kalender.termine", "kalender_test");
    assert.deepEqual(rows.map((r: any) => r.id), [neu]);
    assert.deepEqual(await faellig(alt), []);
  });

  describe("CalDAV gegen einen Fake-Server", () => {
    interface Anfrage { methode: string; pfad: string; auth: string | undefined; body: string }
    let server: Server;
    let url: string;
    let gesehen: Anfrage[] = [];
    let antwort = (_a: Anfrage): number => 201;
    const AUTH = "Basic " + Buffer.from("kal:geheim").toString("base64");
    const logs: string[] = [];
    const sync = kalenderModul({ env: { CALDAV_BENUTZER: "kal", CALDAV_PASSWORT: "geheim" } }).jobs!["caldav-sync"]!.handler;
    const ctxMit = (benutzer: string[]): ModulKontext<any> => ({ ...ctx, config: { ...ctx.config, caldav: { url, benutzer } }, log: ((...a: unknown[]) => { logs.push(JSON.stringify(a)); }) as any });
    const lauf = async (benutzer: string[] = [ANNA]) => { gesehen = []; await sync({}, ctxMit(benutzer)); return gesehen; };
    const objekte = async () => (await admin("SELECT termin_id, besitzer, href FROM kalender.caldav_objekte ORDER BY href", "kalender_test")).rows as { termin_id: string; besitzer: string; href: string }[];

    before(async () => {
      server = createServer((req, res) => {
        const teile: Buffer[] = [];
        req.on("data", (d) => teile.push(d));
        req.on("end", () => {
          const a = { methode: req.method!, pfad: req.url!, auth: req.headers.authorization, body: Buffer.concat(teile).toString() };
          gesehen.push(a);
          res.statusCode = a.auth === AUTH ? antwort(a) : 401;
          res.end();
        });
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      url = `http://127.0.0.1:${(server.address() as { port: number }).port}/cal/kalender/`;
      await ctx.db!.tx(null, (c) => c.query("DELETE FROM termine"));
    });
    after(async () => { await new Promise((r) => server.close(r)); });

    test("neuer Termin → ein PUT mit Basic-Auth, UID und UTC-Zeiten; zweiter Lauf ohne Änderung nichts", async () => {
      const id = (await (await api("anna", "/api/kalender/termine", "POST", { titel: "Geheimtitel", beginn: "2027-08-01T10:00:00+02:00", ende: "2027-08-01T11:00:00+02:00" })).json()).id;
      const a = await lauf();
      assert.equal(a.length, 1);
      assert.equal(a[0]!.methode, "PUT");
      assert.equal(a[0]!.pfad, `/cal/kalender/${id}.ics`);
      assert.equal(a[0]!.auth, AUTH);
      assert.match(a[0]!.body, new RegExp(`UID:${id}@kalender\\.mylib\\r\\nDTSTAMP:\\d{8}T\\d{6}Z\\r\\nDTSTART:20270801T080000Z\\r\\nDTEND:20270801T090000Z\\r\\nSUMMARY:Geheimtitel`));
      assert.equal((await objekte()).length, 1);
      assert.deepEqual(await lauf(), []);
    });

    test("geänderter Termin → erneut PUT; gelöschter → DELETE und Zeile weg; DELETE mit 404 → Zeile weg", async () => {
      const id = (await objekte())[0]!.termin_id;
      await api("anna", `/api/kalender/termine/${id}`, "PUT", { titel: "Neu", beginn: "2027-08-01T12:00:00+02:00", ende: "2027-08-01T13:00:00+02:00" });
      let a = await lauf();
      assert.deepEqual(a.map((x) => [x.methode, x.pfad]), [["PUT", `/cal/kalender/${id}.ics`]]);
      assert.match(a[0]!.body, /SUMMARY:Neu/);
      assert.deepEqual(await lauf(), []);
      await api("anna", `/api/kalender/termine/${id}`, "DELETE");
      a = await lauf();
      assert.deepEqual(a.map((x) => [x.methode, x.pfad]), [["DELETE", `/cal/kalender/${id}.ics`]]);
      assert.deepEqual(await objekte(), []);
      assert.deepEqual(await lauf(), []);

      const id2 = (await (await api("anna", "/api/kalender/termine", "POST", { titel: "Zwei", beginn: "2027-08-02T10:00:00Z", ende: "2027-08-02T11:00:00Z" })).json()).id;
      await lauf();
      await api("anna", `/api/kalender/termine/${id2}`, "DELETE");
      antwort = (x) => (x.methode === "DELETE" ? 404 : 201);
      try { a = await lauf(); } finally { antwort = () => 201; }
      assert.equal(a[0]!.methode, "DELETE");
      assert.deepEqual(await objekte(), []);
    });

    test("Termin eines nicht konfigurierten Nutzers → nichts; Nutzer entfernt → seine Kopien DELETE", async () => {
      await api("bert", "/api/kalender/termine", "POST", { titel: "Bert", beginn: "2027-09-01T10:00:00Z", ende: "2027-09-01T11:00:00Z" });
      assert.deepEqual(await lauf(), []);
      const id = (await (await api("anna", "/api/kalender/termine", "POST", { titel: "Anna", beginn: "2027-09-02T10:00:00Z", ende: "2027-09-02T11:00:00Z" })).json()).id;
      assert.equal((await lauf()).length, 1);
      const a = await lauf([BERT]);
      assert.deepEqual(a.map((x) => [x.methode, x.pfad]).sort(), [["DELETE", `/cal/kalender/${id}.ics`], ["PUT", `/cal/kalender/${(await admin("SELECT id FROM kalender.termine WHERE besitzer = '" + BERT + "'", "kalender_test")).rows[0]!.id}.ics`]].sort());
      assert.deepEqual((await objekte()).map((o) => o.besitzer), [BERT]);
      await ctx.db!.tx(null, (c) => c.query("DELETE FROM termine"));
      await lauf([ANNA]);
      assert.deepEqual(await objekte(), []);
    });

    test("Server antwortet 500 → Zeile unverändert, nächster Lauf sendet; Log ohne Titel", async () => {
      await api("anna", "/api/kalender/termine", "POST", { titel: "Streng Geheim", ort: "Privatadresse 1", beginn: "2027-10-01T10:00:00Z", ende: "2027-10-01T11:00:00Z" });
      logs.length = 0;
      antwort = () => 500;
      try { assert.equal((await lauf()).length, 1); } finally { antwort = () => 201; }
      assert.deepEqual(await objekte(), []);
      assert.ok(logs.some((l) => l.includes("kalender: CalDAV 500")), logs.join("\n"));
      for (const l of logs) for (const w of ["Streng", "Privatadresse", "geheim", "127.0.0.1"]) assert.ok(!l.includes(w), `${w} im Log`);
      assert.equal((await lauf()).length, 1);
      assert.equal((await objekte()).length, 1);
    });

    test("falsche Zugangsdaten → 401 wird protokolliert, nichts gebucht", async () => {
      await ctx.db!.tx(null, (c) => c.query("DELETE FROM caldav_objekte"));
      logs.length = 0;
      gesehen = [];
      await kalenderModul({ env: { CALDAV_BENUTZER: "kal", CALDAV_PASSWORT: "falsch" } }).jobs!["caldav-sync"]!.handler({}, ctxMit([ANNA]));
      assert.ok(logs.some((l) => l.includes("kalender: CalDAV 401")));
      assert.deepEqual(await objekte(), []);
    });

    test("ohne caldav in der Config tut der Job nichts", async () => {
      gesehen = [];
      await sync({}, ctx);
      assert.deepEqual(gesehen, []);
    });

    test("konto.geloescht → Termine weg, nächster Lauf löscht die Kopien; Export zählt Kopien", async () => {
      await lauf();
      const vorher = (await objekte()).length;
      assert.ok(vorher >= 1);
      assert.equal(((await kalender.export!(ANNA, ctx)) as { caldavKopien: number }).caldavKopien, vorher);
      await kalender.events!.hoert!["konto.geloescht"]!({ id: ANNA }, ctx);
      assert.equal((await objekte()).length, vorher, "Kopien bleiben stehen, bis der Server sie gelöscht hat");
      const a = await lauf();
      assert.deepEqual(a.map((x) => x.methode), Array(vorher).fill("DELETE"));
      assert.deepEqual(await objekte(), []);
    });
  });
});

describe("kalender: CalDAV-Config", () => {
  const caldav = { url: "https://dav.example.org/cal/", benutzer: ["9c8f5c1e-1111-4222-8333-444455556666"] };
  const lade = (config: unknown, env: Record<string, string>) => ladeKernel({ manifeste: [kalenderModul({ env })], tenant: { module: { kalender: config } }, env, log: () => {} });

  test("caldav gesetzt ohne CALDAV_PASSWORT → Kernel startet nicht, Meldung nennt den Namen", async () => {
    await assert.rejects(lade({ caldav }, { CALDAV_BENUTZER: "kal" }), (e: unknown) => e instanceof KernelStartFehler && /CALDAV_PASSWORT/.test(e.message));
    await assert.rejects(lade({ caldav }, { CALDAV_PASSWORT: "p" }), /CALDAV_BENUTZER/);
  });

  test("Meldung enthält nie den Wert", async () => {
    await assert.rejects(lade({ caldav }, { CALDAV_BENUTZER: "nutzer-xyz" }), (e: unknown) => e instanceof Error && !e.message.includes("nutzer-xyz"));
  });

  test("mit beiden Secrets startet der Kernel", async () => {
    const k = await lade({ caldav }, { CALDAV_BENUTZER: "kal", CALDAV_PASSWORT: "p" });
    await k.stoppen();
  });

  test("ohne caldav braucht es keine Secrets", async () => {
    const k = await lade({}, {});
    await k.stoppen();
  });

  test("Config: http nur für localhost, keine Zugangsdaten in der URL, leere/zu lange Nutzerliste, fremde Felder", () => {
    const ok = (c: unknown) => KalenderConfig.safeParse({ caldav: c }).success;
    assert.equal(ok(caldav), true);
    assert.equal(ok({ ...caldav, url: "http://127.0.0.1:5232/x/" }), true);
    assert.equal(ok({ ...caldav, url: "http://localhost/x/" }), true);
    assert.equal(ok({ ...caldav, url: "http://example.org/cal/" }), false);
    assert.equal(ok({ ...caldav, url: "https://u:p@example.org/cal/" }), false);
    assert.equal(ok({ ...caldav, url: "ftp://example.org/" }), false);
    assert.equal(ok({ ...caldav, benutzer: [] }), false);
    assert.equal(ok({ ...caldav, benutzer: ["keine-uuid"] }), false);
    assert.equal(ok({ ...caldav, passwort: "x" }), false);
    assert.equal(ok(null), true);
  });
});
