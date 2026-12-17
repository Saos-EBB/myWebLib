// U-s3: Umstellung S3 → Kernel, Teile ohne Datenbank: Generator gegen eine neutrale Fixture (bin/s3-umstellen/fixtures/quelle, erfundener
// „Testladen“; site.json, about.json und client.json von maschenwerk gibt es seit U-loeschen nicht mehr), Dateien des Kunden maschenwerk
// (nur tenant.json, inhalte, rechtstexte, public), Theme-Abbildung und Kontrast, Prüfung des Kernels, nichts aus skeletons/, Export, Saos-Werte.
// DB-Teile (Datenschritt gegen die Fixture-DB, Kauf-Durchlauf): bin/durchlauf-s3.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { exportiere, pruefe } from "./kernel-export.mjs";
import {
  FREMDE_BLOECKE, ausgelassenAusSite, farbenAus, katalogAusAlt, rabatteAusAlt, rechtstexteAusSite, schriftenAusSite, seitenAusSite, seitenUndRechtstexteAusOrdner, slugAus, tenantAusSite,
} from "./s3-umstellen-lib.mjs";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const lies = (datei) => JSON.parse(readFileSync(join(wurzel, "clients", "maschenwerk", datei), "utf8"));
const QUELLE = join(wurzel, "bin", "s3-umstellen", "fixtures", "quelle");
const quelle = (datei) => JSON.parse(readFileSync(join(QUELLE, datei), "utf8"));
const site = quelle("site.json");
const about = quelle("about.json");
const client = quelle("client.json");

