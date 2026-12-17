#!/usr/bin/env node
// mylib: Kunden anlegen und deren Stack starten. Kunden liegen in clients/<slug>, das Skelett bleibt unberührt.
// Kernel-Kunden (clients/<slug>/tenant.json mit `module`, U-s1): bin/mylib-kernel.mjs, mit drei Auslieferungen (statisch, kernel, app).
// Das ist der Weg für alle neuen Kunden; der alte Weg unten (client.json, skeletons/) bleibt bis U-loeschen. Wurzel der Kunden: MYLIB_CLIENTS.
//   mylib new <slug> [--from halde] [--port 8081]   Kundenordner aus Vorlage, .env mit frischen Geheimnissen
//   mylib env <slug> [--port 8081]                   nur .env anlegen (z. B. nach frischem Clone)
//   mylib check <slug>                                client.json prüfen (Kernel-Kunde: Export-Prüfung, siehe bin/mylib-kernel.mjs)
//   mylib up <slug> | down <slug> | logs <slug>      Docker-Stack des Kunden (lokal)
//   mylib deploy <slug>                               Betrieb: prüft .env, dann Stack mit Caddy (TLS) und Sicherung
//   mylib backup <slug>                               sofort sichern (läuft sonst jede Nacht um 3 Uhr)
//   mylib smoke <slug>                                Smoke-Test gegen den laufenden Stack
//   mylib admin <slug> <mail>                         s3: Inhaberin anlegen, s4: Owner über /setup (Passwort = ADMIN_PASSWORD aus .env)
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { CliFehler, istKernelKunde, kernelAdmin, kernelCli, kernelSmoke } from "./mylib-kernel.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [cmd, slug, ...rest] = process.argv.slice(2);
const flag = (n, d) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : d; };
const die = (m) => { console.error(m); process.exit(1); };
const SLUG = /^[a-z][a-z0-9-]{1,30}$/;
if (!cmd || !slug) die("Aufruf: mylib <new|env|check|up|down|logs|deploy|backup|smoke|admin> <slug>");
if (!SLUG.test(slug)) die("slug: Kleinbuchstaben, Ziffern, Bindestrich");

const clientsRoot = process.env.MYLIB_CLIENTS ?? join(root, "clients");
const dir = join(clientsRoot, slug);

