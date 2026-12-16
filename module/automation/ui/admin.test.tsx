import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import {
  admin, ergebnisText, KorrigierenSeite, korrekturBody, korrigieren, LaeufeSeite, RegelnSeite,
  type Label, type Lauf, type RegelnDaten,
} from "./admin";

const keinNetz = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const daten: RegelnDaten = {
  kategorien: [{ name: "rechnung", aktion: "rechnung_pruefen", prompt: null }, { name: "spam", aktion: null, prompt: null }],
  regeln: [{ muster: "rechnung <1>", grossKlein: false, kategorie: "rechnung", aktiv: true }, { muster: "gewinn", grossKlein: true, kategorie: "spam", aktiv: false }],
  prompts: [
    { id: "p1", kontext: "Ordne <ein>", status: "aktiv", treffer: 7, geprueft: 10 },
    { id: "p2", kontext: "Neu", status: "kandidat", treffer: null, geprueft: null },
  ],
};
const lauf = (o: Partial<Lauf>): Lauf => ({ id: "l1", quelle: "web", ref: "r1", kategorie: "spam", verfahren: "modell", korrigiert: false, erstellt: "2026-12-16T10:00:00Z", ...o });

describe("automation: Admin-Seiten", () => {
  test("Seiten: drei Pfade unter /admin/automation, Recht je Seite", () => {
    assert.deepEqual(admin.map((s) => [s.pfad, s.titel, s.recht]), [
      ["/admin/automation/regeln", "Regeln", "automation.regeln"],
      ["/admin/automation/laeufe", "Läufe", "automation.korrigieren"],
      ["/admin/automation/korrigieren", "Korrigieren", "automation.korrigieren"],
    ]);
    for (const s of admin) assert.ok(s.recht.startsWith("automation."));
  });

  test("Regeln: Tabelle, Kategorien, Prompt-Versionen mit Bench-Ergebnis, Text escaped, Kandidat gesperrt solange einer offen ist", () => {
    const h = renderToStaticMarkup(<RegelnSeite api={keinNetz} start={daten} />);
    assert.match(h, /value="rechnung &lt;1&gt;"/);
    assert.match(h, /<option value="spam" selected="">spam<\/option>|<option selected="" value="spam">spam<\/option>/);
    assert.match(h, /Ordne &lt;ein&gt;/);
    assert.match(h, /7 von 10/);
    assert.match(h, /Kandidat<\/td>/);
    assert.match(h, /<button[^>]*disabled=""[^>]*>Kandidat anlegen/);
    assert.doesNotMatch(h, /<ein>/);
    const ohne = renderToStaticMarkup(<RegelnSeite api={keinNetz} start={{ ...daten, prompts: [daten.prompts[0]!] }} />);
    assert.doesNotMatch(ohne, /<button[^>]*disabled=""[^>]*>Kandidat anlegen/);
  });

  test("Regeln: ohne Daten lädt die Seite", () => {
    assert.match(renderToStaticMarkup(<RegelnSeite api={keinNetz} />), /aria-busy="true"/);
    assert.equal(ergebnisText({ treffer: null, geprueft: null }), "–");
    assert.equal(ergebnisText({ treffer: 3, geprueft: 6 }), "3 von 6");
  });

  test("Läufe: Liste ohne Klartext, Filter, Weitere laden nur mit Cursor", () => {
    const h = renderToStaticMarkup(<LaeufeSeite api={keinNetz} kategorien={["spam", "rechnung"]} start={{ laeufe: [lauf({}), lauf({ id: "l2", ref: "r2", kategorie: null, verfahren: "fehler", korrigiert: true })], weiter: null }} />);
    assert.match(h, /<td>r1<\/td>/);
    assert.match(h, /<td>Fehler<\/td><td>ja<\/td>/);
    assert.match(h, /<td>–<\/td>/);
    assert.match(h, /Verfahren/);
    assert.doesNotMatch(h, /Weitere laden/);
    const mehr = renderToStaticMarkup(<LaeufeSeite api={keinNetz} kategorien={[]} start={{ laeufe: [lauf({})], weiter: "2026-12-16T10:00:00.000000Z" }} />);
    assert.match(mehr, /Weitere laden/);
    assert.match(renderToStaticMarkup(<LaeufeSeite api={keinNetz} kategorien={[]} start={{ laeufe: [], weiter: null }} />), /Keine Läufe/);
  });

  test("Korrigieren: Läufe wählbar, Labels mit Satz und Löschen, Text escaped", () => {
    const labels: Label[] = [
      { id: "b1", lauf: "l1", text: "Hallo <b>", kategorie: "spam", satz: "beispiel" },
      { id: "b2", lauf: null, text: "Prüfung", kategorie: "rechnung", satz: "pruefung" },
    ];
    const h = renderToStaticMarkup(<KorrigierenSeite api={keinNetz} startLaeufe={[lauf({})]} startLabels={labels} startKategorien={["spam", "rechnung"]} />);
    assert.match(h, /web r1 \(spam\)/);
    assert.match(h, /Hallo &lt;b&gt;/);
    assert.match(h, /Prüfset/);
    assert.match(h, /Beispiel/);
    assert.equal((h.match(/>Löschen</g) ?? []).length, 2);
    assert.match(h, /<button[^>]*disabled=""[^>]*>Korrektur speichern/, "ohne Auswahl gesperrt");
    assert.match(renderToStaticMarkup(<KorrigierenSeite api={keinNetz} />), /aria-busy="true"/);
  });

  test("Korrektur schickt { lauf, kategorie, text }; bei kontakt ohne Text nur { lauf, kategorie }", async () => {
    assert.deepEqual(korrekturBody(lauf({}), "spam", "Der Text"), { lauf: "l1", kategorie: "spam", text: "Der Text" });
    assert.deepEqual(korrekturBody(lauf({ quelle: "kontakt" }), "spam", ""), { lauf: "l1", kategorie: "spam" });
    assert.deepEqual(korrekturBody(lauf({ quelle: "kontakt" }), "spam", "Eigener"), { lauf: "l1", kategorie: "spam", text: "Eigener" });
    const gesendet: unknown[] = [];
    const api = (async (pfad: string, a: unknown) => { gesendet.push([pfad, a]); return { label: "x" }; }) as unknown as Api;
    await korrigieren(api, lauf({}), "rechnung", "Text");
    assert.deepEqual(gesendet, [["/api/automation/korrektur", { methode: "POST", body: { lauf: "l1", kategorie: "rechnung", text: "Text" } }]]);
  });
});
