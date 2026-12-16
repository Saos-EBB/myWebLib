import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ladeSeiten, RouterProvider, SpaRouter, type Api, type Umgebung } from "@mylib/web";
import type { ReactNode } from "react";
import {
  admin, BelegDetail, BelegListe, ExportSeite, baueBody, betragZuCent, exportUrl, grundText, speichereBeleg,
  type Beleg,
} from "./admin";

/** Router ohne Browser: Links brauchen einen RouterProvider. */
const umgebung: Umgebung = {
  location: { pathname: "/admin/belege", search: "", hash: "", origin: "https://mandant.test", assign: () => {} },
  history: { pushState: () => {}, replaceState: () => {} },
  addEventListener: () => {}, removeEventListener: () => {},
};
const mitRouter = (k: ReactNode) => renderToStaticMarkup(<RouterProvider router={new SpaRouter([], umgebung)}>{k}</RouterProvider>);

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const ID = "11111111-2222-4333-8444-555555555555";
const UP = "99999999-2222-4333-8444-555555555555";
const beleg: Beleg = {
  id: ID, upload_id: UP, status: "pruefen", quelle: "text", grund: "summe_stimmt_nicht,fehlt_datum,komischer_code",
  lieferant: "Müller <b>GmbH</b>", rechnungsnummer: "R-1", datum: "2026-03-01", netto_cent: 10000, ust_cent: 2050,
  brutto_cent: 12050, waehrung: "EUR", uid: null, erstellt: "2026-03-02T10:00:00Z", aktualisiert: "2026-03-02T10:00:00Z",
};

