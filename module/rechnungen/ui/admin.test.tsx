// U-s3: Verwaltung der Rechnungen (Liste, Dokumente, Storno nur mit Bestätigung und Recht). Ohne Browser: Markup und reine Funktionen.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiFehler, sichtbareAdmin, type Api } from "@mylib/web";
import { admin, geld, ListeSeite, StornoDialog, stornoFehler, type Eintrag, type Liste } from "./admin";

const R = "55555555-5555-4555-8555-555555555555";
const S = "66666666-6666-4666-8666-666666666666";
const e = (o: Partial<Eintrag> = {}): Eintrag => ({ id: R, nummer: "RE-2026-00007", art: "rechnung", name: "Anna <b>", bruttoCent: 4990, waehrung: "EUR", datum: "2026-12-07", faellig: "2026-12-21", gesperrt: false, ...o });
const liste = (...x: Eintrag[]): Liste => ({ rechnungen: x, weiter: "RE-2026-00007" });
const aufrufe: unknown[] = [];
const api = (async (...a: unknown[]) => { aufrufe.push(a); return {}; }) as unknown as Api;

describe("rechnungen UI", () => {
  test("Admin-Eintrag: Pfad und Recht; ohne Recht nicht im Menü", () => {
    assert.deepEqual(admin.map((a) => [a.pfad, a.recht]), [["/admin/rechnungen", "rechnungen.lesen"]]);
    assert.equal(sichtbareAdmin(admin.map((a) => ({ modul: "rechnungen", ...a })) as never, []).length, 0);
    assert.equal(sichtbareAdmin(admin.map((a) => ({ modul: "rechnungen", ...a })) as never, ["rechnungen.lesen"]).length, 1);
  });
  test("Liste: Nummer, Betrag, PDF; Lieferschein und Storno nur bei Rechnungen; Namen escapt; Blättern", () => {
    const h = renderToStaticMarkup(<ListeSeite api={api} rechte={["rechnungen.lesen", "rechnungen.stornieren"]} start={liste(e(), e({ id: S, nummer: "ST-2026-00001", art: "storno", bruttoCent: -4990 }))} />);
    assert.match(h, /RE-2026-00007/);
    assert.match(h, /49,90/);
    assert.match(h, new RegExp(`href="/api/rechnungen/${R}/pdf"`));
    assert.match(h, new RegExp(`href="/api/rechnungen/${R}/lieferschein"`));
    assert.doesNotMatch(h, new RegExp(`/api/rechnungen/${S}/lieferschein`), "Storno hat keinen Lieferschein");
    assert.equal((h.match(/>Stornieren</g) ?? []).length, 1, "nur die Rechnung, nicht der Storno");
    assert.match(h, /Anna &lt;b&gt;/);
    assert.doesNotMatch(h, /<b>/);
    assert.match(h, />Weiter</);
    assert.equal(aufrufe.length, 0, "Rendern allein ruft nichts auf");
  });
  test("ohne Recht rechnungen.stornieren keine Storno-Taste", () => {
    const h = renderToStaticMarkup(<ListeSeite api={api} rechte={["rechnungen.lesen"]} start={liste(e())} />);
    assert.doesNotMatch(h, /Stornieren/);
    assert.match(h, /PDF/);
  });
  test("gesperrte Rechnung ohne Namen; leere Liste mit Hinweis", () => {
    assert.match(renderToStaticMarkup(<ListeSeite api={api} rechte={[]} start={liste(e({ name: null, gesperrt: true }))} />), /gesperrt/);
    assert.match(renderToStaticMarkup(<ListeSeite api={api} rechte={[]} start={{ rechnungen: [], weiter: null }} />), /Noch keine Rechnungen/);
  });
  test("Storno-Dialog: Bestätigungstext, Knopf ohne Grund gesperrt, nichts gesendet", () => {
    const h = renderToStaticMarkup(<StornoDialog api={api} eintrag={e()} beiSchliessen={() => {}} beiFertig={() => {}} />);
    assert.match(h, /Rechnung RE-2026-00007 stornieren\?/);
    assert.match(h, /lässt sich nicht zurücknehmen/);
    assert.match(h, /<button[^>]*disabled=""[^>]*>Rechnung stornieren</);
    assert.match(h, /minLength="3"/);
    assert.equal(aufrufe.length, 0);
  });
  test("Fehlertexte ohne Interna; Geldformat", () => {
    assert.match(stornoFehler(new ApiFehler("verboten", 403, "x")), /Recht/);
    assert.match(stornoFehler(new ApiFehler("ungueltig", 400, "SQL kaputt")), /Grund/);
    assert.doesNotMatch(stornoFehler(new Error("pg: relation rechnungen")), /pg|relation/);
    assert.equal(geld(4990, "EUR").replace(/\s/g, " "), "€ 49,90");
  });
});
