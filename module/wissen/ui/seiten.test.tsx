import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { AntwortAnzeige, DokumenteSeite, FrageSeite, seiten, type Antwort, type DokStart, type Dokument } from "./seiten";

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const dok = (o: Partial<Dokument>): Dokument => ({ id: "d1", titel: "Handbuch", besitzer: "ich", freigabe: false, quelle: "text", status: "fertig", erstellt: "2026-12-01T10:00:00Z", ...o });
const start = (o: Partial<DokStart>): DokStart => ({
  dokumente: [], ich: "ich", rechte: ["wissen.fragen"], einstellungen: null, ...o,
});
const dokSeite = (o: Partial<DokStart>) => renderToStaticMarkup(<DokumenteSeite params={{}} api={api} start={start(o)} />);

describe("wissen: Seiten", () => {
  test("Pfade und Rechte", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.recht]), [["/wissen", "wissen.fragen"], ["/wissen/dokumente", "wissen.fragen"]]);
  });

  test("Antwort mit Quellen: escaped, Abschnitt = chunkNr + 1", () => {
    const a: Antwort = { antwort: "Zwei <b>Jahre</b>", quellen: [{ dokumentId: "d1", titel: "<script>x</script>", chunkNr: 0, auszug: "Auszug <img src=x>" }] };
    const h = renderToStaticMarkup(<AntwortAnzeige a={a} />);
    assert.match(h, /Zwei &lt;b&gt;Jahre&lt;\/b&gt;/);
    assert.doesNotMatch(h, /<script>|<img/);
    assert.match(h, /&lt;script&gt;x&lt;\/script&gt;/);
    assert.match(h, /Abschnitt 1/);
  });

  test("Antwort ohne Quellen: keine leere Liste; feste Antwort wird gezeigt", () => {
    const h = renderToStaticMarkup(<AntwortAnzeige a={{ antwort: "Dazu finde ich nichts in deinen Dokumenten.", quellen: [] }} />);
    assert.match(h, /Dazu finde ich nichts in deinen Dokumenten\./);
    assert.doesNotMatch(h, /<ul|<ol|Quellen/);
  });

  test("Fragen-Seite: Formular, Link zu den Dokumenten, Fehler als alert", () => {
    const h = renderToStaticMarkup(<FrageSeite params={{}} api={api} />);
    assert.match(h, /<textarea[^>]*maxLength="1000"/);
    assert.match(h, /href="\/wissen\/dokumente"/);
    const f = renderToStaticMarkup(<FrageSeite params={{}} api={api} startFehler="Zu viele Fragen, bitte kurz warten" />);
    assert.match(f, /role="alert"[^>]*>Zu viele Fragen/);
    assert.match(renderToStaticMarkup(<FrageSeite params={{}} api={api} startBusy />), /aria-busy="true"/);
  });

  test("Dokumentliste: Statuswörter und Freigabe", () => {
    const h = dokSeite({ dokumente: [dok({ id: "a", titel: "A", status: "neu" }), dok({ id: "b", titel: "B", status: "fertig", freigabe: true }), dok({ id: "c", titel: "C", status: "fehler" })] });
    assert.match(h, /wird verarbeitet/);
    assert.match(h, /fertig/);
    assert.match(h, /fehlgeschlagen/);
    assert.match(h, /für alle freigegeben/);
    assert.match(h, /Aktualisieren/);
  });

  test("Löschen nur beim eigenen Dokument oder mit wissen.alle", () => {
    const liste = [dok({ id: "a", titel: "Meins", besitzer: "ich" }), dok({ id: "b", titel: "Fremd", besitzer: "anna", freigabe: true })];
    const n = (h: string) => (h.match(/Löschen/g) ?? []).length;
    assert.equal(n(dokSeite({ dokumente: liste })), 1);
    assert.equal(n(dokSeite({ dokumente: liste, rechte: ["wissen.fragen", "wissen.alle"] })), 2);
  });

  test("Hochladen nur mit wissen.hochladen; PDF zusätzlich mit upload.hochladen und Formular", () => {
    const ein = { formular: "wissen", maxTextBytes: 1000 };
    assert.doesNotMatch(dokSeite({}), /Text hinzufügen/);
    const t = dokSeite({ rechte: ["wissen.fragen", "wissen.hochladen"], einstellungen: ein });
    assert.match(t, /Text hinzufügen/);
    assert.doesNotMatch(t, /PDF hinzufügen/);
    const p = dokSeite({ rechte: ["wissen.fragen", "wissen.hochladen", "upload.hochladen"], einstellungen: ein });
    assert.match(p, /PDF hinzufügen/);
    assert.match(p, /accept="application\/pdf/);
    assert.doesNotMatch(dokSeite({ rechte: ["wissen.fragen", "wissen.hochladen", "upload.hochladen"], einstellungen: null }), /PDF hinzufügen/);
  });

  test("Lädt: aria-busy", () => {
    assert.match(renderToStaticMarkup(<DokumenteSeite params={{}} api={api} />), /aria-busy="true"/);
  });
});
