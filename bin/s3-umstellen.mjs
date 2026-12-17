#!/usr/bin/env node
// Umstellung S3 (Shop) → Kernel (U-s3). Zwei Schritte:
//   node bin/s3-umstellen.mjs dateien <slug> --quelle <ordner> [--port 8080] [--ueberschreiben]
//       schreibt clients/<slug>/tenant.json, inhalte/*.json, rechtstexte/{impressum,datenschutz,agb}.json aus client.json, site.json und about.json
//       im Ordner --quelle und kopiert Logo und Favicon von dort nach public/. Gibt aus, was keine Stelle im Kernel-Kunden hat.
//       Die Quelle liegt seit U-loeschen nicht mehr in clients/<slug>/ (gelöscht); aus der Git-Geschichte holen, z. B.
//       `git archive <commit-vor-dem-Lösch-Commit> clients/<slug> | tar -x -C <ordner>` (Commit: git log --diff-filter=D -- clients/<slug>/site.json).
//       Ohne --quelle Exit 2, nichts wird geschrieben (schützt die Handwerte in tenant.json).
//   node bin/s3-umstellen.mjs daten <slug> --url <kernel-oder-web-url> [--von <alte-S3-DB-URL>] [--steuersatz <n> | --steuersatz-aus-quelle] [--tenant <datei>]
//       überträgt Katalog (Produkte, Varianten, Fertigungszeit), Rabattcodes, Seiten und Rechtstexte über die öffentlichen APIs. Idempotent.
//       Seiten und Rechtstexte kommen aus clients/<slug>/inhalte/ und rechtstexte/ (Ausgabe von `dateien`), keine Quelle nötig.
//       Die alte Datenbank wird nur gelesen (READ ONLY). Owner-Anmeldung: ADMIN_EMAIL und ADMIN_PASSWORD aus der Umgebung oder clients/<slug>/.env.
// Steuersätze sind ein Saos-Wert: ohne tenant.json → module.katalog.steuersaetze und --steuersatz wird der Katalog übersprungen
// (Kleinunternehmer mit `kleinunternehmerHinweis` in der tenant.json braucht keine: Satz 0)
// („Steuersätze fehlen (Saos)“), alles andere läuft. --tenant liest die Steuersätze aus einer anderen Datei (nur für Abnahme-Läufe mit Testwerten).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import pg from "pg";
import { ausgelassenAusSite, leseAlt, rechtstexteAusSite, seitenAusSite, seitenUndRechtstexteAusOrdner, tenantAusSite, uebertrage } from "./s3-umstellen-lib.mjs";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: { quelle: { type: "string" }, port: { type: "string" }, ueberschreiben: { type: "boolean" }, url: { type: "string" }, von: { type: "string" }, steuersatz: { type: "string" }, "steuersatz-aus-quelle": { type: "boolean" }, tenant: { type: "string" } },
});
const [cmd, slug] = positionals;
if (!["dateien", "daten"].includes(cmd ?? "") || !slug || !/^[a-z][a-z0-9-]{1,40}$/.test(slug)) {
  console.error("Aufruf: node bin/s3-umstellen.mjs dateien <slug> --quelle <ordner> [--port 8080] [--ueberschreiben] | daten <slug> --url <url> [--von <alte-db-url>] [--steuersatz <n> | --steuersatz-aus-quelle] [--tenant <datei>]");
  process.exit(2);
}
const ordner = join(process.env.MYLIB_CLIENTS ?? join(wurzel, "clients"), slug);
const lies = (datei) => JSON.parse(readFileSync(join(ordner, datei), "utf8"));

