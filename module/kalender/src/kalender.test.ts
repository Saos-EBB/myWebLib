import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { erstelleHost, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import kalender from "./index";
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

describe("kalender: Manifest", () => {
  test("gültig, lädt ohne DB, Strukturtest leer", async () => {
    assert.deepEqual(pruefeManifest(kalender), []);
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
    t = await testDb("kalender_test", ["kalender"]);
    k = await ladeKernel({ manifeste: [kalender], tenant: { module: { kalender: {} } }, env: {}, db: t.db, queue: false, log: () => {} });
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
    assert.equal((await fetch(`${basis}${neu}`)).status, 404);
  });

  test("Export und konto.geloescht: nur die eigenen Termine und das Abo", async () => {
    await api("bert", "/api/kalender/termine", "POST", { titel: "Bert", beginn: "2027-01-01T10:00:00Z", ende: "2027-01-01T11:00:00Z" });
    await api("anna", "/api/kalender/abo", "POST");
    const ex = await kalender.export!(ANNA, ctx) as { termine: { titel: string }[]; icalAbo: unknown };
    assert.deepEqual(ex.termine.map((x) => x.titel).sort(), ["Früh", "Spät; mit, Zeichen"]);
    assert.ok(ex.icalAbo);
    await kalender.events!.hoert!["konto.geloescht"]!({ id: ANNA }, ctx);
    await kalender.events!.hoert!["konto.geloescht"]!({ id: ANNA }, ctx);
    assert.deepEqual(await kalender.export!(ANNA, ctx), { termine: [], icalAbo: null });
    assert.equal(((await kalender.export!(BERT, ctx)) as { termine: unknown[] }).termine.length, 1);
  });
});
