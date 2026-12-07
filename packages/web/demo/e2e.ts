// Ende-zu-Ende: echter Kernel (demo/server.ts) + gebaute Demo-App (vite preview) + Chromium.
// Start: npm run e2e -w packages/web (vorher npm run build und demo:build). Braucht ein installiertes
// playwright (kein Paket-Abhängigkeit, daher nicht im typecheck).
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright") as typeof import("playwright");
const dir = import.meta.dirname;
const KERNEL_PORT = "8791";
const WEB_PORT = 4791;

function starte(cmd: string, args: string[], warteAuf: RegExp): Promise<ChildProcess> {
  return new Promise((ok, fehler) => {
    const p = spawn(cmd, args, { cwd: join(dir, ".."), env: { ...process.env, KERNEL_PORT }, stdio: ["ignore", "pipe", "pipe"] });
    let aus = "";
    const lies = (b: Buffer) => { aus += b; if (warteAuf.test(aus)) ok(p); };
    p.stdout!.on("data", lies);
    p.stderr!.on("data", lies);
    p.on("exit", (c) => fehler(new Error(`${cmd} endete (${c}): ${aus}`)));
  });
}

const kernel = await starte(process.execPath, [join(dir, "server.ts")], /kernel \d+/);
const viteBin = join(dir, "../../../node_modules/vite/bin/vite.js");
const web = await starte(process.execPath, [viteBin, "preview", "-c", "demo/vite.config.ts", "--port", String(WEB_PORT), "--strictPort"], /Local/);
const browser = await chromium.launch();
try {
  const seite = await browser.newPage();
  const konsole: string[] = [];
  seite.on("console", (m) => konsole.push(m.text()));
  seite.setDefaultTimeout(10_000);
  const basis = `http://localhost:${WEB_PORT}`;

  await seite.goto(`${basis}/blog`);
  await seite.getByRole("heading", { name: "Blog" }).waitFor();
  assert.deepEqual(await seite.locator("nav a").allTextContents(), ["Start", "Blog"], "Navigation nur aus aktiven Modulen");
  await seite.evaluate(() => ((window as any).__ohneNeuladen = true));
  await seite.getByRole("link", { name: "Hallo" }).click();
  await seite.getByRole("heading", { name: "Beitrag hallo" }).waitFor();
  assert.equal(seite.url(), `${basis}/blog/hallo`);
  assert.equal(await seite.evaluate(() => (window as any).__ohneNeuladen), true, "Link ohne Neuladen");
  await seite.goBack();
  await seite.getByRole("heading", { name: "Blog" }).waitFor();

  await seite.goto(`${basis}/shop`);
  await seite.getByRole("heading", { name: "Nicht gefunden" }).waitFor();
  assert.equal(await seite.locator("h1").textContent(), "Nicht gefunden", "Seite des inaktiven Moduls shop nicht erreichbar");
  assert.deepEqual(konsole.filter((k) => /Modul/.test(k)), []);

  // Wächter: Gast → Anmeldung mit zurueck, Leser → Kein Zugriff, Autor → Seite + Navigation mit Recht
  await seite.goto(`${basis}/blog/neu`);
  await seite.getByRole("heading", { name: "Anmelden" }).waitFor();
  assert.equal(seite.url(), `${basis}/anmelden?zurueck=%2Fblog%2Fneu`);
  assert.equal(await seite.locator("[data-zurueck]").textContent(), "/blog/neu");
  const ctx = seite.context();
  await ctx.addCookies([{ name: "demo", value: "leser", url: basis }]);
  await seite.goto(`${basis}/blog/neu`);
  await seite.getByRole("heading", { name: "Kein Zugriff" }).waitFor();
  assert.deepEqual(await seite.locator("nav a").allTextContents(), ["Start", "Blog"]);
  await ctx.addCookies([{ name: "demo", value: "autor", url: basis }]);
  await seite.goto(`${basis}/blog/neu`);
  await seite.getByRole("heading", { name: "Neuer Beitrag" }).waitFor();
  assert.deepEqual(await seite.locator("nav a").allTextContents(), ["Start", "Blog", "Schreiben"], "Navigation nur mit Recht");
  assert.equal(await seite.locator('nav a[aria-current="page"]').textContent(), "Schreiben");

  // Navigation: Desktop oben, Handy unten, gleiche Liste
  await seite.setViewportSize({ width: 1200, height: 800 });
  const oben = (await seite.locator("nav").boundingBox())!;
  assert.equal(oben.y, 0, "Desktop: oben");
  await seite.setViewportSize({ width: 390, height: 844 });
  const unten = (await seite.locator("nav").boundingBox())!;
  assert.equal(Math.round(unten.y + unten.height), 844, "Handy: unten");
  assert.equal(await seite.locator("nav").count(), 1);
  await seite.screenshot({ path: join(dir, "dist", "nav-handy.png") });
  await seite.setViewportSize({ width: 1200, height: 800 });
  await seite.screenshot({ path: join(dir, "dist", "nav-desktop.png") });

  // Admin-Shell: Autor sieht Blog-Verwaltung ohne Ablaufplan, Chef zusätzlich den echten Ablaufplan
  await seite.goto(`${basis}/admin/blog/beitraege`);
  await seite.getByRole("heading", { name: "Beiträge verwalten" }).waitFor();
  assert.deepEqual(await seite.locator(".mylib-admin-menue a").allTextContents(), ["Beiträge"]);
  await seite.goto(`${basis}/admin/kernel/ablaufplan`);
  await seite.getByRole("heading", { name: "Kein Zugriff" }).waitFor();
  await ctx.addCookies([{ name: "demo", value: "chef", url: basis }]);
  await seite.goto(`${basis}/admin`);
  await seite.getByRole("heading", { name: "Verwaltung" }).waitFor();
  assert.deepEqual(await seite.locator(".mylib-admin-menue a").allTextContents(), ["Ablaufplan", "Beiträge"]);
  await seite.getByRole("link", { name: "Ablaufplan" }).click();
  await seite.locator(".mylib-admin-plan").waitFor();
  const plan = await seite.locator(".mylib-admin-plan").textContent();
  assert.match(plan!, /\*\*blog\*\*/, "Ablaufplan vom Kernel mit Modul blog");
  assert.doesNotMatch(plan!, /\*\*shop\*\*/, "inaktives shop fehlt im Plan");
  await seite.screenshot({ path: join(dir, "dist", "admin.png") });
  await ctx.addCookies([{ name: "demo", value: "leser", url: basis }]);
  await seite.goto(`${basis}/admin`);
  await seite.getByText("Keine Verwaltungsseiten für dieses Konto.").waitFor();
  console.log("e2e grün: /blog, Link ohne Neuladen, Zurück, /shop (inaktiv) = Nicht gefunden, Wächter Gast/Leser/Autor, Navigation oben/unten, Admin-Shell + Ablaufplan");
} finally {
  await browser.close();
  web.kill();
  kernel.kill();
}
