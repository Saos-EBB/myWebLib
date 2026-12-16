import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { ApiFehler, RouterProvider, SpaRouter, type Api, type Umgebung } from "@mylib/web";
import { BeitragSeite, beitragBody, ListeSeite, NeuerBeitrag, seiten, type Beitrag, type Detail, type Liste } from "./seiten";

// Link braucht einen Router; ein stummer Browser-Ersatz reicht für das Rendern.
const umgebung: Umgebung = {
  location: { pathname: "/board", search: "", hash: "", origin: "https://mandant.test", assign: () => {} },
  history: { pushState: () => {}, replaceState: () => {} },
  addEventListener: () => {}, removeEventListener: () => {},
};
const router = new SpaRouter([], umgebung);
const render = (el: ReactElement) => renderToStaticMarkup(<RouterProvider router={router}>{el}</RouterProvider>);
const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const b: Beitrag = {
  id: "b1", kategorie: "biete", titel: "Fahrrad <neu>", text: "Gut\nerhalten", strasse: "Hauptstraße", ort: null, entfernung: null, sichtbarkeit: "angemeldet",
  laeuftAb: "2026-12-30T00:00:00Z", erstellt: "2026-12-16T00:00:00Z", autor: { id: "u1", anzeigename: "Anna", bildMedienId: null }, antworten: 1, mein: false,
};
const liste: Liste = { kategorien: ["suche", "biete"], beitraege: [b], weiter: "abc" };
const detail: Detail = { ...b, antworten: [{ id: "a1", text: "Noch da?", erstellt: "2026-12-16T01:00:00Z", autor: { anzeigename: null, bildMedienId: null }, mein: true }] };
const ich = { angemeldet: true, moderiert: false, meldenMoeglich: true };

