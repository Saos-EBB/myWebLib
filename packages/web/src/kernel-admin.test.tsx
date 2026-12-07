import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToString } from "react-dom/server";
import type { Api } from "./api.js";
import { AuditSeite, auditQuery, EinstellungenSeite, feldArt, wertAusEingabe, type EinstellungsModul } from "./kernel-admin.js";

const keinApi: Api = (async () => { throw new Error("kein Aufruf beim Rendern erwartet"); }) as unknown as Api;

describe("Einstellungen (k09/2)", () => {
  test("Feldart aus dem JSON-Schema", () => {
    assert.equal(feldArt({ type: "string" }), "text");
    assert.equal(feldArt({ type: "integer", minimum: 1 }), "ganzzahl");
    assert.equal(feldArt({ type: "number" }), "zahl");
    assert.equal(feldArt({ type: "boolean" }), "schalter");
    assert.equal(feldArt({ type: "string", enum: ["fake", "stripe"] }), "auswahl");
    assert.equal(feldArt({ type: "object" }), "json");
    assert.equal(feldArt({}), "json");
  });

  test("Eingabe → Wert", () => {
    assert.deepEqual(wertAusEingabe("ganzzahl", "50"), { wert: 50 });
    assert.deepEqual(wertAusEingabe("ganzzahl", "2,5"), { fehler: "Ganze Zahl eingeben" });
    assert.deepEqual(wertAusEingabe("zahl", "2,5"), { wert: 2.5 });
    assert.deepEqual(wertAusEingabe("zahl", " "), { fehler: "Zahl eingeben" });
    assert.deepEqual(wertAusEingabe("zahl", "abc"), { fehler: "Zahl eingeben" });
    assert.deepEqual(wertAusEingabe("schalter", true), { wert: true });
    assert.deepEqual(wertAusEingabe("text", "  Laden "), { wert: "  Laden " }, "trimmt der Kernel per Schema");
    assert.deepEqual(wertAusEingabe("json", '{"a":[1]}'), { wert: { a: [1] } });
    assert.deepEqual(wertAusEingabe("json", "{kaputt"), { fehler: "Kein gültiges JSON" });
  });

  test("Seite: je Feld passendes Eingabefeld, Herkunft, Zurücksetzen nur bei geänderten", () => {
    const start: EinstellungsModul[] = [{ modul: "shop", felder: [
      { feld: "titel", wert: "Laden", ueberschrieben: false, schema: { type: "string" } },
      { feld: "proSeite", wert: 50, ueberschrieben: true, schema: { type: "integer" } },
      { feld: "anbieter", wert: "stripe", ueberschrieben: false, schema: { type: "string", enum: ["fake", "stripe"] } },
      { feld: "aktiv", wert: true, ueberschrieben: false, schema: { type: "boolean" } },
    ] }];
    const h = renderToString(<EinstellungenSeite api={keinApi} start={start} />);
    assert.match(h, /<h2 id="einst-shop">shop<\/h2>/);
    assert.match(h, /value="Laden"/);
    assert.match(h, /inputMode="numeric" value="50"|value="50"[^>]*inputMode="numeric"/i);
    assert.match(h, /<option value="stripe" selected="">stripe<\/option>/);
    assert.match(h, /type="checkbox" checked=""/);
    assert.match(h, /geändert \(nicht aus tenant.json\)/);
    assert.equal((h.match(/Auf tenant.json zurück/g) ?? []).length, 1);
    assert.match(renderToString(<EinstellungenSeite api={keinApi} start={[]} />), /Kein aktives Modul hat Einstellungen/);
  });
});

describe("Audit-Log-Seite (k07)", () => {
  test("nur gesetzte Filter, getrimmt; vor zum Blättern", () => {
    assert.deepEqual(auditQuery({ modul: " konto ", aktion: "", ziel: "   " }), { modul: "konto" });
    assert.deepEqual(auditQuery({}, 42), { vor: "42" });
  });

  test("Tabelle mit Grund, System-Akteur und Details", () => {
    const h = renderToString(<AuditSeite api={keinApi} start={[
      { id: 2, zeit: "2026-12-07T10:00:00.000Z", modul: "konto", akteur: "a1", aktion: "gesperrt", ziel: "n1", grund: "Spam", details: {} },
      { id: 1, zeit: "2026-12-07T09:00:00.000Z", modul: "mylib_kernel", akteur: null, aktion: "einstellung_geaendert", ziel: "shop", grund: null, details: { proSeite: { alt: null, neu: 50 } } },
    ]} />);
    assert.match(h, /<th scope="col">Grund<\/th>/);
    assert.match(h, /<td>gesperrt<\/td><td>n1<\/td><td>a1<\/td><td>Spam<\/td>/);
    assert.match(h, /<td>System<\/td>/);
    assert.match(h, /&quot;neu&quot;:50/);
    assert.match(h, /dateTime="2026-12-07T10:00:00.000Z"/);
    assert.match(renderToString(<AuditSeite api={keinApi} start={[]} />), /Keine Einträge/);
  });
});
