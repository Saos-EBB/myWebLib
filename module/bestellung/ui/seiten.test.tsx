import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiFehler, type Api } from "@mylib/web";
import { admin, DetailSeite, RechnungsVerweise, ListeSeite, markiereVersendet, RabatteSeite, zuCent, type Detail, type Liste, type Rabatt } from "./admin";
import {
  bestelle, fehlerText, fuegeHinzu, geld, holeSchluessel, KasseSeite, kasseBody, leseKorb, nehmeToken, parseHinzu, schreibeKorb, seiten, setzeMenge, StatusSeite, WarenkorbSeite,
  type KasseDaten, type KorbPosition, type Speicher, type StatusAnsicht, type Vorschau,
} from "./seiten";

const P = "11111111-1111-4111-8111-111111111111";
const V = "22222222-2222-4222-8222-222222222222";
const ID = "33333333-3333-4333-8333-333333333333";
const TOKEN = `${ID}.20000.${"A".repeat(43)}`;

function speicher(start: Record<string, string> = {}): Speicher & { daten: Record<string, string> } {
  const daten = { ...start };
  return { daten, getItem: (k) => daten[k] ?? null, setItem: (k, v) => { daten[k] = v; }, removeItem: (k) => { delete daten[k]; } };
}
/** Fake-Api: zählt Aufrufe, antwortet mit `wert` oder wirft den Fehler. */
function fake(wert: unknown | ApiFehler) {
  const aufrufe: { pfad: string; a: any }[] = [];
  const api = (async (pfad: string, a?: unknown) => {
    aufrufe.push({ pfad, a });
    if (wert instanceof ApiFehler) throw wert;
    return wert;
  }) as unknown as Api;
  return { api, aufrufe };
}
const fehler = (status: number, code: string, details?: unknown) => new ApiFehler(code as never, status, "x", details);

const vorschau: Vorschau = {
  waehrung: "EUR", warenwertCent: 2499, rabattCent: 249, rabattFehler: null, versandCent: 490, gesamtCent: 2740,
  versandarten: [{ id: "post", name: "Post <b>", preisCent: 490 }, { id: "abholung", name: "Abholung", preisCent: 0 }],
  positionen: [
    { produktId: P, variantenId: null, titel: "Tasse <i>blau</i>", variantenLabel: null, menge: 2, einzelpreisCent: 1000, summeCent: 2000 },
    { produktId: V, variantenId: P, titel: "Kanne", variantenLabel: "groß", menge: 1, einzelpreisCent: 499, summeCent: 499 },
  ],
};
const korb: KorbPosition[] = [{ produktId: P, variantenId: null, menge: 2 }, { produktId: V, variantenId: P, menge: 1 }];

describe("bestellung: Warenkorb im Browser", () => {
  test("Zugang: öffentliche Seiten, Admin mit Recht, feste Pfade vor :id", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.oeffentlich === true]), [["/bestellung/warenkorb", true], ["/bestellung/kasse", true], ["/bestellung/status", true]]);
    assert.deepEqual(admin.map((s) => [s.pfad, s.recht]), [["/admin/bestellung", "bestellung.verwalten"], ["/admin/bestellung/rabatte", "bestellung.rabatte"], ["/admin/bestellung/:id", "bestellung.verwalten"]]);
  });

  test("Speichern und Lesen; Kaputtes wird verworfen", () => {
    const s = speicher();
    schreibeKorb(s, korb);
    assert.deepEqual(leseKorb(s), korb);
    schreibeKorb(s, []);
    assert.deepEqual(leseKorb(s), []);
    assert.equal(Object.keys(s.daten).length, 0);
    for (const kaputt of ["{", "42", JSON.stringify([{ produktId: "x", variantenId: null, menge: 1 }]), JSON.stringify([{ produktId: P, variantenId: null, menge: 0 }]), JSON.stringify([{ produktId: P, variantenId: null, menge: 100 }]), JSON.stringify([{ produktId: P, variantenId: "x", menge: 1 }])]) {
      assert.deepEqual(leseKorb(speicher({ "mylib-bestellung-korb": kaputt })), [], kaputt);
    }
    assert.deepEqual(leseKorb(null), []);
  });

  test("?hinzu=<produkt>[.<variante>]: nur gültige UUIDs, Menge steigt, höchstens 99", () => {
    assert.deepEqual(parseHinzu(`?hinzu=${P}`), { produktId: P, variantenId: null, menge: 1 });
    assert.deepEqual(parseHinzu(`?hinzu=${P}.${V}`), { produktId: P, variantenId: V, menge: 1 });
    for (const s of ["", "?hinzu=", "?hinzu=x", `?hinzu=${P}.x`, `?hinzu=${P}.${V}.${V}`, "?hinzu=<script>"]) assert.equal(parseHinzu(s), null, s);
    assert.deepEqual(fuegeHinzu([], { produktId: P, variantenId: null, menge: 1 }), [{ produktId: P, variantenId: null, menge: 1 }]);
    assert.equal(fuegeHinzu(korb, { produktId: P, variantenId: null, menge: 1 })[0]!.menge, 3);
    assert.equal(fuegeHinzu([{ produktId: P, variantenId: null, menge: 99 }], { produktId: P, variantenId: null, menge: 1 })[0]!.menge, 99);
  });

  test("Menge ändern: begrenzt auf 1 bis 99, unter 1 entfernt", () => {
    assert.equal(setzeMenge(korb, 0, 5)[0]!.menge, 5);
    assert.equal(setzeMenge(korb, 0, 500)[0]!.menge, 99);
    assert.equal(setzeMenge(korb, 0, 2.7)[0]!.menge, 2);
    assert.deepEqual(setzeMenge(korb, 0, 0).map((p) => p.produktId), [V]);
    assert.deepEqual(setzeMenge(korb, 1, Number.NaN).map((p) => p.produktId), [P]);
  });

  test("Geld in Euro mit Komma", () => {
    assert.match(geld(1250, "EUR"), /12,50/);
    assert.match(geld(5, "EUR"), /0,05/);
  });
});

