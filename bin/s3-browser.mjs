#!/usr/bin/env node
// Browser-Abnahme des S3-Kunden maschenwerk auf dem Kernel (U-s3): echter Kernel (bin/kernel-start.mjs) mit Postgres, Export des Kunden
// hinter einem kleinen Server, der die Routen des Caddyfile.kernel nachbildet, Chromium per Playwright. Wie bin/s2-browser.mjs.
// Saos-unabhängig: die Saos-Felder bekommen NUR HIER Testwerte (Datei clients/<slug>/.tenant-browser.json, wird wieder gelöscht).
//   KERNEL_TEST_PG=postgres://postgres:pw@127.0.0.1:55820/postgres PLAYWRIGHT_CORE=<Pfad zu playwright-core> \
//   BROWSER=/usr/bin/brave-browser node bin/s3-browser.mjs [--bilder <ordner>]
// Playwright ist keine Abhängigkeit des Repos (wie packages/web/demo/e2e.ts); ohne PLAYWRIGHT_CORE bricht das Skript ab.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { values: opt } = parseArgs({ options: { bilder: { type: "string" } } });
if (!process.env.KERNEL_TEST_PG || !process.env.PLAYWRIGHT_CORE) { console.error("KERNEL_TEST_PG und PLAYWRIGHT_CORE (Pfad zu playwright-core) setzen"); process.exit(2); }
const { chromium } = require(process.env.PLAYWRIGHT_CORE);
const { admin, testDb } = require(join(wurzel, "packages/kernel/dist/testdb.js"));
const { exportiere, pruefe } = await import("./kernel-export.mjs");

const SLUG = "maschenwerk";
const OWNER = { email: "owner@example.at", passwort: "owner-passwort-1" };
const SETUP = "s".repeat(40);
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png", ".txt": "text/plain", ".xml": "application/xml" };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

