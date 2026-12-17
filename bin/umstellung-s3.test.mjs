// U-s3: Umstellung S3 → Kernel, Teile ohne Datenbank: Dateien des Kunden maschenwerk = Ausgabe des Skripts, Theme-Abbildung und Kontrast,
// Seiten und Konfiguration bestehen die Prüfung des Kernels, nichts aus skeletons/ nötig, Export und Saos-Werte.
// DB-Teile (Datenschritt gegen die Fixture-DB, Kauf-Durchlauf): bin/durchlauf-s3.test.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { exportiere, pruefe } from "./kernel-export.mjs";
import {
  FREMDE_BLOECKE, ausgelassenAusSite, farbenAus, katalogAusAlt, rabatteAusAlt, rechtstexteAusSite, schriftenAusSite, seitenAusSite, slugAus, tenantAusSite,
} from "./s3-umstellen-lib.mjs";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const lies = (datei) => JSON.parse(readFileSync(join(wurzel, "clients", "maschenwerk", datei), "utf8"));
const site = lies("site.json");
const about = lies("about.json");
const client = lies("client.json");

describe("tenantAusSite: S3-Steckbrief → Kernel-Format", () => {
  test("Abbildung der Tokens: hell = tokens, dunkel = dunkel, Schriften aus den Fontsource-Paketen", () => {
    const t = tenantAusSite(site, client, { webPort: 8110 });
    assert.equal(t.theme.tokens.bg, "#f3ebe0");
    assert.equal(t.theme.tokens.text, "#2a1d27", "on-surface → text");
    assert.equal(t.theme.tokens["text-soft"], "#6b5a63");
    assert.equal(t.theme.tokens.accent, "#8c2f45", "primary-fixed-dim → accent");
    assert.equal(t.theme.tokens["on-accent"], "#fff6ef");
    assert.equal(t.theme.tokens.glow, "#8c2f45");
    assert.equal(t.theme.tokens.tint, "#ece2d4");
    assert.equal(t.theme.tokens.eyebrow, "#8a6420", "gold → eyebrow");
    assert.equal(t.theme.tokens["line-strong"], "#9a8a90", "outline → line-strong");
    assert.equal(t.theme.dunkel.bg, "#0b0e13");
    assert.equal(t.theme.dunkel.accent, "#e9e3d6");
    assert.equal(t.theme.dunkel["on-accent"], "#0b0e13");
    assert.equal(t.theme.tokens["font-display"], '"Texturina Variable", Georgia, serif');
    assert.equal(t.theme.tokens["font-body"], '"Figtree Variable", system-ui, sans-serif');
    assert.deepEqual(t.theme.schriften.map((s) => s.datei), ["/fonts/figtree-latin-wght-normal.woff2", "/fonts/texturina-latin-wght-normal.woff2"]);
    for (const k of Object.keys({ ...t.theme.tokens, ...t.theme.dunkel })) assert.ok(!k.startsWith("--") && !k.startsWith("color-"), `S3-Name ${k} übrig`);
    assert.throws(() => tenantAusSite({ ...site, theme: { ...site.theme, fonts: { sans: "unbekannt" } } }, client), /Tabelle/);
    assert.throws(() => tenantAusSite({ ...site, legal: { ...site.legal, shipsTo: "Mond" } }, client), /Land/);
  });
  test("Standard-Look (U-app): theme.default dark → standardLook dunkel, sonst kein Feld; kein Hinweis „folgt dem Gerät“ mehr", () => {
    assert.equal(site.theme.default, "dark");
    assert.equal(tenantAusSite(site, client).theme.standardLook, "dunkel");
    assert.equal("standardLook" in tenantAusSite({ ...site, theme: { ...site.theme, default: "light" } }, client).theme, false);
    assert.doesNotMatch(ausgelassenAusSite(site).join("\n"), /folgt dem Gerät|theme\.default/);
  });
  test("tenant.json von maschenwerk: standardLook dunkel; Kernel-Theme: :root dunkel, data-look hell hell", async () => {
    const tenant = lies("tenant.json");
    assert.equal(tenant.theme.standardLook, "dunkel");
    const k = (await import(join(wurzel, "packages/kernel/dist/index.js"))).default;
    const css = k.baueTheme(tenant.theme).css;
    assert.match(css, /:root,:root\[data-look="dunkel"\]\{[^}]*--bg:#0b0e13/);
    assert.match(css, /:root\[data-look="hell"\]\{[^}]*--bg:#f3ebe0/);
    assert.doesNotMatch(css, /prefers-color-scheme/);
  });
  test("nicht abbildbare Angaben stehen in ausgelassen (Tokens, Texte, Design)", () => {
    const aus = ausgelassenAusSite(site).join("\n");
    for (const n of ["surface-container-high", "error-container", "tint-rose", "mondnacht.css", "theme.frame", "theme.arch", "pirata-one", "texts.en", "shop.pbIntro"]) assert.match(aus, new RegExp(n), n);
    assert.doesNotMatch(aus, /smallBusiness|rechnungen kennt keinen Hinweis/, "Kleinunternehmer ist abgebildet (U-s3b)");
    const { ungenutzt } = farbenAus(site.theme.dark);
    assert.ok(ungenutzt.includes("outline-variant") && !ungenutzt.includes("gold"));
    assert.deepEqual(schriftenAusSite(site).map((s) => s.paket), ["@fontsource-variable/figtree", "@fontsource-variable/texturina"], "Pirata One bewusst weggelassen");
  });
  test("Module und Saos-Werte: alle Module an, Werte von Saos sind null und werden nie erfunden", () => {
    const t = tenantAusSite(site, client);
    assert.deepEqual(Object.keys(t.module).sort(), ["bestellung", "bewertungen", "inhalte", "katalog", "kontakt", "medien", "newsletter", "rechnungen", "reklamation", "web-kit", "zahlung"]);
    assert.equal(t.module.katalog.steuersaetze, null);
    assert.equal(t.module.katalog.bestandswarnungAb, null);
    for (const k of ["versandarten", "linkTage", "verfallStunden", "nachfassStunden"]) assert.equal(t.module.bestellung[k], null, `bestellung.${k}`);
    assert.equal(t.module.reklamation.fristTage, null);
    assert.equal(t.module.zahlung.anbieter, "fake");
    assert.deepEqual(t.module.bestellung.lieferlaender, ["DE"]);
    assert.equal(t.module.bestellung.inhaberMail, site.legal.email);
    assert.equal(t.module.rechnungen.lieferschein.schlusssatz, site.documents.thanks);
    assert.equal(t.module.inhalte.fremdeBloecke.join(), FREMDE_BLOECKE.join());
    assert.equal(t.module.katalog.produktseite.warenkorbPfad, "/bestellung/warenkorb");
  });
});

describe("Kleinunternehmer, Versandarten, Fristbeginn (U-s3b)", () => {
  const HINWEIS = "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";
  const mitLegal = (legal) => tenantAusSite({ ...site, legal: { ...site.legal, ...legal } }, client);
  test("smallBusiness und fünfstellige PLZ → Hinweis in katalog, bestellung, rechnungen (gleicher Text, Text von Saos)", () => {
    const t = mitLegal({ smallBusiness: true, address: "Weg 1\n80331 München" });
    for (const m of ["katalog", "bestellung", "rechnungen"]) assert.equal(t.module[m].kleinunternehmerHinweis, HINWEIS, m);
    assert.equal(t.module.katalog.steuersaetze, null, "Steuersätze bleiben leer");
  });
  test("vierstellige PLZ (AT), keine PLZ oder smallBusiness false → kein Hinweis; AT steht in ausgelassen", () => {
    for (const legal of [{ smallBusiness: true, address: "Gasse 1\n1010 Wien" }, { smallBusiness: true, address: "Irgendwo" }, { smallBusiness: false, address: "Weg 1\n80331 München" }]) {
      const t = mitLegal(legal);
      for (const m of ["katalog", "bestellung", "rechnungen"]) assert.ok(!("kleinunternehmerHinweis" in t.module[m]), `${m} ${JSON.stringify(legal)}`);
    }
    const aus = ausgelassenAusSite({ ...site, legal: { ...site.legal, smallBusiness: true, address: "Gasse 1\n1010 Wien" } }).join("\n");
    assert.match(aus, /Kleinunternehmer-Hinweis für dieses Land nicht bekannt \(Saos\)/);
    assert.doesNotMatch(ausgelassenAusSite({ ...site, legal: { ...site.legal, smallBusiness: false } }).join("\n"), /Kleinunternehmer-Hinweis/);
  });
  test("maschenwerk: Hinweis in den drei Modulen gleich und wie von Saos vorgegeben", () => {
    const t = lies("tenant.json");
    assert.deepEqual(["katalog", "bestellung", "rechnungen"].map((m) => t.module[m].kleinunternehmerHinweis), [HINWEIS, HINWEIS, HINWEIS]);
    assert.equal(t.module.katalog.steuersaetze, null);
  });
  test("maschenwerk: Versandarten normal und express ohne Preis (Saos nennt ihn später), Frist ab Versand, Tage null", () => {
    const t = lies("tenant.json");
    assert.deepEqual(t.module.bestellung.versandarten, [{ id: "normal", name: "Normal", preisCent: null }, { id: "express", name: "Express", preisCent: null }]);
    assert.deepEqual(t.module.reklamation, { fristTage: null, fristAb: "versand" });
    for (const k of ["linkTage", "verfallStunden", "nachfassStunden"]) assert.equal(t.module.bestellung[k], null, k);
  });
});

describe("Dateien des Kunden = Ausgabe der Funktionen (Skript und eingecheckte Dateien stimmen überein)", () => {
  test("tenant.json, inhalte/*.json, rechtstexte/*.json", () => {
    // Von Hand nach der Umstellung (Entscheidung Saos 2026-12-16/17, U-s3b): Versandarten und Fristbeginn; die Zeile wird einzeln geprüft.
    const echt = structuredClone(lies("tenant.json"));
    delete echt.module.reklamation.fristAb;
    echt.module.bestellung.versandarten = null;
    assert.deepEqual(echt, tenantAusSite(site, client, { webPort: 8110 }));
    const seiten = seitenAusSite(site, about);
    assert.deepEqual(readdirSync(join(wurzel, "clients", "maschenwerk", "inhalte")).sort(), Object.keys(seiten).map((p) => `${p}.json`).sort());
    for (const [pfad, s] of Object.entries(seiten)) assert.deepEqual(lies(`inhalte/${pfad}.json`), s, pfad);
    for (const [art, r] of Object.entries(rechtstexteAusSite(site))) assert.deepEqual(lies(`rechtstexte/${art}.json`), r, art);
  });
  test("Texte aus site.json und about.json sind drin: Überzeile, Titel, Abschnitte, Fakten, Gruß; Rechtstexte nennen Verkäuferin und bleiben Entwurf", () => {
    const s = seitenAusSite(site, about);
    const alle = (p) => JSON.stringify(s[p]);
    assert.match(alle("start"), new RegExp(site.texts.de["shop.heroTitle"]));
    assert.match(alle("start"), /ruinenkapelle-1280\.webp/);
    for (const x of [about.title, about.intro.slice(0, 40), ...about.sections.map((z) => z.title), ...about.facts.map((f) => f.value), about.signature]) assert.match(alle("ueber-mich"), new RegExp(x.replace(/[()?+*.]/g, "\\$&")));
    assert.equal(s["ueber-mich"].bloecke.find((b) => b.typ === "inhalte.fakten").daten.eintraege.length, about.facts.length);
    assert.ok(s.anfrage.bloecke.some((b) => b.typ === "kontakt.formular"));
    assert.match(alle("widerruf"), /vierzehn Tagen/);
    assert.match(alle("versand"), /3–5 Werktage/);
    const r = rechtstexteAusSite(site);
    for (const art of ["impressum", "datenschutz", "agb"]) {
      assert.match(r[art].inhalt, /Entwurf/);
      assert.match(r[art].inhalt, new RegExp(site.legal.name));
    }
    assert.match(r.agb.inhalt, /§ 5 Handarbeit/, "Branchen-Paragraph aus site.json");
    assert.match(r.impressum.inhalt, /Kleinunternehmerin/);
    assert.doesNotMatch(r.agb.inhalt, /Stripe/, "keine Behauptungen über einen Zahlungsanbieter, den es hier nicht gibt");
  });
});

describe("Prüfung und Export ohne Datenbank (--ohne-db, wie `mylib check`)", () => {
  test("tenant.json startet im Kernel ohne Kontrast-Warnung, Seiten bestehen Block-Schema und Port-Prüfung, Navigation zeigt auf vorhandene Seiten", async () => {
    const p = await pruefe({ tenant: "maschenwerk" });
    assert.deepEqual(p.warnungen, [], "keine Kontrast-Warnung");
    assert.deepEqual(p.seiten.map((s) => s.pfad).sort(), ["anfrage", "start", "ueber-mich", "versand", "widerruf"]);
    assert.ok(p.seiten.every((s) => s.veroeffentlicht));
    assert.ok(p.rahmen.erlaubt.includes("kontakt.formular"));
    assert.ok(p.rahmen.rechtslinks.some((l) => l.pfad === "/dsgvo/agb"), "AGB im Fuß");
    assert.deepEqual(p.rahmen.navigation.map((n) => n.pfad), ["/katalog", "/anfrage", "/ueber-mich", "/bestellung/warenkorb"]);
    const start = p.seiten.find((s) => s.pfad === "start");
    assert.deepEqual(start.bloecke.slice(-1).map((b) => b.typ), ["newsletter.anmelden"], "Newsletter am Ende der Startseite");
    assert.ok(!start.bloecke.some((b) => b.typ === "kontakt.formular"), "Formular steht auf /anfrage, nicht doppelt auf der Startseite");
  });

  test("Export: alle Seiten als HTML, Bühne mit Wandbild, Fußlinks, App-Hülle, Schriften, Logo, nichts aus skeletons/", async () => {
    const aus = mkdtempSync(join(tmpdir(), "s3-maschenwerk-"));
    try {
      const p = await pruefe({ tenant: "maschenwerk" });
      await exportiere(p, { aus });
      for (const f of ["index.html", "ueber-mich.html", "anfrage.html", "widerruf.html", "versand.html", "app.html", "404.html", "logo.svg", "favicon.png", "ruinenkapelle-1280.webp"]) assert.ok(existsSync(join(aus, f)), f);
      const h = readFileSync(join(aus, "index.html"), "utf8");
      assert.match(h, /ruinenkapelle-1280\.webp/);
      assert.match(h, /href="\/katalog"/);
      assert.match(h, /href="\/versand"/);
      assert.match(h, /href="\/widerruf"/);
      assert.match(h, /href="\/dsgvo\/agb"/);
      assert.match(readFileSync(join(aus, "anfrage.html"), "utf8"), /kontakt-formular/);
      assert.deepEqual(readdirSync(join(aus, "fonts")).sort(), ["figtree-latin-wght-normal.woff2", "texturina-latin-wght-normal.woff2"]);
      assert.match(readFileSync(join(aus, "api", "kernel", "theme.css"), "utf8"), /--accent:#8c2f45/);
      for (const d of readdirSync(join(aus, "assets")).filter((x) => x.endsWith(".js"))) assert.doesNotMatch(readFileSync(join(aus, "assets", d), "utf8"), /skeletons\//, d);
    } finally {
      rmSync(aus, { recursive: true, force: true });
    }
  });
});

describe("Daten aus der alten Datenbank (reine Abbildung, ohne DB)", () => {
  const alt = {
    produkte: [
      { id: "p1", sku: "TOP-1", title: "Top", description: "x", category: "tops", price_cents: 5900, vat_rate: 19, stock: null, active: true, production_days: 14, listed: true },
      { id: "p2", sku: "ANG-7", title: "Angebot", description: "", category: "tops", price_cents: 100, vat_rate: 19, stock: null, active: true, production_days: null, listed: false },
      { id: "p3", sku: "E 1/Sonder", title: "Einzel", description: "", category: "taschen", price_cents: 3200, vat_rate: 19, stock: 1, active: true, production_days: 9, listed: true },
    ],
    varianten: [
      { product_id: "p1", label: "S", stock: null, price_delta_cents: 0, position: 0, active: true },
      { product_id: "p1", label: "L", stock: null, price_delta_cents: 1000, position: 1, active: true },
      { product_id: "p1", label: "XL", stock: null, price_delta_cents: -100, position: 2, active: true },
    ],
    codes: [{ code: "A-10", percent_off: 10, amount_off_cents: null, min_order_cents: 2000, max_uses: 5, valid_until: "2027-01-31T00:00:00Z", active: true }, { code: "B-5", percent_off: null, amount_off_cents: 500, min_order_cents: 0, max_uses: null, valid_until: null, active: false }],
  };
  test("Produkte: Slug wie im Katalog, Fertigungszeit nur bei unbegrenztem Bestand, nicht gelistete und negative Aufpreise übersprungen", () => {
    const k = katalogAusAlt(alt);
    assert.deepEqual(k.produkte.map((p) => p.produkt.slug), ["top-1", "e-1-sonder"]);
    assert.equal(slugAus("TASCHE-MOND"), "tasche-mond");
    assert.deepEqual(k.produkte.map((p) => p.produkt.fertigungTage), [14, null], "Einzelstück (Bestand 1) hat keine Fertigungszeit");
    assert.deepEqual(k.produkte[0].varianten.map((v) => [v.label, v.aufpreisCent]), [["S", 0], ["L", 1000]]);
    assert.deepEqual([...k.uebersprungen].sort(), ["ANG-7: nicht gelistet (individuelles Angebot)", "TOP-1/XL: negativer Aufpreis"]);
  });
  test("Rabattcodes: Prozent oder Betrag, Datum als ISO", () => {
    assert.deepEqual(rabatteAusAlt(alt), [
      { code: "A-10", prozent: 10, mindestwertCent: 2000, maxNutzungen: 5, gueltigBis: "2027-01-31T00:00:00.000Z", aktiv: true },
      { code: "B-5", betragCent: 500, mindestwertCent: 0, maxNutzungen: null, gueltigBis: null, aktiv: false },
    ]);
  });
});

describe("Struktur: der Kunde braucht nichts aus skeletons/", () => {
  const ohneKommentare = (text) => text.split("\n").filter((z) => !/^\s*(\/\/|\*|\/\*)/.test(z)).join("\n");
  test("tenant.json, Seiten, Rechtstexte, package.json und Umstellungs-Code verweisen nicht auf skeletons/", () => {
    const ordner = join(wurzel, "clients", "maschenwerk");
    for (const f of ["tenant.json", "package.json", ...readdirSync(join(ordner, "inhalte")).map((x) => `inhalte/${x}`), ...readdirSync(join(ordner, "rechtstexte")).map((x) => `rechtstexte/${x}`)]) {
      assert.doesNotMatch(readFileSync(join(ordner, f), "utf8"), /skeletons/, f);
    }
    for (const f of ["bin/s3-umstellen-lib.mjs", "bin/s3-umstellen.mjs", "bin/kernel-export.mjs"]) assert.doesNotMatch(ohneKommentare(readFileSync(join(wurzel, f), "utf8")), /skeletons\//, f);
  });
  test("alle Bilder, die Seiten und Theme nennen, liegen in public/", () => {
    const pub = join(wurzel, "clients", "maschenwerk", "public");
    for (const bild of [site.brand.logo, site.brand.favicon, site.brand.shareImage]) assert.ok(existsSync(join(pub, bild)), bild);
  });
});
