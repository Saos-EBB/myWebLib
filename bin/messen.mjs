#!/usr/bin/env node
// A7: misst den Ressourcenbedarf jedes Moduls und trägt ihn in die Manifeste ein.
//   npm run messen            (braucht KERNEL_TEST_PG = Superuser-URL einer Test-Postgres mit pgvector)
// Je Modul und Lauf: frische Test-DB, eigener Kernel-Kindprozess (bin/messen-kind.mjs) mit dem Modul und seiner
// braucht-Kette. Dieselbe Last für alle (Szenario unten), dazu die Kernel-Basis ohne Module unter derselben Last.
// Eigener Code. Last nur mit node:http; Fakes für Ollama und clamd, wo es lokal keine gibt (im Rohdaten-Eintrag vermerkt).
import { fork } from "node:child_process";
import { createServer as httpServer, request as httpRequest, Agent } from "node:http";
import { createServer as netServer } from "node:net";
import { readdirSync, readFileSync, writeFileSync, appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { zuwachsRamMb, zuwachsCpuKerne, maschinenName, ersetzeBedarf } from "./messen-lib.mjs";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

/** Festes Szenario: in einer internen Planungsnotiz (nicht öffentlich) dokumentiert. Nicht pro Modul ändern. */
export const SZENARIO = {
  laeufe: 3,
  anfragenProSekunde: 200,
  gleichzeitig: 16,
  dauerSekunden: 6,
  smoke: "POST /api/kernel/smoke zu Beginn des Lastfensters",
  ziele: "alle GET-Routen des Moduls ohne Pfadparameter (reihum), als Owner; Basis: GET /api/konto/ich, /api/kernel/ablaufplan, /api/kernel/theme.css",
};
const BASIS_ZIELE = ["/api/konto/ich", "/api/kernel/ablaufplan", "/api/kernel/theme.css"];
const TEST_PG = process.env.KERNEL_TEST_PG;
if (!TEST_PG) { console.error("KERNEL_TEST_PG fehlt (Superuser-URL einer Test-Postgres, z. B. postgres://ci_test:ci_test@localhost:55434/ci_test)"); process.exit(1); }

const { testDb } = require(join(wurzel, "packages", "kernel", "dist", "testdb.js"));
const { schemaName } = require(join(wurzel, "packages", "kernel", "dist", "index.js"));
const { Client } = createRequire(join(wurzel, "packages", "kernel", "package.json"))("pg");

// ---- Fakes ----
const zaehler = { ollama: 0, clamd: 0 };
async function starteFakes() {
  const ollama = httpServer((req, res) => {
    zaehler.ollama++;
    let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/embed") return res.end(JSON.stringify({ embeddings: [new Array(1024).fill(0.01)] }));
      if (req.url === "/api/chat") return res.end(JSON.stringify({ message: { role: "assistant", content: "{}" }, done: true }));
      res.end("{}");
    });
  });
  await new Promise((r) => ollama.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "messen-clamd-"));
  const socket = join(dir, "clamd.sock");
  const clamd = netServer((c) => {
    zaehler.clamd++; c.on("error", () => {});
    c.on("data", (d) => { const s = d.toString("latin1"); if (/PING/.test(s)) c.end("PONG\0"); else if (/VERSION/.test(s)) c.end("ClamAV fake\0"); else if (s.includes("INSTREAM") && d.subarray(-4).equals(Buffer.alloc(4))) c.end("stream: OK\0"); });
  });
  await new Promise((r) => clamd.listen(socket, r));
  return { ollamaUrl: `http://127.0.0.1:${ollama.address().port}`, socket, ende: () => { ollama.close(); clamd.close(); rmSync(dir, { recursive: true, force: true }); } };
}

