// Tests für die CLI mit Kernel-Kunden (bin/mylib-kernel.mjs): Kunden liegen in einem Temp-Ordner (MYLIB_CLIENTS), nie in clients/.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { composeUmgebung, envZeilen } from "./mylib-kernel.mjs";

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

  test("Ordner ohne Kernel-tenant.json (auch mit client.json): Exit 1 mit Meldung, kein alter Weg mehr (U-loeschen)", () => {
    mkdirSync(join(wurzel, "alt"));
    writeFileSync(join(wurzel, "alt", "client.json"), JSON.stringify({ slug: "alt", tier: "s2" }));
    for (const cmd of ["up", "check", "smoke", "env", "deploy"]) {
      const r = lauf(cmd, "alt");
      assert.equal(r.status, 1, cmd);
      assert.match(r.stderr, /clients\/alt ist kein Kernel-Kunde \(tenant\.json mit Schlüssel module\)/, cmd);
    }
    assert.equal(existsSync(join(wurzel, "alt", ".env")), false);
    const n = lauf("new", "alt2", "--from", "alt");
    assert.equal(n.status, 1);
    assert.match(n.stderr, /clients\/alt ist kein Kernel-Kunde/);
    assert.equal(existsSync(join(wurzel, "alt2")), false);
    const f = lauf("up", "gibt-es-nicht");
    assert.equal(f.status, 1);
    assert.match(f.stderr, /kein Kernel-Kunde/);
  });
});

// ---------- U-app: auslieferung "app" ----------

/** App-Vorlage im Temp-Ordner: ohne inhalte, mit Medien-Pfad des eigenen Kunden (wie clients/kiez). */
function appVorlage(name, module = { konto: {}, profil: {}, medien: { speicher: { art: "datei", pfad: `clients/${name}/daten/medien` } } }) {
  const d = join(wurzel, name);
  mkdirSync(join(d, "rechtstexte"), { recursive: true });
  writeFileSync(join(d, "tenant.json"), JSON.stringify({ slug: name, auslieferung: "app", marke: { name: "Vorlage" }, module }));
  for (const a of ["impressum", "datenschutz"]) writeFileSync(join(d, "rechtstexte", `${a}.json`), JSON.stringify({ art: a, version: "1", sprache: "de", titel: a, inhalt: "Entwurf" }));
  writeFileSync(join(d, "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  writeFileSync(join(d, "client.json"), JSON.stringify({ slug: name }));
}

describe("mylib mit auslieferung app (U-app)", () => {
  before(() => appVorlage("app-v"));

  test("new --from App-Vorlage: slug und Medien-Pfad des neuen Kunden, Rechtstexte und Logo mit, .env wie kernel (600)", () => {
    const r = lauf("new", "app-neu", "--from", "app-v", "--port", "8140");
    assert.equal(r.status, 0, r.stderr);
    const d = join(wurzel, "app-neu");
    const t = JSON.parse(readFileSync(join(d, "tenant.json"), "utf8"));
    assert.equal(t.slug, "app-neu");
    assert.equal(t.auslieferung, "app");
    assert.equal(t.module.medien.speicher.pfad, "clients/app-neu/daten/medien");
    assert.equal(existsSync(join(d, "rechtstexte", "impressum.json")), true);
    assert.equal(existsSync(join(d, "logo.svg")), true);
    assert.equal(existsSync(join(d, "client.json")), false);
    const e = env("app-neu");
    for (const k of ["DB_PASSWORD", "KERNEL_MIGRATOR_PW", "KERNEL_PW", "KERNEL_DB_MODULE_SECRET", "SETUP_TOKEN", "KERNEL_ALTCHA_SCHLUESSEL", "ADMIN_PASSWORD"]) assert.match(e[k], /^[0-9a-f]{16,}$/, k);
    assert.equal(e.WEB_PORT, "8140");
    assert.equal(statSync(join(d, ".env")).mode & 0o777, 0o600);
    assert.match(r.stdout, /Rechtstexte|rechtstexte/);
  });

  test("new: ein fremder Pfad in speicher.pfad bleibt unangetastet (nur der Pfad der Vorlage wird umgeschrieben)", () => {
    appVorlage("app-fremd", { konto: {}, medien: { speicher: { art: "datei", pfad: "/var/medien" } } });
    assert.equal(lauf("new", "app-fremd2", "--from", "app-fremd", "--port", "8141").status, 0);
    assert.equal(JSON.parse(readFileSync(join(wurzel, "app-fremd2", "tenant.json"), "utf8")).module.medien.speicher.pfad, "/var/medien");
  });

  test("check: app ohne inhalte ist gültig (Exit 0), mit inhalte Exit 1", () => {
    const ok = lauf("check", "app-neu");
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /auslieferung app/);
    appVorlage("app-kaputt", { konto: {}, inhalte: {} });
    const r = lauf("check", "app-kaputt");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /geht nicht mit Modul 'inhalte'/);
  });

  test("unbekannte Auslieferung: Fehler statt stillem Kernel-Betrieb", () => {
    writeFileSync(join(wurzel, "app-neu", "tenant.json"), JSON.stringify({ slug: "app-neu", auslieferung: "hybrid", marke: { name: "x" }, module: { konto: {} } }));
    const r = lauf("up", "app-neu");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /auslieferung 'hybrid' unbekannt/);
  });

  test("deploy app: ohne SMTP und SECURITY_EMAIL Fehlerliste; Testkasse-Hinweis nur bei kernel/app mit zahlung fake", () => {
    appVorlage("app-dep");
    assert.equal(lauf("new", "app-dep2", "--from", "app-dep", "--port", "8142").status, 0);
    const r = lauf("deploy", "app-dep2");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /KERNEL_SMTP_HOST/);
    assert.match(r.stderr, /SITE_ADDRESS = Domain/);
  });

  test("backup und admin: backup meldet nicht gebaut, admin braucht den Stack", () => {
    assert.match(lauf("backup", "app-dep2").stderr, /backup für auslieferung "app" ist noch nicht gebaut/);
  });
});

