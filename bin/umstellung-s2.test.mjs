// U-s2, Akzeptanztests 10, 12, 16 (ohne Datenbank): Umstellungs-Skript (gegen eine neutrale Fixture, U-loeschen), tenant.json je Kunde, Export, Struktur.
// DB-Teile (Datenschritt, Kauf-Durchlauf): bin/durchlauf-s2.test.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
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
const KUNDEN = ["halde", "kern", "zirbn"];
const lies = (slug, datei) => JSON.parse(readFileSync(join(wurzel, "clients", slug, datei), "utf8"));
// Neutrale Quelle (erfundener „Testrad“-Steckbrief, kein Kundentext): die client.json der Kunden gibt es seit U-loeschen nicht mehr
const QUELLE = join(wurzel, "bin", "s2-umstellen", "fixtures", "quelle");
const fixture = () => JSON.parse(readFileSync(join(QUELLE, "client.json"), "utf8"));
/** Slug des Produkts aus den Kaufen-Blöcken der Startseite (clients/<slug>/inhalte/start.json). */
const kaufenProdukt = (slug) => {
  const s = lies(slug, "inhalte/start.json");
  const slugs = new Set(s.bloecke.flatMap((b) => (b.daten?.schritte ?? []).flatMap((x) => x.bloecke ?? [])).filter((b) => b.typ === "bestellung.kaufen").map((b) => b.daten.produkt));
  assert.equal(slugs.size, 1, `${slug}: genau ein Produkt in den Kaufen-Blöcken`);
  return [...slugs][0];
};

describe("tenantAusClient: S2-Steckbrief → Kernel-Format (Fixture)", () => {
  test("Abbildung der Tokens: S2-Namen auf Kernel-Namen, glow = accent, Schriften aus den Fontsource-Paketen", () => {
    const t = tenantAusClient(fixture(), { webPort: 8103 });
    assert.equal(t.theme.tokens.text, "#10261a", "fg → text");
    assert.equal(t.theme.tokens["text-soft"], "#2c4636", "soft → text-soft");
    assert.equal(t.theme.tokens["on-accent"], "#f4f7ee", "accent-fg → on-accent");
    assert.equal(t.theme.tokens["font-display"], '"Gabarito Variable", system-ui, sans-serif');
    assert.equal(t.theme.tokens.glow, t.theme.tokens.accent);
    assert.equal(t.theme.tokens.radius, "999px");
    assert.deepEqual(t.theme.schriften.map((s) => s.datei), ["/fonts/gabarito-latin-wght-normal.woff2", "/fonts/rethink-sans-latin-wght-normal.woff2"]);
    for (const k of Object.keys(t.theme.tokens)) assert.ok(!["fg", "soft", "accent-fg", "display", "body"].includes(k), `S2-Name ${k} übrig`);
    assert.throws(() => tenantAusClient({ ...fixture(), theme: { tokens: { fehlt: "1" }, fonts: [] } }), /fehlt/);
    assert.throws(() => schriftenAusClient({ theme: { fonts: ["@fontsource/unbekannt"] } }), /Tabelle/);
  });
  test("Module: kontakt nur mit contact, newsletter nur mit newsletter; Anker der Navigation", () => {
    const m = (c) => Object.keys(tenantAusClient(c).module).sort();
    assert.deepEqual(m(fixture()), ["bestellung", "inhalte", "katalog", "kontakt", "medien", "newsletter", "web-kit", "zahlung"]);
    assert.deepEqual(m({ ...fixture(), modules: ["newsletter"] }), ["bestellung", "inhalte", "katalog", "medien", "newsletter", "web-kit", "zahlung"], "ohne contact: kein Kontaktformular");
    assert.deepEqual(m({ ...fixture(), modules: undefined }), ["bestellung", "inhalte", "katalog", "medien", "web-kit", "zahlung"]);
    assert.deepEqual(navigationAusClient(fixture()).map((n) => n.pfad), ["#story-0", "#story-2", "#details"]);
  });
  test("Saos-Werte sind null und werden nie erfunden", () => {
    const t = tenantAusClient(fixture());
    assert.deepEqual(t.module.katalog, { waehrung: "EUR", steuersaetze: null, bestandswarnungAb: null });
    for (const k of ["versandarten", "linkTage", "verfallStunden", "nachfassStunden", "pfandSteuersatz"]) assert.equal(t.module.bestellung[k], null, `bestellung.${k}`);
    assert.equal(t.module.zahlung.anbieter, "fake");
    assert.equal(versandAusClient(fixture()).steuersatz, null);
    assert.equal(versandAusClient(fixture()).preisCent, 490);
  });
});

