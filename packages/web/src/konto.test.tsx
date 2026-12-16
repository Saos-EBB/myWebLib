import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiFehler, type Api } from "./api.js";
import { AnmeldeSeite, fehlerText, meldeAn, pruefeCode, zielNachAnmeldung } from "./konto.js";
import { navigationFuerApp } from "./app.js";

const fake = (antwort: unknown) => {
  const aufrufe: { pfad: string; a: any }[] = [];
  const api = (async (pfad: string, a?: unknown) => { aufrufe.push({ pfad, a }); if (antwort instanceof Error) throw antwort; return antwort; }) as unknown as Api;
  return { api, aufrufe };
};

describe("Anmeldeseite (u01 Schritt 6)", () => {
  test("Ziel nach der Anmeldung: nur sichere Pfade, ohne Angabe die Verwaltung", () => {
    assert.equal(zielNachAnmeldung("?zurueck=/admin/bestellung"), "/admin/bestellung");
    assert.equal(zielNachAnmeldung(""), "/admin");
    for (const boese of ["//evil.example", "https://evil.example/x", "/\\evil.example", "javascript:alert(1)"]) assert.equal(zielNachAnmeldung(`?zurueck=${encodeURIComponent(boese)}`), "/", boese);
  });
  test("Passwort: Anmeldung, zweiter Faktor mit Ticket, falsche Daten ohne Hinweis auf die Adresse", async () => {
    const a = fake({ nutzer: { id: "1" } });
    assert.deepEqual(await meldeAn(a.api, " a@example.at ", "pw"), { art: "angemeldet" });
    assert.deepEqual(a.aufrufe[0], { pfad: "/api/konto/anmelden", a: { methode: "POST", body: { email: "a@example.at", passwort: "pw" } } });
    assert.deepEqual(await meldeAn(fake({ zweiterFaktor: true, ticket: "T" }).api, "a@example.at", "pw"), { art: "code", ticket: "T" });
    const falsch = await meldeAn(fake(new ApiFehler("nicht_angemeldet", 401, "E-Mail unbekannt: a@example.at")).api, "a@example.at", "x");
    assert.equal(falsch.art, "fehler");
    assert.doesNotMatch(JSON.stringify(falsch), /unbekannt|a@example/);
    assert.match(fehlerText(new ApiFehler("ueberlastet", 429, "x")), /Zu viele/);
    assert.doesNotMatch(fehlerText(new ApiFehler("intern", 500, "SELECT geheim")), /SELECT|geheim/);
    const c = fake({});
    assert.deepEqual(await pruefeCode(c.api, "T", " 123456 "), { art: "angemeldet" });
    assert.deepEqual(c.aufrufe[0], { pfad: "/api/konto/anmelden/zweiter-faktor", a: { methode: "POST", body: { ticket: "T", code: "123456" } } });
    assert.match(((await pruefeCode(fake(new ApiFehler("nicht_angemeldet", 401, "x")).api, "T", "1")) as { text: string }).text, /Code/);
  });
  test("Rendern: Passwortformular, im zweiten Schritt nur das Codefeld", () => {
    const h = renderToStaticMarkup(<AnmeldeSeite api={fake({}).api} />);
    assert.match(h, /type="email"/);
    assert.match(h, /type="password"/);
    assert.match(h, /autoComplete="current-password"|autocomplete="current-password"/i);
    const c = renderToStaticMarkup(<AnmeldeSeite api={fake({}).api} start={{ art: "code", ticket: "T" }} />);
    assert.match(c, /one-time-code/i);
    assert.doesNotMatch(c, /type="password"/);
  });
  test("Navigation in der App: Anker der Startseite führen auf /#anker, Pfade bleiben", () => {
    assert.deepEqual(navigationFuerApp([{ label: "Sorten", pfad: "#story-2" }, { label: "Warenkorb", pfad: "/bestellung/warenkorb" }]), [{ label: "Sorten", pfad: "/#story-2" }, { label: "Warenkorb", pfad: "/bestellung/warenkorb" }]);
  });
});