describe("bestellung: Warenkorb-Seite", () => {
  test("leer: Hinweis; mit Inhalt: Preise nur aus der Vorschau, Titel escapt, Knöpfe", () => {
    assert.match(renderToStaticMarkup(<WarenkorbSeite params={{}} api={fake({}).api} start={{ korb: [] }} />), /Dein Warenkorb ist leer/);
    const h = renderToStaticMarkup(<WarenkorbSeite params={{}} api={fake({}).api} start={{ korb, vorschau }} />);
    assert.match(h, /Tasse &lt;i&gt;blau&lt;\/i&gt;/);
    assert.doesNotMatch(h, /<i>/);
    assert.match(h, /Kanne \(groß\)/);
    assert.match(h, /20,00/);
    assert.match(h, /href="\/bestellung\/kasse"/);
    assert.equal((h.match(/>Entfernen</g) ?? []).length, 2);
    assert.match(h, /type="number"[^>]*value="2"|value="2"[^>]*type="number"/);
  });

  test("Ohne Vorschau lädt die Seite (aria-busy), kein Request beim Rendern", () => {
    const { api, aufrufe } = fake({});
    const s = speicher({ "mylib-bestellung-korb": JSON.stringify(korb) });
    const h = renderToStaticMarkup(<WarenkorbSeite params={{}} api={api} speicher={s} suche="" />);
    assert.match(h, /aria-busy="true"/);
    assert.equal(aufrufe.length, 0);
  });

  test("?hinzu legt eine Position in den Speicher", () => {
    const s = speicher();
    renderToStaticMarkup(<WarenkorbSeite params={{}} api={fake({}).api} speicher={s} suche={`?hinzu=${P}.${V}`} />);
    assert.deepEqual(leseKorb(s), [{ produktId: P, variantenId: V, menge: 1 }]);
  });
});

