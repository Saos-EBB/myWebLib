import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { admin, OrteAdmin } from "./admin";

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;

describe("orte: Admin-Seite", () => {
  test("Eintrag: /admin/orte mit Recht orte.verwalten", () => {
    assert.deepEqual(admin.map((a) => [a.pfad, a.recht, a.titel]), [["/admin/orte", "orte.verwalten", "Orte"]]);
  });

  test("zeigt die Anzahl und den Knopf nur mit Datenquelle", () => {
    const mit = renderToStaticMarkup(<OrteAdmin api={api} stand={{ anzahl: 14250, datenquelle: true }} />);
    assert.match(mit, /14250/);
    assert.match(mit, /Import starten/);
    const ohne = renderToStaticMarkup(<OrteAdmin api={api} stand={{ anzahl: 0, datenquelle: false }} />);
    assert.doesNotMatch(ohne, /Import starten/);
    assert.match(ohne, /Keine Datenquelle eingestellt/);
  });

  test("Ergebnis mit Zahlen und Fehlerliste, Inhalt escaped; lädt ohne Stand", () => {
    const h = renderToStaticMarkup(<OrteAdmin api={api} stand={{ anzahl: 3, datenquelle: true }}
      ergebnis={{ neu: 2, aktualisiert: 1, uebersprungen: 4, fehler: [{ zeile: 12, grund: "lat <ungültig>" }] }} />);
    assert.match(h, /Neu[^<]*<\/dt><dd>2/);
    assert.match(h, /Aktualisiert[^<]*<\/dt><dd>1/);
    assert.match(h, /Übersprungen[^<]*<\/dt><dd>4/);
    assert.match(h, /Zeile 12: lat &lt;ungültig&gt;/);
    assert.match(renderToStaticMarkup(<OrteAdmin api={api} />), /aria-busy="true"/);
  });
});