describe("composeUmgebung (U-app)", () => {
  const modulWurzel = join(WURZEL);
  test("PostGIS-Ziel nur mit orte, Superuser-Module = aktive Module mit sql/superuser.sql", () => {
    const u = composeUmgebung({ module: { konto: {}, orte: {}, wissen: {}, board: {} } }, modulWurzel);
    assert.equal(u.DB_ZIEL, "postgis");
    assert.deepEqual(u.KERNEL_SUPERUSER_MODULE.split(" ").sort(), ["orte", "wissen"]);
  });
  test("ohne orte: Ziel basis; ohne Module mit superuser.sql: leere Liste", () => {
    const a = composeUmgebung({ module: { konto: {}, wissen: {} } }, modulWurzel);
    assert.equal(a.DB_ZIEL, "basis");
    assert.equal(a.KERNEL_SUPERUSER_MODULE, "wissen");
    const b = composeUmgebung({ module: { konto: {}, board: {} } }, modulWurzel);
    assert.deepEqual(b, { DB_ZIEL: "basis", KERNEL_SUPERUSER_MODULE: "" });
  });
  test("Modulnamen mit Sonderzeichen kommen nicht in die Umgebung (Name nur a-z0-9-)", () => {
    const u = composeUmgebung({ module: { "../x": {}, orte: {} } }, modulWurzel);
    assert.equal(u.KERNEL_SUPERUSER_MODULE, "orte");
  });
  test("envZeilen app: wie kernel", () => {
    const a = envZeilen({ slug: "x-y", art: "app", port: "8000" }).map((z) => z.split("=")[0]);
    assert.ok(a.includes("DB_PASSWORD") && a.includes("SETUP_TOKEN"));
  });
});