describe("bestellung: Kasse", () => {
  const daten: KasseDaten = { versandart: "post", rabattcode: " ", name: " Anna ", email: "a@example.at", telefon: "", lieferadresse: "Weg 1", rechnungsadresse: "", notiz: "" };

  test("Kasse zeigt den Gesamtpreis, den Bestellknopf und die Versandarten; Namen escapt", () => {
    const h = renderToStaticMarkup(<KasseSeite params={{}} api={fake({}).api} start={{ korb, vorschau }} />);
    assert.match(h, /27,40/);
    assert.match(h, /Zahlungspflichtig bestellen/);
    assert.match(h, /Post &lt;b&gt;/);
    assert.doesNotMatch(h, /<b>/);
    assert.match(h, /Rabatt/);
    assert.match(renderToStaticMarkup(<KasseSeite params={{}} api={fake({}).api} start={{ korb: [] }} />), /Warenkorb ist leer/);
  });

  test("Body: leere optionale Felder entfallen, Text getrimmt, nie ein Preis", () => {
    const b = kasseBody(korb, daten);
    assert.equal(b.name, "Anna");
    assert.equal(b.rabattcode, undefined);
    assert.equal(b.telefon, undefined);
    assert.ok(!("preisCent" in b));
    assert.deepEqual(b.positionen, korb);
  });

  test("Schlüssel je Kassenvorgang: gleicher Inhalt = gleicher Schlüssel, geänderter Inhalt = neuer", () => {
    const s = speicher();
    let n = 0;
    const neu = () => `schluessel-${++n}`;
    assert.equal(holeSchluessel(s, "a", neu), "schluessel-1");
    assert.equal(holeSchluessel(s, "a", neu), "schluessel-1");
    assert.equal(holeSchluessel(s, "b", neu), "schluessel-2");
    assert.equal(holeSchluessel(null, "a", neu), "schluessel-3");
    assert.equal(holeSchluessel(speicher({ "mylib-bestellung-kasse": "{kaputt" }), "a", neu), "schluessel-4");
  });

  test("Bestellen: POST mit Idempotency-Key; Erfolg merkt den Link und vergisst den Schlüssel", async () => {
    const { api, aufrufe } = fake({ id: ID, link: `/bestellung/status?token=${TOKEN}`, zahlungUrl: "/zahlung/fake/x" });
    const s = speicher();
    const r = await bestelle(api, korb, daten, s, () => "schluessel-fest");
    assert.deepEqual(r, { art: "ok", zahlungUrl: "/zahlung/fake/x", link: `/bestellung/status?token=${TOKEN}` });
    assert.equal(aufrufe[0]!.pfad, "/api/bestellung/checkout");
    assert.equal(aufrufe[0]!.a.headers["Idempotency-Key"], "schluessel-fest");
    assert.equal(s.daten["mylib-bestellung-link"], `/bestellung/status?token=${TOKEN}`);
    assert.equal(s.daten["mylib-bestellung-kasse"], undefined);
  });

  test("Bestellen: 503 behält Link und Schlüssel (nochmal senden startet nur die Zahlung), 409 und 401 mit Text", async () => {
    const s = speicher();
    const drei = fake(fehler(503, "ueberlastet", { id: ID, link: `/bestellung/status?token=${TOKEN}` }));
    const r = await bestelle(drei.api, korb, daten, s, () => "schluessel-fest");
    assert.equal(r.art, "zahlung");
    assert.equal(JSON.parse(s.daten["mylib-bestellung-kasse"]!).key, "schluessel-fest");
    const r2 = await bestelle(drei.api, korb, daten, s, () => "anderer");
    assert.equal(drei.aufrufe[1]!.a.headers["Idempotency-Key"], "schluessel-fest");
    assert.equal(r2.art, "zahlung");
    const rabatt = await bestelle(fake(fehler(409, "konflikt", { grund: "rabatt", rabattFehler: "abgelaufen" })).api, korb, daten, speicher());
    assert.deepEqual(rabatt, { art: "fehler", text: "Der Rabattcode ist abgelaufen." });
    assert.match(fehlerText(fehler(401, "nicht_angemeldet")), /melde dich an/);
    assert.match(fehlerText(fehler(409, "konflikt", { grund: "nicht_verfuegbar", index: 0 })), /nicht mehr verfügbar/);
    assert.match(fehlerText(fehler(409, "konflikt", { grund: "nicht_lieferbar", index: 0 })), /Menge/);
    assert.match(fehlerText(fehler(409, "konflikt", { grund: "nicht_eingerichtet" })), /noch nicht freigeschaltet/);
    assert.match(fehlerText(new Error("Interna: SELECT * FROM")), /später/);
    assert.ok(!fehlerText(new Error("Interna: SELECT")).includes("SELECT"));
  });
});

