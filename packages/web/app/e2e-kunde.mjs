// Ende-zu-Ende für einen Kernel-Kunden (U-s4): echter Kernel + gebaute App (vite preview) + Chromium.
//   KERNEL_TEST_PG=… PLAYWRIGHT_MODULE=<Pfad zu playwright> node packages/web/app/e2e-kunde.mjs kiez|campus-match
// Voraussetzung: Kernel läuft auf KERNEL_PORT (8790) mit leerer DB und SETUP_TOKEN, App läuft auf WEB_PORT (4801)
// (MYLIB_TENANT=<slug> npm run app:build -w packages/web, dann vite preview -c app/vite.config.ts --port 4801),
// KERNEL_ORIGINS enthält die App-Adresse. Playwright ist keine Abhängigkeit des Repos (wie demo/e2e.ts).
// Prüft die Kern-Abläufe: Owner per Setup, Demo-Umzug (Hero-Konto sieht seine Daten), zwei Mitglieder registrieren,
// Profil mit Bild, kiez: Aushang, Antwort, Benachrichtigung, Meldung → /admin/moderation; campus-match: gegenseitiges Like,
// Treffer + Benachrichtigung; beide: Chat live, Support-Ticket als Gast → Antwort im Admin, DSGVO-Export, Theme.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { legeAltDbAn, TEST_SCHLUESSEL } from "../../../bin/umzug-s4/demo-alt.mjs";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const slug = process.argv[2];
if (!["kiez", "campus-match"].includes(slug)) { console.error("Aufruf: node e2e-kunde.mjs kiez|campus-match"); process.exit(2); }
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const WEB = `http://localhost:${process.env.WEB_PORT ?? 4801}`;
const PW = "Kern-Test-Passwort-2026!";
const SETUP = process.env.SETUP_TOKEN ?? "setup-token-fuer-den-test";
const tenant = JSON.parse((await import("node:fs")).readFileSync(join(wurzel, "clients", slug, "tenant.json"), "utf8"));
const hatBoard = "board" in tenant.module;
const hatMatching = "matching" in tenant.module;
const schritte = [];
const ok = (t) => { schritte.push(t); console.log(`OK  ${t}`); };

const browser = await chromium.launch();
const fehlerKonsole = [];
async function neueSeite() {
  const kontext = await browser.newContext({ baseURL: WEB });
  const seite = await kontext.newPage();
  seite.setDefaultTimeout(15_000);
  seite.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) fehlerKonsole.push(m.text()); });
  seite.on("pageerror", (e) => fehlerKonsole.push(String(e)));
  return seite;
}
async function anmelden(seite, email, passwort = PW) {
  await seite.goto("/konto/anmelden");
  await seite.getByLabel("E-Mail", { exact: true }).fill(email);
  await seite.getByLabel("Passwort", { exact: true }).fill(passwort);
  await seite.getByRole("button", { name: "Anmelden" }).click();
  await seite.waitForURL((u) => !u.pathname.startsWith("/konto/anmelden"));
}
async function registrieren(seite, email, name) {
  await seite.goto("/konto/registrieren");
  await seite.getByLabel("Name", { exact: true }).fill(name);
  await seite.getByLabel("E-Mail", { exact: true }).fill(email);
  await seite.getByLabel("Passwort", { exact: true }).fill(PW);
  await seite.getByRole("button", { name: "Konto anlegen" }).click();
  await seite.getByRole("status").filter({ hasText: "Konto angelegt" }).waitFor();
  await anmelden(seite, email);
}
const ich = (seite) => seite.evaluate(async () => (await (await fetch("/api/konto/ich")).json()).nutzer.id);

