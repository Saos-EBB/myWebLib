// mylib für Kernel-Kunden (U-s1): Kunde = clients/<slug>/tenant.json mit Schlüssel `module`. Wird von bin/mylib.mjs aufgerufen;
// alte Kunden (client.json, Stufen s2–s4) laufen unverändert über mylib.mjs weiter.
//   new <slug> --from <vorlage> [--port 8080]   check   up | down | logs   smoke   deploy   admin <mail>   backup
// Drei Arten der Auslieferung (tenant.json → auslieferung): "statisch" (nur Caddy mit dem Export), "kernel" (Postgres + Kernel + Caddy,
// Seiten aus inhalte als Export) und "app" (U-app: Postgres + Kernel + Caddy, nur die App, kein inhalte, z. B. Community).
// Docker-Programm per MYLIB_DOCKER (Standard docker, z. B. podman); Wurzel der Kunden per MYLIB_CLIENTS (Tests).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, cpSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const hex = (n) => randomBytes(n).toString("hex");
const isDomain = (a) => Boolean(a) && !a.startsWith(":");

/** Ist `dir` ein Kernel-Kunde? tenant.json mit Schlüssel `module` (s4 hat `modules`). */
export function istKernelKunde(dir) {
  const f = join(dir, "tenant.json");
  if (!existsSync(f)) return false;
  try { return typeof JSON.parse(readFileSync(f, "utf8")).module === "object"; } catch { return false; }
}

export class CliFehler extends Error {}

const AUSLIEFERUNGEN = ["statisch", "kernel", "app"];

/**
 * Umgebung für `docker compose` aus der tenant.json (nicht aus der .env, damit sie nicht veralten kann): `DB_ZIEL` = `postgis` nur mit
 * Modul orte (PostGIS ist nur dafür freigegeben), sonst `basis`; `KERNEL_SUPERUSER_MODULE` = aktive Module mit `module/<m>/sql/superuser.sql`
 * (Erweiterungen, die nur ein Superuser anlegt: orte → postgis, wissen → vector).
 */
export function composeUmgebung(tenant, root) {
  const aktiv = Object.keys(tenant.module ?? {}).filter((m) => /^[a-z][a-z0-9-]{0,40}$/.test(m));
  return {
    DB_ZIEL: aktiv.includes("orte") ? "postgis" : "basis",
    KERNEL_SUPERUSER_MODULE: aktiv.filter((m) => existsSync(join(root, "module", m, "sql", "superuser.sql"))).sort().join(" "),
  };
}

/** Zeilen der .env. `art` = auslieferung, `port` = WEB_PORT. */
export function envZeilen({ slug, art, port, sicherheitsMail = process.env.MYLIB_SECURITY_EMAIL ?? "", fake = false }) {
  const basis = [
    `COMPOSE_PROJECT_NAME=${slug}`, `CLIENT=clients/${slug}`, `WEB_PORT=${port}`, `PUBLIC_URL=http://localhost:${port}`,
    "# Betrieb (mylib deploy): SITE_ADDRESS=<Domain>, PUBLIC_URL=https://<Domain>",
    `SITE_ADDRESS=`,
  ];
  if (art === "statisch") return basis;
  return [
    ...basis,
    `DB_NAME=${slug.replace(/-/g, "_")}`, `DB_PASSWORD=${hex(16)}`, `KERNEL_MIGRATOR_PW=${hex(16)}`, `KERNEL_PW=${hex(16)}`, `KERNEL_DB_MODULE_SECRET=${hex(32)}`,
    // POST /api/konto/setup verlangt diesen Token (Header x-setup-token), sonst könnte jeder vor `mylib admin` Owner werden
    `SETUP_TOKEN=${hex(32)}`, `KERNEL_ALTCHA_SCHLUESSEL=${hex(32)}`, `ADMIN_PASSWORD=${hex(12)}`,
    // Schlüssel für die Bestell-Links (Modul bestellung); schadet ohne das Modul nicht
    `BESTELLUNG_LINK_SCHLUESSEL=${hex(32)}`,
    ...(fake ? ["# Testkasse (tenant.json zahlung.anbieter fake) läuft nur mit development. Betrieb: Zeile löschen und anbieter stripe setzen (mylib deploy prüft das).", "KERNEL_NODE_ENV=development"] : []),
    "# Mail: leer lassen = Trockenlauf (lokal mit compose.mail-dev.yml: KERNEL_SMTP_HOST=mailpit, KERNEL_SMTP_PORT=1025); online SMTP-Zugang der Kundendomain",
    `KERNEL_SMTP_HOST=`, `KERNEL_SMTP_PORT=`, `KERNEL_SMTP_USER=`, `KERNEL_SMTP_PASS=`, `KERNEL_SMTP_FROM=`, `MAILPIT_PORT=${Number(port) + 2000}`,
    `SECURITY_EMAIL=${sicherheitsMail}`,
  ];
}

