import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiFehler, type Api } from "@mylib/web";
import { bucheSlot, nehmeToken, tokenAktion, TokenSeite, seiten, tagFenster, zeitAnzeige, BuchenSeite, type Slot } from "./seiten";
import { admin, AdminTermine, markiere, type Eintrag } from "./admin";

const TOKEN = "A".repeat(43);

/** Fake-Api: zählt Aufrufe, antwortet mit `wert` oder wirft den Fehler. */
function fake(wert: unknown | ApiFehler) {
  const aufrufe: { pfad: string; a: unknown }[] = [];
  const api = (async (pfad: string, a?: unknown) => {
    aufrufe.push({ pfad, a });
    if (wert instanceof ApiFehler) throw wert;
    return wert;
  }) as unknown as Api;
  return { api, aufrufe };
}
const fehler = (status: number, code: string) => new ApiFehler(code as never, status, "x");

describe("termine: Seiten", () => {
  test("Pfade und Zugang: alle öffentlich, Admin mit Recht unter /admin/termine", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.oeffentlich === true]), [
      ["/termine", true], ["/termine/storno", true], ["/termine/angebot", true], ["/termine/bestaetigen", true],
    ]);
    assert.deepEqual(admin.map((s) => [s.pfad, s.recht, s.titel]), [["/admin/termine", "termine.verwalten", "Termine"]]);
  });

  test("Link-Seite mit gültigem Token: Knopf, beim Rendern kein Request", () => {
    const { api, aufrufe } = fake({ ok: true });
    const h = renderToStaticMarkup(<TokenSeite zweck="storno" params={{}} api={api} suche={`?token=${TOKEN}`} />);
    assert.match(h, /Termin wirklich stornieren/);
    assert.match(h, /<button[^>]*>Termin stornieren<\/button>/);
    assert.equal(aufrufe.length, 0);
  });

  test("Link-Seite ohne oder mit kaputtem Token: Meldung, kein Knopf", () => {
    const { api, aufrufe } = fake({ ok: true });
    for (const suche of ["", "?token=kurz", `?token=${TOKEN}x`, `?x=${TOKEN}`]) {
      const h = renderToStaticMarkup(<TokenSeite zweck="angebot" params={{}} api={api} suche={suche} />);
      assert.match(h, /role="alert"/, suche);
      assert.doesNotMatch(h, /<button/, suche);
    }
    assert.equal(aufrufe.length, 0);
    assert.equal(nehmeToken(`?token=${TOKEN}&x=1`), TOKEN);
    assert.equal(nehmeToken("?token=%3Cscript%3E"), null);
  });

  test("Klick: 200 erledigt, 410 ungültig, 409 nicht mehr möglich, sonst Fehler; POST an /api/termine/<zweck> mit Token", async () => {
    const ok = fake({ ok: true });
    const r = await tokenAktion(ok.api, "bestaetigen", TOKEN);
    assert.equal(r.art, "ok");
    assert.deepEqual(ok.aufrufe, [{ pfad: "/api/termine/bestaetigen", a: { methode: "POST", body: { token: TOKEN } } }]);
    assert.equal((await tokenAktion(fake(fehler(410, "token_ungueltig")).api, "storno", TOKEN)).art, "ungueltig");
    assert.equal((await tokenAktion(fake(fehler(409, "konflikt")).api, "angebot", TOKEN)).art, "nicht-moeglich");
    assert.match((await tokenAktion(fake(fehler(409, "konflikt")).api, "angebot", TOKEN)).text, /abgelaufen/);
    assert.equal((await tokenAktion(fake(fehler(0, "netz")).api, "storno", TOKEN)).art, "fehler");
  });

  test("Zeitanzeige: UTC-ISO in Europe/Vienna, Sommer- und Winterzeit", () => {
    assert.match(zeitAnzeige("2027-04-05T07:00:00.000Z"), /09:00/);
    assert.match(zeitAnzeige("2027-01-11T08:00:00.000Z"), /09:00/);
    assert.match(zeitAnzeige("2027-04-05T07:00:00.000Z"), /5\.4\.2027/);
  });

  test("Tagesfenster in Wiener Zeit, auch am Umstellungstag", () => {
    assert.deepEqual(tagFenster("2027-04-05"), { von: "2027-04-04T22:00:00.000Z", bis: "2027-04-05T22:00:00.000Z" });
    assert.deepEqual(tagFenster("2027-03-28"), { von: "2027-03-27T23:00:00.000Z", bis: "2027-03-28T22:00:00.000Z" });
    assert.deepEqual(tagFenster("2027-10-31"), { von: "2027-10-30T22:00:00.000Z", bis: "2027-10-31T23:00:00.000Z" });
  });

  test("Buchungsseite: Slots als Knöpfe, Namen escaped", () => {
    const slots: Slot[] = [{ beginn: "2027-04-05T07:00:00.000Z", ende: "2027-04-05T08:00:00.000Z" }];
    const { api } = fake([]);
    const h = renderToStaticMarkup(<BuchenSeite params={{}} api={api} start={{ ressourcen: [{ id: "a", name: "Praxis <b>" }, { id: "b", name: "Zwei" }], slots }} />);
    assert.match(h, /Praxis &lt;b&gt;/);
    assert.doesNotMatch(h, /<b>/);
    assert.match(h, /<option value="a"/);
    const eine = renderToStaticMarkup(<BuchenSeite params={{}} api={api} start={{ ressourcen: [{ id: "a", name: "Praxis" }], slots }} />);
    assert.doesNotMatch(eine, /<select/, "bei einer Ressource ist sie gleich gewählt");
    assert.match(eine, /<button[^>]*>[^<]*09:00[^<]*<\/button>/);
    assert.match(eine, /Warteliste/);
  });

  test("Buchung: 201 Bestätigung kommt per Mail, 409 gerade vergeben und Slots neu laden", async () => {
    const d = { ressourceId: "a", beginn: "2027-04-05T07:00:00.000Z", name: "Anna", email: "a@example.at" };
    let neu = 0;
    const ok = fake({ id: "x" });
    const r = await bucheSlot(ok.api, d, () => { neu++; });
    assert.equal(r.art, "ok");
    assert.match(r.text, /per Mail/);
    assert.deepEqual(ok.aufrufe, [{ pfad: "/api/termine/buchung", a: { methode: "POST", body: d } }]);
    assert.equal(neu, 0);
    const v = await bucheSlot(fake(fehler(409, "konflikt")).api, d, () => { neu++; });
    assert.equal(v.art, "vergeben");
    assert.match(v.text, /gerade vergeben/);
    assert.equal(neu, 1);
  });
});