/** Bildet packages/betrieb/kernel/Caddyfile.kernel nach: Dateien zuerst, App-Hülle für Modul-Seiten, API und Seiten der Module an den Kernel. */
function vorschau(ordner, kernelPort) {
  return createServer((req, res) => {
    const pfad = new URL(req.url, "http://x").pathname;
    const zumKernel = /^\/(api\/|dsgvo\/(?!impressum$|datenschutz$|rechtsseite\.css$)|katalog(\/|$)|medien\/)/.test(pfad);
    if (zumKernel) {
      const p = request({ host: "127.0.0.1", port: kernelPort, path: req.url, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      p.on("error", () => { res.writeHead(502); res.end("Kernel nicht erreichbar"); });
      req.pipe(p);
      return;
    }
    const app = /^\/(bestellung\/|konto\/|zahlung\/|reklamation(\/|$)|bewertungen\/|admin(\/|$))/.test(pfad);
    const kandidaten = app ? ["app.html"] : [pfad.slice(1) || "index.html", `${pfad.slice(1)}.html`, `${pfad.slice(1)}/index.html`];
    const datei = kandidaten.filter((k) => !k.includes("..") && !/(^|\/)\./.test(k)).map((k) => join(ordner, k)).find((f) => existsSync(f) && statSync(f).isFile());
    res.setHeader("Content-Security-Policy", CSP);
    if (!datei) { res.writeHead(404, { "content-type": MIME[".html"] }); createReadStream(join(ordner, "404.html")).pipe(res); return; }
    res.writeHead(200, { "content-type": MIME[extname(datei)] ?? "application/octet-stream" });
    createReadStream(datei).pipe(res);
  });
}

const ordner = join(wurzel, "clients", SLUG);
// Überschrift der Startseite aus inhalte/start.json (site.json gibt es seit U-loeschen nicht mehr)
const startUeberschrift = JSON.parse(readFileSync(join(ordner, "inhalte", "start.json"), "utf8")).bloecke.find((b) => b.typ === "inhalte.text").daten.titel;
const tenant = JSON.parse(readFileSync(join(ordner, "tenant.json"), "utf8"));
// Testwerte, kein Kundenwert:
// maschenwerk ist Kleinunternehmer (U-s3b): keine Steuersätze. Eine Versandart ohne Preis bleibt wie in der echten tenant.json.
tenant.module.bestellung = { ...tenant.module.bestellung, versandarten: [{ id: "standard", name: "Versand", preisCent: 490 }, { id: "express", name: "Express", preisCent: null }], linkTage: 30, rate: { checkoutMax: 1000, leseMax: 1000 } };
tenant.module.reklamation = { fristTage: 30, fristAb: "versand", rate: { schreibenMax: 1000, leseMax: 1000 } };
tenant.module.konto = { hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 };
const webPort = 14810, kernelPort = 18810, web = `http://127.0.0.1:${webPort}`;
tenant.module.bestellung.basisUrl = web;
tenant.module.newsletter.basisUrl = `http://localhost:${webPort}`;
const tenantDatei = join(ordner, ".tenant-browser.json");
writeFileSync(tenantDatei, JSON.stringify(tenant, null, 2));
const DB = "s3_browser_maschenwerk", ALT = "s3_browser_alt";
const rollen = ["web_kit", "katalog", "medien", "zahlung", "rechnungen", "bestellung", "inhalte", "kontakt", "newsletter", "reklamation", "bewertungen"];
const t = await testDb(DB, rollen);
const aus = join(wurzel, "node_modules", ".cache", "s3-browser");
rmSync(aus, { recursive: true, force: true });
let kernel, server, browser;
const log = [];
try {
  await admin(`DROP DATABASE IF EXISTS ${ALT} WITH (FORCE)`);
  await admin(`CREATE DATABASE ${ALT}`);
  for (const f of ["alt-schema.sql", "demo-alt.sql"]) await admin(readFileSync(join(wurzel, "bin/s3-umstellen/fixtures", f), "utf8"), ALT);
  await admin("INSERT INTO shop_discount_codes (code, percent_off, min_order_cents, max_uses) VALUES ('WILLKOMMEN', 10, 2000, 100)", ALT);
  const altUrl = new URL(process.env.KERNEL_TEST_PG); altUrl.pathname = `/${ALT}`;

  const p = await pruefe({ tenant: tenantDatei });
  await exportiere(p, { aus });
  const env = {
    ...process.env, NODE_ENV: "test", KERNEL_MIGRATOR_URL: t.db.migratorUrl, KERNEL_MODUL_URL: t.db.modulUrl, KERNEL_URL: t.db.kernelUrl, KERNEL_DB_MODULE_SECRET: t.db.moduleSecret,
    BESTELLUNG_LINK_SCHLUESSEL: "d".repeat(40), KERNEL_ALTCHA_SCHLUESSEL: "a".repeat(40), SETUP_TOKEN: SETUP, KERNEL_ORIGINS: web,
  };
  kernel = spawn(process.execPath, [join(wurzel, "bin/kernel-start.mjs"), "--tenant", tenantDatei, "--port", String(kernelPort)], { env, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((ok, nein) => {
    let text = "";
    const lies = (b) => { text += b; if (/Kernel läuft/.test(text)) ok(); };
    kernel.stdout.on("data", lies); kernel.stderr.on("data", lies);
    kernel.on("exit", (c) => nein(new Error(`kernel-start endete (${c}): ${text}`)));
  });
  const kernelUrl = `http://127.0.0.1:${kernelPort}`;
  const setup = await fetch(`${kernelUrl}/api/konto/setup`, { method: "POST", headers: { "content-type": "application/json", "x-setup-token": SETUP }, body: JSON.stringify({ ...OWNER, name: "owner" }) });
  assert.equal(setup.status, 201);
  // Datenschritt über die CLI (wie im Betrieb), Quelle = Kopie der Demo-Daten
  const d = spawnSync(process.execPath, [join(wurzel, "bin/s3-umstellen.mjs"), "daten", SLUG, "--url", kernelUrl, "--von", altUrl.toString(), "--steuersatz-aus-quelle", "--tenant", tenantDatei],
    { env: { ...process.env, ADMIN_EMAIL: OWNER.email, ADMIN_PASSWORD: OWNER.passwort }, encoding: "utf8" });
  assert.equal(d.status, 0, d.stdout + d.stderr);
  log.push(`Datenschritt: ${d.stdout.trim().split("\n").at(-1)}`);
  server = vorschau(aus, kernelPort);
  await new Promise((ok) => server.listen(webPort, "127.0.0.1", ok));

  browser = await chromium.launch({ executablePath: process.env.BROWSER ?? "/usr/bin/brave-browser", args: ["--no-sandbox"] });
  const fehler = [];
  const neueSeite = async (farbschema) => {
    const s = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: farbschema })).newPage();
    s.setDefaultTimeout(15_000);
    s.on("pageerror", (e) => fehler.push(`pageerror: ${e.message}`));
    s.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text() + (m.location()?.url ?? ""))) fehler.push(`console: ${m.text()}`); });
    s.on("response", (r) => { if (r.status() >= 400 && !r.url().endsWith("/favicon.ico")) fehler.push(`HTTP ${r.status()} ${r.url()}`); });
    return s;
  };
  const seite = await neueSeite("light");
  const bild = async (s, name) => { if (opt.bilder) { mkdirSync(opt.bilder, { recursive: true }); await s.screenshot({ path: join(opt.bilder, `${SLUG}-${name}.png`), fullPage: true }); } };
  globalThis.__zeigeFehler = async () => { console.error(`--- Konsole/Netz: ${fehler.join("\n")}\n--- Seite: ${(await seite.content()).slice(0, 1500)}`); };

  // 1. Seiten, hell und dunkel
  const dunkel = await neueSeite("dark");
  const farbe = (s) => s.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const SEITEN = [["/", "start"], ["/ueber-mich", "ueber-mich"], ["/anfrage", "anfrage"], ["/widerruf", "widerruf"], ["/versand", "versand"], ["/katalog", "katalog"], ["/katalog/top-sonne", "produkt"], ["/dsgvo/agb", "agb"], ["/dsgvo/impressum", "impressum"]];
  for (const [pfad, name] of SEITEN) {
    const r = await seite.goto(`${web}${pfad}`);
    assert.equal(r.status(), 200, pfad);
    await dunkel.goto(`${web}${pfad}`);
    // U-app: Standard-Look ist dunkel (theme.standardLook), auch auf einem hellen Gerät; hell nur über data-look="hell" am <html>
    assert.equal(await farbe(seite), "rgb(11, 14, 19)", `${pfad}: Standard-Look dunkel auch bei hellem Gerät`);
    await seite.evaluate(() => { document.documentElement.dataset.look = "hell"; });
    await bild(seite, `${name}-hell`); await bild(dunkel, `${name}-dunkel`);
    const [h, dk] = [await farbe(seite), await farbe(dunkel)];
    assert.notEqual(h, dk, `${pfad}: hell und dunkel unterscheiden sich`);
  }
  assert.equal(await farbe(seite), "rgb(243, 235, 224)", "hell (data-look): Pergament #f3ebe0");
  assert.equal(await farbe(dunkel), "rgb(11, 14, 19)", "dunkel: Nachtschwarz #0b0e13");
  await seite.goto(`${web}/`);
  await seite.getByRole("heading", { name: startUeberschrift }).waitFor();
  assert.equal(await seite.locator("#newsletter").count(), 1, "Newsletter auf der Startseite");
  await seite.goto(`${web}/anfrage`);
  assert.equal(await seite.locator("#kontakt").count(), 1, "Kontaktformular auf /anfrage");
  await seite.goto(`${web}/katalog`);
  assert.equal(await seite.locator(".katalog-karte").count(), 10, "alle 10 Artikel im Shop");
  await seite.goto(`${web}/katalog/top-sonne`);
  await seite.getByText(/fertig in ca\. 14 Tagen/).waitFor();
  log.push("Seiten hell und dunkel, Shop mit 10 Artikeln, Fertigungszeit: ok");

  // 2. Kaufen über das Formular der Produktseite → Warenkorb → Kasse → Testkasse → Status
  const wertM = await seite.locator("select#katalog-variante option").evaluateAll((os) => os.find((o) => /^M /.test(o.textContent ?? ""))?.getAttribute("value"));
  assert.ok(wertM, "Variante M im Formular");
  await seite.locator("select#katalog-variante").selectOption(wertM);
  await seite.getByRole("button", { name: "In den Warenkorb" }).click();
  await seite.waitForURL(/\/bestellung\/warenkorb\?hinzu=/);
  await seite.locator(".bestellung-tabelle tbody tr").first().waitFor();
  await bild(seite, "warenkorb");
  await seite.getByRole("link", { name: "Zur Kasse" }).click();
  await seite.waitForURL(/\/bestellung\/kasse$/);
  await seite.getByLabel("Name", { exact: true }).fill("Anna Muster");
  await seite.getByLabel("E-Mail").fill("anna@example.at");
  await seite.getByLabel("Lieferadresse", { exact: true }).fill("Weg 1, 80331 München");
  await seite.getByLabel("Land").selectOption("DE");
  await seite.locator(".bestellung-tabelle tbody tr").first().waitFor();
  await seite.getByRole("option", { name: "Express (Preis folgt)" }).waitFor({ state: "attached" });
  assert.equal(await seite.getByRole("option", { name: "Express (Preis folgt)" }).isDisabled(), true, "Versandart ohne Preis nicht wählbar");
  await bild(seite, "kasse");
  await seite.getByRole("button", { name: "Zahlungspflichtig bestellen" }).click();
  await seite.waitForURL(/\/zahlung\/fake\//);
  await seite.getByRole("button", { name: "Bezahlen" }).click();
  await seite.waitForURL(/\/bestellung\/status/);
  let bezahlt = false;
  for (let i = 0; i < 20 && !bezahlt; i++) { await seite.reload(); bezahlt = (await seite.locator(".bestellung-status").textContent().catch(() => "")).includes("Bezahlt"); if (!bezahlt) await seite.waitForTimeout(500); }
  assert.ok(bezahlt, "Status Bezahlt");
  await bild(seite, "status");
  // „Problem melden“ führt mit dem Bestell-Token zur Reklamation (Statusseite von bestellung, Modul reklamation aktiv)
  const meldenHref = await seite.getByRole("link", { name: "Problem melden" }).getAttribute("href");
  const token = new URL(meldenHref, web).searchParams.get("token");
  assert.ok(token, "Token im Link zur Reklamation");
  log.push("Kauf bis Bezahlt: ok");

  // 3. Reklamation und Bewertung über die Seiten der Module
  await seite.goto(`${web}/reklamation?token=${encodeURIComponent(token)}`);
  await seite.getByRole("heading", { name: "Problem melden" }).waitFor();
  await seite.getByLabel("Was ist das Problem?").selectOption("beschaedigt");
  await seite.getByLabel(/Beschreibung/).fill("Die Naht am Saum hat sich gelöst.");
  await bild(seite, "reklamation");
  await seite.getByRole("button", { name: "Absenden" }).click();
  await seite.getByText("Die Naht am Saum hat sich gelöst.").first().waitFor();
  const produktId = (await (await fetch(`${kernelUrl}/api/katalog/produkte/top-sonne`)).json()).id;
  await seite.goto(`${web}/bewertungen/${produktId}?token=${encodeURIComponent(token)}`);
  await seite.getByRole("heading", { name: "Bewertungen" }).waitFor();
  await seite.getByLabel("5").check().catch(async () => { await seite.locator('input[type="radio"]').last().check(); });
  await seite.getByLabel("Text (optional)").fill("Sitzt wie angegossen.");
  await bild(seite, "bewertung");
  await seite.getByRole("button", { name: "Bewertung abschicken" }).click();
  await seite.getByRole("status").first().waitFor().catch(() => {});
  log.push("Reklamation und Bewertung über die Seiten: ok");

  // 4. Anmeldung und Verwaltung
  await seite.goto(`${web}/admin`);
  await seite.waitForURL(/\/konto\/anmelden\?zurueck=%2Fadmin/);
  await seite.getByLabel("E-Mail").fill(OWNER.email);
  await seite.getByLabel("Passwort").fill(OWNER.passwort);
  await seite.getByRole("button", { name: "Anmelden" }).click();
  await seite.waitForURL(/\/admin$/);
  for (const name of ["Bestellungen", "Rechnungen", "Reklamationen", "Bewertungen", "Anfragen", "Newsletter", "Produkte"]) await seite.getByRole("link", { name }).first().waitFor();
  await bild(seite, "admin");
  // Bestellung: Versand, Verweis auf Rechnung
  await seite.goto(`${web}/admin/bestellung`);
  await seite.locator("table tbody tr").first().waitFor();
  await bild(seite, "admin-bestellung");
  await seite.locator("table tbody tr a").first().click();
  // Die Rechnung entsteht asynchron nach „bezahlt“: neu laden, bis der Link da ist.
  const rechnungLink = seite.getByRole("link", { name: /^Rechnung RE-/ });
  for (let versuch = 0; ; versuch++) {
    if (await rechnungLink.first().waitFor({ timeout: 3000 }).then(() => true, () => false)) break;
    assert.ok(versuch < 10, "Rechnung erscheint nicht im Bestell-Detail");
    await seite.reload();
  }
  await seite.getByLabel("Sendungsnummer (optional)").fill("DE-123");
  await seite.getByRole("button", { name: "Versendet" }).click();
  await seite.getByText(/Versendet/).first().waitFor();
  await bild(seite, "admin-bestellung-detail");
  // Rechnungen: Liste, PDF-Link, Storno mit Bestätigung
  await seite.goto(`${web}/admin/rechnungen`);
  await seite.locator("table tbody tr").first().waitFor();
  assert.equal(await seite.locator('a[href$="/pdf"]').count(), 1);
  const pdfAntwort = await seite.request.get(await seite.locator('a[href$="/pdf"]').first().evaluate((a) => a.href));
  assert.equal(pdfAntwort.status(), 200);
  assert.equal((await pdfAntwort.body()).subarray(0, 5).toString(), "%PDF-", "Rechnung als PDF");
  await bild(seite, "admin-rechnungen");
  await seite.getByRole("button", { name: "Stornieren" }).click();
  const dialog = seite.getByRole("dialog");
  await dialog.getByText(/lässt sich nicht zurücknehmen/).waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Rechnung stornieren" }).isDisabled(), true, "ohne Grund nicht möglich");
  await dialog.getByLabel(/Grund/).fill("Abnahme-Test: doppelt angelegt");
  await bild(seite, "admin-storno");
  await dialog.getByRole("button", { name: "Rechnung stornieren" }).click();
  await seite.locator("table tbody tr", { hasText: "ST-" }).waitFor();
  // Reklamation erstatten
  await seite.goto(`${web}/admin/reklamation`);
  await seite.locator("table tbody tr a").first().click();
  await seite.getByLabel(/Betrag/).fill("10,00");
  await seite.getByRole("button", { name: "Erstatten" }).click();
  await seite.locator(".reklamation-status").getByText(/Erstattung angefordert/).waitFor();
  await bild(seite, "admin-reklamation");
  // Bewertung freigeben
  await seite.goto(`${web}/admin/bewertungen`);
  await seite.getByRole("button", { name: "Freigeben" }).first().click();
  await seite.getByText("Sitzt wie angegossen.").first().waitFor();
  await bild(seite, "admin-bewertungen");
  await seite.goto(`${web}/bewertungen/${produktId}`);
  await seite.getByText("Sitzt wie angegossen.").waitFor();
  // Produkt anlegen
  await seite.goto(`${web}/admin/katalog/neu`);
  await seite.getByLabel("SKU").fill("NEU-1");
  await seite.getByLabel("Titel").fill("Stirnband „Kerzenschein“");
  await seite.getByLabel("Kategorie").fill("accessoires");
  await seite.getByLabel("Preis").fill("18,00");
  // Steuersatz bleibt leer (Kleinunternehmer)
  await seite.getByLabel(/Fertigungszeit/).fill("10");
  await bild(seite, "admin-katalog-neu");
  await seite.getByRole("button", { name: "Speichern" }).click();
  await seite.getByText("Gespeichert.").waitFor();
  await seite.goto(`${web}/katalog/neu-1`);
  await seite.getByText(/fertig in ca\. 10 Tagen/).waitFor();
  assert.deepEqual(fehler, [], `Konsole: ${fehler.join(" | ")}`);
  log.push("Anmeldung, Verwaltung (Bestellung, Rechnungen mit Storno, Reklamation, Bewertung, Produkt): ok");
} catch (e) {
  await globalThis.__zeigeFehler?.();
  console.error(e.stack ?? e);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  server?.close();
  kernel?.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  await t.abraeumen().catch(() => {});
  await admin(`DROP DATABASE IF EXISTS ${ALT} WITH (FORCE)`).catch(() => {});
  rmSync(tenantDatei, { force: true });
  rmSync(aus, { recursive: true, force: true });
}
console.log(log.map((l) => `${SLUG}: ${l}`).join("\n"));