// Kernel-Kunden (tenant.json mit `module`, U-s1) und Vorlagen dafür gehen über bin/mylib-kernel.mjs; alte Kunden unten unverändert.
{
  const vorlage = cmd === "new" ? flag("from", "halde") : null;
  const kernel = cmd === "new" ? (SLUG.test(vorlage ?? "") && istKernelKunde(join(clientsRoot, vorlage))) : istKernelKunde(dir);
  if (kernel) {
    try {
      const args = { cmd, slug, rest, root, clientsRoot };
      let code = kernelCli(args);
      if (code === null && cmd === "admin") { await kernelAdmin(args); code = 0; }
      else if (code === null && cmd === "smoke") code = await kernelSmoke(args);
      process.exit(code ?? 0);
    } catch (e) {
      if (e instanceof CliFehler || e?.code === "ENOENT") die(e instanceof CliFehler ? e.message : `Datei fehlt: ${e.path}`);
      throw e;
    }
  }
}
const envFile = join(dir, ".env");
const hex = (n) => randomBytes(n).toString("hex");
const STRIPE_PLACEHOLDER = "sk_test_platzhalter_nur_lokal";
const readJson = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
const writeJson = (f, o) => writeFileSync(join(dir, f), JSON.stringify(o, null, 2) + "\n");
// Einzelnen Wert in der .env setzen (Zeile ersetzen oder anhängen), Datei-Rechte bleiben erhalten
const setEnv = (key, value) => {
  const mode = statSync(envFile).mode & 0o777;
  const lines = readFileSync(envFile, "utf8").split("\n");
  const i = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (i >= 0) lines[i] = `${key}=${value}`;
  else { if (lines.at(-1) === "") lines.pop(); lines.push(`${key}=${value}`, ""); }
  writeFileSync(envFile, lines.join("\n"), { mode });
  chmodSync(envFile, mode);
};
// s4: das Backend liest aus dem Mandantenordner nur tenant.json, Logo, Favicon (Namen stehen in tenant.json) und seed/.
// Gemountet wird deshalb nicht clients/<slug>/ (mit .env, backups, ...), sondern eine Kopie davon in clients/<slug>/.runtime/.
const stageTenant = () => {
  if (tierOf() !== TIERS.s4) return;
  const out = join(dir, ".runtime");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const t = readJson("tenant.json");
  for (const f of ["tenant.json", t.brand?.logo, t.brand?.favicon].filter(Boolean)) {
    if (!/^[\w.-]+$/.test(f)) die(`tenant.json: Dateiname ohne Pfad erwartet: ${f}`);
    if (!existsSync(join(dir, f))) die(`clients/${slug}/${f} fehlt (steht in tenant.json)`);
    cpSync(join(dir, f), join(out, f));
  }
  if (existsSync(join(dir, "seed"))) cpSync(join(dir, "seed"), join(out, "seed"), { recursive: true });
};
// Domain statt ":80" = Betrieb
const isDomain = (a) => Boolean(a) && !a.startsWith(":");
// Port landet in der .env und in Compose, also nur Ziffern. s2–s4: MAILPIT_PORT = Port + 2000 (s3/s4 auch HTTPS_PORT = Port + 1000), muss gültig bleiben.
const port = (tier) => {
  const p = flag("port", "8080");
  const max = tier === "s1" ? 65535 : 63535;
  if (!/^\d{2,5}$/.test(p ?? "") || Number(p) < 1 || Number(p) > max) die(`--port: Zahl von 1 bis ${max}${max < 65535 ? " (MAILPIT_PORT = Port + 2000)" : ""}`);
  return p;
};
// Mail: SMTP (Postfach der Kundendomain) oder Resend (RESEND_API_KEY), SMTP geht vor. Beides leer: lokal fängt Mailpit
// alles ab (compose.mail-dev.yml, nur bei `mylib up`), online ist eines von beiden Pflicht (mylib deploy prüft das).
const mailEnv = (port) => [
  "# Mail: SMTP (SMTP_PORT leer = 587 STARTTLS, 465 = TLS) oder Resend (RESEND_API_KEY), SMTP geht vor. Leer lassen = lokal Mailpit, online Pflicht",
  `SMTP_HOST=`, `SMTP_PORT=`, `SMTP_USER=`, `SMTP_PASS=`, `RESEND_API_KEY=`, `MAIL_FROM=`, `MAILPIT_PORT=${Number(port) + 2000}`,
];
// Testschlüssel nur mit ausdrücklichem STRIPE_TEST_MODE=true (s3), sonst würden echte Bestellungen nie bezahlt
const stripeTest = (e) => e.STRIPE_TEST_MODE !== "true" && [e.STRIPE_SECRET_KEY, e.STRIPE_PUBLISHABLE_KEY].some((k) => /^(sk|pk)_test_/.test(k ?? ""));

// Sicherheitsmeldungen (/.well-known/security.txt, s3/s4) gehen an den Dienstleister, nicht an den Kunden.
// Vorbelegt aus MYLIB_SECURITY_EMAIL (z. B. in ~/.bashrc), damit nicht jede .env von Hand gefüllt werden muss.
const securityEmailLine = () => `SECURITY_EMAIL=${process.env.MYLIB_SECURITY_EMAIL ?? ""}`;
const securityEmailMissing = (e) => (/^[^@\s]+@[^@\s]+$/.test(e.SECURITY_EMAIL ?? "") ? "" : "SECURITY_EMAIL = deine Adresse für Sicherheitsmeldungen (bei neuen Kunden füllt mylib env sie aus MYLIB_SECURITY_EMAIL vor)");