export function kernelCli({ cmd, slug, rest, root, clientsRoot }) {
  const dir = join(clientsRoot, slug);
  const envFile = join(dir, ".env");
  const flag = (n, d) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : d; };
  const readJson = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
  const tenant = () => readJson("tenant.json");
  const art = () => {
    const a = tenant().auslieferung ?? "kernel";
    if (!AUSLIEFERUNGEN.includes(a)) throw new CliFehler(`auslieferung '${a}' unbekannt (statisch, kernel oder app)`);
    return a;
  };
  const readEnv = () => Object.fromEntries(readFileSync(envFile, "utf8").split("\n").filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  const port = () => {
    const p = flag("port", "8080");
    if (!/^\d{2,5}$/.test(p ?? "") || Number(p) < 1 || Number(p) > 63535) throw new CliFehler("--port: Zahl von 1 bis 63535 (MAILPIT_PORT = Port + 2000)");
    return p;
  };
  const schreibeEnv = (zeilen) => {
    if (existsSync(envFile)) throw new CliFehler(`${envFile} gibt es schon`);
    const schlecht = zeilen.find((l) => /[\r\n]/.test(l));
    if (schlecht) throw new CliFehler(`.env: Zeilenumbruch im Wert nicht erlaubt: ${JSON.stringify(schlecht)}`);
    writeFileSync(envFile, [...zeilen, ""].join("\n"), { mode: 0o600 });
  };
  const setEnv = (key, value) => {
    const mode = statSync(envFile).mode & 0o777;
    const zeilen = readFileSync(envFile, "utf8").split("\n");
    const i = zeilen.findIndex((l) => l.startsWith(`${key}=`));
    if (i >= 0) zeilen[i] = `${key}=${value}`; else { if (zeilen.at(-1) === "") zeilen.pop(); zeilen.push(`${key}=${value}`, ""); }
    writeFileSync(envFile, zeilen.join("\n"), { mode });
    chmodSync(envFile, mode);
  };
  const prod = () => isDomain(readEnv().SITE_ADDRESS);
  const betrieb = join(root, "packages", "betrieb", "kernel");
  const dockerBin = () => process.env.MYLIB_DOCKER ?? "docker";
  const compose = (istProd, args, stdio = "inherit") => {
    if (!existsSync(envFile)) throw new CliFehler(`${envFile} fehlt (mylib env ${slug} legt sie an)`);
    const a = art();
    const dateien = [a === "statisch" ? "compose.statisch.yml" : "compose.yml", ...(istProd ? ["compose.prod.yml"] : []), ...(a !== "statisch" && !istProd && !prod() ? ["compose.mail-dev.yml"] : [])];
    const f = dateien.flatMap((d) => ["-f", join(betrieb, d)]);
    // BUILDAH_FORMAT=docker: podman behält sonst das HEALTHCHECK aus dem Dockerfile nicht (depends_on service_healthy hinge fest)
    return spawnSync(dockerBin(), ["compose", ...f, "--env-file", envFile, ...args], { stdio, encoding: "utf8", env: { BUILDAH_FORMAT: "docker", ...process.env, ...(a === "statisch" ? {} : composeUmgebung(tenant(), root)) } });
  };
  const status = (r) => r.status ?? 1;

  switch (cmd) {
    case "new": {
      const von = flag("from", "pizzeria");
      if (!/^[a-z][a-z0-9-]{1,30}$/.test(von ?? "")) throw new CliFehler("--from: slug eines Kernel-Kunden (z. B. pizzeria)");
      const quelle = join(clientsRoot, von);
      if (!istKernelKunde(quelle)) throw new CliFehler(`--from: clients/${von} ist kein Kernel-Kunde (tenant.json mit Schlüssel module)`);
      if (existsSync(dir)) throw new CliFehler(`${dir} gibt es schon`);
      const p = port();
      const skip = (s) => relative(quelle, s).split(sep).some((x) => x === "backups" || x === ".runtime" || x === "node_modules" || x === ".env" || x.startsWith(".env.") || x === "client.json");
      cpSync(quelle, dir, { recursive: true, filter: (s) => !skip(s) });
      const t = tenant();
      t.slug = slug;
      // Speicherpfad der Vorlage (clients/<von>/…) zeigt auf den neuen Kunden; ein fremder Pfad bleibt, wie er ist
      const pfad = t.module?.medien?.speicher?.pfad;
      if (typeof pfad === "string" && pfad.startsWith(`clients/${von}/`)) t.module.medien.speicher.pfad = `clients/${slug}/${pfad.slice(`clients/${von}/`.length)}`;
      writeFileSync(join(dir, "tenant.json"), JSON.stringify(t, null, 2) + "\n");
      if (existsSync(join(dir, "package.json"))) {
        const pkg = readJson("package.json");
        pkg.name = `@clients/${slug}`;
        writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
        // Der Workspace muss im Root-Lockfile stehen (npm ci im Docker-Build). Nur für Kunden im Repo, nicht in Temp-Ordnern.
        if (relative(root, dir).split(sep)[0] === "clients") {
          const r = spawnSync("npm", ["install", "--package-lock-only", "--ignore-scripts"], { cwd: root, stdio: "inherit" });
          if (r.status !== 0) console.warn("Achtung: Lockfile konnte nicht aktualisiert werden, bitte im Repo-Root `npm install --package-lock-only --ignore-scripts` ausführen");
        }
      }
      schreibeEnv(envZeilen({ slug, art: art(), port: p, fake: tenant().module?.zahlung?.anbieter === "fake" }));
      console.log(`Angelegt: clients/${slug} (Vorlage ${von}, auslieferung ${art()}). package-lock.json mit committen. Als Nächstes: tenant.json (Marke, Theme, Rahmen), ${art() === "app" ? "logo.svg/favicon.png" : "inhalte/*.json, public/"}, rechtstexte/*.json (Rechtstexte der Vorlage ersetzen, sie gehören nicht zu diesem Kunden) ersetzen, mylib check ${slug}, mylib up ${slug}`);
      return 0;
    }
    case "env": schreibeEnv(envZeilen({ slug, art: art(), port: port(), fake: tenant().module?.zahlung?.anbieter === "fake" })); console.log(`.env angelegt: clients/${slug}/.env`); return 0;
    case "check": {
      const r = spawnSync("node", [join(root, "bin", "kernel-export.mjs"), "--tenant", join(dir, "tenant.json"), "--nur-pruefen"], { stdio: "inherit", env: process.env });
      return status(r);
    }
    case "up": {
      if (existsSync(join(dir, "package.json")) && existsSync(join(root, "package-lock.json")) && relative(root, dir).split(sep)[0] === "clients") {
        const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
        if (!lock.packages?.[`clients/${slug}`]) throw new CliFehler(`@clients/${slug} fehlt in package-lock.json (npm ci im Docker-Build würde scheitern). Im Repo-Root: npm install --package-lock-only --ignore-scripts, Lockfile mit committen.`);
      }
      return status(compose(false, ["up", "-d", "--build", "--wait"]));
    }
    case "down": return status(compose(prod(), ["down"]));
    case "logs": return status(compose(prod(), ["logs", "-f", "--tail", "100"]));
    case "deploy": {
      const e = readEnv();
      const domain = isDomain(e.SITE_ADDRESS) ? e.SITE_ADDRESS : "<Domain>";
      const fehler = [
        !isDomain(e.SITE_ADDRESS) ? "SITE_ADDRESS = Domain (z. B. pizzeria.example)" : "",
        e.PUBLIC_URL !== `https://${domain}` ? `PUBLIC_URL muss https://${domain} sein` : "",
      ];
      if (art() !== "statisch") {
        fehler.push(
          tenant().module?.zahlung?.anbieter === "fake" || e.KERNEL_NODE_ENV === "development" ? "zahlung.anbieter in der tenant.json auf stripe stellen (erfolgUrl, abbruchUrl, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET in der .env) und KERNEL_NODE_ENV entfernen: die Testkasse gehört nicht in den Betrieb" : "",
          !e.KERNEL_SMTP_HOST || !e.KERNEL_SMTP_FROM ? "KERNEL_SMTP_HOST (SMTP-Postfach der Kundendomain, dazu KERNEL_SMTP_USER/KERNEL_SMTP_PASS) und KERNEL_SMTP_FROM" : "",
          !/^[^@\s]+@[^@\s]+$/.test(e.SECURITY_EMAIL ?? "") ? "SECURITY_EMAIL = deine Adresse für Sicherheitsmeldungen (mylib env füllt sie aus MYLIB_SECURITY_EMAIL vor)" : "",
        );
      }
      const f = fehler.filter(Boolean);
      if (f.length) throw new CliFehler(`clients/${slug}/.env ist nicht bereit für den Betrieb:\n  ${f.join("\n  ")}`);
      return status(compose(true, ["up", "-d", "--build", "--wait"]));
    }
    case "backup":
      if (art() === "statisch") throw new CliFehler("statisch: keine Daten zu sichern, alles steht in clients/<slug>/ im Git");
      throw new CliFehler(`backup für auslieferung "${art()}" ist noch nicht gebaut (docs/plan/status/U-s1.md, Weggelassen)`);
    case "admin": {
      if (art() === "statisch") throw new CliFehler("statisch: keine Verwaltung (es gibt keine API und keine Konten)");
      return null; // asynchron, siehe kernelAdmin
    }
    case "smoke": return null; // asynchron, siehe kernelSmoke
    default: throw new CliFehler(`Unbekannt: ${cmd}`);
  }
}