describe("bestellung: Status-Seite", () => {
  const b: StatusAnsicht = {
    id: ID, status: "offen", erstellt: "2027-04-05T07:00:00.000Z", waehrung: "EUR", warenwertCent: 2000, rabattCent: 0, versandCent: 490, gesamtCent: 2490, erstattetCent: 0,
    versandartName: "Post", name: "Anna <b>", lieferadresse: "Weg 1", sendungsnummer: null,
    positionen: [{ titel: "Tasse", variantenLabel: null, menge: 2, einzelpreisCent: 1000, rabattCent: 0, summeCent: 2000 }],
  };

  test("Token aus der Adresse: nur die Form mit Signaturlänge zählt", () => {
    assert.equal(nehmeToken(`?token=${TOKEN}&x=1`), TOKEN);
    for (const s of ["", "?token=kurz", `?token=${TOKEN}x`, `?x=${TOKEN}`, "?token=%3Cscript%3E"]) assert.equal(nehmeToken(s), null, s);
  });

  test("offen: Status, Positionen, Gesamt, Knopf Jetzt bezahlen; Name escapt; kein Request beim Rendern", () => {
    const { api, aufrufe } = fake({});
    const h = renderToStaticMarkup(<StatusSeite params={{}} api={api} start={b} suche={`?token=${TOKEN}`} />);
    assert.match(h, /Wartet auf Zahlung/);
    assert.match(h, /2 × Tasse/);
    assert.match(h, /24,90/);
    assert.match(h, />Jetzt bezahlen</);
    assert.match(h, /Anna &lt;b&gt;/);
    assert.doesNotMatch(h, /<b>/);
    assert.equal(aufrufe.length, 0);
  });

  test("bezahlt und versendet: kein Bezahlknopf, Sendungsnummer sichtbar", () => {
    const h = renderToStaticMarkup(<StatusSeite params={{}} api={fake({}).api} start={{ ...b, status: "versendet", sendungsnummer: "AT123" }} suche={`?token=${TOKEN}`} />);
    assert.doesNotMatch(h, /Jetzt bezahlen/);
    assert.match(h, /AT123/);
    assert.match(h, /Versendet/);
  });

  test("Problem melden: Link zu /reklamation mit demselben Token nur bei bezahlt/versendet und aktivem Modul reklamation", () => {
    const h = (status: string, mitReklamation?: boolean) => renderToStaticMarkup(<StatusSeite params={{}} api={fake({}).api} start={{ ...b, status }} suche={`?token=${TOKEN}`} mitReklamation={mitReklamation} />);
    for (const status of ["bezahlt", "versendet"]) {
      assert.match(h(status, true), new RegExp(`href="/reklamation\\?token=${TOKEN.replace(/\./g, "\\.")}"[^>]*>Problem melden<`));
      assert.doesNotMatch(h(status, false), /Problem melden/);
      assert.doesNotMatch(h(status), /Problem melden/, "ohne Wissen über das Modul kein Link");
    }
    for (const status of ["offen", "verfallen", "erstattet"]) assert.doesNotMatch(h(status, true), /Problem melden/, status);
  });

  test("ohne Token Meldung; mit Token aus der Sitzung (Rückkehr von der Zahlung) lädt die Seite", () => {
    assert.match(renderToStaticMarkup(<StatusSeite params={{}} api={fake({}).api} suche="" session={null} />), /unvollständig/);
    const s = speicher({ "mylib-bestellung-link": `/bestellung/status?token=${TOKEN}` });
    assert.match(renderToStaticMarkup(<StatusSeite params={{}} api={fake({}).api} suche="" session={s} />), /aria-busy="true"/);
  });
});