try {
  // --- Seite lädt, Marke, Navigation für Gäste ---
  const gast = await neueSeite();
  await gast.goto("/");
  await gast.locator("nav").first().waitFor();
  assert.match(await gast.title(), new RegExp(tenant.marke.name));
  assert.ok(await gast.locator(`img[src="/logo.svg"]`).count() > 0, "Logo");
  assert.equal((await gast.request.get("/logo.svg")).status(), 200);
  assert.equal((await gast.request.get("/favicon.png")).status(), 200);
  assert.ok((await gast.locator("nav a").allTextContents()).includes("Anmelden"));
  ok("Startseite lädt mit Marke, Logo, Favicon und Navigation für Gäste");

  // --- Theme: hell/dunkel und Standard-Look ---
  const bg = () => gast.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim().toLowerCase());
  const standard = tenant.theme.standardLook ?? "hell";
  // Standard-Look hell folgt dem System; dunkel gilt unabhängig davon (nur data-look="hell" schaltet um).
  await gast.emulateMedia({ colorScheme: "light" });
  assert.equal(await bg(), (standard === "dunkel" ? tenant.theme.dunkel.bg : tenant.theme.tokens.bg).toLowerCase(), `System hell, Standard-Look ${standard}`);
  await gast.emulateMedia({ colorScheme: "dark" });
  assert.equal(await bg(), tenant.theme.dunkel.bg.toLowerCase(), "System dunkel");
  await gast.evaluate(() => document.documentElement.setAttribute("data-look", "hell"));
  assert.equal(await bg(), tenant.theme.tokens.bg.toLowerCase(), "data-look hell");
  await gast.evaluate(() => document.documentElement.setAttribute("data-look", "dunkel"));
  assert.equal(await bg(), tenant.theme.dunkel.bg.toLowerCase(), "data-look dunkel");
  ok(`Theme: hell, dunkel, Standard-Look ${standard}`);

  // --- Owner per Setup ---
  const setup = await gast.request.post("/api/konto/setup", { headers: { "x-setup-token": SETUP }, data: { email: "owner@e2e.example.com", passwort: PW, name: "Owner" } });
  assert.equal(setup.status(), 201, await setup.text());
  const owner = await neueSeite();
  await anmelden(owner, "owner@e2e.example.com");
  await owner.goto("/admin");
  await owner.getByRole("link", { name: "Nutzer" }).first().waitFor();
  ok("Owner eingerichtet, Verwaltung sichtbar");

  // --- Demo-Kopie: Umzug mit Demo-Passwort, Hero-Konto sieht seine Daten ---
  const admDb = new pg.Client({ connectionString: process.env.KERNEL_TEST_PG });
  await admDb.connect();
  const altName = `s4_alt_${slug.replace(/-/g, "_")}`;
  await admDb.query(`DROP DATABASE IF EXISTS ${altName} WITH (FORCE)`);
  await admDb.query(`CREATE DATABASE ${altName}`);
  await admDb.end();
  const altUrl = new URL(process.env.KERNEL_TEST_PG); altUrl.pathname = `/${altName}`;
  await legeAltDbAn(altUrl.toString());
  const lauf = spawnSync(process.execPath, ["bin/umzug-s4.mjs", "--tenant", slug, "--von", altUrl.toString(), "--demo-passwort", "Demo1234!"],
    { cwd: wurzel, encoding: "utf8", env: { ...process.env, S4_APP_ENCRYPTION_KEY: TEST_SCHLUESSEL } });
  assert.equal(lauf.status, 0, lauf.stderr);
  console.log(lauf.stdout);
  const sid = await neueSeite();
  await anmelden(sid, "sid@demo.example.com", "Demo1234!");
  // Die Namen kommen aus chat.personen (Event profil.geaendert, vom Kernel nach dem Umzug verteilt): kurz warten.
  let chatText = "";
  for (let i = 0; i < 30 && !(chatText.includes("saos43") && chatText.includes("madi")); i++) {
    await sid.goto("/chat");
    await sid.locator(".chat-seite").waitFor();
    chatText = (await sid.locator(".chat-seite").textContent()) ?? "";
    if (!chatText.includes("madi")) await sid.waitForTimeout(1000);
  }
  assert.ok(chatText.includes("saos43") && chatText.includes("madi"), `Chats von sid: ${chatText}`);
  if (hatBoard) { await sid.goto("/board"); await sid.getByRole("link", { name: "Suche Leiter" }).waitFor(); }
  if (hatMatching) { await sid.goto("/matching/treffer"); await sid.getByRole("link", { name: "madi" }).waitFor(); }
  ok("Umzug mit Demo-Passwort: Hero-Konto sid meldet sich an und sieht Chats" + (hatBoard ? " und Aushänge" : " und Treffer"));

  // --- Zwei Mitglieder registrieren, Profil mit Bild ---
  const anna = await neueSeite();
  const ben = await neueSeite();
  await registrieren(anna, "anna@e2e.example.com", "Anna");
  await registrieren(ben, "ben@e2e.example.com", "Ben");
  ok("Zwei Mitglieder registriert und angemeldet");
  const sharp = createRequire(import.meta.url)("sharp"); // wie im Modul medien (Build-Werkzeug für Bildvarianten)
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#c2410c" } }).png().toBuffer();
  for (const [seite, name] of [[anna, "Anna E2E"], [ben, "Ben E2E"]]) {
    await seite.goto("/profil/bearbeiten");
    await seite.getByLabel("Anzeigename").fill(name);
    await seite.getByLabel("Über mich").fill(`Hallo, ich bin ${name}.`);
    await seite.getByRole("button", { name: "Speichern" }).click();
    await seite.getByLabel("Neues Bild").waitFor();
    await seite.getByLabel("Neues Bild").setInputFiles({ name: "bild.png", mimeType: "image/png", buffer: png });
    await seite.getByRole("status").filter({ hasText: /Bild/ }).waitFor();
  }
  await anna.reload();
  await anna.locator("img.profil-bild").waitFor({ timeout: 30_000 });
  ok("Profil gespeichert, Bild hochgeladen und angezeigt");
  const annaId = await ich(anna);
  const benId = await ich(ben);
  // Die Snapshots (chat.personen, board.autoren, matching.kandidaten) kommen über profil.geaendert; kurz warten.
  await new Promise((r) => setTimeout(r, 3000));

  // --- Benachrichtigungen vor dem Rest: Chat live ---
  // Ben ist für Anna erst erreichbar, wenn chat.personen sein Profil kennt (Event profil.geaendert): ein paar Versuche.
  for (let i = 0; i < 12; i++) {
    await anna.goto(`/chat/neu?mit=${benId}`);
    if (await anna.waitForURL(/\/chat\/[0-9a-f-]{36}$/, { timeout: 4000 }).then(() => true, () => false)) break;
    await anna.waitForTimeout(1500);
  }
  assert.match(anna.url(), /\/chat\/[0-9a-f-]{36}$/, "Unterhaltung wurde nicht angelegt");
  const chatUrl = new URL(anna.url()).pathname;
  await ben.goto(chatUrl);
  await ben.getByLabel("Nachricht", { exact: true }).waitFor();
  await anna.getByLabel("Nachricht", { exact: true }).fill("Hallo Ben, kurze Frage!");
  await anna.getByRole("button", { name: "Senden" }).click();
  await ben.getByText("Hallo Ben, kurze Frage!").waitFor({ timeout: 20_000 });
  await ben.getByLabel("Nachricht", { exact: true }).fill("Hallo Anna, klar!");
  await ben.getByRole("button", { name: "Senden" }).click();
  await anna.getByText("Hallo Anna, klar!").waitFor({ timeout: 20_000 });
  ok("Chat zwischen beiden live ohne Neuladen");

  if (hatBoard) {
    await anna.goto("/board");
    await anna.getByLabel("Titel").fill("Rad abzugeben E2E");
    await anna.getByLabel("Text", { exact: true }).fill("Altes Rad, funktioniert noch.");
    await anna.getByRole("button", { name: "Veröffentlichen" }).click();
    await anna.getByRole("link", { name: /Rad abzugeben E2E/ }).waitFor();
    await ben.goto("/board");
    await ben.getByRole("link", { name: /Rad abzugeben E2E/ }).first().click();
    await ben.getByRole("heading", { name: "Rad abzugeben E2E" }).waitFor();
    await ben.getByLabel("Deine Antwort").fill("Noch da? Ich hätte Interesse.");
    await ben.getByRole("button", { name: "Antworten" }).click();
    await ben.getByText("Noch da? Ich hätte Interesse.").waitFor();
    ok("Aushang angelegt und beantwortet");
    await anna.goto("/benachrichtigungen");
    await anna.getByRole("link", { name: "Neue Antwort auf deinen Aushang" }).waitFor({ timeout: 20_000 });
    assert.match(await anna.locator("h1").textContent(), /^\(\d+\) Neuigkeiten$/);
    ok("Benachrichtigung zur Antwort erscheint mit Zähler");
    await ben.getByRole("button", { name: "Melden" }).click();
    await ben.getByLabel("Grund").selectOption({ index: 1 });
    await ben.getByRole("button", { name: "Meldung senden" }).click();
    await ben.getByText("Danke, die Meldung ist angekommen.").waitFor();
    await owner.goto("/admin/moderation");
    await owner.getByRole("heading", { name: "Meldungen" }).waitFor();
    await owner.getByRole("list", { name: "Offene Meldungen" }).waitFor();
    await owner.getByRole("button", { name: "Erledigt" }).first().click();
    await owner.getByText("Keine offenen Meldungen.").waitFor();
    ok("Meldung erscheint in /admin/moderation und lässt sich abschließen");
  }

  if (hatMatching) {
    // Beide liken sich (Deck: Karten der jeweils anderen Person).
    const liken = async (seite, name) => {
      await seite.goto("/matching");
      for (let i = 0; i < 12; i++) {
        const karte = seite.locator("article.matching-karte");
        await karte.first().waitFor({ timeout: 10_000 }).catch(() => {});
        if (!(await karte.count())) break;
        const titel = await karte.first().getAttribute("aria-label");
        await seite.getByRole("button", { name: titel === name ? "Gefällt mir" : "Weiter" }).click();
        await seite.waitForTimeout(400);
        if (titel === name) return;
      }
      assert.fail(`Karte ${name} nicht im Deck`);
    };
    await liken(anna, "Ben E2E");
    await liken(ben, "Anna E2E");
    await ben.goto("/matching/treffer");
    await ben.getByRole("link", { name: "Anna E2E" }).waitFor({ timeout: 20_000 });
    await anna.goto("/benachrichtigungen");
    await anna.getByRole("link", { name: "Neuer Treffer" }).waitFor({ timeout: 20_000 });
    ok("Gegenseitiges Like: Treffer und Benachrichtigung");
  }

  // --- Support: Gast schickt Ticket, Admin antwortet ---
  const gast2 = await neueSeite();
  await gast2.goto("/support");
  await gast2.getByLabel(/Deine E-Mail/).fill("gast@e2e.example.com");
  await gast2.getByLabel("Betreff").fill("Kein Login möglich");
  await gast2.getByLabel("Nachricht").fill("Ich komme nicht mehr rein.");
  await gast2.getByRole("button", { name: "Absenden" }).click();
  await gast2.getByRole("heading", { name: /Danke/ }).waitFor({ timeout: 30_000 });
  await owner.goto("/admin/support");
  await owner.getByRole("button", { name: "Kein Login möglich" }).click();
  await owner.getByLabel("Antwort ans Mitglied").fill("Wir haben dein Konto geprüft.");
  await owner.getByRole("button", { name: "Senden" }).click();
  await owner.getByText("Wir haben dein Konto geprüft.").waitFor();
  await owner.locator(".support-status--beantwortet").first().waitFor();
  ok("Support-Ticket als Gast, Antwort im Admin");

  // --- DSGVO-Export als ZIP ---
  await anna.goto("/konto/daten");
  await anna.getByRole("button", { name: "Export anfordern" }).click();
  let ziplink;
  for (let i = 0; i < 40 && !ziplink; i++) {
    await anna.reload();
    await anna.getByRole("heading", { name: "Meine Daten" }).waitFor();
    await anna.waitForTimeout(1500);
    const l = anna.getByRole("link", { name: "Herunterladen" });
    if (await l.count()) ziplink = await l.first().getAttribute("href");
  }
  assert.ok(ziplink, "Export wird nicht fertig");
  const zip = await anna.request.get(ziplink);
  assert.equal(zip.status(), 200);
  assert.equal(zip.headers()["content-type"], "application/zip");
  assert.equal((await zip.body()).subarray(0, 2).toString(), "PK");
  ok("DSGVO-Export als ZIP");

  // --- Nutzer-Admin ---
  await owner.goto("/admin/konto/nutzer");
  await owner.getByText("anna@e2e.example.com", { exact: true }).waitFor();
  await owner.goto("/admin/konto/rollen");
  await owner.getByRole("list", { name: "Rollen" }).getByText("mitglied").waitFor();
  ok("Nutzer- und Rollen-Admin zeigen Konten und die Rolle mitglied");

  assert.deepEqual(fehlerKonsole, [], `Konsolenfehler: ${fehlerKonsole.join(" | ")}`);
  ok("keine Konsolenfehler");
  console.log(`\n${schritte.length} Schritte grün für ${slug}`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close();
}
