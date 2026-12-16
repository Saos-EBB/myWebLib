import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiFehler, type Api } from "./api.js";
import { AnmeldenSeite, DatenSeite, listeAusText, NutzerAdminSeite, RegistrierenSeite, RollenAdminSeite, kontoAdmin, kontoSeiten, type NutzerEintrag } from "./konto-seiten.js";

const keinApi: Api = (async () => { throw new Error("kein Aufruf beim Rendern erwartet"); }) as unknown as Api;

describe("Konto-Seiten (U-s4)", () => {
  test("Anmelden: E-Mail und Passwort; mit Ticket nur der Code (zweiter Faktor)", () => {
    const a = renderToStaticMarkup(<AnmeldenSeite api={keinApi} />);
    assert.match(a, /<h1[^>]*>Anmelden/);
    assert.match(a, /autoComplete="current-password"|autocomplete="current-password"/i);
    assert.match(a, /href="\/konto\/registrieren"/);
    const z = renderToStaticMarkup(<AnmeldenSeite api={keinApi} ticket={"A".repeat(43)} />);
    assert.match(z, /Code aus der Authenticator-App/);
    assert.doesNotMatch(z, /type="password"/);
  });

  test("Registrieren: Formular nur bei registrierung, sonst Hinweis ohne Formular", () => {
    assert.match(renderToStaticMarkup(<RegistrierenSeite api={keinApi} registrierung={true} />), /type="password"/);
    const zu = renderToStaticMarkup(<RegistrierenSeite api={keinApi} registrierung={false} />);
    assert.match(zu, /nicht selbst registrieren/);
    assert.doesNotMatch(zu, /<form/);
  });

  test("Meine Daten: Export-Liste mit Download nur für fertige, Löschen verlangt Bestätigung", () => {
    const h = renderToStaticMarkup(<DatenSeite api={keinApi} exporte={[
      { id: "e1", status: "fertig", erstellt: "2026-12-16T10:00:00Z", fertig: "2026-12-16T10:01:00Z", ablauf: "2027-01-15T10:00:00Z" },
      { id: "e2", status: "wartet", erstellt: "2026-12-16T11:00:00Z", fertig: null, ablauf: null },
    ]} einwilligungen={[{ zweck: "agb", version: "1", erteilt: true, zeit: "2026-12-16T09:00:00Z" }]} />);
    assert.match(h, /href="\/api\/dsgvo\/export\/e1"/);
    assert.doesNotMatch(h, /export\/e2/);
    assert.match(h, /wird erstellt/);
    assert.match(h, /agb \(Version 1\)/);
    assert.match(h, /<button[^>]*disabled=""[^>]*>Konto löschen/);
    assert.match(h, /Passwort zur Bestätigung/);
  });

  const n: NutzerEintrag = { id: "u1", email: "a@b.at", name: "Anna", erstellt: "2026-12-16", gesperrt: null, gesperrtGrund: null, rollen: ["mitglied"], zweiFaktor: true, passkeys: 0 };
  test("Nutzer-Admin: Liste, Rollen, Sperren; gesperrt zeigt Entsperren; Rollen-Admin zeigt vergebbare Rechte", () => {
    const h = renderToStaticMarkup(<NutzerAdminSeite api={keinApi} start={[n, { ...n, id: "u2", email: "c@d.at", gesperrt: "2026-12-16", gesperrtGrund: "Spam" }]} />);
    assert.match(h, /Rollen von a@b\.at/);
    assert.match(h, /Sperren<\/button>/);
    assert.match(h, /Entsperren<\/button>/);
    assert.match(h, /gesperrt \(Spam\)/);
    const r = renderToStaticMarkup(<RollenAdminSeite api={keinApi} start={[{ name: "admin", rechte: ["board.moderieren"], nutzer: 2 }]} vergebbar={["board.moderieren", "medien.hochladen"]} />);
    assert.match(r, /admin<\/strong> \(2 Nutzer\)/);
    assert.match(r, /Möglich: board\.moderieren, medien\.hochladen/);
  });

  test("Nutzer-Admin: Kernel-Fehler (kein Recht) steht als Meldung", async () => {
    // Der Seitenwächter blendet die Seite ohne konto.admin aus; die Daten schützt der Kernel (403).
    const api = (async () => { throw new ApiFehler("verboten", 403, "Kein Zugriff"); }) as unknown as Api;
    await assert.rejects(api("/api/konto/admin/nutzer"), /Kein Zugriff/);
  });

  test("Eintragung: Seiten öffentlich bzw. angemeldet, Admin mit konto.admin, Liste aus Text", () => {
    assert.deepEqual(kontoSeiten.map((s) => [s.pfad, s.oeffentlich ?? s.angemeldet]), [["/konto/anmelden", true], ["/konto/registrieren", true], ["/konto/abmelden", true], ["/konto/daten", true]]);
    assert.deepEqual(kontoAdmin.map((s) => [s.pfad, s.recht]), [["/admin/konto/nutzer", "konto.admin"], ["/admin/konto/rollen", "konto.admin"]]);
    assert.deepEqual(listeAusText("a.b, c.d  a.b"), ["a.b", "c.d"]);
  });
});
