#!/usr/bin/env node
// mylib: Kunden anlegen und deren Stack starten. Kunden liegen in clients/<slug>, das Skelett bleibt unberührt.
//   mylib new <slug> [--from halde] [--port 8081]   Kundenordner aus Vorlage, .env mit frischen Geheimnissen
//   mylib env <slug> [--port 8081]                   nur .env anlegen (z. B. nach frischem Clone)
//   mylib check <slug>                                client.json prüfen
//   mylib up <slug> | down <slug> | logs <slug>      Docker-Stack des Kunden
//   mylib smoke <slug>                                Smoke-Test gegen den laufenden Stack
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [cmd, slug, ...rest] = process.argv.slice(2);
const flag = (n, d) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : d; };
const die = (m) => { console.error(m); process.exit(1); };
if (!cmd || !slug) die("Aufruf: mylib <new|check|up|down|logs|smoke> <slug>");
if (!/^[a-z][a-z0-9-]{1,30}$/.test(slug)) die("slug: Kleinbuchstaben, Ziffern, Bindestrich");

const dir = join(root, "clients", slug);
const envFile = join(dir, ".env");
const tierOf = () => JSON.parse(readFileSync(join(dir, "client.json"), "utf8")).tier;
const compose = (...args) => {
  if (!existsSync(envFile)) die(`${envFile} fehlt (mylib new ${slug} legt sie an)`);
  const r = spawnSync("docker", ["compose", "-f", join(root, "skeletons", `${tierOf()}-product`, "compose.yml"), "--env-file", envFile, ...args], { stdio: "inherit" });
  process.exit(r.status ?? 1);
};
const readEnv = () => Object.fromEntries(readFileSync(envFile, "utf8").split("\n").filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

function writeEnv() {
  if (existsSync(envFile)) die(`${envFile} gibt es schon`);
  const port = flag("port", "8080");
  const hex = (n) => randomBytes(n).toString("hex");
  writeFileSync(envFile, [
    `COMPOSE_PROJECT_NAME=${slug}`, `CLIENT=clients/${slug}`, `DB_NAME=${slug.replace(/-/g, "_")}`, `DB_PASSWORD=${hex(16)}`,
    `WEB_PORT=${port}`, `PUBLIC_URL=http://localhost:${port}`, `PAYMENTS=fake`,
    `ADMIN_PASSWORD=${hex(12)}`, `SESSION_SECRET=${hex(32)}`, `STRIPE_SECRET_KEY=`, `STRIPE_WEBHOOK_SECRET=`, `RESEND_API_KEY=`, `MAIL_FROM=`, "",
  ].join("\n"), { mode: 0o600 });
  console.log(`.env angelegt: Admin-Passwort steht in clients/${slug}/.env`);
}

switch (cmd) {
  case "new": {
    const from = join(root, "clients", flag("from", "halde"));
    if (existsSync(dir)) die(`${dir} gibt es schon`);
    cpSync(from, dir, { recursive: true, filter: (s) => !s.endsWith(".env") && !s.includes("node_modules") });
    const c = JSON.parse(readFileSync(join(dir, "client.json"), "utf8"));
    c.slug = slug;
    writeFileSync(join(dir, "client.json"), JSON.stringify(c, null, 2) + "\n");
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    pkg.name = `@clients/${slug}`;
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    writeEnv();
    console.log(`Angelegt: clients/${slug} (Vorlage ${flag("from", "halde")}). Als Nächstes: client.json und scene.ts anpassen, npm install, mylib check ${slug}`);
    break;
  }
  case "env": writeEnv(); break;
  case "check": {
    const { loadClient } = createRequire(import.meta.url)(join(root, "packages/core"));
    try { loadClient(dir); console.log("client.json ok"); } catch (e) { die(e.message); }
    break;
  }
  case "up": compose("up", "-d", "--build", "--wait"); break;
  case "down": compose("down"); break;
  case "logs": compose("logs", "-f", "--tail", "100"); break;
  case "smoke": {
    const env = readEnv();
    const r = spawnSync("node", [join(root, "skeletons", `${tierOf()}-product`, "smoke.mjs"), env.PUBLIC_URL], { stdio: "inherit", env: { ...process.env, ADMIN_PASSWORD: env.ADMIN_PASSWORD } });
    process.exit(r.status ?? 1);
  }
  default: die(`Unbekannt: ${cmd}`);
}
