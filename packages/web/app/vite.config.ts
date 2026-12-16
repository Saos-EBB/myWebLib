import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";

/**
 * App für Kernel-Kunden (U-s4): eine Frontend-App für jeden Mandanten. Der Mandant kommt nur über `MYLIB_TENANT=<slug>`:
 * `clients/<slug>/tenant.json` (Marke) sowie `logo.svg` und `favicon.png` aus dem Kundenordner. Kein Kundencode hier.
 * Der Kernel läuft separat; im Betrieb verteilt Caddy /api, /medien und /dsgvo an ihn, beim Vorschauen macht das der Proxy.
 * Bauen: MYLIB_TENANT=kiez npm run app:build -w packages/web, Ausgabe app/dist/<slug>.
 */
const wurzel = join(import.meta.dirname, "../../..");
const slug = process.env.MYLIB_TENANT ?? "";
if (!/^[a-z][a-z0-9-]{1,40}$/.test(slug)) throw new Error("MYLIB_TENANT=<slug> fehlt oder ist ungültig");
const ordner = join(wurzel, "clients", slug);
const tenant = JSON.parse(readFileSync(join(ordner, "tenant.json"), "utf8")) as { marke?: { name?: string }; module?: Record<string, unknown> };
const aktiv = new Set(["konto", "dsgvo", ...Object.keys(tenant.module ?? {})]);
const markenName = tenant.marke?.name ?? slug;

/** Logo und Favicon aus dem Kundenordner ins Bauergebnis (nur diese zwei Dateien, nie der ganze Ordner). */
const kundendateien = (): Plugin => ({
  name: "kundendateien",
  generateBundle() {
    for (const datei of ["logo.svg", "favicon.png"]) {
      if (existsSync(join(ordner, datei))) this.emitFile({ type: "asset", fileName: datei, source: readFileSync(join(ordner, datei)) });
    }
  },
  transformIndexHtml: (html) => html.replaceAll("%MARKE_NAME%", markenName.replace(/[<>&"]/g, "")),
});

/** UI und CSS inaktiver Module kommen leer ins Bundle: die App lädt nur, was der Mandant nutzt (der Kernel meldet sie ohnehin nicht). */
const nurAktiveModule = (): Plugin => ({
  name: "nur-aktive-module",
  enforce: "pre",
  transform(_code, id) {
    const m = /\/module\/([a-z0-9-]+)\/(ui|css)\//.exec(id.replaceAll("\\", "/"));
    if (!m || aktiv.has(m[1]!)) return null;
    return m[2] === "css" ? { code: "", map: null } : { code: "export const seiten = [], admin = [], bloecke = [], layouts = [];", map: null };
  },
});

const api = `http://127.0.0.1:${process.env.KERNEL_PORT ?? "8790"}`;
const proxy = { "/api": api, "/medien": api, "/dsgvo": api };
export default defineConfig({
  root: import.meta.dirname,
  plugins: [nurAktiveModule(), kundendateien()],
  define: { __MARKE_NAME__: JSON.stringify(markenName) },
  build: { target: "es2022", outDir: join(import.meta.dirname, "dist", slug), emptyOutDir: true },
  server: { proxy },
  preview: { proxy },
});
