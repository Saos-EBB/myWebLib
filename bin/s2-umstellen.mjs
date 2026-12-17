#!/usr/bin/env node
// Umstellung S2 → Kernel (U-s2). Zwei Schritte:
//   node bin/s2-umstellen.mjs dateien <slug> --quelle <ordner> [--port 8080] [--ueberschreiben]
//       schreibt clients/<slug>/tenant.json, inhalte/start.json, rechtstexte/{impressum,datenschutz}.json aus <ordner>/client.json
//   node bin/s2-umstellen.mjs daten <slug> --quelle <ordner> --url <kernel-oder-web-url> [--steuersatz <n>]
//       überträgt Katalog (Produkte, Optionen, Varianten, Pfand aus <ordner>/client.json), Seite und Rechtstexte (aus clients/<slug>/inhalte
//       und rechtstexte) über die öffentlichen APIs. Idempotent.
//       Owner-Anmeldung: ADMIN_EMAIL und ADMIN_PASSWORD aus der Umgebung oder aus clients/<slug>/.env.
// --steuersatz ist ein Saos-Wert: ohne ihn wird der Katalog übersprungen („Steuersätze fehlen (Saos)“), alles andere läuft.
// Die Quelle (client.json) liegt seit U-loeschen nicht mehr in clients/<slug>/ (gelöscht); aus der Git-Geschichte holen, z. B.
// `git archive <commit-vor-dem-Lösch-Commit> clients/<slug> | tar -x -C <ordner>`. Ohne --quelle Exit 2, nichts wird geschrieben.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { seitenUndRechtstexteAusOrdner } from "./s3-umstellen-lib.mjs";
import { rechtstexteAusClient, startSeiteAusClient, tenantAusClient, uebertrage, versandAusClient } from "./s2-umstellen-lib.mjs";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { quelle: { type: "string" }, port: { type: "string" }, ueberschreiben: { type: "boolean" }, url: { type: "string" }, steuersatz: { type: "string" } } });
const [cmd, slug] = positionals;
if (!["dateien", "daten"].includes(cmd ?? "") || !slug || !/^[a-z][a-z0-9-]{1,40}$/.test(slug)) {
  console.error("Aufruf: node bin/s2-umstellen.mjs dateien <slug> --quelle <ordner> [--port 8080] [--ueberschreiben] | daten <slug> --quelle <ordner> --url <url> [--steuersatz <n>]");
  process.exit(2);
}
const ordner = join(process.env.MYLIB_CLIENTS ?? join(wurzel, "clients"), slug);
if (!opt.quelle) { console.error("Quelle gelöscht (U-loeschen); --quelle <ordner> mit client.json angeben"); process.exit(2); }
if (!existsSync(join(resolve(opt.quelle), "client.json"))) { console.error("--quelle: client.json fehlt im Ordner"); process.exit(2); }
const client = JSON.parse(readFileSync(join(resolve(opt.quelle), "client.json"), "utf8"));
if (client.tier !== "s2") { console.error(`${slug}: tier '${client.tier}', nur s2 wird umgestellt`); process.exit(2); }

if (cmd === "dateien") {
  const schreibe = (rel, daten) => {
    const ziel = join(ordner, rel);
    if (existsSync(ziel) && !opt.ueberschreiben) { console.error(`${rel} gibt es schon (--ueberschreiben)`); process.exit(1); }
    mkdirSync(dirname(ziel), { recursive: true });
    writeFileSync(ziel, JSON.stringify(daten, null, 2) + "\n");
    console.log(`geschrieben: ${slug}/${rel}`);
  };
  schreibe("tenant.json", tenantAusClient(client, { webPort: Number(opt.port ?? 8080) }));
  const { seite, ausgelassen } = startSeiteAusClient(client);
  schreibe("inhalte/start.json", seite);
  for (const [art, t] of Object.entries(rechtstexteAusClient(client))) schreibe(`rechtstexte/${art}.json`, t);
  const v = versandAusClient(client);
  console.log(`nicht übernommen (Layout):\n- ${ausgelassen.join("\n- ")}`);
  console.log(`Saos-Werte (bleiben null): katalog.steuersaetze, Steuersatz je Produkt, bestellung.versandarten (Preis ${v.preisCent} Cent aus S2, Steuersatz fehlt), linkTage, pfandSteuersatz`);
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
  const steuersatz = opt.steuersatz === undefined ? null : Number(opt.steuersatz);
  if (steuersatz !== null && !Number.isFinite(steuersatz)) { console.error("--steuersatz: Zahl erwartet"); process.exit(2); }
  const { seiten, rechtstexte } = seitenUndRechtstexteAusOrdner(ordner);
  const b = await uebertrage(client, api, { steuersatz, seite: seiten.start, rechtstexte: Object.keys(rechtstexte).length ? rechtstexte : undefined, log: (t) => console.log(t) });
  console.log(JSON.stringify(b));
}
