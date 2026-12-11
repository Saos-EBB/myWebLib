import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { XMLParser } from "fast-xml-parser";
import { admin, TEST_PG } from "@mylib/kernel/dist/testdb";
import { starte as starteRoh, type Umgebung } from "./mitglieder.test-hilfe";

/** Wie `starte`, räumt aber DB und Rollen auf, wenn das Laden scheitert (z. B. Config-Fehler). Sonst blockieren liegengebliebene Rollen alle folgenden Testdateien. */
async function starte(db: string, config: Record<string, unknown>): Promise<Umgebung> {
  try { return await starteRoh(db, config); } catch (e) {
    await admin(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    for (const r of ["mitglieder", "rechnungen", "konto", "dsgvo", "mylib_kernel", "mylib_migrator"]) await admin(`DROP ROLE IF EXISTS ${r}`);
    throw e;
  }
}

/**
 * Akzeptanztests A4s, Routen (echter Postgres über KERNEL_TEST_PG).
 * Vektoren: IBAN DE89 3704 0044 0532 0130 00 und AT61 1904 3002 3457 3201 (SWIFT IBAN Registry / ECBS), Gläubiger-ID DE98ZZZ09999999999 (Deutsche Bundesbank).
 */
const GLAEUBIGER = { glaeubigerId: "DE98ZZZ09999999999", glaeubigerName: "Testverein Graz", glaeubigerIban: "DE89370400440532013000", glaeubigerBic: null };
const SEPA = { version: "pain.008.001.08", ...GLAEUBIGER };
const IBAN_A = "AT611904300234573201";
const IBAN_B = "DE89370400440532013000";
const parse = (xml: string) => new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(xml);
const liste = <T>(x: T | T[]): T[] => (Array.isArray(x) ? x : [x]);
const skip = !TEST_PG && "KERNEL_TEST_PG fehlt";

let zaehler = 0;
const mandatBody = (o: Record<string, unknown> = {}) => ({ mandatsId: `MND-${++zaehler}-${Math.random().toString(36).slice(2, 7)}`.toUpperCase(), kontoinhaber: "Anna Muster", iban: IBAN_A, unterschriebenAm: "2030-12-01", ...o });

/** Mitglied mit Beitrag (Jahr `jahr`, in `cent`) und optional aktivem Mandat. Beiträge erzeugt die bestehende Route für alle Mitglieder des Jahres. */
async function mitMandat(u: Umgebung, cent: number, mandat: Record<string, unknown> | null = {}, mo: Parameters<Umgebung["mitglied"]>[0] = {}) {
  const m = await u.mitglied({ artId: await u.art(undefined, cent), eintritt: "2020-01-01", ...mo });
  let mid: string | null = null;
  if (mandat) {
    const r = await u.api("kassier", `/${m}/mandate`, "POST", mandatBody(mandat));
    assert.equal(r.status, 201, await r.clone().text());
    mid = (await r.json()).id;
  }
  return { m, mid };
}
const beitraege = async (u: Umgebung, jahr: number) => assert.equal((await u.api("kassier", "/beitraege", "POST", { jahr })).status, 200);
const lauf = (u: Umgebung, einzugAm = "2031-03-05") => u.api("kassier", "/lastschrift", "POST", { einzugAm });
const posten = (u: Umgebung, laufId: string) => u.sql("SELECT p.*, m.mitglied_id FROM mitglieder.lastschrift_posten p JOIN mitglieder.mandat m ON m.id = p.mandat_id WHERE p.lauf_id = $1", [laufId]);

describe("lastschrift: Mandate und Rechte", { skip }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("mitglieder_sepa_mandat_test", { sepa: SEPA }); });
  after(() => u?.stop());

  test("Mandat anlegen → 201 mit id, in der DB mit Unterschriftsdatum", async () => {
    const m = await u.mitglied();
    const body = mandatBody({ iban: "AT61 1904 3002 3457 3201" });
    const r = await u.api("kassier", `/${m}/mandate`, "POST", body);
    assert.equal(r.status, 201);
    const { id } = await r.json();
    const z = (await u.sql("SELECT * FROM mitglieder.mandat WHERE id = $1", [id]))[0];
    assert.equal(z.mandats_id, body.mandatsId);
    assert.ok(z.unterschrieben_am);
    assert.equal(z.iban.replace(/ /g, ""), IBAN_A);
    assert.equal(z.widerrufen_am, null);
  });

  test("falsche IBAN → 400, kein Mandat", async () => {
    const m = await u.mitglied();
    const r = await u.api("kassier", `/${m}/mandate`, "POST", mandatBody({ iban: "AT621904300234573201" }));
    assert.equal(r.status, 400);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM mitglieder.mandat WHERE mitglied_id = $1", [m]))[0].n, 0);
  });

  test("zweites aktives Mandat → 409; nach Widerruf ist ein neues möglich", async () => {
    const m = await u.mitglied();
    const erst = await u.api("kassier", `/${m}/mandate`, "POST", mandatBody());
    assert.equal(erst.status, 201);
    assert.equal((await u.api("kassier", `/${m}/mandate`, "POST", mandatBody())).status, 409);
    const w = await u.api("kassier", `/mandate/${(await erst.json()).id}/widerruf`, "POST");
    assert.equal(w.status, 200);
    assert.equal((await u.api("kassier", `/${m}/mandate`, "POST", mandatBody())).status, 201);
  });

  test("ohne Recht mitglieder.kasse → 403 (Mandat, Widerruf, Lauf, XML)", async () => {
    const m = await u.mitglied();
    assert.equal((await u.api("obmann", `/${m}/mandate`, "POST", mandatBody())).status, 403);
    assert.equal((await u.api("anna", `/${m}/mandate`, "POST", mandatBody())).status, 403);
    assert.equal((await u.api("obmann", `/mandate/${crypto.randomUUID()}/widerruf`, "POST")).status, 403);
    assert.equal((await u.api("obmann", "/lastschrift", "POST", { einzugAm: "2031-03-05" })).status, 403);
    assert.equal((await u.api("obmann", `/lastschrift/${crypto.randomUUID()}/xml`)).status, 403);
  });
});

