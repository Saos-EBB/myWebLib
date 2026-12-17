import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRahmen, appNavigation, navigationFuerApp, startZiel } from "./app.js";
import type { LayoutProps } from "./layouts.js";

const rahmen = { name: "Kiez", logo: "/logo.svg", fusszeile: "Ein Ort", navigation: [], rechtslinks: [{ label: "Impressum", pfad: "/dsgvo/impressum" }] };

describe("App-Einstieg: Navigation (U-app)", () => {
  const modul = [{ label: "Board", pfad: "/board" }, { label: "Warenkorb", pfad: "/bestellung/warenkorb" }];
  const basis = { rahmen: [], modul, angemeldet: false, registrierung: false, verwaltung: false, startseite: false };

  test("Anker der Startseite führen auf /#anker, Pfade bleiben", () => {
    assert.deepEqual(navigationFuerApp([{ label: "Sorten", pfad: "#story-2" }, { label: "Warenkorb", pfad: "/bestellung/warenkorb" }]), [{ label: "Sorten", pfad: "/#story-2" }, { label: "Warenkorb", pfad: "/bestellung/warenkorb" }]);
  });
  test("App ohne Startseite: Gast sieht Anmelden, Registrieren nur bei offener Registrierung", () => {
    assert.deepEqual(appNavigation(basis).map((n) => n.label), ["Board", "Warenkorb", "Anmelden"]);
    assert.deepEqual(appNavigation({ ...basis, registrierung: true }).map((n) => n.label), ["Board", "Warenkorb", "Anmelden", "Registrieren"]);
  });
  test("Angemeldet: Konto, Verwaltung nur mit Recht, Abmelden; kein Anmelden", () => {
    assert.deepEqual(appNavigation({ ...basis, angemeldet: true }).map((n) => n.label), ["Board", "Warenkorb", "Konto", "Abmelden"]);
    const v = appNavigation({ ...basis, angemeldet: true, verwaltung: true });
    assert.deepEqual(v.map((n) => n.label), ["Board", "Warenkorb", "Konto", "Verwaltung", "Abmelden"]);
    assert.equal(v.find((n) => n.label === "Verwaltung")!.pfad, "/admin");
  });
  test("Mit Startseite (Export): Anker werden /#anker, Gäste bekommen keine Konto-Einträge, keine Doppelten", () => {
    const n = appNavigation({ ...basis, startseite: true, rahmen: [{ label: "Karte", pfad: "#karte" }, { label: "Korb", pfad: "/bestellung/warenkorb" }] });
    assert.deepEqual(n, [{ label: "Karte", pfad: "/#karte" }, { label: "Korb", pfad: "/bestellung/warenkorb" }, { label: "Board", pfad: "/board" }]);
  });
  test("Ohne Startseite bleibt ein #anker unverändert (es gibt keine Startseite, die ihn trägt)", () => {
    assert.equal(appNavigation({ ...basis, rahmen: [{ label: "x", pfad: "#x" }] })[0]!.pfad, "#x");
  });
});

describe("App-Einstieg: Start und Rahmen (U-app)", () => {
  const seiten = [{ pfad: "/board", oeffentlich: true }, { pfad: "/profil", angemeldet: true }];
  test("Startziel: erster Eintrag, den die Besucherin sehen darf; sonst Anmeldung", () => {
    assert.equal(startZiel([{ label: "Profil", pfad: "/profil" }, { label: "Board", pfad: "/board" }], seiten, false), "/board");
    assert.equal(startZiel([{ label: "Profil", pfad: "/profil" }, { label: "Board", pfad: "/board" }], seiten, true), "/profil");
    assert.equal(startZiel([{ label: "Profil", pfad: "/profil" }], seiten, false), "/konto/anmelden");
    assert.equal(startZiel([], seiten, true), "/konto/anmelden");
  });
  const nav: ReactNode = <nav>N</nav>;
  test("Ohne Modul-Layout: Standard mit Kopf (Name, Logo) und Fuß (Text, Rechtslinks)", () => {
    const h = renderToStaticMarkup(<AppRahmen rahmen={rahmen} navigation={nav}><p>Inhalt</p></AppRahmen>);
    assert.match(h, /mylib-kopf/);
    assert.match(h, /<span>Kiez<\/span>/);
    assert.match(h, /src="\/logo\.svg"/);
    assert.match(h, /Ein Ort/);
    assert.match(h, /href="\/dsgvo\/impressum"/);
  });
  test("Mit Modul-Layout: das Layout bekommt Navigation, Kopf und Fuß", () => {
    let gesehen: LayoutProps | undefined;
    const Eigen = (p: LayoutProps) => { gesehen = p; return <div className="eigen">{p.navigation}{p.children}</div>; };
    const h = renderToStaticMarkup(<AppRahmen rahmen={rahmen} navigation={nav} layout={Eigen}><p>Inhalt</p></AppRahmen>);
    assert.match(h, /class="eigen"/);
    assert.doesNotMatch(h, /mylib-kopf/);
    assert.equal(gesehen!.kopf!.name, "Kiez");
    assert.equal(gesehen!.fuss!.links[0]!.pfad, "/dsgvo/impressum");
  });
});