if (cmd === "dateien") {
  if (!opt.quelle) { console.error("Quelle gelöscht (U-loeschen); --quelle <ordner> mit client.json/site.json/about.json angeben"); process.exit(2); }
  const quelle = resolve(opt.quelle);
  const q = (datei) => JSON.parse(readFileSync(join(quelle, datei), "utf8"));
  if (!existsSync(join(quelle, "client.json")) || !existsSync(join(quelle, "site.json")) || !existsSync(join(quelle, "about.json"))) { console.error("--quelle: client.json, site.json und about.json fehlen im Ordner"); process.exit(2); }
  const client = q("client.json");
  if (client.tier !== "s3") { console.error(`${slug}: tier '${client.tier}', nur s3 wird umgestellt`); process.exit(2); }
  const site = q("site.json");
  const seiten = seitenAusSite(site, q("about.json"));
  const rechtstexte = rechtstexteAusSite(site);
  const schreibe = (rel, daten) => {
    const ziel = join(ordner, rel);
    if (existsSync(ziel) && !opt.ueberschreiben) { console.error(`${rel} gibt es schon (--ueberschreiben)`); process.exit(1); }
    mkdirSync(dirname(ziel), { recursive: true });
    writeFileSync(ziel, JSON.stringify(daten, null, 2) + "\n");
    console.log(`geschrieben: ${slug}/${rel}`);
  };
  schreibe("tenant.json", tenantAusSite(site, client, { webPort: Number(opt.port ?? 8080) }));
  for (const [pfad, s] of Object.entries(seiten)) schreibe(`inhalte/${pfad}.json`, s);
  for (const [art, t] of Object.entries(rechtstexte)) schreibe(`rechtstexte/${art}.json`, t);
  for (const datei of [site.brand.logo, site.brand.favicon].filter(Boolean)) {
    const ziel = join(ordner, "public", datei);
    mkdirSync(dirname(ziel), { recursive: true });
    if (!existsSync(ziel) || opt.ueberschreiben) { copyFileSync(join(quelle, datei), ziel); console.log(`kopiert: ${slug}/public/${datei}`); }
  }
  console.log(`nicht übernommen:\n- ${ausgelassenAusSite(site).join("\n- ")}`);
  console.log("Saos-Werte (bleiben null): katalog.steuersaetze (nicht nötig bei Kleinunternehmer), Steuersatz je Produkt, bestellung.versandarten, linkTage, verfallStunden, nachfassStunden, reklamation.fristTage");
  console.log("Von Hand nach der Umstellung gesetzt (Entscheidung Saos 2026-12-16/17, steht NICHT in site.json): bestellung.versandarten (normal, express) und reklamation.fristAb. `dateien --ueberschreiben` setzt sie zurück, danach neu eintragen.");
} else {
  if (!opt.url) { console.error("--url fehlt"); process.exit(2); }
  const env = { ...process.env };
  try {
    for (const l of readFileSync(join(ordner, ".env"), "utf8").split("\n")) if (l.includes("=") && !l.startsWith("#")) env[l.slice(0, l.indexOf("="))] ??= l.slice(l.indexOf("=") + 1);
  } catch { /* ohne .env: Umgebung */ }
  if (!env.ADMIN_EMAIL || !env.ADMIN_PASSWORD) { console.error("ADMIN_EMAIL und ADMIN_PASSWORD fehlen (Umgebung oder clients/<slug>/.env, `mylib admin` legt sie an)"); process.exit(2); }
  const basis = opt.url.replace(/\/$/, "");
  const anm = await fetch(`${basis}/api/konto/anmelden`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: env.ADMIN_EMAIL, passwort: env.ADMIN_PASSWORD }) });
  const cookie = (anm.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  if (!anm.ok || !cookie) { console.error(`Anmeldung fehlgeschlagen (${anm.status})`); process.exit(1); }
  const api = async (methode, pfad, body) => {
    const r = await fetch(basis + pfad, { method: methode, headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  let steuersatz = null;
  if (opt["steuersatz-aus-quelle"]) steuersatz = "quelle";
  else if (opt.steuersatz !== undefined) {
    steuersatz = Number(opt.steuersatz);
    if (!Number.isFinite(steuersatz)) { console.error("--steuersatz: Zahl erwartet"); process.exit(2); }
  }
  let alt = null;
  if (opt.von) {
    const c = new pg.Client({ connectionString: opt.von });
    await c.connect();
    try { alt = await leseAlt(c); } finally { await c.end(); }
  }
  const mandant = (opt.tenant ? JSON.parse(readFileSync(opt.tenant, "utf8")) : lies("tenant.json")).module?.katalog ?? {};
  const steuersaetze = mandant.steuersaetze ?? null;
  const kleinunternehmer = !!mandant.kleinunternehmerHinweis;
  if (kleinunternehmer && steuersatz !== null && steuersatz !== "quelle" && steuersatz !== 0) { console.error("--steuersatz: Kleinunternehmer (kleinunternehmerHinweis in der tenant.json) kennt nur Satz 0"); process.exit(2); }
  const { seiten, rechtstexte } = seitenUndRechtstexteAusOrdner(ordner);
  const b = await uebertrage({ alt, seiten, rechtstexte }, api, { steuersaetze, steuersatz, kleinunternehmer, log: (t) => console.log(t) });
  console.log(JSON.stringify(b));
}