describe("lastschrift: Lauf-Voraussetzungen", () => {
  test("Version null → 400 mit „Version mit der Bank klären“", { skip }, async () => {
    const u = await starte("mitglieder_sepa_v0_test", { sepa: { ...SEPA, version: null } });
    try {
      await mitMandat(u, 6000);
      await beitraege(u, 2031);
      const r = await lauf(u);
      assert.equal(r.status, 400);
      const j = await r.json();
      assert.equal(j.fehler.code, "ungueltig");
      assert.match(JSON.stringify(j), /Version mit der Bank klären/);
      assert.equal((await u.sql("SELECT count(*)::int AS n FROM mitglieder.lastschrift_lauf"))[0].n, 0);
    } finally { await u.stop(); }
  });

  test("Default-Config (sepa nicht gesetzt) → 400 Version klären", { skip }, async () => {
    const u = await starte("mitglieder_sepa_default_test", {});
    try {
      await mitMandat(u, 6000);
      await beitraege(u, 2031);
      const r = await lauf(u);
      assert.equal(r.status, 400);
      assert.match(await r.text(), /Version mit der Bank klären/);
    } finally { await u.stop(); }
  });

  for (const fehlt of ["glaeubigerId", "glaeubigerName", "glaeubigerIban"]) {
    test(`fehlt ${fehlt} → 400 „in der Config festlegen“`, { skip }, async () => {
      const u = await starte(`mitglieder_sepa_fehlt_${fehlt.toLowerCase()}_test`, { sepa: { ...SEPA, [fehlt]: null } });
      try {
        await mitMandat(u, 6000);
        await beitraege(u, 2031);
        const r = await lauf(u);
        assert.equal(r.status, 400);
        assert.match(await r.text(), /in der Config festlegen/);
      } finally { await u.stop(); }
    });
  }

  test("ungültige Gläubiger-ID oder IBAN in der Config → Fehler beim Laden", { skip }, async () => {
    await assert.rejects(starte("mitglieder_sepa_badid_test", { sepa: { ...SEPA, glaeubigerId: "DE99ZZZ09999999999" } }));
    await assert.rejects(starte("mitglieder_sepa_badiban_test", { sepa: { ...SEPA, glaeubigerIban: "DE88370400440532013000" } }));
  });
});

