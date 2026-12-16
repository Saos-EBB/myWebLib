import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { pruefeManifest } from "@mylib/kernel";
import { TEST_PG } from "@mylib/kernel/dist/testdb";
import mitglieder from "./index";
import { ANNA, BERT, starte, type Umgebung } from "./mitglieder.test-hilfe";

/** Akzeptanztests F-mitglieder: Manifest live, Lese-Routen für die Kasse, `rechnung_id` im Beitrag. */
describe("mitglieder: Manifest", () => {
  test("gültig, live, Seiten und Admin gesetzt, bedarf gemessen", () => {
    assert.deepEqual(pruefeManifest(mitglieder), []);
    assert.equal(mitglieder.status, "live");
    assert.equal(mitglieder.ui?.seiten, "./ui/seiten");
    assert.equal(mitglieder.ui?.admin, "./ui/admin");
    for (const [k, v] of Object.entries(mitglieder.bedarf ?? {})) assert.notEqual(v, null, `bedarf.${k}`);
    assert.ok(mitglieder.bedarf);
  });
});

describe("mitglieder: Lese-Routen Kasse", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("mitglieder_lesen_test", { sepa: { version: "pain.008.001.08", glaeubigerId: "DE98ZZZ09999999999", glaeubigerName: "Testverein", glaeubigerIban: "DE89370400440532013000", glaeubigerBic: null } }); });
  after(() => u?.stop());

  test("GET /beitraege: nur mit kasse, Namen und Rechnung, Filter jahr und offen", async () => {
    const art = await u.art("Lesen", 5000);
    const m = await u.mitglied({ artId: art, userId: ANNA, vorname: "Lese", nachname: "Rin", eintritt: "2020-01-01" });
    for (const jahr of [2061, 2062]) assert.equal((await u.api("kassier", "/beitraege", "POST", { jahr })).status, 200);
    assert.equal((await u.api(null, "/beitraege")).status, 401);
    assert.equal((await u.api("obmann", "/beitraege")).status, 403);
    assert.equal((await u.api("anna", "/beitraege")).status, 403);
    const alle = await (await u.api("kassier", "/beitraege")).json() as any[];
    const meine = alle.filter((b) => b.mitglied_id === m);
    assert.equal(meine.length, 2);
    assert.equal(meine[0].vorname, "Lese");
    assert.equal(meine[0].nachname, "Rin");
    assert.match(meine[0].rechnung_nummer, /^RE-/);
    assert.ok(meine[0].rechnung_id);
    assert.ok(meine[0].faellig);
    await u.sql("UPDATE mitglieder.beitrag SET status = 'bezahlt', bezahlt_cent = betrag_cent WHERE mitglied_id = $1 AND jahr = 2061", [m]);
    const offen = await (await u.api("kassier", "/beitraege?offen=1")).json() as any[];
    assert.deepEqual(offen.filter((b) => b.mitglied_id === m).map((b) => b.jahr), [2062]);
    const j = await (await u.api("kassier", "/beitraege?jahr=2061")).json() as any[];
    assert.ok(j.length >= 1 && j.every((b) => b.jahr === 2061));
    assert.equal((await u.api("kassier", "/beitraege?jahr=abc")).status, 400);
    assert.equal((await u.api("kassier", "/beitraege?foo=1")).status, 400);
  });

  test("GET /lastschrift: nur mit kasse, neueste zuerst, ohne xml", async () => {
    const art = await u.art("Lastschr", 4000);
    const m = await u.mitglied({ artId: art, eintritt: "2020-01-01" });
    await u.api("kassier", `/${m}/mandate`, "POST", { mandatsId: "MND-LESEN-1", kontoinhaber: "Anna Muster", iban: "AT611904300234573201", unterschriebenAm: "2030-12-01" });
    await u.api("kassier", "/beitraege", "POST", { jahr: 2063 });
    assert.equal((await u.api("kassier", "/lastschrift", "POST", { einzugAm: "2063-03-05" })).status, 201);
    await u.api("kassier", "/beitraege", "POST", { jahr: 2064 });
    assert.equal((await u.api("kassier", "/lastschrift", "POST", { einzugAm: "2064-03-05" })).status, 201);
    assert.equal((await u.api(null, "/lastschrift")).status, 401);
    assert.equal((await u.api("obmann", "/lastschrift")).status, 403);
    const l = await (await u.api("kassier", "/lastschrift")).json() as any[];
    assert.ok(l.length >= 2);
    assert.ok(l.every((x) => !("xml" in x)));
    for (const k of ["id", "msg_id", "einzug_am", "anzahl", "summe_cent", "erstellt"]) assert.ok(k in l[0], k);
    assert.ok(l[0].erstellt >= l[1].erstellt);
    assert.equal((await u.api("kassier", `/lastschrift/${l[0].id}/xml`)).status, 200, "Route /:id/xml bleibt");
  });

  test("rechnung_id steht im Beitrag bei /ich, /:id und Export", async () => {
    const art = await u.art("RechId", 3000);
    const m = await u.mitglied({ artId: art, userId: BERT, eintritt: "2020-01-01" });
    await u.api("kassier", "/beitraege", "POST", { jahr: 2065 });
    const id = [...u.fake.rechnungen.entries()].find(([k]) => k === `mitglieder/${m}-2065`)![1].id;
    const ich = await (await u.api("bert", "/ich")).json() as any;
    assert.equal(ich.beitraege.find((b: any) => b.jahr === 2065).rechnung_id, id);
    const voll = await (await u.api("obmann", `/${m}`)).json() as any;
    assert.equal(voll.beitraege.find((b: any) => b.jahr === 2065).rechnung_id, id);
    const ex = await (await u.api("obmann", `/${m}/export`)).json() as any;
    assert.equal(ex.beitraege.find((b: any) => b.jahr === 2065).rechnung_id, id);
    const kex = await mitglieder.export!(BERT, u.ctx as any) as any;
    assert.equal(kex.beitraege.find((b: any) => b.jahr === 2065).rechnung_id, id);
  });
});
