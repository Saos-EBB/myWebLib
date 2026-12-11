import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { pruefeManifest } from "@mylib/kernel";
import { TEST_PG } from "@mylib/kernel/dist/testdb";
import mitglieder from "./index";
import { ANNA, BERT, heute, plusTage, starte, type Umgebung } from "./mitglieder.test-hilfe";

/**
 * Akzeptanztests A4, Teil 1: Rollen, Export, Löschjob. Black-Box über HTTP, Manifest (export/jobs) und DB-Abfragen.
 * Setup-Daten gehen direkt per SQL in die Tabellen aus docs/plan/status/A4.md (Spalten dort festgelegt).
 * Datumswerte sind relativ zu heute gesetzt.
 */
describe("mitglieder: Manifest", () => {
  test("gültig, braucht rechnungen, Löschfrist-Standard null", () => {
    assert.deepEqual(pruefeManifest(mitglieder), []);
    assert.ok(mitglieder.braucht.includes("rechnungen"));
    assert.deepEqual(Object.keys(mitglieder.jobs ?? {}).sort(), ["loeschen", "mahnen"]);
  });
});

describe("mitglieder: Rollen und Export", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  let anna: string, bert: string;
  before(async () => {
    u = await starte("mitglieder_rollen_test", { loeschfristTage: null, mahnstufen: [] });
    const art = await u.art("Voll", 6000);
    anna = await u.mitglied({ userId: ANNA, vorname: "Anna", nachname: "Annener", email: "anna@example.at", artId: art });
    bert = await u.mitglied({ userId: BERT, vorname: "Bert", nachname: "Bertinger", email: "bert@example.at", artId: art });
  });
  after(() => u?.stop());

  test("Rolle mitglied: GET /ich liefert nur eigene Stammdaten, Beiträge und Einwilligungen", async () => {
    await u.sql("INSERT INTO mitglieder.einwilligung (mitglied_id, typ, erteilt_am) VALUES ($1, 'newsletter', $2), ($3, 'foto', $2)", [anna, heute(), bert]);
    const r = await u.api("anna", "/ich");
    assert.equal(r.status, 200);
    const text = JSON.stringify(await r.json());
    assert.match(text, /Annener/);
    assert.match(text, /newsletter/);
    assert.doesNotMatch(text, /Bertinger/);
    assert.doesNotMatch(text, /foto/);
    assert.ok(text.includes("beitr") || text.includes("Beitr"), "Beiträge fehlen im Ergebnis");
  });

  test("Rolle mitglied: Liste und fremder Datensatz sind abgelehnt, auch der eigene über /:id", async () => {
    for (const pfad of ["", `/${bert}`, `/${anna}`, `/${bert}/export`, "/zahlungen", "/arten"]) {
      const r = await u.api("anna", pfad);
      assert.ok(r.status === 401 || r.status === 403, `GET ${pfad || "/"} als Mitglied: ${r.status}`);
    }
    assert.ok([401, 403].includes((await u.api("anna", `/${bert}`, "PATCH", { vorname: "X" })).status));
    assert.ok([401, 403].includes((await u.api("anna", "/beitraege", "POST", { jahr: 2031 })).status));
    assert.ok([401, 403].includes((await u.api("anna", `/${bert}/austritt`, "POST", { datum: heute() })).status));
  });

  test("ohne Anmeldung abgelehnt, angemeldet ohne Mitgliedszeile: /ich 404", async () => {
    assert.equal((await u.api(null, "/ich")).status, 401);
    assert.equal((await u.api(null, "")).status, 401);
    assert.equal((await u.api("fremd", "/ich")).status, 404);
  });

  test("Obmann (lesen+verwalten) sieht Liste und Einzelnen, Kassier (lesen+kasse) darf nicht verwalten", async () => {
    const l = await u.api("obmann", "");
    assert.equal(l.status, 200);
    const text = JSON.stringify(await l.json());
    assert.match(text, /Annener/);
    assert.match(text, /Bertinger/);
    assert.equal((await u.api("obmann", `/${anna}`)).status, 200);
    assert.equal((await u.api("kassier", `/${anna}`)).status, 200);
    assert.ok([401, 403].includes((await u.api("kassier", `/${anna}`, "PATCH", { vorname: "Y" })).status));
    assert.ok([401, 403].includes((await u.api("obmann", "/beitraege", "POST", { jahr: 2031 })).status), "Beiträge nur mit mitglieder.kasse");
  });

  test("Austritt setzt austritt_am; Einwilligung erteilen und selbst widerrufen, fremde nicht", async () => {
    const tag = plusTage(heute(), -3);
    assert.equal((await u.api("obmann", `/${bert}/austritt`, "POST", { datum: tag })).status, 200);
    assert.equal((await u.sql("SELECT austritt_am::text AS d FROM mitglieder.mitglied WHERE id = $1", [bert]))[0].d, tag);
    const e = await u.api("obmann", `/${anna}/einwilligungen`, "POST", { typ: "veroeffentlichung" });
    assert.ok(e.status === 200 || e.status === 201, `Einwilligung: ${e.status}`);
    const eid = (await u.sql("SELECT id FROM mitglieder.einwilligung WHERE mitglied_id = $1 AND typ = 'veroeffentlichung'", [anna]))[0].id;
    assert.ok([401, 403, 404].includes((await u.api("bert", `/${anna}/einwilligungen/${eid}/widerruf`, "POST")).status), "fremdes Mitglied darf nicht widerrufen");
    assert.equal((await u.sql("SELECT widerrufen_am FROM mitglieder.einwilligung WHERE id = $1", [eid]))[0].widerrufen_am, null);
    const w = await u.api("anna", `/${anna}/einwilligungen/${eid}/widerruf`, "POST");
    assert.equal(w.status, 200);
    assert.notEqual((await u.sql("SELECT widerrufen_am FROM mitglieder.einwilligung WHERE id = $1", [eid]))[0].widerrufen_am, null);
  });

  test("Export vollständig: Stammdaten, Mitgliedsart, Beitrag, Zahlung, Einwilligung; nichts von anderen", async () => {
    const art = await u.art("Export-Art", 7777);
    const m = await u.mitglied({ userId: null, vorname: "Exportine", nachname: "Vollständig", email: "ex@example.at", artId: art });
    await u.sql("INSERT INTO mitglieder.einwilligung (mitglied_id, typ, erteilt_am) VALUES ($1, 'export-typ', $2)", [m, heute()]);
    const b = await u.api("kassier", "/beitraege", "POST", { jahr: 2031 });
    assert.equal(b.status, 200);
    const beitrag = (await u.sql("SELECT id, rechnung_nummer FROM mitglieder.beitrag WHERE mitglied_id = $1", [m]))[0];
    await u.sql("INSERT INTO mitglieder.zahlung (beitrag_id, datum, betrag_cent, verwendungszweck, auftraggeber, schluessel, importiert) VALUES ($1, $2, 1234, 'EXPORT-ZWECK', 'Exportine V', 'schl-export-1', now())", [beitrag.id, heute()]);
    const r = await u.api("obmann", `/${m}/export`);
    assert.equal(r.status, 200);
    const text = JSON.stringify(await r.json());
    for (const erwartet of ["Exportine", "Vollständig", "ex@example.at", "Gasse 1, 8010 Graz", "Export-Art", "7777", "2031", beitrag.rechnung_nummer, "EXPORT-ZWECK", "1234", "export-typ"]) {
      assert.ok(text.includes(erwartet), `Export enthält ${erwartet} nicht`);
    }
    assert.doesNotMatch(text, /Annener|Bertinger/);
  });

  test("Kernel-export(personId): alle Daten des verknüpften Mitglieds, andere nicht", async () => {
    const ex = JSON.stringify(await mitglieder.export!(ANNA, u.ctx));
    assert.match(ex, /Annener/);
    assert.match(ex, /newsletter/);
    assert.doesNotMatch(ex, /Bertinger/);
    assert.doesNotMatch(ex, /foto/);
  });

  test("Kernel-loeschen(personId): trennt nur die Verknüpfung, Mitgliedsdaten bleiben, wiederholbar", async () => {
    await mitglieder.loeschen!(ANNA, u.ctx);
    await mitglieder.loeschen!(ANNA, u.ctx);
    const z = (await u.sql("SELECT user_id, vorname FROM mitglieder.mitglied WHERE id = $1", [anna]))[0];
    assert.equal(z.user_id, null);
    assert.equal(z.vorname, "Anna");
    assert.equal((await u.api("anna", "/ich")).status, 404);
  });
});

