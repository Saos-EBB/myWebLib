import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AdminShell, kernelAdmin, ladeSeiten, RouterProvider, SpaRouter, type Api, type Umgebung } from "@mylib/web";
import type { ReactElement } from "react";
import { admin, ArtenAnsicht, DetailAnsicht, KasseAnsicht, LastschriftAnsicht, ListeAnsicht, type Art, type Lauf } from "./admin";
import { IchSeite, seiten } from "./seiten";
import type { Beitrag, Mitglied, Vollstaendig } from "./teile";

/** Link braucht einen Router. Browser-Ersatz ohne Navigation. */
const umgebung: Umgebung = {
  location: { pathname: "/admin/mitglieder", search: "", hash: "", origin: "https://mandant.test", assign: () => {} },
  history: { pushState: () => {}, replaceState: () => {} },
  addEventListener: () => {}, removeEventListener: () => {},
};
const router = new SpaRouter([], umgebung);
const render = (el: ReactElement) => renderToStaticMarkup(<RouterProvider router={router}>{el}</RouterProvider>);
const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const m = (o: Partial<Mitglied> = {}): Mitglied => ({ id: "m1", vorname: "Anna", nachname: "Muster", email: "a@example.at", adresse: "Gasse 1", mitgliedsart_id: "a1", mitgliedsart: "Ordentlich", eintritt_am: "2020-01-01", austritt_am: null, ...o });
const beitrag: Beitrag = { id: "b1", jahr: 2031, betrag_cent: 6000, bezahlt_cent: 0, status: "offen", mahnstufe: 0, faellig: "2031-02-01", rechnung_id: "r-1", rechnung_nummer: "RE-2031-00001" };
const voll = (o: Partial<Vollstaendig> = {}): Vollstaendig => ({
  mitglied: m({ vorname: "Anna <A>" }), beitraege: [beitrag], zahlungen: [],
  einwilligungen: [{ id: "e1", typ: "newsletter", erteilt_am: "2030-01-01", widerrufen_am: null }, { id: "e2", typ: "foto", erteilt_am: "2030-01-01", widerrufen_am: "2030-06-01" }],
  mandate: [{ id: "md1", mandats_id: "MND-1", kontoinhaber: "Anna Muster", iban: "AT611904300234573201", unterschrieben_am: "2030-12-01", einmalig: false, widerrufen_am: null }], ...o,
});
const arten: Art[] = [{ id: "a1", name: "Ordentlich", beitrag_cent: 6000, steuersatz: 0 }];

