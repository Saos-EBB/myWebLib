import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { XMLParser } from "fast-xml-parser";
import { erzeugePain008, pruefeGlaeubigerId, pruefeIban, sequenzTyp } from "./sepa";

/**
 * Akzeptanztests A4s, reine Funktionen (laufen immer, auch in der CI).
 *
 * Quellen der Vektoren (Mod-97 vor dem Festschreiben mit node nachgerechnet, Rest 1 bzw. Prüfziffer 98):
 * - IBAN DE89 3704 0044 0532 0130 00: Beispiel-IBAN im SWIFT IBAN Registry / ECBS (Deutschland).
 * - IBAN AT61 1904 3002 3457 3201: Beispiel-IBAN im SWIFT IBAN Registry / ECBS (Österreich).
 * - Gläubiger-ID DE98ZZZ09999999999: Beispiel-Gläubiger-ID der Deutschen Bundesbank (Merkblatt Gläubiger-Identifikationsnummer).
 */
describe("sepa: pruefeIban", () => {
  test("gültige Beispiel-IBANs (DE, AT)", () => {
    assert.equal(pruefeIban("DE89370400440532013000"), true);
    assert.equal(pruefeIban("AT611904300234573201"), true);
  });
  test("Leerzeichen und Kleinschreibung sind erlaubt", () => {
    assert.equal(pruefeIban("DE89 3704 0044 0532 0130 00"), true);
    assert.equal(pruefeIban("at61 1904 3002 3457 3201"), true);
    assert.equal(pruefeIban("de89370400440532013000"), true);
  });
  test("falsche Prüfziffer, vertauschte Stelle, falsche Länge, Müll", () => {
    assert.equal(pruefeIban("DE88370400440532013000"), false);
    assert.equal(pruefeIban("AT621904300234573201"), false);
    assert.equal(pruefeIban("DE89370400440532013001"), false);
    assert.equal(pruefeIban("DE8937040044053201300"), false); // zu kurz für DE (22)
    assert.equal(pruefeIban("DE893704004405320130000"), false); // zu lang
    assert.equal(pruefeIban(""), false);
    assert.equal(pruefeIban("keine iban"), false);
  });
});

describe("sepa: pruefeGlaeubigerId", () => {
  test("gültige Gläubiger-ID der Bundesbank", () => {
    assert.equal(pruefeGlaeubigerId("DE98ZZZ09999999999"), true);
  });
  test("falsche Prüfziffer, Müll", () => {
    assert.equal(pruefeGlaeubigerId("DE99ZZZ09999999999"), false);
    assert.equal(pruefeGlaeubigerId("DE00ZZZ09999999999"), false);
    assert.equal(pruefeGlaeubigerId("DE98ZZZ09999999998"), false);
    assert.equal(pruefeGlaeubigerId(""), false);
    assert.equal(pruefeGlaeubigerId("irgendwas"), false);
  });
});

describe("sepa: sequenzTyp", () => {
  test("einmalig → OOFF, auch mit Historie oder letzter", () => {
    assert.equal(sequenzTyp({ einmalig: true, bisherigeEinzuege: 0, letzter: false }), "OOFF");
    assert.equal(sequenzTyp({ einmalig: true, bisherigeEinzuege: 3, letzter: true }), "OOFF");
  });
  test("letzter Einzug → FNAL", () => {
    assert.equal(sequenzTyp({ einmalig: false, bisherigeEinzuege: 0, letzter: true }), "FNAL");
    assert.equal(sequenzTyp({ einmalig: false, bisherigeEinzuege: 5, letzter: true }), "FNAL");
  });
  test("erster Einzug → FRST, danach RCUR", () => {
    assert.equal(sequenzTyp({ einmalig: false, bisherigeEinzuege: 0, letzter: false }), "FRST");
    assert.equal(sequenzTyp({ einmalig: false, bisherigeEinzuege: 1, letzter: false }), "RCUR");
    assert.equal(sequenzTyp({ einmalig: false, bisherigeEinzuege: 12, letzter: false }), "RCUR");
  });
});

/**
 * ACHTUNG Schnittstelle: Die Form des Arguments von `erzeugePain008(lauf)` ist in docs/plan/status/A4s.md nicht festgelegt.
 * Annahme dieses Tests (bei Abweichung hier an EINER Stelle, `lauf()`, anpassen). Die XML-Struktur wird zusätzlich über die Routen
 * in lastschrift.test.ts geprüft.
 */
