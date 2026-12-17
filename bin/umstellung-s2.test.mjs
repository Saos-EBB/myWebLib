// U-s2, Akzeptanztests 10, 12, 16 (ohne Datenbank): Umstellungs-Skript, tenant.json je Kunde, Export, Struktur.
// DB-Teile (Datenschritt, Kauf-Durchlauf): bin/durchlauf-s2.test.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { exportiere, pruefe } from "./kernel-export.mjs";
import { FREMDE_BLOECKE, katalogAusClient, navigationAusClient, rechtstexteAusClient, schriftenAusClient, startSeiteAusClient, tenantAusClient, versandAusClient } from "./s2-umstellen-lib.mjs";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { variants } = require(join(wurzel, "packages/core/dist/index.js"));
const inhalte = require(join(wurzel, "module/inhalte/dist/index.js"));
const KUNDEN = { halde: 8101, kern: 8102, zirbn: 8103 };
const lies = (slug, datei) => JSON.parse(readFileSync(join(wurzel, "clients", slug, datei), "utf8"));

describe("tenantAusClient: S2-Steckbrief → Kernel-Format", () => {
  test("Abbildung der Tokens: S2-Namen auf Kernel-Namen, glow = accent, Schriften aus den Fontsource-Paketen", () => {
    const t = tenantAusClient(lies("zirbn", "client.json"), { webPort: 8103 });
    assert.equal(t.theme.tokens.text, "#10261a", "fg → text");
    assert.equal(t.theme.tokens["text-soft"], "#2c4636", "soft → text-soft");
    assert.equal(t.theme.tokens["on-accent"], "#f4f7ee", "accent-fg → on-accent");
    assert.equal(t.theme.tokens["font-display"], '"Gabarito Variable", system-ui, sans-serif');
    assert.equal(t.theme.tokens.glow, t.theme.tokens.accent);
    assert.equal(t.theme.tokens.radius, "999px");
    assert.deepEqual(t.theme.schriften.map((s) => s.datei), ["/fonts/gabarito-latin-wght-normal.woff2", "/fonts/rethink-sans-latin-wght-normal.woff2"]);
    for (const k of Object.keys(t.theme.tokens)) assert.ok(!["fg", "soft", "accent-fg", "display", "body"].includes(k), `S2-Name ${k} übrig`);
    assert.throws(() => tenantAusClient({ ...lies("halde", "client.json"), theme: { tokens: { fehlt: "1" }, fonts: [] } }), /fehlt/);
    assert.throws(() => schriftenAusClient({ theme: { fonts: ["@fontsource/unbekannt"] } }), /Tabelle/);
  });
  test("Module je Kunde: kontakt nur mit contact, newsletter nur mit newsletter; Anker der Navigation", () => {
    const m = (slug) => Object.keys(tenantAusClient(lies(slug, "client.json")).module).sort();
    assert.deepEqual(m("halde"), ["bestellung", "inhalte", "katalog", "kontakt", "medien", "newsletter", "web-kit", "zahlung"]);
    assert.deepEqual(m("kern"), m("halde"));
    assert.deepEqual(m("zirbn"), ["bestellung", "inhalte", "katalog", "medien", "newsletter", "web-kit", "zahlung"], "zirbn: kein Kontaktformular");
    assert.deepEqual(navigationAusClient(lies("kern", "client.json")).map((n) => n.pfad), ["#story-1", "#story-3", "#story-7", "#story-8"]);
    assert.equal(lies("zirbn", "client.json").nav.at(-1).href, "#details", "details bleibt");
  });
  test("Saos-Werte sind null und werden nie erfunden", () => {
    for (const slug of Object.keys(KUNDEN)) {
      const t = tenantAusClient(lies(slug, "client.json"));
      assert.deepEqual(t.module.katalog, { waehrung: "EUR", steuersaetze: null, bestandswarnungAb: null });
      for (const k of ["versandarten", "linkTage", "verfallStunden", "nachfassStunden", "pfandSteuersatz"]) assert.equal(t.module.bestellung[k], null, `${slug}: bestellung.${k}`);
      assert.equal(t.module.zahlung.anbieter, "fake");
      assert.equal(versandAusClient(lies(slug, "client.json")).steuersatz, null);
    }
    assert.equal(versandAusClient(lies("halde", "client.json")).preisCent, 490);
    assert.equal(versandAusClient(lies("kern", "client.json")).preisCent, 0);
    assert.equal(versandAusClient(lies("zirbn", "client.json")).preisCent, 590);
  });
});