describe("Katalog aus client.json (Fixture)", () => {
  test("Varianten = variants(), 12 SKUs + 2 Zubehör-Produkte, Pfand am Produkt", () => {
    const c = fixture();
    const k = katalogAusClient(c);
    assert.equal(k.length, 3);
    assert.equal(k.find((p) => p.produkt.sku === "rad").varianten.length, 12);
    assert.deepEqual(k.filter((p) => p.produkt.kategorie === "zubehoer").map((p) => p.produkt.sku), ["klingel", "licht"]);
    for (const p of c.products.filter((x) => (x.options ?? []).length)) {
      const soll = variants(p);
      const ist = k.find((x) => x.produkt.sku === p.slug).varianten;
      assert.deepEqual(ist.map((v) => v.sku), soll.map((v) => v.sku));
      assert.deepEqual(ist.map((v) => v.aufpreisCent + p.priceCents), soll.map((v) => v.priceCents), "Preis = Grundpreis + Aufpreis");
      for (const v of ist) assert.ok(v.label.length <= 60 && v.sku.length <= 40);
    }
    assert.equal(k[0].produkt.pfandCent, 600);
    assert.equal(k[1].produkt.pfandCent, null);
  });
});

describe("Skript dateien: nur mit --quelle (U-loeschen)", () => {
  const lauf = (wurzelKunden, ...args) => spawnSync("node", [join(wurzel, "bin", "s2-umstellen.mjs"), ...args], { env: { ...process.env, MYLIB_CLIENTS: wurzelKunden }, encoding: "utf8" });
  const hash = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
  test("ohne --quelle: Exit 2, nichts geschrieben, die echte tenant.json bleibt unverändert", () => {
    const d = mkdtempSync(join(tmpdir(), "s2-quelle-"));
    try {
      const echt = join(wurzel, "clients", "halde", "tenant.json");
      const vorher = hash(echt);
      const r = lauf(join(wurzel, "clients"), "dateien", "halde", "--ueberschreiben");
      assert.equal(r.status, 2);
      assert.match(r.stderr, /Quelle gelöscht \(U-loeschen\); --quelle <ordner>/);
      assert.equal(hash(echt), vorher);
      const r2 = lauf(d, "dateien", "neu", "--quelle", join(d, "gibt-es-nicht"));
      assert.equal(r2.status, 2);
      assert.equal(existsSync(join(d, "neu")), false);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  test("mit --quelle (Fixture): schreibt tenant.json, inhalte/start.json, rechtstexte = Ausgabe der Funktionen; zweiter Lauf ohne --ueberschreiben Exit 1", () => {
    const d = mkdtempSync(join(tmpdir(), "s2-quelle-"));
    try {
      const r = lauf(d, "dateien", "neu", "--quelle", QUELLE, "--port", "8190");
      assert.equal(r.status, 0, r.stderr);
      const c = fixture();
      const lese = (f) => JSON.parse(readFileSync(join(d, "neu", f), "utf8"));
      assert.deepEqual(lese("tenant.json"), tenantAusClient(c, { webPort: 8190 }));
      assert.deepEqual(lese("inhalte/start.json"), startSeiteAusClient(c).seite);
      for (const [art, t] of Object.entries(rechtstexteAusClient(c))) assert.deepEqual(lese(`rechtstexte/${art}.json`), t);
      assert.deepEqual(startSeiteAusClient(c).ausgelassen, ["page.footer: Fußzeile (Layout)"]);
      assert.deepEqual(lese("tenant.json").module.inhalte.fremdeBloecke, FREMDE_BLOECKE);
      assert.equal(lauf(d, "dateien", "neu", "--quelle", QUELLE).status, 1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  test("echte Kunden: tenant.json trägt FREMDE_BLOECKE, Startseite und Rechtstexte liegen als Dateien da", () => {
    for (const slug of KUNDEN) {
      assert.deepEqual(lies(slug, "tenant.json").module.inhalte.fremdeBloecke, FREMDE_BLOECKE);
      assert.ok(lies(slug, "inhalte/start.json").veroeffentlicht);
      for (const art of ["impressum", "datenschutz"]) assert.equal(lies(slug, `rechtstexte/${art}.json`).art, art);
    }
  });
});

describe("Prüfung und Export ohne Datenbank (--ohne-db, wie `mylib check`)", () => {
  for (const slug of KUNDEN) {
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
    for (const slug of KUNDEN) {
      const aus = mkdtempSync(join(tmpdir(), `s2-${slug}-`));
      try {
        const p = await pruefe({ tenant: slug });
        await exportiere(p, { aus });
        const html = readFileSync(join(aus, "index.html"), "utf8");
        assert.match(html, new RegExp(`href="/katalog/${kaufenProdukt(slug)}"`), "Kaufen: Link ohne JavaScript");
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
    for (const slug of KUNDEN) {
      for (const f of readdirSync(join(wurzel, "clients", slug)).filter((x) => /\.(ts|css|json)$/.test(x))) {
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
