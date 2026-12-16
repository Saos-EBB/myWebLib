import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { admin, FreigabeSeite, type AdminListe } from "./admin";
import { BewertungenBlock, bewertungBody, type Liste } from "./bewertungen";
import { bloecke } from "./bloecke";
import { BewertungenSeite, seiten, tokenAusUrl } from "./seiten";

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const P = "00000000-0000-4000-8000-000000000101";
const liste: Liste = {
  schnitt: 4.5, anzahl: 2, weiter: "abc", meine: null,
  bewertungen: [
    { id: "b1", sterne: 5, text: "Sehr <gut>\nund schön", anzeigename: "Anna", erstellt: "2026-12-16T00:00:00Z", mein: false },
    { id: "b2", sterne: 4, text: null, anzeigename: null, erstellt: "2026-12-15T00:00:00Z", mein: false },
  ],
};

describe("bewertungen: Block und Seite", () => {
  test("Block-Typ bewertungen.produkt, Seite /bewertungen/:produktId öffentlich, Admin mit Recht", () => {
    assert.deepEqual(bloecke.map((b) => b.typ), ["bewertungen.produkt"]);
    assert.deepEqual(seiten.map((s) => [s.pfad, s.oeffentlich]), [["/bewertungen/:produktId", true]]);
    assert.deepEqual(admin.map((a) => [a.pfad, a.recht]), [["/admin/bewertungen", "bewertungen.freigeben"]]);
  });

  test("Liste: Schnitt mit Komma, Anzahl, Text escaped, Anonym, Mehr laden, Formular mit Sternen", () => {
    const h = renderToStaticMarkup(<BewertungenBlock daten={{ produktId: P }} api={api} start={liste} angemeldet={true} />);
    assert.match(h, /4,5 von 5 · 2 Bewertungen/);
    assert.match(h, /Sehr &lt;gut&gt;/);
    assert.match(h, /Anonym/);
    assert.match(h, /Mehr laden/);
    assert.match(h, /aria-label="5 von 5 Sternen"/);
    assert.equal((h.match(/name="bewertungen-sterne"/g) ?? []).length, 5);
    assert.match(h, /Bewertung abschicken/);
    assert.doesNotMatch(renderToStaticMarkup(<BewertungenBlock daten={{ produktId: P }} api={api} start={{ ...liste, weiter: null }} angemeldet={true} />), /Mehr laden/);
  });

  test("Bestell-Token-Feld nur ohne Sitzung, vorbelegt aus dem Gast-Link", () => {
    const gast = renderToStaticMarkup(<BewertungenBlock daten={{ produktId: P }} api={api} start={liste} angemeldet={false} tokenStart="t-123" />);
    assert.match(gast, /Bestell-Token/);
    assert.match(gast, /value="t-123"/);
    assert.doesNotMatch(renderToStaticMarkup(<BewertungenBlock daten={{ produktId: P }} api={api} start={liste} angemeldet={true} />), /Bestell-Token/);
    assert.equal(tokenAusUrl("?token=abc%20d&x=1"), "abc d");
    assert.equal(tokenAusUrl(""), "");
  });

  test("leer, lädt, eigene offene Bewertung mit Hinweis und Löschen", () => {
    assert.match(renderToStaticMarkup(<BewertungenBlock daten={{ produktId: P }} api={api} start={{ schnitt: null, anzahl: 0, bewertungen: [], weiter: null, meine: null }} angemeldet={true} />), /Noch keine Bewertungen/);
    assert.match(renderToStaticMarkup(<BewertungenBlock daten={{ produktId: P }} api={api} angemeldet={true} />), /aria-busy="true"/);
    const meine = renderToStaticMarkup(<BewertungenBlock daten={{ produktId: P }} api={api} angemeldet={true}
      start={{ ...liste, meine: { id: "m", status: "offen", sterne: 3, text: "x", anzeigename: null } }} />);
    assert.match(meine, /wartet auf Freigabe/);
    assert.match(meine, /Meine Bewertung löschen/);
    assert.doesNotMatch(renderToStaticMarkup(<BewertungenBlock daten={{ produktId: P }} api={api} start={liste} angemeldet={true} />), /wartet auf Freigabe/);
  });

  test("Seite rendert den Block (lädt ohne Netz)", () => {
    assert.match(renderToStaticMarkup(<BewertungenSeite params={{ produktId: P }} />), /Bewertungen/);
  });

  test("Body: getrimmt, leere Felder fallen weg, Token nur ohne Sitzung", () => {
    const f = { produktId: P, sterne: 4, text: " gut ", anzeigename: " ", bestellToken: " tok ", angemeldet: false };
    assert.deepEqual(bewertungBody(f), { produktId: P, sterne: 4, text: "gut", bestellToken: "tok" });
    assert.deepEqual(bewertungBody({ ...f, angemeldet: true, text: "", anzeigename: "Anna" }), { produktId: P, sterne: 4, anzeigename: "Anna" });
  });
});

describe("bewertungen: Admin-Freigabe", () => {
  const offen: AdminListe = {
    weiter: "x",
    bewertungen: [{ id: "b1", produktId: P, sterne: 2, text: "<b>Werbung</b>", anzeigename: null, erstellt: "2026-12-16T00:00:00Z", status: "offen" }],
  };
  test("offene Bewertung mit Freigeben und Ablehnen (Grund nötig, Knopf gesperrt), Text escaped, Filter, Mehr laden", () => {
    const h = renderToStaticMarkup(<FreigabeSeite api={api} start={offen} />);
    assert.match(h, /&lt;b&gt;Werbung/);
    assert.match(h, />Freigeben</);
    assert.match(h, /disabled=""[^>]*>Ablehnen</);
    assert.match(h, /<option value="offen"/);
    assert.match(h, /Mehr laden/);
  });
  test("freie Bewertung: Entfernen statt Freigeben; leer; lädt", () => {
    const frei = renderToStaticMarkup(<FreigabeSeite api={api} start={{ weiter: null, bewertungen: [{ ...offen.bewertungen[0]!, status: "frei" }] }} />);
    assert.match(frei, />Entfernen</);
    assert.doesNotMatch(frei, />Freigeben</);
    assert.match(renderToStaticMarkup(<FreigabeSeite api={api} start={{ weiter: null, bewertungen: [] }} />), /Keine Bewertungen/);
    assert.match(renderToStaticMarkup(<FreigabeSeite api={api} />), /aria-busy="true"/);
  });
});
