import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { TEST_PG } from "@mylib/kernel/dist/testdb";
import { ANNA, heute, plusTage, starte, type Umgebung } from "./mitglieder.test-hilfe";

/** Akzeptanztests A4, Teil 2: Beitragsrechnungen (Port rechnungen.offen_anlegen als Fake) und Mahnungen. */
const JAHR = 2031;
describe("mitglieder: Beiträge und Mahnungen", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("mitglieder_beitrag_test", { mahnstufen: [{ tageNachFaellig: 14 }, { tageNachFaellig: 30 }] }); });
  after(() => u?.stop());

  const jahrVon = new Map<string, number>();
  const beitraege = async (m: string) => u.sql("SELECT * FROM mitglieder.beitrag WHERE mitglied_id = $1" + (jahrVon.has(m) ? ` AND jahr = ${jahrVon.get(m)}` : ""), [m]);
  const setze = (m: string, sql: string, extra: unknown[] = []) => u.sql(`UPDATE mitglieder.beitrag SET ${sql} WHERE mitglied_id = $1 AND jahr = ${jahrVon.get(m)}`, [m, ...extra]);
  let jahrZaehler = 2040;
  const mahnMails = async (an: string) => u.sql("SELECT schluessel FROM kernel.mail_outbox WHERE modul = 'mitglieder' AND vorlage = 'mahnung' AND an = $1", [an]);
  const gemahnt = async (m: string) => u.sql("SELECT ziel, details::text AS d FROM kernel.audit WHERE modul = 'mitglieder' AND aktion = 'gemahnt' AND (ziel LIKE $1 OR details::text LIKE $2)", [`%${m}%`, `%${m}%`]);

  test("Beiträge erzeugen: Rechnung über den Port (quelle, quelleId, Position aus der Mitgliedsart), Beitrag offen", async () => {
    const art = await u.art("Fördernd", 12000);
    const m = await u.mitglied({ userId: ANNA, vorname: "Rechna", email: "rechna@example.at", artId: art, eintritt: "2025-06-01" });
    const r = await u.api("kassier", "/beitraege", "POST", { jahr: JAHR });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.ok(j.angelegt >= 1);
    const auf = u.fake.aufrufe.filter((a) => a.quelleId === `${m}-${JAHR}`);
    assert.equal(auf.length, 1);
    assert.equal(auf[0]!.quelle, "mitglieder");
    assert.equal(auf[0]!.userId, ANNA);
    assert.equal(auf[0]!.empfaenger.email, "rechna@example.at");
    assert.equal(auf[0]!.positionen.reduce((s, p) => s + p.menge * p.einzelBruttoCent, 0), 12000);
    const b = await beitraege(m);
    assert.equal(b.length, 1);
    assert.equal(b[0].jahr, JAHR);
    assert.equal(b[0].betrag_cent, 12000);
    assert.equal(b[0].status, "offen");
    assert.equal(b[0].bezahlt_cent, 0);
    assert.equal(b[0].mahnstufe, 0);
    assert.match(b[0].rechnung_nummer, /^RE-/);
    assert.ok(b[0].faellig);
  });

  test("zweimal erzeugen: keine zweite Rechnung, kein zweiter Beitrag, vorhanden zählt", async () => {
    const m = await u.mitglied({ eintritt: "2024-01-01" });
    const erst = await (await u.api("kassier", "/beitraege", "POST", { jahr: JAHR })).json();
    const rechnungenVorher = u.fake.rechnungen.size;
    const beitraegeVorher = (await u.sql("SELECT count(*)::int AS n FROM mitglieder.beitrag"))[0].n;
    const zweit = await (await u.api("kassier", "/beitraege", "POST", { jahr: JAHR })).json();
    assert.equal(zweit.angelegt, 0);
    assert.equal(zweit.vorhanden, erst.angelegt + erst.vorhanden);
    assert.equal(u.fake.rechnungen.size, rechnungenVorher);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM mitglieder.beitrag"))[0].n, beitraegeVorher);
    assert.equal((await beitraege(m)).length, 1);
  });

  test("nur Mitglieder, die im Jahr Mitglied sind: späterer Eintritt und früherer Austritt bekommen nichts", async () => {
    const jahr = 2032;
    const dabei = await u.mitglied({ eintritt: `${jahr}-12-31` });
    const austrittImJahr = await u.mitglied({ eintritt: "2020-01-01", austritt: `${jahr}-01-01` });
    const spaeter = await u.mitglied({ eintritt: `${jahr + 1}-01-01` });
    const vorher = await u.mitglied({ eintritt: "2020-01-01", austritt: `${jahr - 1}-12-31` });
    assert.equal((await u.api("kassier", "/beitraege", "POST", { jahr })).status, 200);
    assert.equal((await beitraege(dabei)).length, 1);
    assert.equal((await beitraege(austrittImJahr)).length, 1);
    assert.equal((await beitraege(spaeter)).length, 0);
    assert.equal((await beitraege(vorher)).length, 0);
  });

  /** Beitrag mit Rechnung für ein neues Mitglied, Fälligkeit `tage` Tage vor heute. */
  async function offenerBeitrag(tageUeberfaellig: number, email: string | null = "mahn@example.at") {
    const jahr = jahrZaehler++;
    const m = await u.mitglied({ email, eintritt: `${jahr}-01-01` });
    assert.equal((await u.api("kassier", "/beitraege", "POST", { jahr })).status, 200);
    jahrVon.set(m, jahr);
    await setze(m, "faellig = $2", [plusTage(heute(), -tageUeberfaellig)]);
    return m;
  }

  test("Mahnung nur bei offenem Beitrag: bezahlter wird nicht gemahnt, offener schon (Mail + Audit gemahnt)", async () => {
    const offen = await offenerBeitrag(20, "offen@example.at");
    const bezahlt = await offenerBeitrag(20, "bezahlt@example.at");
    await setze(bezahlt, "status = 'bezahlt', bezahlt_cent = betrag_cent");
    await u.job("mahnen");
    assert.equal((await mahnMails("offen@example.at")).length, 1);
    assert.equal((await mahnMails("bezahlt@example.at")).length, 0);
    assert.equal((await beitraege(offen))[0].mahnstufe, 1);
    assert.notEqual((await beitraege(offen))[0].gemahnt_am, null);
    assert.equal((await beitraege(bezahlt))[0].mahnstufe, 0);
    assert.equal((await gemahnt(offen)).length, 1);
    assert.equal((await gemahnt(bezahlt)).length, 0);
  });

  test("Stufen nach Config: vor Ablauf keine Mahnung, jede Stufe nur einmal, Job wiederholbar", async () => {
    const frueh = await offenerBeitrag(13, "frueh@example.at");
    const m = await offenerBeitrag(14, "stufen@example.at");
    await u.job("mahnen");
    assert.equal((await mahnMails("frueh@example.at")).length, 0, "13 Tage < 14");
    assert.equal((await beitraege(frueh))[0].mahnstufe, 0);
    assert.equal((await mahnMails("stufen@example.at")).length, 1, "genau am Stichtag 14");
    await u.job("mahnen");
    await u.job("mahnen");
    assert.equal((await mahnMails("stufen@example.at")).length, 1, "Stufe 1 nur einmal");
    await setze(m, "faellig = $2", [plusTage(heute(), -30)]);
    await u.job("mahnen");
    assert.equal((await mahnMails("stufen@example.at")).length, 2, "Stufe 2 kommt dazu");
    assert.equal((await beitraege(m))[0].mahnstufe, 2);
    await u.job("mahnen");
    await u.job("mahnen");
    assert.equal((await mahnMails("stufen@example.at")).length, 2, "Stufe 2 nur einmal, keine Stufe 3");
    assert.equal((await gemahnt(m)).length, 2);
    await setze(frueh, "faellig = $2", [plusTage(heute(), -14)]);
    await u.job("mahnen");
    assert.equal((await mahnMails("frueh@example.at")).length, 1, "einen Tag später fällig für Stufe 1");
  });

  test("Mitglied ohne Mail wird trotzdem gezählt, es geht nur keine Mail raus", async () => {
    const m = await offenerBeitrag(40, null);
    await u.job("mahnen");
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM kernel.mail_outbox WHERE modul = 'mitglieder' AND vorlage = 'mahnung' AND daten::text LIKE $1", [`%${m}%`]))[0].n, 0);
    assert.ok((await beitraege(m))[0].mahnstufe >= 1);
  });
});

describe("mitglieder: ohne Mahnstufen in der Config (Standard [])", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("mitglieder_mahn0_test", {}); });
  after(() => u?.stop());

  test("keine Mahnung, egal wie überfällig", async () => {
    await u.mitglied({ email: "nie@example.at", eintritt: "2031-01-01" });
    assert.equal((await u.api("kassier", "/beitraege", "POST", { jahr: 2031 })).status, 200);
    await u.sql("UPDATE mitglieder.beitrag SET faellig = $1", [plusTage(heute(), -400)]);
    await u.job("mahnen");
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM kernel.mail_outbox WHERE vorlage = 'mahnung'"))[0].n, 0);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM kernel.audit WHERE aktion = 'gemahnt'"))[0].n, 0);
  });
});