describe("board: Seiten", () => {
  test("Pfade /board und /board/:id, beide öffentlich", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.oeffentlich ?? false]), [["/board", true], ["/board/:id", true]]);
  });

  test("Liste: Titel escaped, Link, Straße, Mehr laden, Filter; Gäste ohne Formular", () => {
    const gast = render(<ListeSeite api={api} start={liste} besucher={{ angemeldet: false, moderiert: false, meldenMoeglich: false }} />);
    assert.match(gast, /Fahrrad &lt;neu&gt;/);
    assert.match(gast, /href="\/board\/b1"/);
    assert.match(gast, /Hauptstraße/);
    assert.match(gast, /1 Antwort</);
    assert.match(gast, /Mehr laden/);
    assert.match(gast, /<option value="suche">/);
    assert.doesNotMatch(gast, /Neuer Beitrag/);
    const angemeldet = render(<ListeSeite api={api} start={liste} besucher={ich} />);
    assert.match(angemeldet, /Neuer Beitrag/);
    assert.doesNotMatch(render(<ListeSeite api={api} start={{ ...liste, weiter: null }} besucher={ich} />), /Mehr laden/);
    assert.match(render(<ListeSeite api={api} start={{ ...liste, beitraege: [], weiter: null }} besucher={ich} />), /Noch keine Beiträge/);
    assert.match(render(<ListeSeite api={api} />), /aria-busy="true"/);
  });

  test("Formular: Zustimmung erscheint nur bei öffentlich", () => {
    const privat = render(<NeuerBeitrag api={api} kategorien={["suche"]} beiNeu={() => {}} />);
    assert.doesNotMatch(privat, /type="checkbox"/);
    const oeffentlich = render(<NeuerBeitrag api={api} kategorien={["suche"]} beiNeu={() => {}} anfangSichtbarkeit="oeffentlich" />);
    assert.match(oeffentlich, /type="checkbox"/);
    assert.match(oeffentlich, /checked="" value="oeffentlich"/);
  });

  test("Body des Formulars: getrimmt, Straße nur wenn gefüllt, Zustimmung nur bei öffentlich", () => {
    const f = { kategorie: "biete", titel: " Rad ", text: " Text ", strasse: " ", sichtbarkeit: "angemeldet" as const, zustimmung: true };
    assert.deepEqual(beitragBody(f), { kategorie: "biete", titel: "Rad", text: "Text", sichtbarkeit: "angemeldet" });
    assert.deepEqual(beitragBody({ ...f, strasse: "Weg 1", sichtbarkeit: "oeffentlich" }), { kategorie: "biete", titel: "Rad", text: "Text", sichtbarkeit: "oeffentlich", strasse: "Weg 1", zustimmung: true });
  });

  test("Ortsfeld und Umkreis-Filter nur mit orte", () => {
    const ohne = render(<ListeSeite api={api} start={liste} besucher={ich} orteAktiv={false} />);
    assert.doesNotMatch(ohne, /Umkreis \(km\)/);
    assert.doesNotMatch(ohne, /Ort \(optional\)/);
    const mit = render(<ListeSeite api={api} start={liste} besucher={ich} orteAktiv />);
    assert.match(mit, /Umkreis \(km\)/);
    assert.match(mit, /Ort \(optional\)/);
    assert.match(mit, /placeholder="20"/);
    assert.doesNotMatch(render(<NeuerBeitrag api={api} kategorien={["suche"]} beiNeu={() => {}} />), /Ort \(optional\)/);
  });

  test("beitragBody nimmt ortId nur, wenn gesetzt", () => {
    const f = { kategorie: "biete", titel: "Rad", text: "Text", strasse: "", sichtbarkeit: "angemeldet" as const, zustimmung: false };
    assert.equal("ortId" in beitragBody(f), false);
    assert.equal("ortId" in beitragBody({ ...f, ortId: null }), false);
    assert.equal((beitragBody({ ...f, ortId: 2 }) as { ortId?: number }).ortId, 2);
  });

  test("Karte zeigt Ortsname und Stufe, ohne Filter keine Stufe", () => {
    const mit = render(<ListeSeite api={api} start={{ ...liste, beitraege: [{ ...b, ort: { id: 2, name: "Wels" }, entfernung: "<25" }] }} besucher={ich} />);
    assert.match(mit, /Wels/);
    assert.match(mit, /&lt; 25 km/);
    const ohneFilter = render(<ListeSeite api={api} start={{ ...liste, beitraege: [{ ...b, ort: { id: 2, name: "Wels" } }] }} besucher={ich} />);
    assert.match(ohneFilter, /Wels/);
    assert.doesNotMatch(ohneFilter, /25 km/);
    assert.match(render(<BeitragSeite params={{ id: "b1" }} api={api} start={{ ...detail, ort: { id: 1, name: "Linz" } }} besucher={ich} />), /Linz/);
  });

  test("Beitrag: Antworten, Antwort-Formular für Angemeldete, Löschen nur bei eigenem oder Moderation, Melden nur bei fremdem", () => {
    const fremd = render(<BeitragSeite params={{ id: "b1" }} api={api} start={detail} besucher={ich} />);
    assert.match(fremd, /<h1>Fahrrad &lt;neu&gt;<\/h1>/);
    assert.match(fremd, /Noch da\?/);
    assert.match(fremd, /Unbekannt/, "Autor ohne Namen");
    assert.match(fremd, /Deine Antwort/);
    assert.match(fremd, /Melden/);
    assert.match(fremd, /Antwort löschen/, "eigene Antwort");
    assert.doesNotMatch(fremd, />Löschen</, "fremder Beitrag");
    const eigen = render(<BeitragSeite params={{ id: "b1" }} api={api} start={{ ...detail, mein: true }} besucher={ich} />);
    assert.match(eigen, />Löschen</);
    assert.doesNotMatch(eigen, />Melden</);
    const mod = render(<BeitragSeite params={{ id: "b1" }} api={api} start={detail} besucher={{ ...ich, moderiert: true }} />);
    assert.match(mod, />Löschen</);
    const gast = render(<BeitragSeite params={{ id: "b1" }} api={api} start={detail} besucher={{ angemeldet: false, moderiert: false, meldenMoeglich: true }} />);
    assert.match(gast, /bitte anmelden/);
    assert.doesNotMatch(gast, />Melden</);
  });

  test("Beitrag nicht gefunden / lädt; ApiFehler bleibt benutzbar", () => {
    assert.match(render(<BeitragSeite params={{ id: "x" }} api={api} start={null} />), /nicht gefunden/);
    assert.match(render(<BeitragSeite params={{ id: "x" }} api={api} />), /aria-busy="true"/);
    assert.equal(new ApiFehler("nicht_gefunden", 404, "x").status, 404);
  });
});