describe("lastschrift: Läufe, Sequenztypen, XML", { skip }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("mitglieder_sepa_lauf_test", { sepa: SEPA }); });
  after(() => u?.stop());

  const A = { cent: 6000 }, B = { cent: 12050 }, C = { cent: 3333 }, D = { cent: 777 }, E = { cent: 1001 };
  const id: Record<string, { m: string; mid: string | null; mandatsId: string }> = {};
  let lauf1: any;

  test("keine offenen Beiträge mit Mandat → 400", async () => {
    const r = await lauf(u);
    assert.equal(r.status, 400);
  });

  test("1. Lauf: alle FRST, ersterLauf + Hinweis auf die Prüfliste, Summe stimmt", async () => {
    for (const [k, v, mo] of [["A", A, {}], ["B", B, {}], ["E", E, {}]] as const) {
      const mandatsId = `MND-${k}-${Date.now()}`;
      const x = await mitMandat(u, v.cent, { mandatsId, iban: k === "B" ? IBAN_B : IBAN_A, kontoinhaber: `Inhaber ${k}`, unterschriebenAm: k === "A" ? "2030-12-01" : "2029-05-17" }, mo);
      id[k] = { ...x, mandatsId };
    }
    // Mitglied ohne Mandat und Mitglied mit widerrufenem Mandat: nie dabei
    const ohne = await mitMandat(u, 5555, null);
    const wid = await mitMandat(u, 4444, {});
    assert.equal((await u.api("kassier", `/mandate/${wid.mid}/widerruf`, "POST")).status, 200);
    await beitraege(u, 2041);

    const r = await lauf(u);
    assert.equal(r.status, 201, await r.clone().text());
    lauf1 = await r.json();
    assert.ok(lauf1.id);
    assert.equal(lauf1.anzahl, 3);
    assert.equal(lauf1.summeCent, 6000 + 12050 + 1001);
    assert.equal(lauf1.ersterLauf, true);
    assert.match(lauf1.hinweis, /Prüfliste/);

    const p = await posten(u, lauf1.id);
    assert.equal(p.length, 3);
    assert.ok(p.every((x) => x.sequenz === "FRST"));
    assert.ok(!p.some((x) => x.mitglied_id === ohne.m || x.mitglied_id === wid.m));
    assert.ok(p.every((x) => x.end_to_end_id));
    // Beitrag bleibt nach dem Lauf offen (Zahlung kommt über den Kontoauszug)
    assert.equal((await u.sql("SELECT status FROM mitglieder.beitrag WHERE mitglied_id = $1", [id.A!.m]))[0].status, "offen");
  });

  test("Beitrag nie doppelt: sofort nochmal → 400 (nichts offen außer ohne Mandat/widerrufen)", async () => {
    assert.equal((await lauf(u)).status, 400);
    const doppelt = await u.sql("SELECT beitrag_id FROM mitglieder.lastschrift_posten GROUP BY beitrag_id HAVING count(*) > 1");
    assert.equal(doppelt.length, 0);
  });

  test("vollständig bezahlter Beitrag (Rest 0) wird nie eingezogen", async () => {
    const x = await mitMandat(u, 2000);
    await beitraege(u, 2043);
    await u.sql("UPDATE mitglieder.beitrag SET bezahlt_cent = betrag_cent, status = 'bezahlt' WHERE mitglied_id = $1 AND jahr = 2043", [x.m]);
    const vorher = (await u.sql("SELECT count(*)::int AS n FROM mitglieder.lastschrift_posten"))[0].n;
    // Alle anderen offenen Beiträge von 2043 (A–E haben dort auch einen) bleiben für den nächsten Test liegen: hier nur prüfen, dass x fehlt
    const r = await lauf(u, "2031-04-05");
    assert.equal(r.status, 201);
    const j = await r.json();
    assert.ok(!(await posten(u, j.id)).some((p) => p.mitglied_id === x.m));
    assert.ok((await u.sql("SELECT count(*)::int AS n FROM mitglieder.lastschrift_posten"))[0].n > vorher);
  });

  test("Lauf mit RCUR, FRST, OOFF, FNAL und eigenen Summen je PmtInf; ersterLauf false", async () => {
    // A, B hatten schon einen Lauf → RCUR. E tritt aus → FNAL. C neu → FRST. D einmalig → OOFF.
    await u.sql("UPDATE mitglieder.mitglied SET austritt_am = '2044-06-30' WHERE id = $1", [id.E!.m]);
    const c = await mitMandat(u, C.cent, { mandatsId: `MND-C-${Date.now()}` });
    const d = await mitMandat(u, D.cent, { mandatsId: `MND-D-${Date.now()}`, einmalig: true });
    await beitraege(u, 2044);
    const r = await lauf(u, "2031-05-05");
    assert.equal(r.status, 201, await r.clone().text());
    const j = await r.json();
    assert.equal(j.ersterLauf, false);
    const p = await posten(u, j.id);
    const seq = (m: string) => p.filter((x) => x.mitglied_id === m).map((x) => x.sequenz);
    assert.deepEqual(seq(id.A!.m), ["RCUR"]);
    assert.deepEqual(seq(id.B!.m), ["RCUR"]);
    assert.deepEqual(seq(id.E!.m), ["FNAL"]);
    assert.deepEqual(seq(c.m), ["FRST"]);
    assert.deepEqual(seq(d.m), ["OOFF"]);
    // Nach der Wartepause der Läufe 2/3 (2043er Beiträge) sind A–E dort ebenfalls dabei; Summen daher aus der DB, nicht aus Konstanten.
    const summe = (s: string) => p.filter((x) => x.sequenz === s).reduce((a, x) => a + Number(x.betrag_cent), 0);
    assert.equal(j.anzahl, p.length);
    assert.equal(j.summeCent, p.reduce((a, x) => a + Number(x.betrag_cent), 0));

    const xml = await (await u.api("kassier", `/lastschrift/${j.id}/xml`)).text();
    const doc = parse(xml).Document;
    assert.equal(doc["@_xmlns"], "urn:iso:std:iso:20022:tech:xsd:pain.008.001.08");
    const kopf = doc.CstmrDrctDbtInitn.GrpHdr;
    assert.equal(kopf.NbOfTxs, String(p.length));
    assert.equal(kopf.CtrlSum, (j.summeCent / 100).toFixed(2));
    const inf = liste<any>(doc.CstmrDrctDbtInitn.PmtInf);
    assert.deepEqual(inf.map((x) => x.PmtTpInf.SeqTp).sort(), ["FNAL", "FRST", "OOFF", "RCUR"]);
    for (const pi of inf) {
      const s = pi.PmtTpInf.SeqTp as string;
      assert.equal(pi.NbOfTxs, String(p.filter((x) => x.sequenz === s).length), s);
      assert.equal(pi.CtrlSum, (summe(s) / 100).toFixed(2), s);
      assert.equal(pi.ReqdColltnDt, "2031-05-05");
      assert.equal(pi.Cdtr.Nm, "Testverein Graz");
      assert.ok(JSON.stringify(pi.CdtrSchmeId).includes("DE98ZZZ09999999999"));
      for (const t of liste<any>(pi.DrctDbtTxInf)) assert.equal(t.InstdAmt["@_Ccy"], "EUR");
    }
  });

  test("XML: Mandats-ID und Unterschriftsdatum je Transaktion, Rechnungsnummer als Verwendungszweck, Beträge mit 2 Nachkommastellen", async () => {
    const xml = await (await u.api("kassier", `/lastschrift/${lauf1.id}/xml`)).text();
    const doc = parse(xml).Document;
    assert.equal(doc.CstmrDrctDbtInitn.GrpHdr.NbOfTxs, "3");
    assert.equal(doc.CstmrDrctDbtInitn.GrpHdr.CtrlSum, "190.51");
    const inf = liste<any>(doc.CstmrDrctDbtInitn.PmtInf);
    assert.equal(inf.length, 1);
    assert.equal(inf[0].PmtTpInf.SeqTp, "FRST");
    assert.equal(inf[0].CtrlSum, "190.51");
    const tx = liste<any>(inf[0].DrctDbtTxInf);
    const a = tx.find((t) => t.DrctDbtTx.MndtRltdInf.MndtId === id.A!.mandatsId);
    assert.ok(a);
    assert.equal(a.DrctDbtTx.MndtRltdInf.DtOfSgntr, "2030-12-01");
    assert.equal(a.InstdAmt["#text"], "60.00");
    assert.equal(a.Dbtr.Nm, "Inhaber A");
    assert.equal(a.DbtrAcct.Id.IBAN, IBAN_A);
    const nr = (await u.sql("SELECT rechnung_nummer FROM mitglieder.beitrag WHERE mitglied_id = $1 AND jahr = 2041", [id.A!.m]))[0].rechnung_nummer;
    assert.equal(a.RmtInf.Ustrd, nr);
    const b = tx.find((t) => t.DrctDbtTx.MndtRltdInf.MndtId === id.B!.mandatsId);
    assert.equal(b.InstdAmt["#text"], "120.50");
    assert.equal(b.DrctDbtTx.MndtRltdInf.DtOfSgntr, "2029-05-17");
    const e2e = tx.map((t) => t.PmtId.EndToEndId);
    assert.equal(new Set(e2e).size, 3);
  });

  test("GET xml → 200 application/xml, identisch zur gespeicherten Datei; unbekannte id → 404", async () => {
    const r = await u.api("kassier", `/lastschrift/${lauf1.id}/xml`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /application\/xml/);
    const text = await r.text();
    assert.equal(text, (await u.sql("SELECT xml FROM mitglieder.lastschrift_lauf WHERE id = $1", [lauf1.id]))[0].xml);
    assert.equal((await u.api("kassier", `/lastschrift/${crypto.randomUUID()}/xml`)).status, 404);
  });

  test("XSD-Prüfung nur lokal (SEPA_XSD_PAIN008 oder module/mitglieder/xsd/pain.008.001.08.xsd), sonst übersprungen", async (t) => {
    const xsd = process.env.SEPA_XSD_PAIN008 ?? resolve(__dirname, "../xsd/pain.008.001.08.xsd");
    if (!existsSync(xsd)) return t.skip(`XSD nicht vorhanden (${xsd}); ISO-Schemas liegen nicht im Repo`);
    const xml = await (await u.api("kassier", `/lastschrift/${lauf1.id}/xml`)).text();
    const datei = join(mkdtempSync(join(tmpdir(), "pain008-")), "lauf.xml");
    writeFileSync(datei, xml, "utf8");
    execFileSync("xmllint", ["--noout", "--schema", xsd, datei], { stdio: "pipe" });
  });
});

describe("lastschrift: Widerruf", () => {
  test("widerrufenes Mandat wird nicht mehr eingezogen, ohne weitere Mandate → 400", { skip }, async () => {
    const lokal = await starte("mitglieder_sepa_widerruf_test", { sepa: SEPA });
    try {
      const x = await mitMandat(lokal, 6000);
      await beitraege(lokal, 2031);
      assert.equal((await lokal.api("kassier", `/mandate/${x.mid}/widerruf`, "POST")).status, 200);
      assert.equal((await lauf(lokal)).status, 400);
    } finally { await lokal.stop(); }
  });
});