describe("termine: Admin", () => {
  const e = (status: string, name = "Anna"): Eintrag => ({
    id: `id-${status}`, ressourceId: "a", beginn: "2027-04-05T07:00:00.000Z", ende: "2027-04-05T08:00:00.000Z",
    status, name, email: "a@example.at", teilnahmeBestaetigt: status === "bestaetigt", noShow: 2,
  });
  const api = fake([]).api;

  test("Anwesenheits-Knöpfe nur bei bestätigten Terminen, Name escaped, Zähler sichtbar", () => {
    const h = renderToStaticMarkup(<AdminTermine params={{}} api={api} start={{ ressourcen: [{ id: "a", name: "Praxis" }], liste: [e("bestaetigt", "<i>x</i>"), e("storniert"), e("erschienen")] }} />);
    assert.equal((h.match(/>erschienen<\/button>/g) ?? []).length, 1);
    assert.equal((h.match(/>nicht erschienen<\/button>/g) ?? []).length, 1);
    assert.match(h, /&lt;i&gt;x&lt;\/i&gt;/);
    assert.doesNotMatch(h, /<i>/);
    assert.match(h, /09:00/);
  });

  test("markiere: POST /api/termine/:id/anwesenheit, 409 als Fehlertext", async () => {
    const ok = fake(undefined);
    assert.deepEqual(await markiere(ok.api, "abc", false), { ok: true });
    assert.deepEqual(ok.aufrufe, [{ pfad: "/api/termine/abc/anwesenheit", a: { methode: "POST", body: { erschienen: false } } }]);
    const r = await markiere(fake(fehler(409, "konflikt")).api, "abc", true);
    assert.equal(r.ok, false);
  });
});
