import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { erstelleHost, ladeKernel, pruefeManifest, Trockenlauf, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import type { MailNachricht } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import termine from "./index";

/**
 * Akzeptanztests A3 (Termine + Warteliste), Black-Box über HTTP, Jobs und DB-Abfragen.
 * Zeiten liegen 2027 (Zukunft), die Uhr wird nicht gemockt. Zeitumstellung Europe/Vienna: 2027-03-28 (02:00 -> 03:00),
 * 2027-10-31 (03:00 -> 02:00); Daten nach den EU-Regeln (letzter Sonntag im März/Oktober), kein erfundener Wert.
 * Annahme Öffnungs-Format: RRULE-Text mit DTSTART;TZID=Europe/Vienna und DURATION (siehe docs/plan/status/A3.md, Punkt 1).
 */
const DB = "termine_test";
const DIENST = "DTSTART;TZID=Europe/Vienna:20270301T090000\nRRULE:FREQ=DAILY;COUNT=300\nDURATION:PT4H";
const NACHT = "DTSTART;TZID=Europe/Vienna:20270301T010000\nRRULE:FREQ=DAILY;COUNT=300\nDURATION:PT4H";
const CONFIG = {
  slotMinuten: 60, halteMinuten: 60, erinnerungStunden: 24, tokenTage: 7,
  ressourcen: [{ id: "arzt", name: "Praxis", oeffnung: [DIENST] }, { id: "nacht", name: "Nachtdienst", oeffnung: [NACHT] }],
};
const H = 3600_000;
const iso = (s: string) => new Date(s).toISOString();

describe("termine: Manifest", () => {
  test("gültig", () => {
    assert.deepEqual(pruefeManifest(termine), []);
  });
});

describe("termine gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;
  let ctx: ModulKontext<any>;
  const trocken = new Trockenlauf();

  before(async () => {
    t = await testDb(DB, ["termine"]);
    k = await ladeKernel({ manifeste: [termine], tenant: { module: { termine: CONFIG } }, env: {}, db: t.db, queue: false, mailTransport: trocken, log: () => {} });
    ctx = k.module.find((m) => m.manifest.name === "termine")!.kontext;
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => {
      const w = req.headers["x-test"];
      if (w === "verwalter") return { id: "9c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["termine.verwalten"]) };
      if (w === "gast") return { id: "3c8f5c1e-1111-4222-8333-444455556666", rechte: new Set<string>() };
      return null;
    } });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const api = (pfad: string, method = "GET", body?: unknown, wer?: string) =>
    fetch(`${basis}${pfad}`, { method, headers: { ...(wer ? { "x-test": wer } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const buche = (beginn: string, email: string, ressourceId = "arzt") => api("/api/termine/buchung", "POST", { ressourceId, beginn: iso(beginn), name: "Test Person", email });
  const slots = async (ressource: string, von: string, bis: string): Promise<{ beginn: string; ende: string }[]> => {
    const r = await api(`/api/termine/slots?ressource=${ressource}&von=${encodeURIComponent(iso(von))}&bis=${encodeURIComponent(iso(bis))}`);
    assert.equal(r.status, 200);
    const j = await r.json();
    return Array.isArray(j) ? j : j.slots;
  };
  const sql = async (q: string) => (await admin(q, DB)).rows;

  /** Schickt fällige Mails und liefert die an `an` (Trockenlauf merkt sich alles). */
  async function mailsAn(an: string): Promise<MailNachricht[]> {
    await k.mail.versand!.versenden();
    return trocken.gesendet.filter((m) => m.an === an);
  }
  /** Der Link-Token steckt im Mailtext (Pfad oder Query), 32 Byte als Base64url (43) oder Hex (64). */
  function tokenAus(m: MailNachricht): string {
    const treffer = (m.text + " " + (m.html ?? "")).match(/[?&/=]([A-Za-z0-9_-]{43}|[0-9a-f]{64})(?![A-Za-z0-9_-])/);
    assert.ok(treffer, `kein Token in der Mail: ${m.text}`);
    return treffer![1]!;
  }
  const job = (name: string) => termine.jobs![name]!.handler({}, ctx);
  const miss = async () => (await sql("SELECT count(*)::int AS n FROM kernel.audit WHERE aktion = 'token_missbrauch' AND modul = 'termine'"))[0].n as number;
  const termin = async (id: string) => (await sql(`SELECT * FROM termine.termin WHERE id = '${id}'`))[0];

  test("freie Slots: Länge = slotMinuten, gebuchter Slot fehlt, ungültige Eingabe → 400", async () => {
    let s = await slots("arzt", "2027-04-05T00:00:00Z", "2027-04-06T00:00:00Z");
    // 09:00-13:00 Wien (+02:00 im April) = 07:00-11:00 UTC, 60-Minuten-Slots
    assert.deepEqual(s.map((x) => x.beginn), ["07:00", "08:00", "09:00", "10:00"].map((h) => `2027-04-05T${h}:00.000Z`));
    for (const x of s) assert.equal(Date.parse(x.ende) - Date.parse(x.beginn), 60 * 60_000);
    const r = await buche("2027-04-05T08:00:00Z", "slots@example.at");
    assert.equal(r.status, 201);
    s = await slots("arzt", "2027-04-05T00:00:00Z", "2027-04-06T00:00:00Z");
    assert.deepEqual(s.map((x) => x.beginn), ["07:00", "09:00", "10:00"].map((h) => `2027-04-05T${h}:00.000Z`));
    assert.equal((await api("/api/termine/slots?ressource=arzt&von=kaputt&bis=x")).status, 400);
    assert.equal((await api("/api/termine/buchung", "POST", { ressourceId: "arzt", beginn: iso("2027-04-06T07:00:00Z"), name: "X", email: "keine-mail" })).status, 400);
    const aus = await buche("2027-04-06T03:00:00Z", "ausserhalb@example.at");
    assert.ok(aus.status >= 400 && aus.status < 500, `außerhalb der Öffnung: ${aus.status}`);
  });

  test("zwei gleichzeitige Buchungen desselben Slots: genau eine 201, die andere 409", async () => {
    const r = await Promise.all([buche("2027-04-07T07:00:00Z", "a@example.at"), buche("2027-04-07T07:00:00Z", "b@example.at")]);
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409]);
    const n = await sql("SELECT count(*)::int AS n FROM termine.termin WHERE ressource_id = 'arzt' AND status IN ('bestaetigt','gehalten') AND lower(zeitraum) = '2027-04-07T07:00:00Z'");
    assert.equal(n[0].n, 1);
  });

  test("gespeichert in UTC (tstzrange), Stundenlänge stimmt", async () => {
    const id = (await (await buche("2027-04-08T07:00:00Z", "utc@example.at")).json()).id;
    const z = (await sql(`SELECT pg_typeof(zeitraum)::text AS typ, lower(zeitraum) AS von, upper(zeitraum) AS bis, status FROM termine.termin WHERE id = '${id}'`))[0];
    assert.equal(z.typ, "tstzrange");
    assert.equal(z.von.toISOString(), "2027-04-08T07:00:00.000Z");
    assert.equal(z.bis.toISOString(), "2027-04-08T08:00:00.000Z");
    assert.equal(z.status, "bestaetigt");
  });

  test(".ics im Mail-Anhang: gültiges VCALENDAR/VEVENT mit DTSTART, DTEND, UID", async () => {
    await buche("2027-04-09T07:00:00Z", "ics@example.at");
    const m = (await mailsAn("ics@example.at"))[0]!;
    assert.ok(m, "Buchungsmail fehlt");
    const a = m.anhaenge?.find((x) => x.typ === "text/calendar");
    assert.ok(a, "kein text/calendar-Anhang");
    assert.match(a!.name, /\.ics$/);
    const ics = a!.inhalt.toString("utf8").replace(/\r\n[ \t]/g, "");
    assert.match(ics, /^BEGIN:VCALENDAR\r?\n/);
    assert.match(ics, /\r?\nEND:VCALENDAR\s*$/);
    assert.match(ics, /\r?\nVERSION:2\.0\r?\n/);
    assert.match(ics, /BEGIN:VEVENT[\s\S]*END:VEVENT/);
    assert.match(ics, /\nDTSTART[^:\r\n]*:\d{8}T\d{6}Z?\r?\n/);
    assert.match(ics, /\nDTEND[^:\r\n]*:\d{8}T\d{6}Z?\r?\n/);
    assert.match(ics, /\nUID:\S+/);
    assert.ok(/DTSTART:20270409T070000Z|DTSTART;TZID=Europe\/Vienna:20270409T090000/.test(ics), ics);
    assert.match(m.text, /(Storno|stornier)/i);
  });

  test("Storno per Token: Slot wieder frei, zweite Benutzung 410 + Audit token_missbrauch", async () => {
    await buche("2027-04-12T07:00:00Z", "storno@example.at");
    const token = tokenAus((await mailsAn("storno@example.at"))[0]!);
    assert.equal((await slots("arzt", "2027-04-12T00:00:00Z", "2027-04-13T00:00:00Z")).length, 3);
    const vorher = await miss();
    assert.equal((await api("/api/termine/storno", "POST", { token })).status, 200);
    assert.equal((await slots("arzt", "2027-04-12T00:00:00Z", "2027-04-13T00:00:00Z")).length, 4);
    assert.equal((await buche("2027-04-12T07:00:00Z", "neu@example.at")).status, 201, "freigegebener Slot ist wieder buchbar");
    assert.equal(await miss(), vorher);
    assert.equal((await api("/api/termine/storno", "POST", { token })).status, 410);
    assert.equal(await miss(), vorher + 1);
    const a = await sql("SELECT modul, aktion FROM kernel.audit WHERE aktion = 'token_missbrauch' AND modul = 'termine' ORDER BY id DESC LIMIT 1");
    assert.equal(a[0].modul, "termine");
    assert.equal(a[0].aktion, "token_missbrauch");
  });

  test("abgelaufener, erfundener und kaputter Token → 410 (kaputt: 400/410), jeweils gemeldet", async () => {
    await buche("2027-04-13T07:00:00Z", "abgelaufen@example.at");
    const token = tokenAus((await mailsAn("abgelaufen@example.at"))[0]!);
    const tab = (await sql(`SELECT table_name FROM information_schema.columns WHERE table_schema = 'termine' AND column_name IN ('ablauf','benutzt_am') GROUP BY table_name HAVING count(*) = 2`));
    assert.equal(tab.length, 1, "Token-Tabelle mit ablauf und benutzt_am");
    await admin(`UPDATE termine.${tab[0].table_name} SET ablauf = now() - interval '1 hour'`, DB);
    const vorher = await miss();
    assert.equal((await api("/api/termine/storno", "POST", { token })).status, 410);
    assert.equal((await api("/api/termine/storno", "POST", { token: "A".repeat(43) })).status, 410);
    assert.equal(await miss(), vorher + 2);
    assert.ok([400, 410].includes((await api("/api/termine/storno", "POST", { token: "x" })).status));
    assert.equal((await api("/api/termine/bestaetigen", "POST", { token })).status, 410);
    assert.equal((await slots("arzt", "2027-04-13T00:00:00Z", "2027-04-14T00:00:00Z")).length, 3, "Termin bleibt trotz abgelaufenem Token");
    // Tokens in der DB nur als Hash
    const roh = await sql(`SELECT count(*)::int AS n FROM termine.${tab[0].table_name} WHERE to_jsonb(${tab[0].table_name})::text LIKE '%${token}%'`);
    assert.equal(roh[0].n, 0);
  });

  test("Wartelisten-Kette: Storno → ältester bekommt Angebot (gehalten) → Ablauf → nächster → annehmen", async () => {
    const slot = "2027-04-14T07:00:00Z";
    const where = `ressource_id = 'arzt' AND lower(zeitraum) = '${slot}'`;
    await buche(slot, "inhaber@example.at");
    const stornoToken = tokenAus((await mailsAn("inhaber@example.at"))[0]!);
    const wunsch = { ressourceId: "arzt", von: iso("2027-04-14T00:00:00Z"), bis: iso("2027-04-15T00:00:00Z") };
    assert.equal((await api("/api/termine/warteliste", "POST", { ...wunsch, name: "Erster", email: "w1@example.at" })).status, 201);
    assert.equal((await api("/api/termine/warteliste", "POST", { ...wunsch, name: "Zweiter", email: "w2@example.at" })).status, 201);

    assert.equal((await api("/api/termine/storno", "POST", { token: stornoToken })).status, 200);
    const m1 = await mailsAn("w1@example.at");
    assert.equal(m1.length, 1, "ältester Eintrag bekommt das Angebot");
    assert.equal((await mailsAn("w2@example.at")).length, 0, "der zweite noch nicht");
    let rows = await sql(`SELECT status, email FROM termine.termin WHERE ${where} AND status IN ('gehalten','bestaetigt')`);
    assert.deepEqual(rows.map((r) => r.status), ["gehalten"]);
    const gehalten = (await sql(`SELECT gehalten_bis FROM termine.termin WHERE ${where} AND status = 'gehalten'`))[0].gehalten_bis as Date;
    assert.ok(Math.abs(gehalten.getTime() - (Date.now() + H)) < 5 * 60_000, "gehalten_bis ≈ jetzt + halteMinuten");
    assert.equal((await buche(slot, "dazwischen@example.at")).status, 409, "gehaltener Slot ist nicht buchbar");
    assert.ok(!(await slots("arzt", "2027-04-14T00:00:00Z", "2027-04-15T00:00:00Z")).some((s) => s.beginn === iso(slot)));

    // Ablauf: gehalten_bis in die Vergangenheit, Cron-Handler
    await admin(`UPDATE termine.termin SET gehalten_bis = now() - interval '1 minute' WHERE ${where} AND status = 'gehalten'`, DB);
    await job("halten-ablauf");
    assert.ok((await sql(`SELECT 1 FROM termine.termin WHERE ${where} AND status = 'abgelaufen'`)).length >= 1);
    const m2 = await mailsAn("w2@example.at");
    assert.equal(m2.length, 1, "nächster Eintrag bekommt das Angebot");
    rows = await sql(`SELECT status FROM termine.termin WHERE ${where} AND status IN ('gehalten','bestaetigt')`);
    assert.deepEqual(rows.map((r) => r.status), ["gehalten"]);
    await job("halten-ablauf");
    assert.equal((await mailsAn("w2@example.at")).length, 1, "Lauf ohne Ablauf schickt nichts");

    // Angebot annehmen, genau einmal
    const angebot = tokenAus(m2[0]!);
    assert.equal((await api("/api/termine/angebot", "POST", { token: angebot })).status, 200);
    rows = await sql(`SELECT status, email FROM termine.termin WHERE ${where} AND status IN ('gehalten','bestaetigt')`);
    assert.deepEqual(rows.map((r) => [r.status, r.email]), [["bestaetigt", "w2@example.at"]]);
    const mail = (await mailsAn("w2@example.at")).find((m) => m.anhaenge?.some((a) => a.typ === "text/calendar"));
    assert.ok(mail, "Bestätigung mit .ics");
    assert.equal((await api("/api/termine/angebot", "POST", { token: angebot })).status, 410);
  });

  test("Storno ohne passenden Wartelisten-Eintrag: Slot einfach frei", async () => {
    await buche("2027-04-15T07:00:00Z", "ohnewarte@example.at");
    const token = tokenAus((await mailsAn("ohnewarte@example.at"))[0]!);
    await api("/api/termine/warteliste", "POST", { ressourceId: "arzt", von: iso("2027-05-20T00:00:00Z"), bis: iso("2027-05-21T00:00:00Z"), name: "Anderer Tag", email: "anderertag@example.at" });
    assert.equal((await api("/api/termine/storno", "POST", { token })).status, 200);
    assert.equal((await mailsAn("anderertag@example.at")).length, 0);
    assert.equal((await slots("arzt", "2027-04-15T00:00:00Z", "2027-04-16T00:00:00Z")).length, 4);
  });

  test("Zeitumstellung März: Slots am Umstellungstag stimmen, Termin über die Lücke hat 1 h UTC-Dauer", async () => {
    // Öffnung 01:00-05:00 Wien: am 28.03.2027 nur 3 echte Stunden (01:00 CET = 00:00Z bis 05:00 CEST = 03:00Z)
    const s = await slots("nacht", "2027-03-28T00:00:00Z", "2027-03-28T12:00:00Z");
    assert.deepEqual(s.map((x) => x.beginn), ["00:00", "01:00", "02:00"].map((h) => `2027-03-28T${h}:00.000Z`));
    for (const x of s) assert.equal(Date.parse(x.ende) - Date.parse(x.beginn), H);
    // Tage davor und danach: 4 Stunden
    assert.equal((await slots("nacht", "2027-03-27T00:00:00Z", "2027-03-27T12:00:00Z")).length, 4);
    assert.deepEqual((await slots("nacht", "2027-03-28T20:00:00Z", "2027-03-29T12:00:00Z")).map((x) => x.beginn), ["2027-03-28T23:00:00.000Z", ...["00", "01", "02"].map((h) => `2027-03-29T${h}:00:00.000Z`)]);
    // 00:00Z-01:00Z = 01:00 CET bis 03:00 CEST auf der Wanduhr, real genau eine Stunde
    const r = await buche("2027-03-28T00:00:00Z", "maerz@example.at", "nacht");
    assert.equal(r.status, 201);
    const z = (await sql(`SELECT lower(zeitraum) AS von, upper(zeitraum) AS bis FROM termine.termin WHERE id = '${(await r.json()).id}'`))[0];
    assert.equal(z.von.toISOString(), "2027-03-28T00:00:00.000Z");
    assert.equal(z.bis.getTime() - z.von.getTime(), H);
    const ics = (await mailsAn("maerz@example.at"))[0]!.anhaenge!.find((a) => a.typ === "text/calendar")!.inhalt.toString("utf8");
    assert.ok(/DTSTART:20270328T000000Z/.test(ics) || /DTSTART;TZID=Europe\/Vienna:20270328T010000/.test(ics), ics);
    assert.ok(/DTEND:20270328T010000Z/.test(ics) || /DTEND;TZID=Europe\/Vienna:20270328T030000/.test(ics), ics);
  });

  test("Zeitumstellung Oktober: 5 echte Stunden, doppelte 02:00-Stunde als zwei getrennte Slots buchbar", async () => {
    // 01:00 CEST = 23:00Z (30.10.) bis 05:00 CET = 04:00Z
    const s = await slots("nacht", "2027-10-30T20:00:00Z", "2027-10-31T12:00:00Z");
    assert.deepEqual(s.map((x) => x.beginn), ["2027-10-30T23:00:00.000Z", ...["00", "01", "02", "03"].map((h) => `2027-10-31T${h}:00:00.000Z`)]);
    for (const x of s) assert.equal(Date.parse(x.ende) - Date.parse(x.beginn), H);
    // 02:00 CEST (00:00Z) und 02:00 CET (01:00Z) sind verschiedene Stunden
    assert.equal((await buche("2027-10-31T00:00:00Z", "okt1@example.at", "nacht")).status, 201);
    assert.equal((await buche("2027-10-31T01:00:00Z", "okt2@example.at", "nacht")).status, 201);
    const rest = await slots("nacht", "2027-10-30T20:00:00Z", "2027-10-31T12:00:00Z");
    assert.deepEqual(rest.map((x) => x.beginn), ["2027-10-30T23:00:00.000Z", "2027-10-31T02:00:00.000Z", "2027-10-31T03:00:00.000Z"]);
  });

  test("Erinnerung: Termin in < 24 h → genau eine Mail mit Bestätigungs-Link, zweiter Lauf nichts, Bestätigen → 200", async () => {
    const id = (await (await buche("2027-04-16T07:00:00Z", "erinnerung@example.at")).json()).id;
    const fern = (await (await buche("2027-04-20T07:00:00Z", "fern@example.at")).json()).id;
    const token0 = (await mailsAn("erinnerung@example.at"))[0]!;
    assert.ok(token0);
    await admin(`UPDATE termine.termin SET zeitraum = tstzrange(now() + interval '3 hours', now() + interval '4 hours') WHERE id = '${id}'`, DB);
    await Promise.all([job("erinnerung"), job("erinnerung")]);
    let m = await mailsAn("erinnerung@example.at");
    assert.equal(m.length, 2, "Buchungsmail + genau eine Erinnerung");
    await job("erinnerung");
    m = await mailsAn("erinnerung@example.at");
    assert.equal(m.length, 2, "zweiter Lauf schickt nichts");
    assert.equal((await mailsAn("fern@example.at")).length, 1, "Termin in 4 Tagen: keine Erinnerung");
    assert.ok(fern);
    const token = tokenAus(m[1]!);
    assert.equal((await api("/api/termine/bestaetigen", "POST", { token })).status, 200);
    assert.equal((await api("/api/termine/bestaetigen", "POST", { token })).status, 410);
    assert.equal((await termin(id)).status, "bestaetigt");
  });

  test("No-Show: Anwesenheit mit Recht → Zähler je E-Mail; ohne Recht 403; anonym abgewiesen", async () => {
    const e = "noshow@example.at";
    const ids: string[] = [];
    for (const tag of ["21", "22", "23"]) ids.push((await (await buche(`2027-04-${tag}T07:00:00Z`, e)).json()).id);
    assert.equal((await api(`/api/termine/${ids[0]}/anwesenheit`, "POST", { erschienen: false }, "gast")).status, 403);
    assert.ok([401, 403].includes((await api(`/api/termine/${ids[0]}/anwesenheit`, "POST", { erschienen: false })).status));
    assert.equal((await termin(ids[0]!)).status, "bestaetigt", "ohne Recht nichts geändert");
    assert.equal((await api(`/api/termine/${ids[0]}/anwesenheit`, "POST", { erschienen: false }, "verwalter")).status < 300, true);
    assert.equal((await api(`/api/termine/${ids[1]}/anwesenheit`, "POST", { erschienen: false }, "verwalter")).status < 300, true);
    assert.equal((await api(`/api/termine/${ids[2]}/anwesenheit`, "POST", { erschienen: true }, "verwalter")).status < 300, true);
    assert.equal((await api(`/api/termine/${ids[0]}/anwesenheit`, "POST", { erschienen: "ja" }, "verwalter")).status, 400);
    assert.equal((await api(`/api/termine/00000000-0000-4000-8000-000000000000/anwesenheit`, "POST", { erschienen: false }, "verwalter")).status, 404);
    assert.deepEqual([ids[0], ids[1], ids[2]].map((i) => i), ids);
    assert.equal((await termin(ids[0]!)).status, "nicht_erschienen");
    assert.equal((await termin(ids[2]!)).status, "erschienen");
    // Zähler: irgendeine Tabelle im Schema mit email + Ganzzahlspalte, die für diese Adresse 2 enthält (nur die zwei Nicht-Erschienenen)
    const cols = await sql("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'termine' AND data_type IN ('integer','bigint','smallint') AND table_name IN (SELECT table_name FROM information_schema.columns WHERE table_schema = 'termine' AND column_name = 'email') AND table_name <> 'termin'");
    assert.ok(cols.length > 0, "Zähler-Tabelle mit email fehlt");
    let gefunden = false;
    for (const c of cols) gefunden ||= (await sql(`SELECT ${c.column_name} AS n FROM termine.${c.table_name} WHERE email = '${e}'`)).some((r) => Number(r.n) === 2);
    assert.ok(gefunden, "Zähler = 2 für zwei nicht erschienene Termine");
  });

  test("Mail-Schwärzung: nach dem Versand steht der Token nirgends mehr im Klartext in kernel.mail_outbox", async () => {
    await buche("2027-04-26T07:00:00Z", "schwaerzung@example.at");
    const token = tokenAus((await mailsAn("schwaerzung@example.at"))[0]!);
    await k.mail.versand!.versenden();
    const zeilen = await sql("SELECT status, daten::text AS d, to_jsonb(mail_outbox)::text AS alles FROM kernel.mail_outbox WHERE modul = 'termine' AND status = 'gesendet'");
    assert.ok(zeilen.length > 0);
    for (const z of zeilen) assert.equal(z.d, "{}");
    assert.equal((await sql(`SELECT count(*)::int AS n FROM kernel.mail_outbox WHERE to_jsonb(mail_outbox)::text LIKE '%${token}%'`))[0].n, 0);
  });
});