/** `admin <slug> <mail>`: legt den Owner über POST /api/konto/setup an. Passwort = ADMIN_PASSWORD aus der .env (nie als Argument). */
export async function kernelAdmin({ slug, rest, clientsRoot }) {
  const envFile = join(clientsRoot, slug, ".env");
  const e = Object.fromEntries(readFileSync(envFile, "utf8").split("\n").filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  const mail = rest[0] || e.ADMIN_EMAIL;
  if (!mail) throw new CliFehler("Aufruf: mylib admin <slug> <mail> (oder ADMIN_EMAIL in der .env)");
  if (!e.SETUP_TOKEN) throw new CliFehler(`SETUP_TOKEN fehlt in clients/${slug}/.env`);
  const r = await fetch(`${e.PUBLIC_URL}/api/konto/setup`, { method: "POST", headers: { "content-type": "application/json", "x-setup-token": e.SETUP_TOKEN }, body: JSON.stringify({ email: mail, passwort: e.ADMIN_PASSWORD, name: "owner" }) })
    .catch(() => { throw new CliFehler(`${e.PUBLIC_URL} nicht erreichbar (läuft der Stack? mylib up ${slug})`); });
  if (!r.ok) throw new CliFehler(`Owner anlegen fehlgeschlagen (${r.status}): ${(await r.text()).slice(0, 300)}`);
  const mode = statSync(envFile).mode & 0o777;
  const zeilen = readFileSync(envFile, "utf8").split("\n");
  const i = zeilen.findIndex((l) => l.startsWith("ADMIN_EMAIL="));
  if (i >= 0) zeilen[i] = `ADMIN_EMAIL=${mail}`; else { if (zeilen.at(-1) === "") zeilen.pop(); zeilen.push(`ADMIN_EMAIL=${mail}`, ""); }
  writeFileSync(envFile, zeilen.join("\n"), { mode });
  console.log(`Owner ${mail} angelegt, Passwort = ADMIN_PASSWORD in clients/${slug}/.env`);
}

/**
 * `smoke <slug>`: (a) Modul-Smoke über die Smoke-CLI (statisch: ohne DB; kernel: gegen den Stack per POST /api/kernel/smoke mit
 * Owner-Sitzung), (b) HTTP-Smoke gegen PUBLIC_URL.
 */
export async function kernelSmoke({ slug, root, clientsRoot }) {
  const dir = join(clientsRoot, slug);
  const e = Object.fromEntries(readFileSync(join(dir, ".env"), "utf8").split("\n").filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  const tenant = JSON.parse(readFileSync(join(dir, "tenant.json"), "utf8"));
  const art = tenant.auslieferung ?? "kernel";
  let rot = 0;
  if (art === "statisch") {
    const r = spawnSync("node", [join(root, "packages/kernel/dist/smoke-cli.js"), "--tenant", join(dir, "tenant.json"), "--module", join(root, "bin/kernel-module.mjs"), "--ohne-db"], { stdio: "inherit" });
    if (r.status !== 0) rot++;
  } else {
    if (!e.ADMIN_EMAIL) console.warn(`\n!!! WARNUNG: ADMIN_EMAIL fehlt in clients/${slug}/.env, das Modul-Smoke wird NICHT getestet. Erst: mylib admin ${slug} <mail>\n`);
    else {
      const anm = await fetch(`${e.PUBLIC_URL}/api/konto/anmelden`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e.ADMIN_EMAIL, passwort: e.ADMIN_PASSWORD }) })
        .catch(() => { throw new CliFehler(`${e.PUBLIC_URL} nicht erreichbar (läuft der Stack? mylib up ${slug})`); });
      const cookie = (anm.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
      if (!anm.ok || !cookie) { console.error(`Anmeldung als Owner fehlgeschlagen (${anm.status})`); rot++; }
      else {
        const r = await fetch(`${e.PUBLIC_URL}/api/kernel/smoke`, { method: "POST", headers: { cookie, origin: e.PUBLIC_URL } });
        const text = await r.text();
        console.log(`Modul-Smoke: ${r.status}`);
        if (!r.ok) { console.error(text.slice(0, 500)); rot++; }
      }
    }
  }
  const h = spawnSync("node", [join(root, "packages/betrieb/kernel/smoke.mjs"), e.PUBLIC_URL], { stdio: "inherit", env: { ...process.env, AUSLIEFERUNG: art, MARKE: tenant.marke?.name ?? "" } });
  if (h.status !== 0) rot++;
  return rot ? 1 : 0;
}
