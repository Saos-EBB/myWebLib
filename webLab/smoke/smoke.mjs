// Herkunft: alte Website (privat)-Aufteilung (Smoke-Skript der Zusammenführung).
// Aufruf: node webLab/smoke/smoke.mjs <basis-url> [--headers] [--ignore-api] [--a11y] <route> [<route> …]
//   node webLab/smoke/smoke.mjs http://localhost:4173 / /impressum "/seite#abschnitt" --headers
// Lädt jede Route in Chromium, sammelt Konsolenfehler, pageerrors und fehlgeschlagene Requests (>=400)
// desselben Hosts. Exit 1, wenn eine Route Fehler hat.
//   --headers     prüft zusätzlich die Antwort-Header der Seite: Content-Security-Policy, X-Content-Type-Options: nosniff,
//                 X-Frame-Options oder frame-ancestors in der CSP, Referrer-Policy
//   --ignore-api  Fehler von /api/* zählen nicht (z. B. beim reinen Vite-Preview ohne Funktionen)
//   --a11y        prüft jede Route nach dem Scrollen mit axe-core (WCAG 2.1 A/AA); jeder Verstoß ist ein Fehler.
//                 Braucht zusätzlich @axe-core/playwright (MPL-2.0, nur devDependency, wird nicht ausgeliefert).
//                 Findet nur, was sich automatisch prüfen lässt; Tastatur und Screenreader weiter von Hand.
// Voraussetzung: playwright (npm i -D playwright && npx playwright install chromium)
import { chromium } from "playwright";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const [base, ...routes] = args.filter((a) => !a.startsWith("--"));
if (!base || !routes.length) {
  console.error("Aufruf: node smoke.mjs <basis-url> [--headers] [--ignore-api] [--a11y] <route> …");
  process.exit(2);
}
const checkHeaders = flags.has("--headers");
const ignoreApi = flags.has("--ignore-api");
// nur laden, wenn gebraucht: ohne --a11y muss das Paket nicht installiert sein
const AxeBuilder = flags.has("--a11y") ? (await import("@axe-core/playwright")).default : null;
const origin = new URL(base).origin;

const browser = await chromium.launch();
let bad = 0;
for (const r of routes) {
  // eigener Kontext je Route (axe verlangt eine Seite aus browser.newContext(), nicht browser.newPage())
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errs = [], fails = [];
  const own = (url) => { const u = new URL(url); return u.origin === origin && !(ignoreApi && u.pathname.startsWith("/api/")) ? u : null; };
  page.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  page.on("pageerror", (e) => errs.push("pageerror: " + e.message));
  page.on("response", (res) => { const u = own(res.url()); if (u && res.status() >= 400) fails.push(res.status() + " " + u.pathname); });
  page.on("requestfailed", (q) => { const u = own(q.url()); if (u) fails.push("failed " + u.pathname); });
  let status = "?";
  try {
    const resp = await page.goto(base + r, { waitUntil: "load", timeout: 30000 });
    status = resp?.status();
    if (checkHeaders && resp) {
      const h = resp.headers();
      const csp = h["content-security-policy"] ?? h["content-security-policy-report-only"] ?? "";
      if (!csp) errs.push("header: keine Content-Security-Policy");
      if ((h["x-content-type-options"] ?? "").toLowerCase() !== "nosniff") errs.push("header: X-Content-Type-Options nosniff fehlt");
      if (!h["x-frame-options"] && !/frame-ancestors/.test(csp)) errs.push("header: weder X-Frame-Options noch frame-ancestors");
      if (!h["referrer-policy"]) errs.push("header: Referrer-Policy fehlt");
    }
    await page.waitForTimeout(2500);
    await page.mouse.wheel(0, 3000);
    await page.waitForTimeout(1000);
    if (AxeBuilder) {
      const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      for (const v of violations) errs.push(`a11y: ${v.id} (${v.impact}, ${v.nodes.length}×) ${v.help} – ${v.nodes[0]?.target.join(" ")}`);
    }
  } catch (e) { errs.push("goto: " + e.message); }
  const ok = !errs.length && !fails.length;
  if (!ok) bad++;
  console.log(`${ok ? "OK  " : "FAIL"} ${r} [${status}] ${page.url().replace(base, "")}`);
  for (const f of fails) console.log("   404/fail:", f);
  for (const e of errs) console.log("   console:", e.slice(0, 300));
  await ctx.close();
}
await browser.close();
process.exit(bad ? 1 : 0);