describe("bestellung: Verwaltung", () => {
  const liste: Liste = {
    weiter: "abc",
    bestellungen: [{ id: ID, status: "bezahlt", erstellt: "2027-04-05T07:00:00.000Z", name: "Anna <b>", gesamtCent: 2490, waehrung: "EUR", anzahlPositionen: 2 }],
  };
  const detail = (status: string): Detail => ({
    id: ID, status, erstellt: "2027-04-05T07:00:00.000Z", waehrung: "EUR", name: "Anna <b>", email: "a@example.at", telefon: null, lieferadresse: "Weg 1", rechnungsadresse: null, notiz: null,
    versandartName: "Post", sendungsnummer: null, warenwertCent: 2000, rabattCent: 100, rabattCode: "SOMMER", versandCent: 490, gesamtCent: 2390, erstattetCent: 0, zahlungId: null,
    bezahltAm: null, versendetAm: null, gesperrt: false, positionen: [{ titel: "Tasse", variantenLabel: null, menge: 2, einzelpreisCent: 1000, summeCent: 2000 }],
    erstattungen: [{ id: P, betragCent: 100, zeit: "2027-04-06T07:00:00.000Z" }],
  });
  const rabatt = (o: Partial<Rabatt> = {}): Rabatt => ({ id: P, code: "SOMMER", prozent: 10, betragCent: null, mindestwertCent: 1500, maxNutzungen: 5, gueltigBis: null, aktiv: true, genutzt: 2, ...o });

  test("Liste: Namen escapt, Link zum Detail, Weiter nur mit Cursor, Filter", () => {
    const h = renderToStaticMarkup(<ListeSeite params={{}} api={fake({}).api} start={liste} />);
    assert.match(h, /Anna &lt;b&gt;/);
    assert.doesNotMatch(h, /<b>/);
    assert.match(h, new RegExp(`href="/admin/bestellung/${ID}"`));
    assert.match(h, />Weiter</);
    assert.match(h, /24,90/);
    assert.match(h, /<option value="versendet">/);
    assert.doesNotMatch(renderToStaticMarkup(<ListeSeite params={{}} api={fake({}).api} start={{ bestellungen: [], weiter: null }} />), />Weiter</);
    assert.match(renderToStaticMarkup(<ListeSeite params={{}} api={fake({}).api} start={{ bestellungen: [], weiter: null }} />), /Keine Bestellungen/);
  });

  test("Detail: Versand-Knopf nur bei bezahlt, Rabatt und Erstattung sichtbar, Kontakt escapt", () => {
    const h = renderToStaticMarkup(<DetailSeite params={{ id: ID }} api={fake({}).api} start={detail("bezahlt")} />);
    assert.match(h, /<button[^>]*>Versendet<\/button>/);
    assert.match(h, /Rabatt SOMMER/);
    assert.match(h, /Erstattung/);
    assert.match(h, /Anna &lt;b&gt;/);
    for (const s of ["offen", "versendet", "erstattet"]) assert.doesNotMatch(renderToStaticMarkup(<DetailSeite params={{ id: ID }} api={fake({}).api} start={detail(s)} />), /<button/, s);
  });

  test("Rechnungs-Verweise (U-s3): ohne Router und ohne Recht nichts; mit Recht Aufruf mit quelle und quelleId", () => {
    const h = renderToStaticMarkup(<DetailSeite params={{ id: ID }} api={fake({}).api} start={detail("bezahlt")} />);
    assert.doesNotMatch(h, /bestellung-dokumente/, "ohne Router keine Verweise");
    const router = { zugang: { value: { angemeldet: true, rechte: [] }, subscribe: () => () => {} } } as never;
    const f = fake({ rechnungen: [] });
    assert.equal(renderToStaticMarkup(<RechnungsVerweise api={f.api} router={router} id={ID} />), "");
    assert.deepEqual(f.aufrufe, [], "ohne Recht kein Aufruf");
  });

  test("Versand: POST an /:id/versendet, 409 als Text", async () => {
    const ok = fake({ ok: true });
    assert.deepEqual(await markiereVersendet(ok.api, ID, " AT1 "), { ok: true });
    assert.deepEqual(ok.aufrufe, [{ pfad: `/api/bestellung/${ID}/versendet`, a: { methode: "POST", body: { sendungsnummer: "AT1" } } }]);
    assert.deepEqual(fake({}).aufrufe, []);
    const leer = fake({ ok: true });
    await markiereVersendet(leer.api, ID, "  ");
    assert.deepEqual(leer.aufrufe[0]!.a.body, {});
    const r = await markiereVersendet(fake(fehler(409, "konflikt")).api, ID, "");
    assert.equal(r.ok, false);
  });

  test("Rabatte: Liste mit Nutzung, Formular, Knopf je Status; Beträge in Euro", () => {
    const h = renderToStaticMarkup(<RabatteSeite params={{}} api={fake({}).api} start={{ rabatte: [rabatt(), rabatt({ id: V, code: "FIX", prozent: null, betragCent: 500, aktiv: false, maxNutzungen: null })] }} />);
    assert.match(h, /10 %/);
    assert.match(h, /5,00/);
    assert.match(h, /2 \/ 5/);
    assert.match(h, />Deaktivieren</);
    assert.match(h, />Aktivieren</);
    assert.match(h, />Anlegen</);
    assert.match(renderToStaticMarkup(<RabatteSeite params={{}} api={fake({}).api} start={{ rabatte: [] }} />), /Noch keine Rabattcodes/);
    assert.deepEqual(["12,50", "12.5", "7", " 3,99 "].map(zuCent), [1250, 1250, 700, 399]);
    assert.deepEqual(["", "abc", "1,234", "-1"].map(zuCent), [null, null, null, null]);
  });
});
