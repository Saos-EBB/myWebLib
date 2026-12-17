#!/usr/bin/env node
// mylib: Kunden anlegen und deren Stack starten. Kunden liegen in clients/<slug> und sind Kernel-Kunden
// (tenant.json mit Schlüssel `module`, siehe bin/mylib-kernel.mjs), mit drei Auslieferungen (statisch, kernel, app).
// Der alte Weg (client.json, skeletons/) ist mit U-loeschen weg. Wurzel der Kunden: MYLIB_CLIENTS.
//   mylib new <slug> [--from pizzeria] [--port 8081]  Kundenordner aus einer Kernel-Vorlage, .env mit frischen Geheimnissen
//   mylib env <slug> [--port 8081]                   nur .env anlegen (z. B. nach frischem Clone)
//   mylib check <slug>                                Export-Prüfung (siehe bin/mylib-kernel.mjs)
//   mylib up <slug> | down <slug> | logs <slug>      Stack des Kunden (lokal)
//   mylib deploy <slug>                               Betrieb: prüft .env, dann Stack mit Caddy (TLS) und Sicherung
//   mylib backup <slug>                               sofort sichern (läuft sonst jede Nacht um 3 Uhr)
//   mylib smoke <slug>                                Smoke-Test gegen den laufenden Stack
//   mylib admin <slug> <mail>                         Inhaber/Owner anlegen (Passwort = ADMIN_PASSWORD aus .env)
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CliFehler, istKernelKunde, kernelAdmin, kernelCli, kernelSmoke } from "./mylib-kernel.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [cmd, slug, ...rest] = process.argv.slice(2);
const die = (m) => { console.error(m); process.exit(1); };
const SLUG = /^[a-z][a-z0-9-]{1,30}$/;
if (!cmd || !slug) die("Aufruf: mylib <new|env|check|up|down|logs|deploy|backup|smoke|admin> <slug>");
if (!SLUG.test(slug)) die("slug: Kleinbuchstaben, Ziffern, Bindestrich");

const clientsRoot = process.env.MYLIB_CLIENTS ?? join(root, "clients");
// `new` prüft die Vorlage selbst (--from), alle anderen Befehle brauchen einen Kernel-Kunden
if (cmd !== "new" && !istKernelKunde(join(clientsRoot, slug))) die(`clients/${slug} ist kein Kernel-Kunde (tenant.json mit Schlüssel module)`);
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