describe("mitglieder: Löschjob ohne Frist (Standard null)", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("mitglieder_loesch0_test", {}); });
  after(() => u?.stop());

  test("Standard der Config: loeschfristTage null → Job löscht nichts, auch nicht uralte Austritte", async () => {
    const m = await u.mitglied({ austritt: "2001-01-01", eintritt: "1990-01-01" });
    await u.job("loeschen");
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM mitglieder.mitglied WHERE id = $1", [m]))[0].n, 1);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'mitglieder' AND aktion = 'geloescht'"))[0].n, 0);
  });
});

describe("mitglieder: Löschjob mit Frist", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  const FRIST = 30;
  before(async () => { u = await starte("mitglieder_loesch30_test", { loeschfristTage: FRIST }); });
  after(() => u?.stop());
  const da = async (id: string) => (await u.sql("SELECT count(*)::int AS n FROM mitglieder.mitglied WHERE id = $1", [id]))[0].n === 1;

  test("löscht erst nach Ablauf der Frist; vorher, am Fristtag und bei aktiven Mitgliedern nicht", async () => {
    const h = heute();
    const abgelaufen = await u.mitglied({ austritt: plusTage(h, -(FRIST + 1)), vorname: "Abgelaufen" });
    const amTag = await u.mitglied({ austritt: plusTage(h, -FRIST) });
    const frisch = await u.mitglied({ austritt: plusTage(h, -5) });
    const aktiv = await u.mitglied({ austritt: null });
    const kuenftig = await u.mitglied({ austritt: plusTage(h, 10) });
    await u.sql("INSERT INTO mitglieder.einwilligung (mitglied_id, typ, erteilt_am) VALUES ($1, 'x', $2)", [abgelaufen, h]);
    await u.job("loeschen");
    assert.equal(await da(abgelaufen), false, "abgelaufenes Mitglied bleibt");
    assert.equal(await da(amTag), true, "austritt_am + Frist < heute ist strikt");
    assert.equal(await da(frisch), true);
    assert.equal(await da(aktiv), true);
    assert.equal(await da(kuenftig), true);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM mitglieder.einwilligung WHERE mitglied_id = $1", [abgelaufen]))[0].n, 0, "Löschen kaskadiert");
    const audit = await u.sql("SELECT ziel, details::text AS d FROM kernel.audit WHERE modul = 'mitglieder' AND aktion = 'geloescht'");
    assert.equal(audit.length, 1);
    assert.ok(`${audit[0].ziel} ${audit[0].d}`.includes(abgelaufen), "Audit nennt die ID");
    assert.doesNotMatch(`${audit[0].ziel} ${audit[0].d}`, /Abgelaufen/, "Audit ohne Namen");
  });

  test("Frist wird erst durch Zeitablauf erreicht: dasselbe Mitglied ist einen Tag später dran", async () => {
    const m = await u.mitglied({ austritt: plusTage(heute(), -FRIST) });
    await u.job("loeschen");
    assert.equal(await da(m), true);
    await u.sql("UPDATE mitglieder.mitglied SET austritt_am = $2 WHERE id = $1", [m, plusTage(heute(), -(FRIST + 1))]);
    await u.job("loeschen");
    assert.equal(await da(m), false);
  });
});
