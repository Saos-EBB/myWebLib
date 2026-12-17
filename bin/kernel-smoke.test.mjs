// Test für packages/betrieb/kernel/smoke.mjs gegen einen kleinen lokalen HTTP-Server je Auslieferung (U-app): kein Stack nötig.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const SKRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "betrieb", "kernel", "smoke.mjs");
const HEADER = {
  "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin", "x-frame-options": "DENY", "content-security-policy": "default-src 'self'",
  "permissions-policy": "camera=()", "cross-origin-opener-policy": "same-origin", "cross-origin-resource-policy": "same-origin", "origin-agent-cluster": "?1", "x-permitted-cross-domain-policies": "none",
};
const huelle = (name, mitAgb = false) => `<!doctype html><html lang="de"><head><title>${name}</title><link rel="stylesheet" href="/api/kernel/theme.css"><script type="module" src="/assets/app.js"></script></head><body><div id="app"></div>${mitAgb ? '<a href="/dsgvo/agb">AGB</a>' : ""}</body></html>`;

/** Kleiner Server wie Caddy mit Export: `app` liefert die Hülle für `/` und die App-Pfade, `kernel` hat dazu API; `fehler` baut einen Fehler ein. */
function server(art, { ohneAppPfad = false, agb = false } = {}) {
  const h = huelle("Demo", agb);
  return createServer((req, res) => {
    const p = new URL(req.url, "http://x").pathname;
    const sende = (status, body, typ = "text/html") => { res.writeHead(status, { ...HEADER, "content-type": typ }); res.end(body); };
    if (p === "/" || (art === "app" && p === "/konto/anmelden" && !ohneAppPfad)) return sende(200, h);
    if (p === "/assets/app.js") return sende(200, "//", "text/javascript");
    if (p === "/api/kernel/theme.css") return sende(200, ":root{}", "text/css");
    if (p === "/dsgvo/impressum" || p === "/dsgvo/datenschutz") return sende(200, "<p>Rechtstext</p>");
    if (p === "/api/kernel/ui") return art === "statisch" ? sende(404, h) : sende(200, "{}", "application/json");
    return sende(404, h);
  });
}
// asynchron: der Server läuft in diesem Prozess und muss antworten können, während das Skript läuft
const lauf = (url, art) => new Promise((ok) => execFile("node", [SKRIPT, url], { env: { ...process.env, AUSLIEFERUNG: art, MARKE: "Demo" }, encoding: "utf8", timeout: 30_000 }, (e, stdout, stderr) => ok({ status: e ? (e.code ?? 1) : 0, stdout, stderr })));
const laeuft = async (art, opt) => {
  const s = server(art, opt);
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  after(() => s.close());
  return `http://127.0.0.1:${s.address().port}`;
};

describe("kernel-smoke (U-app)", () => {
  test("app: grün, wenn Hülle, Assets, Rechtsseiten, /konto/anmelden, 404 mit Hülle und /api/kernel/ui stimmen", async () => {
    const r = await lauf(await laeuft("app"), "app");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /\/konto\/anmelden liefert die App-Hülle/);
    assert.match(r.stdout, /\/api\/kernel\/ui liefert 200 \(app\)/);
  });
  test("app: /konto/anmelden ohne Hülle (Caddy kennt den Pfad nicht) ist rot", async () => {
    const r = await lauf(await laeuft("app", { ohneAppPfad: true }), "app");
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL \/konto\/anmelden/);
  });
  test("statisch und kernel: unverändert (kein /konto/anmelden-Test, /api/kernel/ui 404 bzw. 200)", async () => {
    const s = await lauf(await laeuft("statisch"), "statisch");
    assert.equal(s.status, 0, s.stdout);
    assert.doesNotMatch(s.stdout, /konto\/anmelden/);
    assert.equal((await lauf(await laeuft("kernel"), "kernel")).status, 0);
  });
  test("AGB-Fußlink: 404 (noch nicht in der DB) ist erlaubt", async () => {
    const r = await lauf(await laeuft("kernel", { agb: true }), "kernel");
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /AGB noch nicht in der Datenbank veröffentlicht/);
  });
  test("app: /api/kernel/ui 404 ist rot", async () => {
    const s = server("statisch");
    await new Promise((r) => s.listen(0, "127.0.0.1", r));
    after(() => s.close());
    const r = await lauf(`http://127.0.0.1:${s.address().port}`, "app");
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL \/api\/kernel\/ui/);
  });
});