describe("tenantAusSite: S3-Steckbrief → Kernel-Format (Fixture)", () => {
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
    for (const n of ["surface-container-high", "error-container", "tint-rose", "theme\\.css", "theme.frame", "theme.arch", "pirata-one", "texts.en", "shop.pbIntro"]) assert.match(aus, new RegExp(n), n);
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

describe("Skript dateien (Fixture) und Dateien des Kunden", () => {
  const lauf = (kunden, ...args) => spawnSync("node", [join(wurzel, "bin", "s3-umstellen.mjs"), ...args], { env: { ...process.env, MYLIB_CLIENTS: kunden }, encoding: "utf8" });
  const hash = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
  test("ohne --quelle: Exit 2, die tenant.json von maschenwerk bleibt unverändert (Handwerte versandarten, fristAb), auch mit --ueberschreiben", () => {
    const echt = join(wurzel, "clients", "maschenwerk");
    const vorher = [hash(join(echt, "tenant.json")), ...readdirSync(join(echt, "inhalte")).map((f) => hash(join(echt, "inhalte", f)))];
    const r = lauf(join(wurzel, "clients"), "dateien", "maschenwerk", "--ueberschreiben");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Quelle gelöscht \(U-loeschen\); --quelle <ordner> mit client\.json\/site\.json\/about\.json angeben/);
    assert.deepEqual([hash(join(echt, "tenant.json")), ...readdirSync(join(echt, "inhalte")).map((f) => hash(join(echt, "inhalte", f)))], vorher);
  });
  test("mit --quelle (Fixture) in einem Temp-Ordner: tenant.json, inhalte/*.json, rechtstexte/*.json, Logo und Favicon = Ausgabe der Funktionen", () => {
    const d = mkdtempSync(join(tmpdir(), "s3-quelle-"));
    try {
      const r = lauf(d, "dateien", "neu", "--quelle", QUELLE, "--port", "8190");
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /dateien --ueberschreiben. setzt sie zurück/, "Hinweis auf die Handwerte bleibt");
      const lese = (f) => JSON.parse(readFileSync(join(d, "neu", f), "utf8"));
      assert.deepEqual(lese("tenant.json"), tenantAusSite(site, client, { webPort: 8190 }));
      const seiten = seitenAusSite(site, about);
      assert.deepEqual(readdirSync(join(d, "neu", "inhalte")).sort(), Object.keys(seiten).map((p) => `${p}.json`).sort());
      for (const [pfad, x] of Object.entries(seiten)) assert.deepEqual(lese(`inhalte/${pfad}.json`), x, pfad);
      for (const [art, x] of Object.entries(rechtstexteAusSite(site))) assert.deepEqual(lese(`rechtstexte/${art}.json`), x, art);
      assert.equal(lauf(d, "dateien", "neu", "--quelle", QUELLE).status, 1, "ohne --ueberschreiben nichts überschreiben");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  test("seitenUndRechtstexteAusOrdner liest genau die Dateien von `dateien` zurück; maschenwerk hat seine fünf Seiten und drei Rechtstexte", () => {
    const d = mkdtempSync(join(tmpdir(), "s3-quelle-"));
    try {
      assert.equal(lauf(d, "dateien", "neu", "--quelle", QUELLE).status, 0);
      const x = seitenUndRechtstexteAusOrdner(join(d, "neu"));
      assert.deepEqual(x.seiten, seitenAusSite(site, about));
      assert.deepEqual(x.rechtstexte, rechtstexteAusSite(site));
      assert.deepEqual(seitenUndRechtstexteAusOrdner(join(d, "gibt-es-nicht")), { seiten: {}, rechtstexte: {} });
    } finally { rmSync(d, { recursive: true, force: true }); }
    const m = seitenUndRechtstexteAusOrdner(join(wurzel, "clients", "maschenwerk"));
    assert.deepEqual(Object.keys(m.seiten).sort(), ["anfrage", "start", "ueber-mich", "versand", "widerruf"]);
    assert.deepEqual(Object.keys(m.rechtstexte).sort(), ["agb", "datenschutz", "impressum"]);
  });
  test("Texte aus site.json und about.json sind in den Seiten: Überzeile, Titel, Abschnitte, Fakten, Gruß; Rechtstexte nennen Verkäufer und bleiben Entwurf", () => {
    const s = seitenAusSite(site, about);
    const alle = (p) => JSON.stringify(s[p]);
    assert.match(alle("start"), new RegExp(site.texts.de["shop.heroTitle"]));
    assert.match(alle("start"), /testbild-1280\.webp/);
    for (const x of [about.title, about.intro.slice(0, 40), ...about.sections.map((z) => z.title), ...about.facts.map((f) => f.value), about.signature]) assert.match(alle("ueber-mich"), new RegExp(x.replace(/[()?+*.]/g, "\\$&")));
    assert.equal(s["ueber-mich"].bloecke.find((b) => b.typ === "inhalte.fakten").daten.eintraege.length, about.facts.length);
    assert.ok(s.anfrage.bloecke.some((b) => b.typ === "kontakt.formular"));
    assert.match(alle("widerruf"), /vierzehn Tagen/);
    assert.match(alle("versand"), /2–4 Werktage/);
    const r = rechtstexteAusSite(site);
    for (const art of ["impressum", "datenschutz", "agb"]) {
      assert.match(r[art].inhalt, /Entwurf/);
      assert.match(r[art].inhalt, new RegExp(site.legal.name));
    }
    assert.match(r.agb.inhalt, /§ 5 Testabschnitt/, "Branchen-Paragraph aus site.json");
    assert.match(r.impressum.inhalt, /Kleinunternehmerin/);
    assert.doesNotMatch(r.agb.inhalt, /Stripe/, "keine Behauptungen über einen Zahlungsanbieter, den es hier nicht gibt");
  });
  test("maschenwerk: Dateien sind Entwurf, nennen die Verkäuferin und keinen Zahlungsanbieter", () => {
    for (const art of ["impressum", "datenschutz", "agb"]) {
      const t = lies(`rechtstexte/${art}.json`);
      assert.equal(t.art, art);
      assert.match(t.inhalt, /Entwurf/);
    }
    assert.doesNotMatch(lies("rechtstexte/agb.json").inhalt, /Stripe/);
    assert.ok(lies("inhalte/start.json").veroeffentlicht);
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
  test("alle Bilder, die Seiten und Theme nennen, liegen in public/; die gelöschten Dateien sind weg", () => {
    const ordner = join(wurzel, "clients", "maschenwerk");
    const pub = join(ordner, "public");
    for (const bild of ["logo.svg", "favicon.png"]) assert.ok(existsSync(join(pub, bild)), bild);
    for (const f of readdirSync(join(ordner, "inhalte"))) {
      for (const [, src] of readFileSync(join(ordner, "inhalte", f), "utf8").matchAll(/"src":\s*"\/([^"]+)"/g)) assert.ok(existsSync(join(pub, src)), `${f}: ${src}`);
    }
    for (const f of ["site.json", "about.json", "client.json", "design.md", "public/mondnacht.css", "public/bogen.webp", "public/bogen-maske.png"]) assert.equal(existsSync(join(ordner, f)), false, `${f} ist gelöscht`);
  });
});
