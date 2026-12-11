import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { TEST_PG } from "@mylib/kernel/dist/testdb";
import { starte, type Umgebung } from "./mitglieder.test-hilfe";

/**
 * Akzeptanztests A4, Teil 3: Zahlungsabgleich per CSV. Bankformat ist frei erfunden (Config legt es fest, kein echtes Bankformat):
 * Semikolon, Dezimalkomma, Datum TT.MM.JJJJ, erste Zeile = Kopfzeile. Annahme: `spalten` verweist auf Kopfzeilennamen (docs/plan/status/A4.md lässt das offen).
 */
const CSV_CONFIG = { trennzeichen: ";", dezimal: ",", datumsformat: "TT.MM.JJJJ", spalten: { datum: "Buchungstag", betrag: "Betrag", verwendungszweck: "Zweck", auftraggeber: "Name" } };
const KOPF = "Buchungstag;Betrag;Zweck;Name";
const csv = (...zeilen: string[]) => [KOPF, ...zeilen].join("\n") + "\n";

describe("mitglieder: CSV-Zahlungsabgleich", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("mitglieder_csv_test", { csv: CSV_CONFIG }); });
  after(() => u?.stop());

  /** Mitglied mit Beitrag über `cent` für ein eigenes Jahr; liefert die Rechnungsnummer. */
  let jahrZaehler = 2100;
  async function beitrag(cent: number) {
    const jahr = jahrZaehler++;
    const art = await u.art(undefined, cent);
    const m = await u.mitglied({ artId: art, eintritt: `${jahr}-01-01` });
    assert.equal((await u.api("kassier", "/beitraege", "POST", { jahr })).status, 200);
    const b = (await u.sql("SELECT id, rechnung_nummer FROM mitglieder.beitrag WHERE mitglied_id = $1", [m]))[0];
    return { m, id: String(b.id), nummer: String(b.rechnung_nummer) };
  }
  const stand = async (id: string) => (await u.sql("SELECT status, bezahlt_cent FROM mitglieder.beitrag WHERE id = $1", [id]))[0];

  test("Rechnungsnummer im Verwendungszweck ordnet zu, Komma-Betrag in Cent, Großschreibung egal, volle Zahlung = bezahlt", async () => {
    const b = await beitrag(6050);
    const r = await u.csv("/zahlungen/import", csv(`05.03.2031;60,50;Beitrag ${b.nummer.toLowerCase()} Danke;Max Muster`));
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.neu, 1);
    assert.equal(j.dubletten, 0);
    assert.equal(j.zugeordnet, 1);
    assert.equal(j.ohneZuordnung, 0);
    assert.deepEqual(j.fehler, []);
    assert.deepEqual(await stand(b.id), { status: "bezahlt", bezahlt_cent: 6050 });
    const z = (await u.sql("SELECT datum::text AS d, betrag_cent, auftraggeber, beitrag_id FROM mitglieder.zahlung WHERE beitrag_id = $1", [b.id]))[0];
    assert.deepEqual([z.d, z.betrag_cent, z.auftraggeber], ["2031-03-05", 6050, "Max Muster"]);
  });

  test("Teilzahlung erhöht bezahlt_cent, Beitrag bleibt offen; Rest macht ihn bezahlt; Cent-Randfälle (0,07, 1,5)", async () => {
    const b = await beitrag(1000);
    await u.csv("/zahlungen/import", csv(`01.04.2031;0,07;${b.nummer};A`, `02.04.2031;1,5;${b.nummer};B`));
    assert.deepEqual(await stand(b.id), { status: "offen", bezahlt_cent: 157 });
    await u.csv("/zahlungen/import", csv(`03.04.2031;8,43;${b.nummer};C`));
    assert.deepEqual(await stand(b.id), { status: "bezahlt", bezahlt_cent: 1000 });
  });

  test("Dubletten: zweiter Import derselben Datei legt nichts doppelt an und bucht nicht doppelt", async () => {
    const b = await beitrag(5000);
    const datei = csv(`10.05.2031;20,00;${b.nummer};Dora`, "10.05.2031;3,30;Spende ohne Nummer;Spender");
    const a = await (await u.csv("/zahlungen/import", datei)).json();
    assert.deepEqual([a.neu, a.dubletten, a.zugeordnet, a.ohneZuordnung], [2, 0, 1, 1]);
    const z = await (await u.csv("/zahlungen/import", datei)).json();
    assert.deepEqual([z.neu, z.dubletten, z.zugeordnet, z.ohneZuordnung], [0, 2, 0, 0]);
    assert.deepEqual(await stand(b.id), { status: "offen", bezahlt_cent: 2000 });
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM mitglieder.zahlung WHERE verwendungszweck LIKE $1", [`%${b.nummer}%`]))[0].n, 1);
  });

  test("zwei gleiche Zeilen in einer Datei sind zwei Zahlungen (laufende Nr.), beim Wiederholen beide Dubletten", async () => {
    const zeile = "12.06.2031;4,00;Kaffeekasse;Kai";
    const a = await (await u.csv("/zahlungen/import", csv(zeile, zeile))).json();
    assert.deepEqual([a.neu, a.dubletten], [2, 0]);
    const z = await (await u.csv("/zahlungen/import", csv(zeile, zeile))).json();
    assert.deepEqual([z.neu, z.dubletten], [0, 2]);
  });

  test("ohne passende Nummer: Zahlung ohne Beitrag, erscheint in /zahlungen?offen=1; bezahlter Beitrag wird nicht noch einmal belastet", async () => {
    const b = await beitrag(3000);
    await u.csv("/zahlungen/import", csv(`01.07.2031;30,00;${b.nummer};Voll`));
    const j = await (await u.csv("/zahlungen/import", csv(`02.07.2031;30,00;${b.nummer} nochmal;Doppelt`, "03.07.2031;9,99;Unbekannt RE-9999-99999;Wer"))).json();
    assert.equal(j.ohneZuordnung, 2, "Nummer eines bezahlten Beitrags und unbekannte Nummer bleiben ohne Zuordnung");
    assert.deepEqual(await stand(b.id), { status: "bezahlt", bezahlt_cent: 3000 });
    const l = await u.api("kassier", "/zahlungen?offen=1");
    assert.equal(l.status, 200);
    const text = JSON.stringify(await l.json());
    assert.match(text, /Unbekannt RE-9999-99999/);
    assert.match(text, /999/);
    assert.doesNotMatch(text, /Voll/, "zugeordnete Zahlung gehört nicht in die Liste");
    const liste = JSON.parse(text);
    for (const z of Array.isArray(liste) ? liste : (liste.zahlungen ?? liste.items ?? [])) {
      const bid = z.beitrag_id ?? z.beitragId ?? null;
      assert.equal(bid, null, `Eintrag mit Beitrag in offen=1: ${JSON.stringify(z)}`);
    }
    assert.ok([401, 403].includes((await u.api("anna", "/zahlungen?offen=1")).status));
  });

  test("kaputte Zeilen landen in fehler mit Zeilennummer und Grund, gute Zeilen laufen durch", async () => {
    const j = await (await u.csv("/zahlungen/import", csv("15.08.2031;1,00;Gut Eins;G", "kein-datum;2,00;Schlecht;S", "16.08.2031;abc;Schlecht2;S", "17.08.2031;3,00;Gut Zwei;G"))).json();
    assert.equal(j.neu, 2);
    assert.equal(j.fehler.length, 2);
    for (const f of j.fehler) assert.ok(typeof f.zeile === "number" && typeof f.grund === "string" && f.grund.length > 0);
    assert.deepEqual(j.fehler.map((f: any) => f.zeile).sort(), [3, 4].map((n) => n).sort(), "Zeilennummer zählt die Kopfzeile als 1");
  });

  test("nur Kassier (mitglieder.kasse) darf importieren", async () => {
    assert.ok([401, 403].includes((await u.csv("/zahlungen/import", csv("01.01.2031;1,00;x;y"), "obmann")).status));
    assert.ok([401, 403].includes((await u.csv("/zahlungen/import", csv("01.01.2031;1,00;x;y"), "anna")).status));
  });

  test("über 2 MB wird abgelehnt", async () => {
    const r = await u.csv("/zahlungen/import", csv(...Array.from({ length: 70_000 }, (_, i) => `01.01.2031;1,00;${"x".repeat(30)}${i};Y`)));
    assert.equal(r.status, 413);
  });
});

describe("mitglieder: CSV ohne Config", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("mitglieder_csv0_test", {}); });
  after(() => u?.stop());

  test("Import ohne csv-Config: klare Fehlermeldung, nichts gespeichert", async () => {
    const r = await u.csv("/zahlungen/import", csv("01.01.2031;1,00;x;y"));
    assert.ok(r.status >= 400 && r.status < 500, `Status ${r.status}`);
    assert.match(JSON.stringify(await r.json()), /CSV-Spalten in der Config festlegen/);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM mitglieder.zahlung"))[0].n, 0);
  });
});
