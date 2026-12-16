// Tests für die CLI mit Kernel-Kunden (bin/mylib-kernel.mjs): Kunden liegen in einem Temp-Ordner (MYLIB_CLIENTS), nie in clients/.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const WURZEL = join(dirname(fileURLToPath(import.meta.url)), "..");
let wurzel;
const lauf = (...args) => spawnSync("node", [join(WURZEL, "bin", "mylib.mjs"), ...args], { env: { ...process.env, MYLIB_CLIENTS: wurzel, MYLIB_SECURITY_EMAIL: "sec@example.org", MYLIB_DOCKER: "false" }, encoding: "utf8", timeout: 120_000 });
const env = (slug) => Object.fromEntries(readFileSync(join(wurzel, slug, ".env"), "utf8").split("\n").filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

/** Vorlage im Temp-Ordner: Kernel-Kunde mit Seiten, Rechtstexten, Geheimnissen, die nicht mitkopiert werden dürfen. */
function vorlage(name, auslieferung = "statisch") {
  const d = join(wurzel, name);
  for (const u of ["inhalte", "rechtstexte", "public", "backups", "node_modules", ".runtime"]) mkdirSync(join(d, u), { recursive: true });
  writeFileSync(join(d, "tenant.json"), JSON.stringify({ slug: name, auslieferung, marke: { name: "Vorlage" }, module: { inhalte: {}, "web-kit": {} } }));
  writeFileSync(join(d, "inhalte", "start.json"), JSON.stringify({ titel: "Start", bloecke: [], veroeffentlicht: true }));
  writeFileSync(join(d, "package.json"), JSON.stringify({ name: `@clients/${name}`, private: true }));
  writeFileSync(join(d, "client.json"), JSON.stringify({ slug: name, tier: "s1" }));
  writeFileSync(join(d, ".env"), "GEHEIM=1\n");
  writeFileSync(join(d, "backups", "x.dump"), "x");
  writeFileSync(join(d, "node_modules", "x"), "x");
}

before(() => { wurzel = mkdtempSync(join(tmpdir(), "cli-test-")); vorlage("vorl"); vorlage("vorl-k", "kernel"); });
after(() => rmSync(wurzel, { recursive: true, force: true }));

describe("mylib mit Kernel-Kunden", () => {
  test("new --from: kopiert ohne .env/backups/node_modules/client.json, setzt slug und Paketname", () => {
    const r = lauf("new", "neu", "--from", "vorl", "--port", "8123");
    assert.equal(r.status, 0, r.stderr);
    const d = join(wurzel, "neu");
    assert.equal(JSON.parse(readFileSync(join(d, "tenant.json"), "utf8")).slug, "neu");
    assert.equal(JSON.parse(readFileSync(join(d, "package.json"), "utf8")).name, "@clients/neu");
    for (const f of ["backups", "node_modules", ".runtime", "client.json"]) assert.equal(existsSync(join(d, f)), false, f);
    assert.equal(existsSync(join(d, "inhalte", "start.json")), true);
    assert.doesNotMatch(readFileSync(join(d, ".env"), "utf8"), /GEHEIM/);
  });

  test(".env statisch: nur Web-Werte, Rechte 600", () => {
    const e = env("neu");
    assert.deepEqual(Object.keys(e), ["COMPOSE_PROJECT_NAME", "CLIENT", "WEB_PORT", "PUBLIC_URL", "SITE_ADDRESS"]);
    assert.equal(e.WEB_PORT, "8123");
    assert.equal(e.PUBLIC_URL, "http://localhost:8123");
    assert.equal(statSync(join(wurzel, "neu", ".env")).mode & 0o777, 0o600);
  });

  test(".env kernel: frische Geheimnisse je Kunde, nie aus der Vorlage", () => {
    assert.equal(lauf("new", "k1", "--from", "vorl-k", "--port", "8124").status, 0);
    assert.equal(lauf("new", "k2", "--from", "vorl-k", "--port", "8125").status, 0);
    const a = env("k1"), b = env("k2");
    for (const k of ["DB_PASSWORD", "KERNEL_MIGRATOR_PW", "KERNEL_PW", "KERNEL_DB_MODULE_SECRET", "SETUP_TOKEN", "KERNEL_ALTCHA_SCHLUESSEL", "ADMIN_PASSWORD"]) {
      assert.match(a[k], /^[0-9a-f]{16,}$/, k);
      assert.notEqual(a[k], b[k], k);
    }
    assert.ok(a.KERNEL_ALTCHA_SCHLUESSEL.length >= 32);
    assert.equal(a.SECURITY_EMAIL, "sec@example.org");
    assert.equal(a.MAILPIT_PORT, "10124");
    assert.equal(statSync(join(wurzel, "k1", ".env")).mode & 0o777, 0o600);
  });

  test("new: vorhandener Kunde, unbekannte Vorlage und schlechter Port werden abgelehnt", () => {
    assert.equal(lauf("new", "neu", "--from", "vorl").status, 1);
    assert.match(lauf("new", "x1", "--from", "gibt-es-nicht").stderr, /--from/);
    assert.match(lauf("new", "x2", "--from", "vorl", "--port", "99999").stderr, /--port/);
    assert.equal(existsSync(join(wurzel, "x2")), false);
  });

  test("admin und backup bei statisch: Fehler", () => {
    assert.match(lauf("admin", "neu", "a@b.example").stderr, /keine Verwaltung/);
    assert.match(lauf("backup", "neu").stderr, /alles steht in clients\/<slug>\/ im Git/);
  });

  test("deploy ohne Domain: Fehler mit Liste", () => {
    const s = lauf("deploy", "neu");
    assert.equal(s.status, 1);
    assert.match(s.stderr, /SITE_ADDRESS = Domain/);
    assert.match(s.stderr, /PUBLIC_URL muss https:\/\/<Domain> sein/);
    const k = lauf("deploy", "k1");
    assert.match(k.stderr, /KERNEL_SMTP_HOST/);
  });

  test("check: Exit 0 bei gültigem, 1 bei kaputtem Kunden", () => {
    mkdirSync(join(wurzel, "neu", "rechtstexte"), { recursive: true });
    for (const a of ["impressum", "datenschutz"]) writeFileSync(join(wurzel, "neu", "rechtstexte", `${a}.json`), JSON.stringify({ art: a, version: "1", sprache: "de", titel: a, inhalt: "x" }));
    writeFileSync(join(wurzel, "neu", "inhalte", "start.json"), JSON.stringify({ titel: "Start", bloecke: [], veroeffentlicht: true }));
    assert.equal(lauf("check", "neu").status, 0);
    writeFileSync(join(wurzel, "neu", "inhalte", "start.json"), JSON.stringify({ titel: "Start", bloecke: [{ typ: "inhalte.weg", daten: {} }], veroeffentlicht: true }));
    const r = lauf("check", "neu");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /inhalte\/start\.json/);
  });

  test("alter Kunde (client.json, ohne Kernel-tenant.json) nimmt weiter den alten Weg", () => {
    mkdirSync(join(wurzel, "alt"));
    writeFileSync(join(wurzel, "alt", "client.json"), JSON.stringify({ slug: "alt", tier: "s2" }));
    const r = lauf("up", "alt");
    assert.match(r.stderr, /\.env fehlt|fehlt/);
    assert.doesNotMatch(r.stderr, /Kernel/);
    const n = lauf("new", "alt2", "--from", "alt");
    assert.doesNotMatch(n.stderr, /Kernel-Kunde/);
  });
});
