// A7: Kindprozess von `npm run messen`. Lädt den Kernel mit den übergebenen Modulen (oder ohne), öffnet den Host
// auf einem freien Port, legt den Owner an und meldet dem Elternprozess Port, Cookie und die Routen des Moduls.
// Auf "stop" liefert er Spitze RSS (VmHWM) und die CPU-Auslastung je 1-s-Fenster seit "start".
// Eigener Code. Konfiguration kommt als JSON in MESSEN_KIND (vom Elternprozess), Ergebnisse gehen per IPC zurück.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { ladeKernel, erstelleHost } = require(join(wurzel, "packages", "kernel", "dist", "index.js"));
const k = JSON.parse(process.env.MESSEN_KIND);
const TOKEN = "m".repeat(64);

const manifeste = k.module.map((n) => require(join(wurzel, "module", n, "dist", "index.js")).default);
const config = Object.fromEntries(k.module.map((n) => [n, k.config[n] ?? {}]));
const tenant = { module: { konto: { hibp: false, cookieUnsicher: true }, ...config } };
const kernel = await ladeKernel({
  manifeste, tenant, db: k.db, log: () => {},
  env: { ...process.env, SETUP_TOKEN: TOKEN, KERNEL_ALTCHA_SCHLUESSEL: "k".repeat(40), ...k.env },
});
const host = erstelleHost({ router: kernel.router, altcha: kernel.altcha, log: () => {}, authentifiziere: kernel.authentifiziere });
const port = (await host.starten(0)).port;
const url = `http://127.0.0.1:${port}`;

const r = await fetch(`${url}/api/konto/setup`, {
  method: "POST", headers: { "content-type": "application/json", "x-setup-token": TOKEN },
  body: JSON.stringify({ email: "owner@example.invalid", passwort: "messung-passwort-1" }),
});
if (r.status !== 201) throw new Error(`Owner-Setup: HTTP ${r.status}`);
const cookie = r.headers.get("set-cookie").split(";")[0];

// Ziele der Last: GET-Routen ohne Pfadparameter. Eigene Module: die des gemessenen Moduls (Ziel = letztes in der Liste).
const ziel = k.module.length ? k.module[k.module.length - 1] : null;
const routen = ziel
  ? kernel.module.find((g) => g.manifest.name === ziel).routen.filter((x) => x.methode === "GET" && !x.pfad.includes(":")).map((x) => x.pfad)
  : [];

const vmHwmMb = () => Number(/^VmHWM:\s*(\d+) kB/m.exec(readFileSync("/proc/self/status", "utf8"))[1]) / 1024;
let timer = null, letzte = null; const fenster = [];
const cpuS = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1e6; };

process.on("message", async (m) => {
  if (m === "start") {
    letzte = { t: performance.now(), cpu: cpuS() };
    timer = setInterval(() => {
      const t = performance.now(), c = cpuS();
      fenster.push((c - letzte.cpu) / ((t - letzte.t) / 1000));
      letzte = { t, cpu: c };
    }, 1000);
  } else if (m === "stop") {
    clearInterval(timer);
    const t = performance.now(), c = cpuS();
    if (t - letzte.t > 500) fenster.push((c - letzte.cpu) / ((t - letzte.t) / 1000));
    process.send({ art: "ergebnis", spitzeRssMb: vmHwmMb(), cpuFenster: fenster });
  } else if (m === "ende") {
    await host.stoppen(); await kernel.stoppen(); process.exit(0);
  }
});
process.send({ art: "bereit", port, cookie, routen });