describe("mitglieder: Seiten", () => {
  test("Mitgliedsseite: genau /mitglieder/ich, nur angemeldet", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.angemeldet ?? false, s.oeffentlich ?? false]), [["/mitglieder/ich", true, false]]);
  });

  test("Admin: fünf Seiten unter /admin/mitglieder mit den Rechten aus der Spec", () => {
    assert.deepEqual(admin.map((a) => [a.pfad, a.recht]), [
      ["/admin/mitglieder", "mitglieder.lesen"],
      ["/admin/mitglieder/:id", "mitglieder.lesen"],
      ["/admin/mitglieder/arten", "mitglieder.verwalten"],
      ["/admin/mitglieder/kasse", "mitglieder.kasse"],
      ["/admin/mitglieder/lastschrift", "mitglieder.kasse"],
    ]);
  });

  test("Menü: nur Pfade ohne Parameter, Modul wird über ladeSeiten geprüft", async () => {
    const r = await ladeSeiten({
      module: [{ name: "mitglieder", seiten: true, admin: true }], quellen: { mitglieder: async () => ({ seiten }) },
      adminQuellen: { mitglieder: async () => ({ admin }) }, festeAdmin: { kernel: kernelAdmin },
    });
    assert.deepEqual(r.fehler, []);
    assert.deepEqual(r.admin.filter((e) => e.modul === "mitglieder").map((e) => e.titel), ["Mitglieder", "Mitgliedsarten", "Beiträge und Zahlungen", "Lastschrift"]);
    assert.ok(r.seiten.some((s) => s.pfad === "/mitglieder/ich"));
    assert.equal(typeof AdminShell, "function");
  });

  test("Ich: Name escaped, PDF-Link, nur aktive Einwilligung widerrufbar, IBAN gekürzt", () => {
    const h = render(<IchSeite api={api} start={voll()} />);
    assert.match(h, /<h1>Anna &lt;A&gt; Muster<\/h1>/);
    assert.match(h, /href="\/api\/rechnungen\/r-1\/pdf"/);
    assert.equal((h.match(/>Widerrufen</g) ?? []).length, 1);
    assert.match(h, /3201/);
    assert.doesNotMatch(h, /AT611904300234573201|1904/);
    assert.match(h, /60,00 €/);
  });

  test("Ich: keine Mitgliedschaft", () => {
    assert.match(render(<IchSeite api={api} start={null} />), /keine Mitgliedschaft/);
    assert.match(render(<IchSeite api={api} />), /aria-busy="true"/);
  });

  test("Liste: Formular nur mit verwalten, Austrittsdatum", () => {
    const l = [m(), m({ id: "m2", nachname: "Weg", austritt_am: "2030-12-31" })];
    const ohne = render(<ListeAnsicht api={api} rechte={["mitglieder.lesen"]} start={l} />);
    assert.doesNotMatch(ohne, /Neues Mitglied/);
    assert.match(ohne, /31\.12\.2030/);
    assert.match(ohne, /href="\/admin\/mitglieder\/m2"/);
    const mit = render(<ListeAnsicht api={api} rechte={["mitglieder.lesen", "mitglieder.verwalten"]} start={l} startArten={arten} />);
    assert.match(mit, /Neues Mitglied/);
    assert.match(mit, /Ordentlich \(60,00 €\)/);
  });

  test("Detail: Formulare je Recht, Export-Link", () => {
    const lesen = render(<DetailAnsicht id="m1" api={api} rechte={["mitglieder.lesen"]} start={voll()} />);
    for (const t of ["Stammdaten bearbeiten", "Austritt eintragen", "Einwilligung erfassen", "Mandat anlegen", "Mandat widerrufen"]) assert.doesNotMatch(lesen, new RegExp(t), t);
    assert.match(lesen, /href="\/api\/mitglieder\/m1\/export" download/);
    const verwalten = render(<DetailAnsicht id="m1" api={api} rechte={["mitglieder.lesen", "mitglieder.verwalten"]} start={voll()} />);
    for (const t of ["Stammdaten bearbeiten", "Austritt eintragen", "Einwilligung erfassen"]) assert.match(verwalten, new RegExp(t), t);
    assert.doesNotMatch(verwalten, /Mandat anlegen/);
    const kasse = render(<DetailAnsicht id="m1" api={api} rechte={["mitglieder.lesen", "mitglieder.kasse"]} start={voll()} />);
    assert.match(kasse, /Mandat anlegen/);
    assert.match(kasse, /Mandat widerrufen/);
    assert.doesNotMatch(kasse, /Stammdaten bearbeiten/);
  });

  test("Arten: Liste mit Beträgen und Formular", () => {
    const h = render(<ArtenAnsicht api={api} start={arten} />);
    assert.match(h, /Ordentlich/);
    assert.match(h, /60,00 €/);
    assert.match(h, /Neue Mitgliedsart/);
  });

  test("Kasse: Import-Ergebnis mit Fehlerzeilen, Config-Meldung wörtlich", () => {
    const erg = { neu: 3, dubletten: 1, zugeordnet: 2, ohneZuordnung: 1, fehler: [{ zeile: 7, grund: "Betrag ungültig" }] };
    const h = render(<KasseAnsicht api={api} jahr={2031} startBeitraege={[]} startZahlungen={[]} startImport={erg} />);
    assert.match(h, /3 neu, 1 schon bekannt, 2 zugeordnet, 1 ohne Zuordnung/);
    assert.match(h, /Zeile 7: Betrag ungültig/);
    const f = render(<KasseAnsicht api={api} jahr={2031} startBeitraege={[]} startZahlungen={[]} startImportFehler="CSV-Spalten in der Config festlegen" />);
    assert.match(f, /role="alert"[^>]*>CSV-Spalten in der Config festlegen/);
    const t = render(<KasseAnsicht api={api} jahr={2031} startZahlungen={[]}
      startBeitraege={[{ ...beitrag, mitglied_id: "m1", vorname: "Anna", nachname: "Muster" }]} />);
    assert.match(t, /Muster, Anna/);
    assert.match(t, /01\.02\.2031/);
  });

  test("Lastschrift: Hinweis beim ersten Lauf, XML-Link je Lauf", () => {
    const laeufe: Lauf[] = [{ id: "l1", msg_id: "MSG-1", einzug_am: "2031-03-05", anzahl: 2, summe_cent: 12000, erstellt: "2031-03-01T10:00:00Z" }];
    const h = render(<LastschriftAnsicht api={api} start={laeufe}
      startErgebnis={{ id: "l1", anzahl: 2, summeCent: 12000, ersterLauf: true, hinweis: "Erster Lauf: vor dem Einreichen die Prüfliste in docs/kernel/module/mitglieder-sepa.md abarbeiten." }} />);
    assert.match(h, /Prüfliste/);
    assert.match(h, /href="\/api\/mitglieder\/lastschrift\/l1\/xml" download/);
    assert.match(h, /120,00 €/);
    const ohne = render(<LastschriftAnsicht api={api} start={[]} startErgebnis={{ id: "l2", anzahl: 1, summeCent: 100, ersterLauf: false }} />);
    assert.doesNotMatch(ohne, /Prüfliste/);
  });
});