// ---- Module und Ketten ----
const manifest = (n) => require(join(wurzel, "module", n, "dist", "index.js")).default;
const alleModule = readdirSync(join(wurzel, "module"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
function kette(n, gesehen = []) {
  if (gesehen.includes(n)) return gesehen;
  for (const b of manifest(n).braucht) kette(b, gesehen);
  gesehen.push(n);
  return gesehen;
}

const KONFIG = (fk, dir) => ({
  upload: { verzeichnis: join(dir, "upload"), formulare: { belege: { endungen: ["pdf", "png", "jpg"] }, wissen: { endungen: ["pdf"] } } },
  belege: { formular: "belege", ollamaUrl: fk.ollamaUrl },
  wissen: { formular: "wissen", ollamaUrl: fk.ollamaUrl },
  kontakt: { empfaenger: "messung@example.invalid" },
  newsletter: { basisUrl: "http://localhost" },
  rechnungen: { firma: { name: "Messung", adresse: "Teststraße 1, 1010 Wien" } },
  termine: { slotMinuten: 30, ressourcen: [{ id: "r1", name: "Raum 1", oeffnung: ["DTSTART;TZID=Europe/Vienna:20270301T090000\nRRULE:FREQ=DAILY\nDURATION:PT8H"] }] },
  virenscan: { socket: fk.socket, meldenAn: "messung@example.invalid" },
  zahlung: { anbieter: "fake" },
  // Nur Pflichtfelder fürs Starten, Messwerte, keine Kundenwerte (Saos-Werte bleiben null).
  automation: { kategorien: [{ name: "messung_a" }, { name: "messung_b" }] },
  bestellung: { gastCheckout: true },
  // Kein Postfach im Messlauf: Port 1 ist zu, läuft die Abholung (Cron) im Messfenster, scheitert sie; gemessen wird der Rest.
  "mail-eingang": { imap: { host: "127.0.0.1", port: 1, tls: false } },
});
/** Pflicht-Secrets der Module, nur für den Messlauf (zufällig je Lauf). */
const SECRETS = { BESTELLUNG_LINK_SCHLUESSEL: randomBytes(32).toString("hex"), MAIL_EINGANG_IMAP_USER: "messung", MAIL_EINGANG_IMAP_PASS: randomBytes(16).toString("hex") };

// ---- Last ----
const agent = new Agent({ keepAlive: true, maxSockets: SZENARIO.gleichzeitig });
function anfrage(port, cookie, methode, pfad) {
  return new Promise((ok) => {
    const r = httpRequest({ host: "127.0.0.1", port, path: pfad, method: methode, agent, headers: { cookie, ...(methode === "POST" ? { "content-length": 0 } : {}) } }, (res) => { res.resume(); res.on("end", () => ok(res.statusCode)); });
    r.on("error", () => ok(0));
    r.end();
  });
}
const schlaf = (ms) => new Promise((r) => setTimeout(r, ms));

async function last(port, cookie, ziele) {
  const status = {};
  const zaehle = (s) => { const k = s === 0 ? "Fehler" : `${Math.floor(s / 100)}xx`; status[k] = (status[k] ?? 0) + 1; };
  const smoke = await anfrage(port, cookie, "POST", "/api/kernel/smoke");
  const ende = performance.now() + SZENARIO.dauerSekunden * 1000;
  const intervall = (SZENARIO.gleichzeitig / SZENARIO.anfragenProSekunde) * 1000;
  let i = 0;
  await Promise.all(Array.from({ length: SZENARIO.gleichzeitig }, async (_, w) => {
    let faellig = performance.now() + (w * intervall) / SZENARIO.gleichzeitig;
    while (performance.now() < ende) {
      const warte = faellig - performance.now();
      if (warte > 0) await schlaf(warte);
      zaehle(await anfrage(port, cookie, "GET", ziele[i++ % ziele.length]));
      faellig += intervall;
    }
  }));
  return { smoke, status, gesamt: Object.values(status).reduce((a, b) => a + b, 0) };
}

// ---- Ein Lauf ----
async function lauf(name, fk, dir) {
  const module = name ? kette(name) : [];
  const t = await testDb(`messen_${(name ?? "basis").replace(/-/g, "_")}`, module.map((m) => m.replace(/-/g, "_")));
  const kind = fork(join(wurzel, "bin", "messen-kind.mjs"), [], {
    cwd: dir, env: { ...process.env, NODE_ENV: "development", MESSEN_KIND: JSON.stringify({ module, db: t.db, config: KONFIG(fk, dir), env: { OLLAMA_URL: fk.ollamaUrl, ...SECRETS } }) },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const naechste = (art, fristMs = 120_000) => new Promise((ok, nein) => {
    const timer = setTimeout(() => nein(new Error(`Keine Antwort (${art}) innerhalb ${fristMs / 1000} s`)), fristMs);
    const f = (m) => { if (m.art === art) { clearTimeout(timer); kind.off("message", f); ok(m); } };
    kind.on("message", f);
    kind.once("exit", (c) => { clearTimeout(timer); nein(new Error(`Kindprozess beendet (Exit ${c})`)); });
  });
  try {
    const bereit = await naechste("bereit");
    const ziele = module.length && bereit.routen.length ? bereit.routen : BASIS_ZIELE;
    kind.send("start");
    const l = await last(bereit.port, bereit.cookie, ziele);
    const er = naechste("ergebnis"); kind.send("stop");
    const e = await er;
    const ziel = module.length ? schemaName(name) : null;
    let diskMb = null;
    if (ziel) {
      const u = new URL(TEST_PG); u.pathname = `/messen_${name.replace(/-/g, "_")}`;
      const c = new Client({ connectionString: u.toString() }); await c.connect();
      try {
        const r = await c.query("SELECT coalesce(sum(pg_total_relation_size(c.oid)), 0)::bigint AS b FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind IN ('r','m')", [ziel]);
        diskMb = Number(r.rows[0].b) / 1048576;
      } finally { await c.end(); }
    }
    return { spitzeRssMb: e.spitzeRssMb, cpuSpitze: Math.max(...e.cpuFenster, 0), diskMb, ziele: ziele.length, smoke: l.smoke, status: l.status, anfragen: l.gesamt };
  } finally {
    kind.kill("SIGTERM");
    await t.abraeumen().catch(() => {});
  }
}

// ---- Hauptteil ----
const { admin } = require(join(wurzel, "packages", "kernel", "dist", "testdb.js"));
// Reste eines abgebrochenen Laufs (eigenes Präfix messen_) wegräumen: Rollen hängen sonst an der alten DB.
for (const r of (await admin("SELECT datname FROM pg_database WHERE datname LIKE 'messen\\_%'")).rows) await admin(`DROP DATABASE IF EXISTS "${r.datname.replaceAll(`"`, `""`)}" WITH (FORCE)`);
const fk = await starteFakes();
const dir = mkdtempSync(join(tmpdir(), "messen-"));
const heute = new Date().toISOString().slice(0, 10);
const maschine = maschinenName();
const fmt = (x, n = 1) => (x == null ? "–" : Number(x).toFixed(n));
const roh = {};
try {
  console.log(`Basis (Kernel ohne Module), ${SZENARIO.laeufe} Läufe`);
  roh.basis = [];
  for (let i = 0; i < SZENARIO.laeufe; i++) roh.basis.push(await lauf(null, fk, dir));
  const basis = { rss: Math.max(...roh.basis.map((r) => r.spitzeRssMb)), cpu: Math.max(...roh.basis.map((r) => r.cpuSpitze)) };
  console.log(`  Basis: RSS ${fmt(basis.rss)} MB, CPU ${fmt(basis.cpu, 2)} Kerne`);

  const ergebnis = [];
  for (const n of alleModule) {
    const ketteN = kette(n);
    const vermerk = [ketteN.some((m) => ["belege", "wissen"].includes(m)) && "Fake-Ollama", ketteN.includes("virenscan") && "Fake-clamd"].filter(Boolean).join(", ") || "keine";
    const laeufe = []; let fehler = null;
    for (let i = 0; i < SZENARIO.laeufe && !fehler; i++) {
      try { laeufe.push(await lauf(n, fk, dir)); } catch (e) { fehler = e.message.split("\n")[0].slice(0, 300); }
    }
    let werte = { ramMb: null, cpuKerne: null, diskMb: null, gpu: null };
    if (!fehler) {
      werte = {
        ramMb: zuwachsRamMb(Math.max(...laeufe.map((r) => r.spitzeRssMb)), basis.rss),
        cpuKerne: zuwachsCpuKerne(Math.max(...laeufe.map((r) => r.cpuSpitze)), basis.cpu),
        diskMb: Math.ceil(Math.max(...laeufe.map((r) => r.diskMb)) - 1e-9),
        gpu: false,
      };
    }
    console.log(`${n}: ${fehler ? `FEHLER ${fehler}` : `RAM +${werte.ramMb} MB, CPU +${werte.cpuKerne}, Disk ${werte.diskMb} MB`}`);
    ergebnis.push({ n, kette: ketteN, vermerk, laeufe, fehler, werte });
  }

  // ---- Schreiben ----
  for (const e of ergebnis) {
    if (e.fehler) continue; // Kein Wert ohne Messung: bleibt null
    const p = join(wurzel, "module", e.n, "src", "index.ts");
    writeFileSync(p, ersetzeBedarf(readFileSync(p, "utf8"), { ...e.werte, gemessenAm: heute, messMaschine: maschine }));
  }
  const zeile = (e) => e.fehler
    ? `| ${e.n} | – | – | – | Fehler: ${e.fehler.replace(/\|/g, "/")} |`
    : `| ${e.n} | ${e.werte.ramMb} | ${e.werte.cpuKerne} | ${e.werte.diskMb} | ${e.vermerk} |`;
  const md = [
    `\n## Module ${heute}\n`,
    `Maschine: ${maschine}. Ein Lauf = frische Test-DB, eigener Kernel-Kindprozess, Szenario unten. Werte = Spitze über ${SZENARIO.laeufe} Läufe minus Kernel-Basis.\n`,
    `**Szenario (fest in \`bin/messen.mjs\`):** ${SZENARIO.smoke}, danach ${SZENARIO.dauerSekunden} s lang ${SZENARIO.anfragenProSekunde} Anfragen/s (${SZENARIO.gleichzeitig} gleichzeitige Verbindungen, node:http) an: ${SZENARIO.ziele}. Kernel mit Queue, \`NODE_ENV=development\` (der Fake-Anbieter von zahlung verlangt es), ohne SMTP. Ein Modul mit Kette (\`braucht\`) misst die Kette mit.\n`,
    `**Kernel-Basis** (nur konto und dsgvo, gleiche Last auf die Basis-Routen): Spitze RSS ${fmt(basis.rss)} MB, Spitze CPU ${fmt(basis.cpu, 2)} Kerne. Streuung der Basis zwischen den Läufen: RSS ${fmt(Math.min(...roh.basis.map((r) => r.spitzeRssMb)))}–${fmt(basis.rss)} MB, CPU ${fmt(Math.min(...roh.basis.map((r) => r.cpuSpitze)), 2)}–${fmt(basis.cpu, 2)} Kerne. Zuwächse in dieser Größenordnung sind Messrauschen; die Spitze über die Läufe ist bewusst vorsichtig (eher zu hoch).\n`,
    `| Modul | ramMb (+) | cpuKerne (+) | diskMb | Fakes |`, `|---|---|---|---|---|`, ...ergebnis.map(zeile), "",
    `### Rohdaten (alle Läufe)\n`,
    `| Ziel | Lauf | Spitze RSS MB | Spitze CPU Kerne | Schema MB | Routen | Anfragen | Smoke-HTTP | Status |`, `|---|---|---|---|---|---|---|---|---|`,
    ...roh.basis.map((r, i) => `| Basis | ${i + 1} | ${fmt(r.spitzeRssMb)} | ${fmt(r.cpuSpitze, 2)} | – | ${r.ziele} | ${r.anfragen} | ${r.smoke} | ${JSON.stringify(r.status)} |`),
    ...ergebnis.flatMap((e) => e.laeufe.map((r, i) => `| ${e.n} | ${i + 1} | ${fmt(r.spitzeRssMb)} | ${fmt(r.cpuSpitze, 2)} | ${fmt(r.diskMb, 2)} | ${r.ziele} | ${r.anfragen} | ${r.smoke} | ${JSON.stringify(r.status)} |`)),
    "", `Aufrufe der Fakes in diesem Durchgang: Ollama ${zaehler.ollama}, clamd ${zaehler.clamd}.\n\n\nHinweise zur Auswertung:\n- Die Fakes (Ollama, clamd) waren bereitgestellt, das Szenario ruft sie nicht auf (nur GET-Routen, kein Upload, keine Jobs mit Modellaufruf). Die Werte gelten für das ruhende Modul unter Leselast ohne Modell; die Modelle selbst misst \`npm run messen:modelle\` (Werte dort noch null).\n- Module mit \`braucht\`-Kette (belege, wissen: upload; mitglieder: rechnungen) enthalten den Zuwachs der Kette. Wer sie summiert, zählt upload bzw. rechnungen doppelt.\n- Gemessen wird nur lesend: schreibende Routen, Uploads und Jobs sind nicht Teil des Szenarios. \`diskMb\` ist die Größe der leeren Modul-Tabellen mit Indizes, aufgerundet (keine Nutzdaten).\n- \`cpuKerne\` ist in 1-s-Fenstern gemessen und auf 0,1 aufgerundet: kleine Zuwächse landen bei 0,1.`,
  ].join("\n");
  const mdDatei = join(wurzel, "docs", "plan", "messung.md");
  if (existsSync(mdDatei)) appendFileSync(mdDatei, md); else writeFileSync(mdDatei, `# Messung\n${md}`);
  if (!process.env.MESSEN_OHNE_KATALOG) {
    const k = spawnSync("npm", ["run", "katalog"], { cwd: wurzel, stdio: "inherit" });
    if (k.status !== 0) process.exitCode = k.status ?? 1;
  }
} finally {
  fk.ende(); rmSync(dir, { recursive: true, force: true }); agent.destroy();
}
