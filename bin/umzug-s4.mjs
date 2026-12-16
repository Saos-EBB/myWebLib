#!/usr/bin/env node
// Datenumzug S4 → Kernel-Module (U-s4). Aufruf:
//   node bin/umzug-s4.mjs --tenant <slug|pfad> --von <alte-DB-URL> [--demo-passwort <pw>]
// Ziel-DB aus der Kernel-Umgebung: KERNEL_MODUL_URL (ohne Benutzer), KERNEL_DB_MODULE_SECRET. Der Kernel muss mit der neuen
// tenant.json einmal gelaufen sein (Migrationen, Rollen). Schlüssel für die alten Mail-Adressen: S4_APP_ENCRYPTION_KEY (nie als Argument).
// --demo-passwort gibt jedem übernommenen Konto dasselbe Passwort: nur für Demo-Kopien, nie für echte Daten.
// Echte Daten (Backup eines Kunden) nur mit Saos' OK (Stopp-Regel im Plan). Mehr: docs/starten.md, Abschnitt „S4-Kunden“.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { berichtText, umzug } from "./umzug-s4/lib.mjs";

const a = parseArgs({ options: { tenant: { type: "string" }, von: { type: "string" }, "demo-passwort": { type: "string" } } }).values;
if (!a.tenant || !a.von) { console.error("Aufruf: node bin/umzug-s4.mjs --tenant <slug|pfad> --von <alte-DB-URL> [--demo-passwort <pw>]"); process.exit(2); }
const env = process.env;
const fehlt = ["KERNEL_MODUL_URL", "KERNEL_DB_MODULE_SECRET", "S4_APP_ENCRYPTION_KEY"].filter((n) => !env[n]);
if (fehlt.length) { console.error(`Umgebung fehlt: ${fehlt.join(", ")}`); process.exit(2); }
const pfad = /[/\\]|\.json$/.test(a.tenant) ? a.tenant : `clients/${a.tenant}/tenant.json`;
try {
  const tenant = JSON.parse(await readFile(pfad, "utf8"));
  if (!tenant.module) throw new Error("tenant.json hat kein Feld 'module' (altes S4-Format?)");
  const b = await umzug({ tenant, quelleUrl: a.von, ziel: { modulUrl: env.KERNEL_MODUL_URL, moduleSecret: env.KERNEL_DB_MODULE_SECRET }, schluessel: env.S4_APP_ENCRYPTION_KEY, demoPasswort: a["demo-passwort"] });
  console.log(berichtText(b));
} catch (e) {
  // Nur die Meldung: sie enthält keine Daten (siehe lib.mjs).
  console.error(`Umzug abgebrochen: ${e.message}`);
  process.exit(1);
}