describe("belege: Admin-Seiten", () => {
  test("drei Seiten, Rechte, Menü ohne Detailseite", async () => {
    assert.deepEqual(admin.map((s) => [s.pfad, s.recht]), [
      ["/admin/belege", "belege.pruefen"],
      ["/admin/belege/export", "belege.exportieren"],
      ["/admin/belege/:id", "belege.pruefen"],
    ]);
    const r = await ladeSeiten({
      module: [{ name: "belege", seiten: false, admin: true }], quellen: {},
      adminQuellen: { belege: async () => ({ admin }) },
    });
    assert.deepEqual(r.fehler, []);
    assert.deepEqual(r.admin.map((e) => [e.titel, e.pfad]), [["Belege prüfen", "/admin/belege"], ["Belege exportieren", "/admin/belege/export"]]);
  });

  test("Liste: Zeile mit Datum, escaped Lieferant, Brutto, Grund in Worten, Link", () => {
    const h = mitRouter(<BelegListe api={api} start={[beleg]} />);
    assert.match(h, /2026-03-01/);
    assert.match(h, /Müller &lt;b&gt;GmbH&lt;\/b&gt;/);
    assert.doesNotMatch(h, /<b>/);
    assert.match(h, /120,50 EUR/);
    assert.match(h, /href="\/admin\/belege\/11111111-2222-4333-8444-555555555555"/);
    assert.match(h, /Summe stimmt nicht/i);
    assert.match(h, /Datum fehlt/);
    assert.match(h, /komischer_code/);
  });

  test("Liste: leer und lädt", () => {
    assert.match(mitRouter(<BelegListe api={api} start={[]} />), /Keine Belege/);
    assert.match(mitRouter(<BelegListe api={api} />), /aria-busy="true"/);
  });

  test("grundText", () => {
    assert.equal(grundText("fehlt_rechnungsnummer"), "Rechnungsnummer fehlt");
    assert.equal(grundText(null), "");
    assert.equal(grundText("x_y"), "x_y");
    assert.match(grundText("scan_pdf"), /Scan/);
  });

  test("Detail: vorbelegt, UID leer bei null, Datei-Link; nicht gefunden", () => {
    const h = mitRouter(<BelegDetail params={{ id: ID }} api={api} start={beleg} />);
    assert.match(h, /value="120,50"/);
    assert.match(h, /value="100,00"/);
    assert.match(h, /value="Müller &lt;b&gt;GmbH&lt;\/b&gt;"/);
    assert.match(h, /type="date"/);
    assert.match(h, /href="\/api\/upload\/dateien\/99999999-2222-4333-8444-555555555555"/);
    assert.match(h, /Bestätigen/);
    assert.match(mitRouter(<BelegDetail params={{ id: ID }} api={api} start={null} />), /nicht gefunden/);
  });

  test("Betrag: Cent per String-Zerlegung", () => {
    assert.equal(betragZuCent("120,50"), 12050);
    assert.equal(betragZuCent("120.5"), 12050);
    assert.equal(betragZuCent("-3,00"), -300);
    assert.equal(betragZuCent("0,29"), 29);
    assert.equal(betragZuCent(" 7 "), 700);
    for (const schlecht of ["1.234,50", "12,345", "abc", "", "99999999999"]) assert.equal(betragZuCent(schlecht), null, schlecht);
  });

  const werte = { lieferant: "A", rechnungsnummer: "R", datum: "2026-03-01", netto: "100,00", ust: "20,50", brutto: "120,50", waehrung: "EUR", uid: "" };

  test("Formular → Body: Ganzzahl-Cent, leere UID null; ungültiger Betrag = Feldfehler", () => {
    assert.deepEqual(baueBody(werte), { body: {
      lieferant: "A", rechnungsnummer: "R", datum: "2026-03-01", netto_cent: 10000, ust_cent: 2050, brutto_cent: 12050, waehrung: "EUR", uid: null } });
    const f = baueBody({ ...werte, netto: "x", brutto: "1,2,3" });
    assert.ok("fehler" in f);
    assert.deepEqual(Object.keys(f.fehler).sort(), ["brutto", "netto"]);
    assert.match(f.fehler.netto, /Betrag wie 120,50/);
    const mitUid = baueBody({ ...werte, uid: " ATU12345678 " });
    assert.ok("body" in mitUid && mitUid.body.uid === "ATU12345678");
  });

  test("Speichern: PUT mit genau diesen Feldern; 400 liefert die Meldung, ungültig sendet nichts", async () => {
    const aufrufe: { pfad: string; methode?: string; body?: unknown }[] = [];
    const fake = (async (pfad: string, a?: { methode?: string; body?: unknown }) => { aufrufe.push({ pfad, ...a }); return beleg; }) as unknown as Api;
    const ok = await speichereBeleg(fake, ID, werte);
    assert.deepEqual(ok, { ok: true });
    assert.equal(aufrufe.length, 1);
    assert.equal(aufrufe[0]!.pfad, `/api/belege/${ID}`);
    assert.equal(aufrufe[0]!.methode, "PUT");
    assert.deepEqual(Object.keys(aufrufe[0]!.body as object).sort(), ["brutto_cent", "datum", "lieferant", "netto_cent", "rechnungsnummer", "uid", "ust_cent", "waehrung"]);

    const kaputt = await speichereBeleg(fake, ID, { ...werte, ust: "?" });
    assert.equal(kaputt.ok, false);
    assert.equal(aufrufe.length, 1, "kein Request bei Formatfehler");

    const { ApiFehler } = await import("@mylib/web");
    const nein = (async () => { throw new ApiFehler("ungueltig", 400, "Beleg nicht plausibel: summe_stimmt_nicht"); }) as unknown as Api;
    const r = await speichereBeleg(nein, ID, werte);
    assert.deepEqual(r, { ok: false, meldung: "Beleg nicht plausibel: summe_stimmt_nicht" });
  });

  test("Export: Link ohne und mit Datum, Hinweis auf Platzhalter", () => {
    assert.equal(exportUrl("", ""), "/api/belege/export.csv");
    assert.equal(exportUrl("2026-01-01", "2026-03-31"), "/api/belege/export.csv?von=2026-01-01&bis=2026-03-31");
    assert.equal(exportUrl("", "2026-03-31"), "/api/belege/export.csv?bis=2026-03-31");
    const h = mitRouter(<ExportSeite params={{}} />);
    assert.match(h, /href="\/api\/belege\/export\.csv"/);
    assert.match(h, /Platzhalter/);
    assert.match(h, /type="date"/);
  });
});