const lauf = () => ({
  msgId: "MSG-A4S-0001",
  erstelltAm: "2031-03-01T10:00:00",
  einzugAm: "2031-03-05",
  glaeubiger: { id: "DE98ZZZ09999999999", name: "Testverein Graz", iban: "DE89370400440532013000", bic: null as string | null },
  posten: [
    { endToEndId: "E2E-1", betragCent: 6000, sequenz: "FRST", mandatsId: "M-0001", unterschriebenAm: "2030-12-01", schuldnerName: "Anna Muster", schuldnerIban: "AT611904300234573201", schuldnerBic: null as string | null, verwendungszweck: "RE-2031-00001" },
    { endToEndId: "E2E-2", betragCent: 12050, sequenz: "FRST", mandatsId: "M-0002", unterschriebenAm: "2030-12-02", schuldnerName: "Bert Beispiel", schuldnerIban: "DE89370400440532013000", schuldnerBic: null as string | null, verwendungszweck: "RE-2031-00002" },
    { endToEndId: "E2E-3", betragCent: 777, sequenz: "RCUR", mandatsId: "M-0003", unterschriebenAm: "2029-05-17", schuldnerName: "Cora Müller", schuldnerIban: "AT611904300234573201", schuldnerBic: null as string | null, verwendungszweck: "RE-2031-00003" },
  ],
});

describe("sepa: erzeugePain008", () => {
  const parse = (xml: string) => new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(xml);
  const liste = <T>(x: T | T[]): T[] => (Array.isArray(x) ? x : [x]);

  test("Namespace pain.008.001.08, Gruppenkopf mit Anzahl und Kontrollsumme (2 Nachkommastellen)", () => {
    const xml = erzeugePain008(lauf() as any);
    assert.match(xml, /^<\?xml[^>]*encoding="UTF-8"/i);
    const d = parse(xml).Document;
    assert.equal(d["@_xmlns"], "urn:iso:std:iso:20022:tech:xsd:pain.008.001.08");
    const kopf = d.CstmrDrctDbtInitn.GrpHdr;
    assert.equal(kopf.NbOfTxs, "3");
    assert.equal(kopf.CtrlSum, "188.27");
    assert.equal(kopf.MsgId, "MSG-A4S-0001");
  });

  test("je Sequenztyp ein PmtInf mit eigener Anzahl und Summe, Gläubiger und Gläubiger-ID", () => {
    const d = parse(erzeugePain008(lauf() as any)).Document;
    const inf = liste<any>(d.CstmrDrctDbtInitn.PmtInf);
    assert.equal(inf.length, 2);
    const nach = Object.fromEntries(inf.map((p) => [p.PmtTpInf.SeqTp, p]));
    assert.equal(nach.FRST.NbOfTxs, "2");
    assert.equal(nach.FRST.CtrlSum, "180.50");
    assert.equal(nach.RCUR.NbOfTxs, "1");
    assert.equal(nach.RCUR.CtrlSum, "7.77");
    for (const p of inf) {
      assert.equal(p.ReqdColltnDt, "2031-03-05");
      assert.equal(p.Cdtr.Nm, "Testverein Graz");
      assert.equal(p.CdtrAcct.Id.IBAN, "DE89370400440532013000");
      assert.ok(JSON.stringify(p.CdtrSchmeId).includes("DE98ZZZ09999999999"));
    }
  });

  test("je Transaktion Mandats-ID, Unterschriftsdatum, EUR-Betrag, Schuldner, Verwendungszweck", () => {
    const d = parse(erzeugePain008(lauf() as any)).Document;
    const tx = liste<any>(d.CstmrDrctDbtInitn.PmtInf).flatMap((p) => liste<any>(p.DrctDbtTxInf));
    assert.equal(tx.length, 3);
    const t1 = tx.find((t) => t.PmtId.EndToEndId === "E2E-1");
    assert.equal(t1.InstdAmt["@_Ccy"], "EUR");
    assert.equal(t1.InstdAmt["#text"], "60.00");
    assert.equal(t1.DrctDbtTx.MndtRltdInf.MndtId, "M-0001");
    assert.equal(t1.DrctDbtTx.MndtRltdInf.DtOfSgntr, "2030-12-01");
    assert.equal(t1.Dbtr.Nm, "Anna Muster");
    assert.equal(t1.DbtrAcct.Id.IBAN, "AT611904300234573201");
    assert.equal(t1.RmtInf.Ustrd, "RE-2031-00001");
    assert.equal(tx.find((t) => t.PmtId.EndToEndId === "E2E-3").InstdAmt["#text"], "7.77");
  });

  test("Zeichen werden auf den SEPA-Zeichensatz gebracht (Umlaute, ß), XML bleibt gültig", () => {
    const l = lauf();
    l.posten[2]!.schuldnerName = "Cora Müller-Strauß & Söhne";
    const xml = erzeugePain008(l as any);
    assert.doesNotMatch(xml, /[äöüßÄÖÜ]/);
    assert.doesNotMatch(xml, /& /);
    assert.ok(parse(xml).Document);
  });
});