// Pro Stufe: Skelett-Ordner, Compose-Dateien (lokal / Betrieb), .env-Vorlage, Prüfung für den Betrieb.
// s2: compose.yml lokal, compose.prod.yml kommt für den Betrieb dazu. s3: deploy/compose.yml aus shop00 (immer mit Caddy).
// s1: Visitenkarte im S2-Skelett, nur nginx (keine API, keine Mails, keine Sicherung), eigener Smoke-Test.
const TIERS = {
  s1: {
    dir: "s2-product",
    smoke: "smoke.s1.mjs",
    files: (prod) => ["compose.s1.yml", ...(prod ? ["compose.s1.prod.yml"] : [])],
    env: (port) => [
      `COMPOSE_PROJECT_NAME=${slug}`, `CLIENT=clients/${slug}`, `WEB_PORT=${port}`, `PUBLIC_URL=http://localhost:${port}`,
      "# Betrieb (mylib deploy): SITE_ADDRESS=<Domain>, PUBLIC_URL=https://<Domain>",
      `SITE_ADDRESS=`,
    ],
    ready: () => [],
  },
  s2: {
    dir: "s2-product",
    files: (prod) => ["compose.yml", ...(prod ? ["compose.prod.yml"] : [])],
    mailDev: "compose.mail-dev.yml",
    env: (port) => [
      `COMPOSE_PROJECT_NAME=${slug}`, `CLIENT=clients/${slug}`, `DB_NAME=${slug.replace(/-/g, "_")}`, `DB_PASSWORD=${hex(16)}`,
      `WEB_PORT=${port}`, `PUBLIC_URL=http://localhost:${port}`, `PAYMENTS=fake`,
      `ADMIN_PASSWORD=${hex(12)}`, `SESSION_SECRET=${hex(32)}`, `STRIPE_SECRET_KEY=`, ...mailEnv(port),
      "# Betrieb (mylib deploy): Domain, PUBLIC_URL=https://<Domain>, PAYMENTS=stripe, Stripe-Keys, SMTP-Zugang oder Resend-Key",
      `SITE_ADDRESS=`, `BACKUP_PASSPHRASE=${hex(24)}`, `BACKUP_DIR=../../clients/${slug}/backups`, `BACKUP_PUSH_URL=`,
    ],
    ready: (e) => [
      e.PAYMENTS !== "stripe" || !e.STRIPE_SECRET_KEY || !e.STRIPE_WEBHOOK_SECRET ? "PAYMENTS=stripe mit STRIPE_SECRET_KEY und STRIPE_WEBHOOK_SECRET" : "",
    ],
  },
  s3: {
    dir: "s3-shop",
    files: () => ["deploy/compose.yml"],
    mailDev: "deploy/compose.mail-dev.yml",
    // Pfade relativ zu deploy/ (Ordner der Compose-Datei). Lokal: Caddy ohne Zertifikat auf :80 → WEB_PORT.
    env: (port) => [
      `COMPOSE_PROJECT_NAME=${slug}`, `DB_NAME=${slug.replace(/-/g, "_")}`, `SITE_HOST=../../../clients/${slug}`,
      `SITE_ADDRESS=:80`, `HTTP_PORT=${port}`, `HTTPS_PORT=${Number(port) + 1000}`, `PUBLIC_URL=http://localhost:${port}`,
      `POSTGRES_PASSWORD=${hex(16)}`, `JWT_SECRET=${hex(32)}`, `APP_ENCRYPTION_KEY=${hex(32)}`, `ADMIN_EMAIL=`, `ADMIN_PASSWORD=${hex(12)}`,
      // shop00 startet ohne Stripe-Key nicht; lokal reicht ein Platzhalter (Checkout endet dann mit 503, es fließt nichts)
      `STRIPE_SECRET_KEY=${STRIPE_PLACEHOLDER}`, `STRIPE_PUBLISHABLE_KEY=`, `STRIPE_WEBHOOK_SECRET=`, ...mailEnv(port),
      // Backend lehnt sk_test_ in Produktion ab (Platzhalter ausgenommen); true nur für bewussten Probebetrieb mit Testkeys
      `STRIPE_TEST_MODE=false`,
      `BACKUP_PASSPHRASE=${hex(24)}`, `BACKUP_DIR=../../../clients/${slug}/backups`, `BACKUP_PUSH_URL=`, securityEmailLine(),
      "# Betrieb (mylib deploy): SITE_ADDRESS=<Domain>, PUBLIC_URL=https://<Domain>, HTTP_PORT=80, HTTPS_PORT=443, Stripe-Keys, SMTP-Zugang oder Resend-Key",
    ],
    ready: (e) => [
      !e.STRIPE_SECRET_KEY || e.STRIPE_SECRET_KEY === STRIPE_PLACEHOLDER || !e.STRIPE_PUBLISHABLE_KEY || !e.STRIPE_WEBHOOK_SECRET ? "STRIPE_SECRET_KEY (echter Key, nicht der Platzhalter), STRIPE_PUBLISHABLE_KEY, STRIPE_WEBHOOK_SECRET" : "",
      stripeTest(e) ? "Stripe-Testschlüssel (sk_test_/pk_test_) im Betrieb: Live-Keys eintragen oder bewusst STRIPE_TEST_MODE=true" : "",
      e.HTTP_PORT !== "80" || e.HTTPS_PORT !== "443" ? "HTTP_PORT=80 und HTTPS_PORT=443" : "",
      securityEmailMissing(e),
    ],
  },
  s4: {
    dir: "s4-community",
    files: () => ["deploy/compose.yml"],
    mailDev: "deploy/compose.mail-dev.yml",
    // Pfade relativ zu deploy/. Eigener Stack pro Kunde (DB, Redis, MinIO), Mandant = clients/<slug>/tenant.json.
    env: (port) => [
      `COMPOSE_PROJECT_NAME=${slug}`, `TENANT=${slug}`, `CLIENT_HOST=../../../clients/${slug}`,
      `DB_NAME=${slug.replace(/-/g, "_")}`, `S3_BUCKET=${slug}-media`, `BRAND_NAME=${readJson("client.json").name ?? slug}`,
      `SITE_ADDRESS=:80`, `HTTP_PORT=${port}`, `HTTPS_PORT=${Number(port) + 1000}`, `PUBLIC_URL=http://localhost:${port}`,
      `POSTGRES_PASSWORD=${hex(16)}`, `MINIO_ROOT_USER=${slug}`, `MINIO_ROOT_PASSWORD=${hex(16)}`,
      // EMAIL_SALT und APP_ENCRYPTION_KEY nie ändern, sobald es Konten gibt (Mails gehasht/verschlüsselt)
      `JWT_SECRET=${hex(32)}`, `EMAIL_SALT=${hex(16)}`, `APP_ENCRYPTION_KEY=${hex(32)}`, `ADMIN_EMAIL=`, `ADMIN_PASSWORD=${hex(12)}`,
      // POST /setup verlangt diesen Token (Header x-setup-token), sonst könnte jeder vor mylib admin Owner werden
      `SETUP_TOKEN=${hex(32)}`,
      // YourBrand startet ohne Stripe-Key nicht; lokal reicht ein Platzhalter (Zahlungen scheitern dann, es fließt nichts)
      `STRIPE_SECRET_KEY=${STRIPE_PLACEHOLDER}`, `STRIPE_PUBLISHABLE_KEY=`, `STRIPE_WEBHOOK_SECRET=`, ...mailEnv(port), `CONTACT_EMAIL=`,
      `BACKUP_PASSPHRASE=${hex(24)}`, `BACKUP_DIR=../../../clients/${slug}/backups`, `BACKUP_PUSH_URL=`, securityEmailLine(),
      "# Betrieb (mylib deploy): SITE_ADDRESS=<Domain>, PUBLIC_URL=https://<Domain>, HTTP_PORT=80, HTTPS_PORT=443, Stripe- (falls Modul payments), SMTP-Zugang oder Resend-Key",
    ],
    ready: (e) => {
      // payments ist in allen YourBrand-Tiers an, außer tenant.json schaltet es ab
      const t = readJson("tenant.json");
      const payments = t.modules?.payments ?? true;
      return [
        payments && (!e.STRIPE_SECRET_KEY || e.STRIPE_SECRET_KEY === STRIPE_PLACEHOLDER || !e.STRIPE_PUBLISHABLE_KEY || !e.STRIPE_WEBHOOK_SECRET) ? "Modul payments an: STRIPE_SECRET_KEY (echter Key), STRIPE_PUBLISHABLE_KEY, STRIPE_WEBHOOK_SECRET" : "",
        // YourBrand kennt keinen Testmodus, also im Betrieb nur Live-Keys
        payments && /^sk_test_/.test(e.STRIPE_SECRET_KEY ?? "") ? "Modul payments an: STRIPE_SECRET_KEY ist ein Testschlüssel (sk_test_), für den Betrieb den Live-Key eintragen" : "",
        e.HTTP_PORT !== "80" || e.HTTPS_PORT !== "443" ? "HTTP_PORT=80 und HTTPS_PORT=443" : "",
        !e.ADMIN_EMAIL ? "ADMIN_EMAIL (danach mylib admin, /setup braucht SETUP_TOKEN aus der .env)" : "",
        securityEmailMissing(e),
      ];
    },
  },
};
const readEnv = () => Object.fromEntries(readFileSync(envFile, "utf8").split("\n").filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const tierOf = () => {
  const t = readJson("client.json").tier;
  if (!TIERS[t]) die(`Unbekannte Stufe in client.json: ${t}`);
  return TIERS[t];
};
// prod: bei s2 mit compose.prod.yml (Caddy, Sicherung). down/logs/backup/admin nehmen es, sobald SITE_ADDRESS eine Domain ist.
const isProd = () => isDomain(readEnv().SITE_ADDRESS);
// Mailpit (compose.mail-dev.yml) nur lokal: nie bei deploy (prod) und nie, wenn SITE_ADDRESS eine Domain ist
const composeCapture = (prod, args, stdio = "inherit") => {
  if (!existsSync(envFile)) die(`${envFile} fehlt (mylib env ${slug} legt sie an)`);
  const t = tierOf();
  const list = [...t.files(prod), ...(t.mailDev && !prod && !isProd() ? [t.mailDev] : [])];
  const files = list.flatMap((f) => ["-f", join(root, "skeletons", t.dir, f)]);
  return spawnSync("docker", ["compose", ...files, "--env-file", envFile, ...args], { stdio, encoding: "utf8" });
};
const composeRun = (prod, ...args) => composeCapture(prod, args).status ?? 1;
const compose = (prod, ...args) => process.exit(composeRun(prod, ...args));

function writeEnv() {
  if (existsSync(envFile)) die(`${envFile} gibt es schon`);
  const lines = tierOf().env(port(readJson("client.json").tier));
  // ein Zeilenumbruch im Wert (z. B. name aus client.json) würde weitere Variablen einschleusen
  const bad = lines.find((l) => /[\r\n]/.test(l));
  if (bad) die(`.env: Zeilenumbruch im Wert nicht erlaubt: ${JSON.stringify(bad)}`);
  writeFileSync(envFile, [...lines, ""].join("\n"), { mode: 0o600 });
  console.log(tierOf() === TIERS.s1 ? `.env angelegt: clients/${slug}/.env` : `.env angelegt: Admin-Passwort steht in clients/${slug}/.env`);
}

switch (cmd) {
  case "new": {
    const fromSlug = flag("from", "halde");
    if (!SLUG.test(fromSlug ?? "") || !existsSync(join(root, "clients", fromSlug, "client.json"))) die("--from: slug eines Kunden mit client.json (z. B. halde)");
    const from = join(root, "clients", fromSlug);
    if (existsSync(dir)) die(`${dir} gibt es schon`);
    port(JSON.parse(readFileSync(join(from, "client.json"), "utf8")).tier); // vor dem Kopieren prüfen, sonst bleibt ein halber Kundenordner liegen
    // Pfad relativ zur Vorlage prüfen (nicht absolut, sonst greift z. B. ein "backups" irgendwo im Repo-Pfad)
    const skip = (s) => relative(from, s).split(sep).some((p) => p === "backups" || p === ".runtime" || p === "node_modules" || p === ".env" || p.startsWith(".env."));
    cpSync(from, dir, { recursive: true, filter: (s) => !skip(s) });
    const c = readJson("client.json");
    c.slug = slug;
    writeJson("client.json", c);
    // s4: tenant.json muss zum Ordnernamen passen (YourBrand prüft das beim Start)
    if (existsSync(join(dir, "tenant.json"))) {
      const t = readJson("tenant.json");
      t.slug = slug;
      writeJson("tenant.json", t);
    }
    if (existsSync(join(dir, "package.json"))) {
      const pkg = readJson("package.json");
      pkg.name = `@clients/${slug}`;
      writeJson("package.json", pkg);
    }
    writeEnv();
    // Der Workspace muss im Root-Lockfile stehen, sonst scheitert `npm ci` im Docker-Build und in der CI
    if (existsSync(join(dir, "package.json"))) {
      const r = spawnSync("npm", ["install", "--package-lock-only", "--ignore-scripts"], { cwd: root, stdio: "inherit" });
      if (r.status !== 0) console.warn("Achtung: Lockfile konnte nicht aktualisiert werden, bitte im Repo-Root `npm install --package-lock-only --ignore-scripts` ausführen");
    }
    console.log(`Angelegt: clients/${slug} (Vorlage ${fromSlug}). package-lock.json wurde aktualisiert und muss mit committet werden (Docker-Build und CI nutzen npm ci). Als Nächstes: Steckbrief anpassen (s2: client.json, scene.ts; s3: site.json, Logo; s4: tenant.json, Logo, client.json → name = brand.name, BRAND_NAME in .env), mylib check ${slug}`);
    break;
  }
  case "env": writeEnv(); break;
  case "check": {
    const { loadClient } = createRequire(import.meta.url)(join(root, "packages/core"));
    try { loadClient(dir); console.log("client.json ok"); } catch (e) { die(e.message); }
    break;
  }
  case "up": {
    if (existsSync(join(dir, "package.json")) && existsSync(join(root, "package-lock.json"))) {
      const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
      if (!lock.packages?.[`clients/${slug}`]) die(`@clients/${slug} fehlt in package-lock.json (npm ci im Docker-Build würde scheitern). Im Repo-Root: npm install --package-lock-only --ignore-scripts, Lockfile mit committen.`);
    }
    stageTenant();
    const up = composeRun(false, "up", "-d", "--build", "--wait");
    if (up !== 0) process.exit(up);
    // Mailpit-Oberfläche (Port aus MAILPIT_PORT, ohne den Eintrag in älteren .env ein freier Port)
    if (tierOf().mailDev && !isProd()) {
      const out = composeCapture(false, ["port", "mailpit", "8025"], ["ignore", "pipe", "ignore"]).stdout?.trim();
      const smtp = readEnv().SMTP_HOST;
      if (out) console.log(`Mails: http://${out}${smtp ? ` (SMTP_HOST=${smtp} gesetzt, Mails gehen dorthin statt zu Mailpit)` : ""}`);
    }
    break;
  }
  case "down": compose(isProd(), "down"); break;
  case "logs": compose(isProd(), "logs", "-f", "--tail", "100"); break;
  case "deploy": {
    const e = readEnv();
    const s1 = tierOf() === TIERS.s1;
    const domain = isDomain(e.SITE_ADDRESS) ? e.SITE_ADDRESS : "<Domain>";
    const errs = [
      !isDomain(e.SITE_ADDRESS) ? "SITE_ADDRESS = Domain (z. B. halde.at)" : "",
      e.PUBLIC_URL !== `https://${domain}` ? `PUBLIC_URL muss https://${domain} sein` : "",
      !s1 && ((!e.SMTP_HOST && !e.RESEND_API_KEY) || !e.MAIL_FROM) ? "SMTP_HOST (SMTP-Postfach der Kundendomain, SMTP_USER/SMTP_PASS) oder RESEND_API_KEY, dazu MAIL_FROM" : "",
      !s1 && !e.BACKUP_DIR ? "BACKUP_DIR" : "",
      ...tierOf().ready(e),
    ].filter(Boolean);
    if (errs.length) die(`clients/${slug}/.env ist nicht bereit für den Betrieb:\n  ${errs.join("\n  ")}`);
    if (!s1 && !e.BACKUP_PASSPHRASE) console.warn("Achtung: BACKUP_PASSPHRASE leer, Sicherungen bleiben unverschlüsselt");
    if (!s1 && !e.BACKUP_PUSH_URL) console.warn("Hinweis: BACKUP_PUSH_URL leer, eine fehlgeschlagene Sicherung meldet niemand (Uptime-Kuma-Push-Monitor)");
    // s3/s4: ein Compose-File für lokal und Betrieb, Caddy lauscht lokal nur auf 127.0.0.1 (s2 trennt das per compose.prod.yml)
    process.env.BIND_ADDR = "0.0.0.0";
    stageTenant();
    compose(true, "up", "-d", "--build", "--wait");
    break;
  }
  case "backup":
    if (tierOf() === TIERS.s1) die("s1 hat keine Daten zu sichern, alles steht in clients/<slug>/ im Git");
    compose(isProd(), "exec", "backup", "sh", "/backup.sh", "once");
    break;
  case "admin": {
    if (tierOf() === TIERS.s1 || tierOf() === TIERS.s2) die("admin gibt es nur für s3/s4 (s2: ADMIN_PASSWORD in der .env, s1 hat keine Verwaltung)");
    const mail = rest[0] || readEnv().ADMIN_EMAIL;
    if (!mail) die("Aufruf: mylib admin <slug> <mail> (oder ADMIN_EMAIL in der .env)");
    if (tierOf() === TIERS.s4) {
      // YourBrand hat kein CLI dafür: POST /setup legt den ersten Owner an und ist danach gesperrt
      const e = readEnv();
      if (!e.SETUP_TOKEN) die(`SETUP_TOKEN fehlt in clients/${slug}/.env (hex 32 Byte eintragen, dann mylib up)`);
      const r = await fetch(`${e.PUBLIC_URL}/api/v1/setup`, { method: "POST", headers: { "content-type": "application/json", "x-setup-token": e.SETUP_TOKEN }, body: JSON.stringify({ email: mail, password: e.ADMIN_PASSWORD, nickname: "owner" }) });
      const body = await r.text();
      if (!r.ok) die(`Owner anlegen fehlgeschlagen (${r.status}): ${body}`);
      setEnv("ADMIN_EMAIL", mail);
      console.log(`Owner ${mail} angelegt, Login unter ${e.PUBLIC_URL}/login (Passwort = ADMIN_PASSWORD in clients/${slug}/.env)`);
      break;
    }
    // Passwort über die Umgebung, nie als Argument (stünde sonst in der Prozessliste)
    process.env.ADMIN_PASSWORD = readEnv().ADMIN_PASSWORD;
    const st = composeRun(isProd(), "exec", "-T", "-e", "ADMIN_PASSWORD", "backend", "node", "dist/cli/set-admin", mail);
    if (st !== 0) process.exit(st);
    setEnv("ADMIN_EMAIL", mail);
    break;
  }
  case "smoke": {
    const env = readEnv();
    if ((tierOf() === TIERS.s3 || tierOf() === TIERS.s4) && !env.ADMIN_EMAIL) console.warn(`\n!!! WARNUNG: ADMIN_EMAIL fehlt in clients/${slug}/.env, der Admin-Login wird NICHT getestet. Erst: mylib admin ${slug} <mail>\n`);
    const r = spawnSync("node", [join(root, "skeletons", tierOf().dir, tierOf().smoke ?? "smoke.mjs"), env.PUBLIC_URL], { stdio: "inherit", env: { ...process.env, ADMIN_PASSWORD: env.ADMIN_PASSWORD, ADMIN_EMAIL: env.ADMIN_EMAIL ?? "", CLIENT_NAME: readJson("client.json").name } });
    process.exit(r.status ?? 1);
  }
  default: die(`Unbekannt: ${cmd}`);
}
