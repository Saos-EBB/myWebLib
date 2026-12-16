// U-s2: Newsletter-Anmeldung und Admin-Seite.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiFehler, sichtbareAdmin, type Api } from "@mylib/web";
import { admin, NewsletterSeite } from "./admin";
import { Anmelden, anmelden, bloecke, fehlerText } from "./bloecke";

describe("newsletter UI", () => {
  test("Block-Typ und Formular", () => {
    assert.deepEqual(bloecke.map((b) => b.typ), ["newsletter.anmelden"]);
    const h = renderToStaticMarkup(<Anmelden />);
    assert.match(h, /E-Mail/);
    assert.match(h, />Anmelden</);
    assert.match(h, /Bestätigungsmail/);
  });
  test("Anmelden: X-Altcha, Adresse getrimmt; Fehler ohne Interna", async () => {
    const aufrufe: any[] = [];
    const api = (async (pfad: string, a: unknown) => { aufrufe.push({ pfad, a }); return { ok: true }; }) as unknown as Api;
    assert.deepEqual(await anmelden(api, " a@example.at ", async () => "L"), { art: "ok" });
    assert.deepEqual(aufrufe[0], { pfad: "/api/newsletter/anmelden", a: { methode: "POST", body: { email: "a@example.at" }, headers: { "X-Altcha": "L" } } });
    const bad = (async () => { throw new ApiFehler("intern", 500, "pg: password authentication failed"); }) as unknown as Api;
    const r = await anmelden(bad, "a@example.at", async () => "L");
    assert.equal(r.art, "fehler");
    assert.doesNotMatch(JSON.stringify(r), /password|pg/);
    assert.match(fehlerText(new ApiFehler("ungueltig", 400, "x")), /E-Mail/);
  });
  test("Admin: Pfad, Recht, Abonnenten und Ausgaben escapt; ohne Recht nicht im Menü", () => {
    assert.deepEqual(admin.map((s) => [s.pfad, s.recht]), [["/admin/newsletter", "newsletter.senden"]]);
    const h = renderToStaticMarkup(<NewsletterSeite start={{ bestaetigt: 1, abonnenten: [{ email: "a<b>@example.at", status: "bestaetigt", angefragt: "2027-01-01T10:00:00Z", bestaetigt_am: "2027-01-01T11:00:00Z" }], ausgaben: [{ id: "1", betreff: "Hallo <i>", erstellt: "2027-01-02T10:00:00Z", versendet: null, empfaenger: null }] }} />);
    assert.match(h, /a&lt;b&gt;@example\.at/);
    assert.match(h, /Hallo &lt;i&gt;/);
    assert.match(h, /läuft/);
    assert.deepEqual(sichtbareAdmin([{ modul: "newsletter", titel: "x", pfad: "/admin/newsletter", recht: "newsletter.senden" }] as never, []), []);
  });
});
