// Ende-zu-Ende: echter Kernel (demo/server.ts) + gebaute Demo-App (vite preview) + Chromium.
// Start: npm run e2e -w packages/web (vorher npm run build und demo:build). Braucht ein installiertes
// playwright (kein Paket-Abhängigkeit, daher nicht im typecheck).
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import kernelPaket from "@mylib/kernel";

const { chromium } = createRequire(import.meta.url)("playwright") as typeof import("playwright");
const dir = import.meta.dirname;
const KERNEL_PORT = "8791";
const WEB_PORT = 4791;

function starte(cmd: string, args: string[], warteAuf: RegExp, env: Record<string, string> = {}): Promise<ChildProcess> {
  return new Promise((ok, fehler) => {
    const p = spawn(cmd, args, { cwd: join(dir, ".."), env: { ...process.env, KERNEL_PORT, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let aus = "";
    const lies = (b: Buffer) => { aus += b; if (warteAuf.test(aus)) ok(p); };
    p.stdout!.on("data", lies);
    p.stderr!.on("data", lies);
    p.on("exit", (c) => fehler(new Error(`${cmd} endete (${c}): ${aus}`)));
  });
}

let kernel = await starte(process.execPath, [join(dir, "server.ts")], /kernel \d+/);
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

  // Blöcke: Registry aus aktivem Modul, kaputter und unbekannter Block fallen weg, der Rest steht
  await seite.goto(`${basis}/blog/seite`);
  await seite.getByRole("heading", { name: "Blockseite" }).waitFor();
  assert.deepEqual(await seite.locator("blockquote").allTextContents(), ["Erster Block", "Letzter Block"]);
  assert.ok(konsole.some((k) => k.includes("'blog.kaputt' wirft")), "kaputter Block gemeldet");
  assert.ok(konsole.some((k) => k.includes("Typ 'shop.banner' unbekannt")), "Block eines inaktiven Moduls unbekannt");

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
  assert.deepEqual(await seite.locator(".mylib-admin-menue a").allTextContents(), ["Ablaufplan", "Einstellungen", "Audit-Log", "Beiträge"]);
  await seite.getByRole("link", { name: "Ablaufplan" }).click();
  await seite.locator(".mylib-admin-plan").waitFor();
  const plan = await seite.locator(".mylib-admin-plan").textContent();
  assert.match(plan!, /\*\*blog\*\*/, "Ablaufplan vom Kernel mit Modul blog");
  assert.doesNotMatch(plan!, /\*\*shop\*\*/, "inaktives shop fehlt im Plan");
  await seite.screenshot({ path: join(dir, "dist", "admin.png") });
  await ctx.addCookies([{ name: "demo", value: "leser", url: basis }]);
  await seite.goto(`${basis}/admin`);
  await seite.getByText("Keine Verwaltungsseiten für dieses Konto.").waitFor();

  // Atome: Dialog (Escape), Toast verschwindet
  await seite.goto(`${basis}/atome`);
  await seite.getByRole("button", { name: "Dialog öffnen" }).click();
  await seite.getByRole("dialog", { name: "Wirklich löschen?" }).waitFor();
  await seite.keyboard.press("Escape");
  await seite.getByRole("dialog").waitFor({ state: "hidden" });
  await seite.getByRole("button", { name: "Toast" }).click();
  await seite.getByRole("status").getByText("Gespeichert").waitFor();
  await seite.getByText("Gespeichert").waitFor({ state: "detached", timeout: 4000 });

  // Jeder Button passt zu jeder Palette: zwei Mandanten (Standard + eigene Marke über baueTheme), je hell und dunkel
  const mandantB = kernelPaket.baueTheme({ tokens: { accent: "#8a1c4a", glow: "#8a1c4a", bg: "#fffaf3", text: "#2b1d14", "text-soft": "#6b5544" }, dunkel: { accent: "#ff9ec4", glow: "#ff9ec4", bg: "#1b1310", text: "#f6eee8", "text-soft": "#c9b8ab", "on-accent": "#1b1310" } });
  const kontraste: string[] = [];
  for (const [mandant, css] of [["standard", null], ["marke-b", mandantB.css]] as const) {
    if (css) await seite.route("**/api/kernel/theme.css", (r) => r.fulfill({ status: 200, contentType: "text/css", body: css }));
    for (const look of ["hell", "dunkel"]) {
      await seite.goto(`${basis}/atome`);
      await seite.getByRole("heading", { name: "Atome" }).waitFor();
      await seite.evaluate((l) => document.documentElement.setAttribute("data-look", l), look);
      const werte = await seite.evaluate(() => {
        const rgb = (s: string) => (s.match(/[\d.]+/g) ?? []).map(Number);
        const lum = ([r, g, b]: number[]) => { const f = (c: number) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!); };
        const seiteBg = getComputedStyle(document.body).backgroundColor;
        return [...document.querySelectorAll<HTMLElement>(".mylib-btn")].slice(0, 3).map((b) => {
          const s = getComputedStyle(b);
          const bg = rgb(s.backgroundColor)[3] === 0 ? seiteBg : s.backgroundColor;
          const [a, c] = [lum(rgb(s.color)), lum(rgb(bg))];
          return { name: b.textContent, kontrast: (Math.max(a, c) + 0.05) / (Math.min(a, c) + 0.05) };
        });
      });
      assert.equal(werte.length, 3);
      for (const w of werte) {
        kontraste.push(`${mandant}/${look}/${w.name}: ${w.kontrast.toFixed(1)}`);
        assert.ok(w.kontrast >= 4.5, `${mandant}/${look}/${w.name} Kontrast ${w.kontrast.toFixed(2)} < 4.5`);
      }
      await seite.screenshot({ path: join(dir, "dist", `atome-${mandant}-${look}.png`) });
    }
  }
  console.log(`Kontraste: ${kontraste.join(", ")}`);
  await seite.unroute("**/api/kernel/theme.css");

  // Layout: Standard = Navigation oben; tenant.json layout "design.seitlich" = Navigation links neben dem Inhalt
  await seite.goto(`${basis}/blog`);
  await seite.getByRole("heading", { name: "Blog" }).waitFor();
  assert.equal(await seite.locator(".design-seitlich").count(), 0);
  await new Promise<void>((ok) => { kernel.once("exit", () => ok()); kernel.kill(); });
  kernel = await starte(process.execPath, [join(dir, "server.ts")], /kernel \d+/, { DEMO_LAYOUT: "design.seitlich" });
  await seite.goto(`${basis}/blog`);
  await seite.getByRole("heading", { name: "Blog" }).waitFor();
  const nav = (await seite.locator("aside nav").boundingBox())!;
  const inhalt = (await seite.locator(".design-seitlich > main").boundingBox())!;
  assert.ok(nav.x + nav.width <= inhalt.x, "Navigation links vom Inhalt");
  await seite.screenshot({ path: join(dir, "dist", "layout-seitlich.png") });
  console.log("e2e grün: /blog, Link ohne Neuladen, Zurück, /shop (inaktiv) = Nicht gefunden, Wächter Gast/Leser/Autor, Navigation oben/unten, Admin-Shell + Ablaufplan, Atome + 2 Paletten, Blöcke, Layout aus tenant.json");
} finally {
  await browser.close();
  web.kill();
  kernel.kill();
}