describe("Katalog aus client.json", () => {
  test("Varianten je Kunde = variants(), SKUs gleich wie heute; halde 4, kern 12 + 4 Ersatzteile, zirbn 4", () => {
    const zahl = (slug) => katalogAusClient(lies(slug, "client.json"));
    assert.equal(zahl("halde").reduce((a, p) => a + p.varianten.length, 0), 4);
    assert.equal(zahl("zirbn").reduce((a, p) => a + p.varianten.length, 0), 4);
    const kern = zahl("kern");
    assert.equal(kern.length, 5);
    assert.equal(kern.find((p) => p.produkt.sku === "kern14").varianten.length, 12);
    assert.deepEqual(kern.filter((p) => p.produkt.kategorie === "zubehoer").map((p) => p.produkt.sku), ["akku", "tastatur-deck", "luefter", "display"]);
    for (const slug of Object.keys(KUNDEN)) {
      const c = lies(slug, "client.json");
      for (const p of c.products.filter((x) => (x.options ?? []).length)) {
        const soll = variants(p);
        const ist = zahl(slug).find((x) => x.produkt.sku === p.slug).varianten;
        assert.deepEqual(ist.map((v) => v.sku), soll.map((v) => v.sku));
        assert.deepEqual(ist.map((v) => v.aufpreisCent + p.priceCents), soll.map((v) => v.priceCents), "Preis = Grundpreis + Aufpreis");
        for (const v of ist) assert.ok(v.label.length <= 60 && v.sku.length <= 40);
      }
    }
    assert.equal(zahl("zirbn")[0].produkt.pfandCent, 600);
    assert.equal(zahl("halde")[0].produkt.pfandCent, null);
  });
});

describe("Dateien je Kunde = Ausgabe der Funktionen (Skript und eingecheckte Dateien stimmen überein)", () => {
  for (const [slug, port] of Object.entries(KUNDEN)) {
    test(`${slug}: tenant.json, inhalte/start.json, rechtstexte`, () => {
      const c = lies(slug, "client.json");
      assert.deepEqual(lies(slug, "tenant.json"), tenantAusClient(c, { webPort: port }));
      assert.deepEqual(lies(slug, "inhalte/start.json"), startSeiteAusClient(c).seite);
      for (const [art, t] of Object.entries(rechtstexteAusClient(c))) assert.deepEqual(lies(slug, `rechtstexte/${art}.json`), t);
      assert.deepEqual(startSeiteAusClient(c).ausgelassen, ["page.footer: Fußzeile (Layout)"]);
      assert.deepEqual(lies(slug, "tenant.json").module.inhalte.fremdeBloecke, FREMDE_BLOECKE);
    });
  }
});

