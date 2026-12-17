#!/usr/bin/env node
// Browser-Abnahme der S2-Kunden auf dem Kernel (U-s2, Test 15): echter Kernel (bin/kernel-start.mjs) mit Postgres, Export des
// Kunden hinter einem kleinen Server, der die Routen des Caddyfile.kernel nachbildet, Chromium per Playwright.
// Quelle der Daten: tenant.json, inhalte/, rechtstexte/ und ein Testprodukt (die client.json der Kunden gibt es seit U-loeschen nicht mehr).
// Saos-unabhängig: die Saos-Felder bekommen NUR HIER Testwerte (Datei clients/<slug>/.tenant-browser.json, wird wieder gelöscht).
//   KERNEL_TEST_PG=postgres://postgres:pw@127.0.0.1:55781/postgres PLAYWRIGHT_CORE=<Pfad zu playwright-core> \
//   BROWSER=/usr/bin/brave-browser node bin/s2-browser.mjs [--kunde halde] [--bilder <ordner>]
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
const { values: opt } = parseArgs({ options: { kunde: { type: "string" }, bilder: { type: "string" } } });
if (!process.env.KERNEL_TEST_PG || !process.env.PLAYWRIGHT_CORE) { console.error("KERNEL_TEST_PG und PLAYWRIGHT_CORE (Pfad zu playwright-core) setzen"); process.exit(2); }
const { chromium } = require(process.env.PLAYWRIGHT_CORE);
const { admin, testDb } = require(join(wurzel, "packages/kernel/dist/testdb.js"));
const { exportiere, pruefe } = await import("./kernel-export.mjs");
const { uebertrage } = await import("./s2-umstellen-lib.mjs");
const { seitenUndRechtstexteAusOrdner } = await import("./s3-umstellen-lib.mjs");

const KUNDEN = opt.kunde ? [opt.kunde] : ["halde", "kern", "zirbn"];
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

