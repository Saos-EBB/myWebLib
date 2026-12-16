import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { admin, DateienAdmin, listeQuery, scanText, type DateiEintrag } from "./admin";
import { auslieferbar, Ergebnis, fehlerText, groesseText, seiten, UploadSeite } from "./seiten";

const alsText = (n: number) => fehlerText(n);
const d = (x: Partial<DateiEintrag> = {}): DateiEintrag => ({ id: "11111111-1111-4111-8111-111111111111", formular: "bewerbung", name: "cv.pdf", typ: "application/pdf", groesse: 2048, besitzer: "b", erstellt: "2026-12-01T10:00:00.000Z", scan: null, ...x });

describe("upload: Seiten", () => {
  test("Pfad und Recht", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.recht]), [["/upload/:formular", "upload.hochladen"]]);
    assert.deepEqual(admin.map((a) => [a.pfad, a.titel, a.recht]), [["/admin/upload", "Dateien", "upload.lesen"]]);
  });

  test("Upload-Seite: Datei-Feld mit multiple, accept, Label verknüpft", () => {
    const h = renderToStaticMarkup(<UploadSeite params={{ formular: "bewerbung" }} />);
    assert.match(h, /<label for="upload-datei">/);
    assert.match(h, /id="upload-datei"/);
    assert.match(h, /multiple/);
    assert.match(h, /accept="\.pdf,\.jpg,\.jpeg,\.png"/);
    assert.match(h, /name="datei"/);
    assert.match(h, /Hochladen<\/button>/);
  });

  test("Ergebnis: Name escaped, Link nur ohne offenen Scan", () => {
    const h = renderToStaticMarkup(<Ergebnis dateien={[
      { id: "a", name: "<x>.pdf", typ: "application/pdf", groesse: 10, scan: null },
      { id: "b", name: "b.pdf", typ: "application/pdf", groesse: 10, scan: "ungeprueft" },
    ]} />);
    assert.match(h, /<a href="\/api\/upload\/dateien\/a">&lt;x&gt;\.pdf<\/a>/);
    assert.doesNotMatch(h, /dateien\/b/);
    assert.match(h, /wird auf Viren geprüft/);
    assert.equal(auslieferbar("sauber"), true);
    assert.equal(auslieferbar("infiziert"), false);
  });

  test("fehlerText: je Status eigener Text, nichts vom Server", () => {
    const texte = [401, 404, 413, 415, 500].map(alsText);
    assert.equal(new Set(texte).size, 5);
    assert.equal(alsText(502), alsText(500));
  });

  test("Größe lesbar", () => {
    assert.equal(groesseText(500), "500 B");
    assert.equal(groesseText(2048), "2 KB");
    assert.match(groesseText(3 * 1024 * 1024), /^3 MB$/);
  });
});

describe("upload: Admin", () => {
  test("Zeilen mit Status, Link nur bei auslieferbar, Ältere laden nur mit weiter", () => {
    const start = { dateien: [d(), d({ id: "22222222-2222-4222-8222-222222222222", name: "v.pdf", scan: "infiziert" }), d({ id: "33333333-3333-4333-8333-333333333333", name: "w.pdf", scan: "ungeprueft" })], weiter: "x" };
    const h = renderToStaticMarkup(<DateienAdmin start={start} />);
    assert.match(h, /<a href="\/api\/upload\/dateien\/11111111-1111-4111-8111-111111111111">cv\.pdf<\/a>/);
    assert.doesNotMatch(h, /dateien\/2222/);
    assert.doesNotMatch(h, /dateien\/3333/);
    assert.match(h, /infiziert/);
    assert.match(h, /wird geprüft/);
    assert.match(h, /Ältere laden/);
    assert.doesNotMatch(renderToStaticMarkup(<DateienAdmin start={{ ...start, weiter: null }} />), /Ältere laden/);
  });

  test("leerer Zustand, Lädt-Zustand, Query nur mit gesetzten Filtern", () => {
    assert.match(renderToStaticMarkup(<DateienAdmin start={{ dateien: [], weiter: null }} />), /Keine Dateien/);
    assert.match(renderToStaticMarkup(<DateienAdmin />), /Lädt/);
    assert.deepEqual(listeQuery("  ", undefined), {});
    assert.deepEqual(listeQuery(" beleg ", "x"), { formular: "beleg", vor: "x" });
    assert.equal(scanText(null), "kein Scan");
  });
});
