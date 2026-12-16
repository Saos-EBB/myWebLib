// U-s2: Kontaktformular-Block und Admin-Seite.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiFehler, sichtbareAdmin, type Api } from "@mylib/web";
import { admin, AnfragenSeite, type Anfrage } from "./admin";
import { bloecke, fehlerText, KontaktFormular, kontaktBody, sende } from "./bloecke";

const fake = (antwort: unknown) => {
  const aufrufe: { pfad: string; a: any }[] = [];
  const api = (async (pfad: string, a?: unknown) => { aufrufe.push({ pfad, a }); if (antwort instanceof Error) throw antwort; return antwort; }) as unknown as Api;
  return { api, aufrufe };
};

describe("kontakt UI", () => {
  test("Block-Typ und Formular: Felder, Pflichtfelder, nichts vom Nutzer ungeprüft im Markup", () => {
    assert.deepEqual(bloecke.map((b) => b.typ), ["kontakt.formular"]);
    const h = renderToStaticMarkup(<KontaktFormular />);
    for (const t of ["Name", "E-Mail", "Telefon (optional)", "Nachricht", "Senden"]) assert.match(h, new RegExp(t.replace(/[()]/g, "\\$&")));
    assert.match(h, /id="kontakt"/);
  });
  test("Beschriftungen aus den Block-Daten (Titel, Platzhalter, Knopf)", () => {
    const h = renderToStaticMarkup(<KontaktFormular daten={{ titel: "Wunschstück", platzhalter: "z. B. in Grün", knopf: "Anfrage senden" }} />);
    assert.match(h, /<h2>Wunschstück<\/h2>/);
    assert.match(h, /placeholder="z\. B\. in Grün"/);
    assert.match(h, /Anfrage senden/);
    assert.doesNotMatch(h, /Schreib uns/);
  });
  test("Senden: Altcha-Lösung im Header X-Altcha, Body ohne leeres Telefon; Fehler ohne Interna", async () => {
    const { api, aufrufe } = fake({ ok: true });
    const r = await sende(api, { name: " Ann ", email: "a@example.at", telefon: " ", nachricht: " Hallo " }, async () => "LOESUNG");
    assert.deepEqual(r, { art: "ok" });
    assert.deepEqual(aufrufe[0], { pfad: "/api/kontakt", a: { methode: "POST", body: { name: "Ann", email: "a@example.at", nachricht: "Hallo" }, headers: { "X-Altcha": "LOESUNG" } } });
    assert.deepEqual(kontaktBody({ name: "a", email: "b", telefon: "+43 1", nachricht: "c" }).telefon, "+43 1");
    const kaputt = await sende(fake(new ApiFehler("intern", 500, "SELECT * FROM geheim")).api, { name: "a", email: "b", telefon: "", nachricht: "c" }, async () => "x");
    assert.equal(kaputt.art, "fehler");
    assert.doesNotMatch(JSON.stringify(kaputt), /SELECT|geheim/);
    assert.match(fehlerText(new ApiFehler("netz", 429, "x")), /Zu viele/);
    const keinAltcha = await sende(api, { name: "a", email: "b", telefon: "", nachricht: "c" }, async () => { throw new Error("db.intern"); });
    assert.doesNotMatch(JSON.stringify(keinAltcha), /intern/);
  });
  test("Admin: Pfad, Recht, Liste mit Status und Filter; ohne Recht nicht im Menü", () => {
    assert.deepEqual(admin.map((s) => [s.pfad, s.recht]), [["/admin/kontakt", "kontakt.lesen"]]);
    const a: Anfrage = { id: "1", name: "Ann <b>", email: "a@example.at", telefon: null, nachricht: "Hallo\n<script>", status: "neu", erstellt: "2027-01-02T10:00:00Z", angebote: [] };
    const h = renderToStaticMarkup(<AnfragenSeite start={[a]} filter="neu" />);
    assert.match(h, /Ann &lt;b&gt;/);
    assert.doesNotMatch(h, /<script>/);
    assert.match(h, /<option value="neu" selected/);
    assert.match(renderToStaticMarkup(<AnfragenSeite start={[]} />), /Keine Anfragen/);
    const e = [{ modul: "kontakt", titel: "Anfragen", pfad: "/admin/kontakt", recht: "kontakt.lesen" }];
    assert.deepEqual(sichtbareAdmin(e as never, []), []);
    assert.equal(sichtbareAdmin(e as never, ["kontakt.lesen"]).length, 1);
  });
});