async function kunde(slug, nr) {
  const ordner = join(wurzel, "clients", slug);
  // Die client.json der Kunden gibt es seit U-loeschen nicht mehr: alles aus tenant.json und inhalte/, ein Testprodukt mit dem Slug aus dem Kaufen-Block
  const { seiten, rechtstexte } = seitenUndRechtstexteAusOrdner(ordner);
  const produktSlug = seiten.start.bloecke.flatMap((b) => (b.daten?.schritte ?? []).flatMap((x) => x.bloecke ?? [])).find((b) => b.typ === "bestellung.kaufen").daten.produkt;
  const testprodukt = { slug: produktSlug, name: "Testprodukt (Testwert)", priceCents: 4900, options: [{ key: "stufe", label: "Stufe", values: [{ value: "a", label: "A" }, { value: "b", label: "B", priceDeltaCents: 1000 }] }] };
  const original = JSON.parse(readFileSync(join(ordner, "tenant.json"), "utf8"));
  const tenant = structuredClone(original);
  // Testwerte, kein Kundenwert:
  tenant.module.katalog.steuersaetze = [20];
  tenant.module.bestellung = { ...tenant.module.bestellung, versandarten: [{ id: "standard", name: "Versand", preisCent: 490, steuersatz: 20 }], linkTage: 30, pfandSteuersatz: 20, rate: { checkoutMax: 1000, leseMax: 1000 } };
  tenant.module.rechnungen = { firma: { name: "Testfirma (Testwert)", adresse: "Teststraße 1, 1010 Wien" } };
  tenant.module.konto = { hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 };
  const webPort = 14790 + nr, kernelPort = 18790 + nr, web = `http://127.0.0.1:${webPort}`;
  tenant.module.bestellung.basisUrl = web;
  if (tenant.module.newsletter) tenant.module.newsletter.basisUrl = "http://localhost:" + webPort;
  const tenantDatei = join(ordner, ".tenant-browser.json");
  writeFileSync(tenantDatei, JSON.stringify(tenant, null, 2));
  const DB = `s2_browser_${slug}`;
  const rollen = ["web_kit", "katalog", "medien", "zahlung", "rechnungen", "bestellung", "inhalte", ...(tenant.module.kontakt ? ["kontakt"] : []), ...(tenant.module.newsletter ? ["newsletter"] : [])];
  const t = await testDb(DB, rollen);
  const aus = join(wurzel, "node_modules", ".cache", `s2-browser-${slug}`);
  rmSync(aus, { recursive: true, force: true });
  let kernel, server, browser;
  const log = [];
  try {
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
    // Datenschritt über die CLI (wie im Betrieb)
    const anm = await fetch(`${kernelUrl}/api/konto/anmelden`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: OWNER.email, passwort: OWNER.passwort }) });
    const cookie = anm.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const api = async (methode, pfad, body) => {
      const r = await fetch(kernelUrl + pfad, { method: methode, headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    await uebertrage({ products: [testprodukt], page: { steps: [] } }, api, { steuersatz: 20, seite: seiten.start, rechtstexte });
    server = vorschau(aus, kernelPort);
    await new Promise((ok) => server.listen(webPort, "127.0.0.1", ok));

    browser = await chromium.launch({ executablePath: process.env.BROWSER ?? "/usr/bin/brave-browser", args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
    const seite = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    seite.setDefaultTimeout(15_000);
    const fehler = [];
    seite.on("pageerror", (e) => fehler.push(`pageerror: ${e.message}`));
    seite.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text() + (m.location()?.url ?? ""))) fehler.push(`console: ${m.text()}`); });
    // Abgebrochene Anfragen (Navigation) sind kein Fehler; /favicon.ico gibt es ohne Logo nicht.
    seite.on("response", (r) => { if (r.status() >= 400 && !r.url().endsWith("/favicon.ico")) fehler.push(`HTTP ${r.status()} ${r.url()}`); });
    globalThis.__zeigeFehler = async () => { console.error(`--- Konsole/Netz: ${fehler.join("\n")}\n--- Seite: ${(await seite.content()).slice(0, 1200)}`); };
    const bild = async (name) => { if (opt.bilder) { mkdirSync(opt.bilder, { recursive: true }); await seite.screenshot({ path: join(opt.bilder, `${slug}-${name}.png`), fullPage: name === "start" }); } };

    // 1. Startseite mit Szene
    await seite.goto(`${web}/`);
    await seite.locator(".inhalte-buehne-schritte li").first().waitFor({ state: "attached" });
    assert.match(await seite.title(), new RegExp(original.marke.name.split(" ")[0]));
    const szene = await seite.locator(".inhalte-buehne[data-bereit]").waitFor({ timeout: 8000 }).then(() => true, () => false);
    log.push(`Szene bereit: ${szene}`);
    assert.ok(szene, "Szene startet (data-bereit)");
    await bild("start");
    assert.equal(await seite.locator("#kontakt").count(), tenant.module.kontakt ? 1 : 0, "Kontaktformular nur mit Modul");
    assert.equal(await seite.locator("#newsletter").count(), 1);

    // 2. Option wählen: Ereignis an die Szene
    const kaufenMitChips = seite.locator(".bestellung-kaufen", { has: seite.locator(".bestellung-option") }).first();
    await kaufenMitChips.scrollIntoViewIfNeeded();
    await seite.evaluate(() => { window.__opt = []; window.addEventListener("mylib:option", (e) => window.__opt.push(e.detail)); });
    const chips = kaufenMitChips.locator(".bestellung-option");
    await chips.nth(1).click();
    const ev = await seite.evaluate(() => window.__opt);
    assert.ok(ev.length >= 1 && ev.at(-1).wert, `Ereignis mylib:option: ${JSON.stringify(ev)}`);
    const abgelegt = await seite.evaluate(() => window.__mylibOptionen);
    assert.equal(Object.values(abgelegt).some((x) => x.wert === ev.at(-1).wert), true, "Wahl liegt für spät startende Szenen bereit");
    await bild("option");

    // 3. Kaufen → Warenkorb → Kasse → Testkasse → Status
    await kaufenMitChips.locator("button.bestellung-knopf").click();
    await seite.goto(`${web}/bestellung/warenkorb`);
    await seite.locator(".bestellung-tabelle tbody tr").first().waitFor();
    await bild("warenkorb");
    await seite.getByRole("link", { name: "Zur Kasse" }).click();
    await seite.waitForURL(/\/bestellung\/kasse$/);
    await seite.getByLabel("Name", { exact: true }).fill("Anna Muster");
    await seite.getByLabel("E-Mail").fill("anna@example.at");
    await seite.getByLabel("Lieferadresse", { exact: true }).fill("Weg 1, 4020 Linz");
    await seite.getByLabel("Land").selectOption(tenant.module.bestellung.lieferlaender[0]);
    await seite.locator(".bestellung-tabelle tbody tr").first().waitFor();
    await bild("kasse");
    await seite.getByRole("button", { name: "Zahlungspflichtig bestellen" }).click();
    await seite.waitForURL(/\/zahlung\/fake\//);
    await seite.getByRole("button", { name: "Bezahlen" }).click();
    await seite.waitForURL(/\/bestellung\/status/);
    let bezahlt = false;
    for (let i = 0; i < 20 && !bezahlt; i++) { await seite.reload(); bezahlt = (await seite.locator(".bestellung-status").textContent().catch(() => "")).includes("Bezahlt"); if (!bezahlt) await seite.waitForTimeout(500); }
    assert.ok(bezahlt, "Status Bezahlt");
    await bild("status");

    // 4. Anmeldung und Verwaltung
    await seite.goto(`${web}/admin`);
    await seite.waitForURL(/\/konto\/anmelden\?zurueck=%2Fadmin/);
    await seite.getByLabel("E-Mail").fill(OWNER.email);
    await seite.getByLabel("Passwort").fill(OWNER.passwort);
    await seite.getByRole("button", { name: "Anmelden" }).click();
    await seite.waitForURL(/\/admin$/);
    await seite.getByRole("link", { name: "Bestellungen" }).first().waitFor();
    await seite.goto(`${web}/admin/bestellung`);
    await seite.locator("table tbody tr").first().waitFor();
    await bild("admin-bestellung");
    await seite.goto(`${web}/admin/kontakt`);
    if (tenant.module.kontakt) await seite.getByRole("heading", { name: "Anfragen" }).waitFor();
    else await seite.getByRole("heading", { name: "Seite nicht gefunden" }).waitFor();
    await seite.goto(`${web}/admin/katalog`);
    await seite.locator("table tbody tr").first().waitFor();
    await bild("admin-katalog");
    assert.deepEqual(fehler, [], `Konsole: ${fehler.join(" | ")}`);
    log.push("Seiten, Option, Kauf, Testkasse, Status, Anmeldung, Verwaltung: ok");
  } catch (e) {
    await globalThis.__zeigeFehler?.();
    throw e;
  } finally {
    await browser?.close().catch(() => {});
    server?.close();
    kernel?.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
    await t.abraeumen().catch(() => {});
    rmSync(tenantDatei, { force: true });
    rmSync(aus, { recursive: true, force: true });
  }
  return log;
}

let rot = 0;
for (const [i, slug] of KUNDEN.entries()) {
  try {
    console.log(`${slug}: ${(await kunde(slug, i)).join("; ")}`);
  } catch (e) {
    rot++;
    console.error(`${slug}: FEHLER ${e.stack ?? e}`);
  }
}
process.exit(rot ? 1 : 0);