describe("Prüfung und Export ohne Datenbank (--ohne-db, wie `mylib check`)", () => {
  for (const slug of Object.keys(KUNDEN)) {
    test(`${slug}: tenant.json startet im Kernel, Seite besteht Block-Schema und Port-Prüfung, Navigation zeigt auf vorhandene Anker`, async () => {
      const p = await pruefe({ tenant: slug });
      assert.deepEqual(p.warnungen, [], "keine Kontrast-Warnung");
      const start = p.seiten.find((s) => s.pfad === "start");
      assert.ok(start.veroeffentlicht);
      assert.equal(await inhalte.pruefeFremde(p.kernel.module.find((m) => m.manifest.name === "inhalte").kontext, start.bloecke).then((f) => f.length), 0);
      const angehaengt = start.bloecke.slice(-2).map((b) => b.typ);
      assert.deepEqual(angehaengt.includes("kontakt.formular"), slug !== "zirbn", "Kontaktformular nur mit Modul");
      assert.ok(angehaengt.includes("newsletter.anmelden") || start.bloecke.at(-1).typ === "newsletter.anmelden");
      assert.ok(p.rahmen.erlaubt.includes("bestellung.kaufen") && p.rahmen.erlaubt.includes("newsletter.anmelden"));
    });
  }

  test("Export je Kunde: Startseite mit Kaufen-Link ohne JS, App-Hülle, Szene, Schriften, nichts aus skeletons/", async () => {
    for (const [slug] of Object.entries(KUNDEN)) {
      const aus = mkdtempSync(join(tmpdir(), `s2-${slug}-`));
      try {
        const p = await pruefe({ tenant: slug });
        await exportiere(p, { aus });
        const html = readFileSync(join(aus, "index.html"), "utf8");
        assert.match(html, new RegExp(`href="/katalog/${lies(slug, "client.json").page.product}"`), "Kaufen: Link ohne JavaScript");
        assert.match(html, /<link rel="stylesheet" href="\/api\/kernel\/theme\.css">/);
        assert.match(html, /id="story-0"/, "Sprungziele der Bühne");
        assert.match(html, /Warenkorb/, "Menü mit Warenkorb");
        assert.ok(existsSync(join(aus, "app.html")), "App-Hülle für Warenkorb, Kasse, Anmeldung, Verwaltung");
        assert.match(readFileSync(join(aus, "app.html"), "utf8"), /<div id="app"><\/div>/);
        assert.ok(readdirSync(join(aus, "fonts")).length >= 1);
        const dateien = readdirSync(join(aus, "assets"));
        assert.ok(dateien.some((d) => /^scene-/.test(d)), "Szene des Kunden als eigener Chunk");
        for (const d of dateien.filter((x) => x.endsWith(".js"))) assert.doesNotMatch(readFileSync(join(aus, "assets", d), "utf8"), /skeletons\//, `${d} verweist auf skeletons/`);
      } finally {
        rmSync(aus, { recursive: true, force: true });
      }
    }
  });
});

describe("Struktur (Test 16): die drei Kunden und die App brauchen nichts aus skeletons/", () => {
  const ohneKommentare = (text) => text.split("\n").filter((z) => !/^\s*(\/\/|\*|\/\*)/.test(z)).join("\n");
  test("scene.ts, Pakete und tenant.json der Kunden verweisen nicht auf skeletons/", () => {
    for (const slug of Object.keys(KUNDEN)) {
      for (const f of readdirSync(join(wurzel, "clients", slug)).filter((x) => /\.(ts|css|json)$/.test(x) && x !== "client.json")) {
        assert.doesNotMatch(ohneKommentare(readFileSync(join(wurzel, "clients", slug, f), "utf8")), /skeletons/, `${slug}/${f}`);
      }
      const importe = [...readFileSync(join(wurzel, "clients", slug, "scene.ts"), "utf8").matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
      assert.ok(importe.every((i) => i === "three" || i === "@studio" || i.startsWith("three/")), `${slug}: Importe ${importe.join(", ")}`);
    }
  });
  test("Export, App und Mandanten-Code im Repo: kein Pfad nach skeletons/ im Code (nur in Kommentaren als Herkunft)", () => {
    for (const f of ["bin/kernel-export.mjs", "bin/s2-umstellen-lib.mjs", "bin/s2-umstellen.mjs", "packages/web/src/app.tsx", "packages/web/src/konto-seiten.tsx", "packages/web/src/buehne/buehne.ts", "packages/web/src/buehne/studio.ts"]) {
      assert.doesNotMatch(ohneKommentare(readFileSync(join(wurzel, f), "utf8")), /skeletons\//, f);
    }
  });
});
