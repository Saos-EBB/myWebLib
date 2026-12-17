#!/usr/bin/env node
// Static Export für Kernel-Kunden (U-s1, Spec docs/plan/status/U-s1.md): rendert die Seiten eines Mandanten beim Build
// zu Dateien, die ohne laufende API ausgeliefert werden können (Caddy/nginx). Gleiche Renderer wie die Seite im Browser.
//   node bin/kernel-export.mjs --tenant <slug|pfad> --aus <ordner> [--url https://…] [--caddy <datei>] [--nur-pruefen] [--ablaufplan]
// Kunde = clients/<slug>/ (Wurzel per MYLIB_CLIENTS überschreibbar): tenant.json, inhalte/<pfad>.json, rechtstexte/<art>.json,
// public/, scene.ts (optional), package.json (Fontsource-Pakete). Drei Auslieferungen (tenant.json → auslieferung):
//   statisch  Export ohne API (nur inhalte, web-kit)           kernel  Export + App für Modul-Seiten, API im Kernel (Standard)
//   app       nur die App (U-app, z. B. Community): kein inhalte, keine Export-Seiten, `/` ist die App
// `--caddy` schreibt die App-Pfade für Caddy (`@app path …`, aus den aktiven Modulen mit ui.seiten). Exit 0 = ok, 1 = Prüfung/Build fehlgeschlagen, 2 = Aufruf.
// Vorher bauen: npm run build:packages && alle module (npm run build -w module/<name>), siehe bin/kernel-module.mjs.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";

const WURZEL = join(dirname(fileURLToPath(import.meta.url)), "..");
const SLUG = /^[a-z][a-z0-9-]{1,40}$/;
const MARKER = ".kernel-export";

/**
 * Module, die ohne laufende API auskommen (auslieferung "statisch"). Jedes Modul braucht hier eine Begründung;
 * alles andere (kontakt, termine, bestellung, konto-Anmeldung …) braucht Routen und damit `auslieferung: "kernel"`.
 *  - inhalte: Seiten liegen als Dateien (inhalte/<pfad>.json), der Export rendert sie; die Routen von inhalte sind nur fürs Bearbeiten.
 *  - web-kit: reine Browser-Bausteine (Consent, Reveal, Lightbox), keine Routen, keine Daten.
 */
export const STATISCH_OK = ["inhalte", "web-kit"];

/** Pfade, die der Kernel (nicht die App) bedient. Ein Modul mit ui.seiten unter einem dieser Namen wäre für Caddy nicht erreichbar. */
const KERNEL_PFADE = ["api", "dsgvo", "medien", "katalog"];
export const AUSLIEFERUNGEN = ["statisch", "kernel", "app"];

/**
 * Pfade, die Caddy an die App-Hülle (app.html) gibt: Konto, Verwaltung und `/<modul>` je aktivem Modul mit ui.seiten.
 * Bei `app` zusätzlich `/` (sonst ist `/` die exportierte Startseite). Gibt es auch als Fehlerliste, wenn ein Modul unter einem Pfad des Kernels liegt.
 */
export function appPfade(manifeste, auslieferung) {
  const namen = manifeste.filter((m) => m.ui?.seiten).map((m) => m.name);
  const fehler = namen.filter((n) => KERNEL_PFADE.includes(n)).map((n) => `Modul '${n}' hat Seiten unter /${n}: den Pfad bedient der Kernel, Caddy würde die App-Seiten nie ausliefern`);
  const liste = [...(auslieferung === "app" ? ["/"] : []), "/konto", "/konto/*", "/admin", "/admin/*", ...namen.flatMap((n) => [`/${n}`, `/${n}/*`])];
  return { pfade: [...new Set(liste)], fehler };
}

export class ExportFehler extends Error {
  constructor(zeilen) { super(zeilen.join("\n")); this.name = "ExportFehler"; this.zeilen = zeilen; }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const SeitenDatei = z.object({
  titel: z.string().trim().min(1).max(200),
  beschreibung: z.string().trim().max(300).default(""),
  bloecke: z.array(z.unknown()),
  veroeffentlicht: z.boolean().default(false),
}).strict();

const TEXTE = {
  de: { impressum: "Impressum", datenschutz: "Datenschutz", agb: "AGB", abschnitte: "Abschnitte", nf: "Seite nicht gefunden", nfText: "Die Seite gibt es nicht. Über den Namen oben links geht es zur Startseite." },
  en: { impressum: "Legal notice", datenschutz: "Privacy", agb: "Terms", abschnitte: "Sections", nf: "Page not found", nfText: "This page does not exist. The name at the top left leads to the start page." },
};

/** Schema.org `LocalBusiness` (Port von skeletons/s2-product/web/seo.ts localBusinessJsonLd). Absolute URLs nur mit https-Basis. */
export function geschaeftJsonLd(g, name, basis, bild, logo) {
  if (!g) return undefined;
  return {
    "@context": "https://schema.org",
    "@type": g.typ,
    name,
    address: { "@type": "PostalAddress", streetAddress: g.adresse.strasse, postalCode: g.adresse.plz, addressLocality: g.adresse.ort, addressCountry: g.adresse.land },
    ...(g.telefon ? { telephone: g.telefon } : {}),
    ...(g.kueche ? { servesCuisine: g.kueche } : {}),
    ...(basis ? { url: `${basis}/` } : {}),
    ...(basis && bild ? { image: `${basis}${bild}` } : {}),
    ...(basis && logo ? { logo: `${basis}${logo}` } : {}),
  };
}

/** Nächstes Verzeichnis nach oben mit node_modules/<paket>/files/<datei> (hoistet npm). */
function findeSchrift(kundenOrdner, pakete, datei) {
  for (const p of pakete) {
    for (const basis of [join(kundenOrdner, "node_modules"), join(WURZEL, "node_modules")]) {
      const f = join(basis, p, "files", datei);
      if (existsSync(f)) return f;
    }
  }
  return null;
}

function listeJson(ordner) {
  return existsSync(ordner) ? readdirSync(ordner).filter((f) => f.endsWith(".json")).sort() : [];
}

/** Anker, die eine Seite anbietet (`anker` und `anker-<n>` je Schritt der 3D-Bühne). */
function ankerDerSeite(bloecke) {
  const a = new Set();
  for (const b of bloecke) {
    if (!b.anker) continue;
    a.add(b.anker);
    if (b.typ === "inhalte.buehne3d") b.daten.schritte.forEach((_, i) => a.add(`${b.anker}-${i}`));
  }
  return a;
}

/**
 * Lädt und prüft alles, baut nichts. Wirft ExportFehler mit allen Meldungen.
 * Rückgabe: Kernel (für Ablaufplan/Theme), Seiten, Rechtstexte, Rahmen und Schriften.
 */
export async function pruefe({ tenant: tenantArg, clientsWurzel = process.env.MYLIB_CLIENTS ?? join(WURZEL, "clients") }) {
  const fehler = [];
  const tenantPfad = /[/\\]|\.json$/.test(tenantArg) ? resolve(tenantArg) : join(clientsWurzel, tenantArg, "tenant.json");
  if (!/[/\\]|\.json$/.test(tenantArg) && !SLUG.test(tenantArg)) throw new ExportFehler([`Slug '${tenantArg}' ungültig (a-z, 0-9, -)`]);
  if (!existsSync(tenantPfad)) throw new ExportFehler([`${tenantPfad} gibt es nicht`]);
  const ordner = dirname(tenantPfad);
  const kernel = (await import(pathToFileURL(join(WURZEL, "packages/kernel/dist/index.js")).href)).default;
  const { manifeste } = await import("./kernel-module.mjs");
  const { ladeKernel, KernelStartFehler, NeuerRechtstext } = kernel;

  let tenant;
  try { tenant = JSON.parse(readFileSync(tenantPfad, "utf8")); } catch (e) { throw new ExportFehler([`${tenantPfad}: ${e.message}`]); }
  // Zuerst die Auslieferung: ein statischer Kunde mit API-Modul scheitert hier, nicht erst an dessen Config.
  const aktiv = Object.keys(tenant.module ?? {});
  const auslieferung = tenant.auslieferung ?? "kernel";
  if (!AUSLIEFERUNGEN.includes(auslieferung)) fehler.push(`auslieferung '${auslieferung}' unbekannt (statisch, kernel oder app)`);
  if (auslieferung === "statisch") {
    for (const m of aktiv) if (!STATISCH_OK.includes(m)) fehler.push(`auslieferung "statisch" geht nicht mit Modul '${m}' (braucht eine laufende API; erlaubt: ${STATISCH_OK.join(", ")}). Entweder Modul entfernen oder auslieferung "kernel".`);
  }
  if (auslieferung === "app") {
    if (aktiv.includes("inhalte")) fehler.push("auslieferung \"app\" geht nicht mit Modul 'inhalte' (die App hat keine Export-Seiten). Seiten mit inhalte: auslieferung \"kernel\", sonst Modul entfernen.");
  } else if (!aktiv.includes("inhalte")) fehler.push("Modul 'inhalte' fehlt in tenant.json: ohne Seiten gibt es nichts zu exportieren (ohne eigene Seiten: auslieferung \"app\")");
  if (fehler.length) throw new ExportFehler(fehler);
  const warnungen = [];
  let k;
  // Prüfung und Export laufen ohne Datenbank und ohne die Geheimnisse des Betriebs. Module verlangen sie beim Start (Länge, Pflicht),
  // darum bekommen fehlende einen Platzhalter, nur hier: der Kernel im Container liest die echten aus seiner Umgebung.
  const env = { ...process.env };
  for (const m of manifeste) if (aktiv.includes(m.name)) for (const n of m.secrets ?? []) env[n] ??= "x".repeat(40);
  env.KERNEL_ALTCHA_SCHLUESSEL ??= "x".repeat(40);
  // zahlung "fake" (Testkasse) läuft nur mit NODE_ENV development/test; der Export startet nichts, er prüft die Config.
  // NUR während ladeKernel: der Vite-Build danach muss im Produktionsmodus laufen (sonst landet React im Entwicklungsmodus im Bundle).
  const nodeEnvVorher = process.env.NODE_ENV;
  // (Vite setzt NODE_ENV beim Bauen auf production: ein zweiter Aufruf im selben Prozess braucht das Zurücksetzen.)
  if (!["development", "test"].includes(nodeEnvVorher ?? "")) process.env.NODE_ENV = "development";
  try {
    k = await ladeKernel({
      manifeste, tenant, env, queue: false,
      log: (stufe, nachricht, daten) => { if (stufe === "warn" || stufe === "error") warnungen.push(`${nachricht}${daten?.theme ? `: ${daten.theme}` : ""}`); },
    });
  } catch (e) {
    throw new ExportFehler(e instanceof KernelStartFehler ? e.fehler.map((z) => `tenant.json: ${z}`) : [`${tenantPfad}: ${e.message}`]);
  } finally {
    if (nodeEnvVorher === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = nodeEnvVorher;
  }

  const name = tenant.marke?.name ?? tenant.slug ?? basename(ordner);
  const mitSeiten = auslieferung !== "app";
  let cfg;
  const seiten = [];
  let start;
  let nav = [];
  if (mitSeiten) {
    const inhalte = k.module.find((m) => m.manifest.name === "inhalte");
    cfg = inhalte.kontext.config;
    const inhalteModul = (await import(pathToFileURL(join(WURZEL, "module/inhalte/dist/index.js")).href)).default;

    // Seiten
    for (const datei of listeJson(join(ordner, "inhalte"))) {
      const pfad = datei.replace(/\.json$/, "");
      const ort = `inhalte/${datei}`;
      if (!inhalteModul.PFAD.test(pfad)) { fehler.push(`${ort}: Dateiname (Seitenpfad) nur a-z 0-9 -, höchstens 80 Zeichen`); continue; }
      let roh;
      try { roh = JSON.parse(readFileSync(join(ordner, "inhalte", datei), "utf8")); } catch (e) { fehler.push(`${ort}: ${e.message}`); continue; }
      const s = SeitenDatei.safeParse(roh);
      if (!s.success) { fehler.push(...s.error.issues.map((i) => `${ort}: ${i.path.join(".") || "(Datei)"}: ${i.message}`)); continue; }
      const p = inhalteModul.pruefeBloecke(cfg.bloecke, s.data.bloecke, cfg.fremdeBloecke);
      if (!p.ok) { fehler.push(...p.fehler.map((f) => `${ort}: bloecke.${f.pfad}: ${f.meldung}`)); continue; }
      // Blöcke anderer Module (Kaufen, Zubehör): Typ erlaubt, Modul aktiv, Port bloecke_pruefen sagt ok
      const fremd = await inhalteModul.pruefeFremde(inhalte.kontext, p.bloecke);
      if (fremd.length) { fehler.push(...fremd.map((f) => `${ort}: bloecke.${f.pfad}: ${f.meldung}`)); continue; }
      seiten.push({ pfad, titel: s.data.titel, beschreibung: s.data.beschreibung, veroeffentlicht: s.data.veroeffentlicht, bloecke: p.bloecke });
    }
    start = seiten.find((s) => s.pfad === cfg.startseite);
    if (!start || !start.veroeffentlicht) fehler.push(`Startseite 'inhalte/${cfg.startseite}.json' fehlt oder ist nicht veröffentlicht`);
    // Navigation: #anker muss auf der Startseite vorkommen, /pfad auf eine veröffentlichte Seite zeigen
    nav = cfg.rahmen?.navigation ?? [];
    // Seiten aktiver Module (z. B. /bestellung/warenkorb) gibt es als SPA-Seiten der App, sie sind gültige Ziele
    // und die serverseitigen Seiten aktiver Module (z. B. /katalog, U-s3): Pfad = /<modul> oder /<modul>/…
    const modulPfade = k.module.map((m) => m.manifest.name);
    if (start) {
      const anker = ankerDerSeite(start.bloecke);
      for (const n of nav) {
        if (n.pfad.startsWith("#") && !anker.has(n.pfad.slice(1))) fehler.push(`rahmen.navigation '${n.label}': Anker '${n.pfad}' gibt es auf der Startseite nicht`);
        if (n.pfad.startsWith("/") && !n.pfad.startsWith("/dsgvo/") && !modulPfade.some((m) => n.pfad === `/${m}` || n.pfad.startsWith(`/${m}/`)) && n.pfad !== "/" && !seiten.some((s) => s.veroeffentlicht && `/${s.pfad}` === n.pfad)) fehler.push(`rahmen.navigation '${n.label}': Seite '${n.pfad}' ist nicht veröffentlicht`);
      }
    }
  }

  // Rechtstexte (Format des Kernel-Bodys POST /api/dsgvo/rechtstexte)
  const rechtstexte = {};
  for (const art of ["impressum", "datenschutz", "agb"]) {
    const ort = `rechtstexte/${art}.json`;
    const f = join(ordner, ort);
    // Die AGB sind freiwillig (Shops brauchen sie); die Seite /dsgvo/agb liefert der Kernel aus der Datenbank.
    if (!existsSync(f) && art === "agb") continue;
    if (!existsSync(f)) { fehler.push(`${ort} fehlt (Impressum und Datenschutz sind Pflicht)`); continue; }
    let roh;
    try { roh = JSON.parse(readFileSync(f, "utf8")); } catch (e) { fehler.push(`${ort}: ${e.message}`); continue; }
    const r = NeuerRechtstext.safeParse(roh);
    if (!r.success) { fehler.push(...r.error.issues.map((i) => `${ort}: ${i.path.join(".") || "(Datei)"}: ${i.message}`)); continue; }
    if (r.data.art !== art) { fehler.push(`${ort}: art ist '${r.data.art}', erwartet '${art}'`); continue; }
    rechtstexte[art] = r.data;
  }

  // Schriften aus den Fontsource-Paketen des Kunden
  let pakete = [];
  try { pakete = Object.keys(JSON.parse(readFileSync(join(ordner, "package.json"), "utf8")).dependencies ?? {}).filter((d) => d.startsWith("@fontsource")); } catch { /* ohne package.json: keine Schriften-Pakete */ }
  const schriften = [];
  for (const s of tenant.theme?.schriften ?? []) {
    const datei = basename(s.datei);
    const quelle = findeSchrift(ordner, pakete, datei);
    if (!quelle) fehler.push(`theme.schriften '${s.familie}': Datei ${datei} nicht in den Fontsource-Paketen des Kunden (${pakete.join(", ") || "keine in package.json"}); npm install?`);
    else schriften.push({ datei, quelle });
  }
  if (fehler.length) throw new ExportFehler(fehler);

  // Formulare: Modul an = Formular am Ende der Startseite (wie bei S2), keine Daten dazu in inhalte
  const ANGEHAENGT = [["kontakt", "kontakt.formular"], ["newsletter", "newsletter.anmelden"]];
  // Steht der Typ in `fremdeBloecke`, setzt die Seite ihn selbst (U-s3): dann wird nichts angehängt.
  const angehaengt = !mitSeiten ? [] : ANGEHAENGT.filter(([modul, typ]) => !cfg.fremdeBloecke.includes(typ) && k.module.some((m) => m.manifest.name === modul && m.manifest.ui?.bloecke)).map(([, typ]) => typ);
  if (start) start.bloecke = [...start.bloecke, ...angehaengt.map((typ) => ({ typ, daten: {} }))];

  const sprache = k.texte.sprachen[0];
  const t = TEXTE[sprache] ?? TEXTE.en;
  // App: kein Rahmen in inhalte, das Logo ist `logo.svg` des Kunden (public/ oder Kundenordner), wenn es eins gibt
  const logo = mitSeiten ? cfg.rahmen?.logo : (kundendatei(ordner, "logo.svg") ? "/logo.svg" : undefined);
  const appPf = appPfade(k.module.map((m) => m.manifest), auslieferung);
  if (appPf.fehler.length) throw new ExportFehler(appPf.fehler);
  const rahmen = {
    name, ...(logo ? { logo } : {}),
    ...(mitSeiten && cfg.rahmen?.fusszeile ? { fusszeile: cfg.rahmen.fusszeile } : {}),
    navigation: nav,
    rechtslinks: [
      { label: t.impressum, pfad: "/dsgvo/impressum" }, { label: t.datenschutz, pfad: "/dsgvo/datenschutz" },
      ...(rechtstexte.agb ? [{ label: t.agb, pfad: "/dsgvo/agb" }] : []),
      ...(mitSeiten ? cfg.rahmen?.fusslinks ?? [] : []),
    ],
    erlaubt: mitSeiten ? [...cfg.bloecke, ...cfg.fremdeBloecke, ...angehaengt] : [],
  };
  return { kernel: k, tenant, ordner, name, sprache, auslieferung, cfg, seiten, rechtstexte, schriften, rahmen, texte: t, warnungen, module: k.module.map((m) => m.manifest), appPfade: appPf.pfade };
}

/** Datei des Kunden, die ins Web kommt: `public/<name>` geht vor `<name>` in der Wurzel des Kundenordners (nur logo.svg und favicon.png). */
function kundendatei(ordner, name) {
  for (const f of [join(ordner, "public", name), join(ordner, name)]) if (existsSync(f) && statSync(f).isFile()) return f;
  return null;
}

/** Erstes Foto der Seite (Vorschaubild og:image): Fotobühne vor Galerie vor Bild. */
function vorschaubild(bloecke) {
  for (const typ of ["inhalte.fotobuehne", "inhalte.galerie", "inhalte.bild"]) {
    const b = bloecke.find((x) => x.typ === typ);
    if (b) return typ === "inhalte.bild" ? b.daten.src : b.daten.bilder[0].src;
  }
  return undefined;
}

const cssDateien = (modul) => {
  const d = join(WURZEL, "module", modul, "css");
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".css")).sort().map((f) => join(d, f)) : [];
};
function uiDatei(modul, rel) {
  const basis = join(WURZEL, "module", modul, rel.replace(/^\.\//, ""));
  for (const ext of [".tsx", ".ts"]) if (existsSync(basis + ext)) return basis + ext;
  throw new ExportFehler([`Modul '${modul}': ui.bloecke '${rel}' nicht gefunden (${basis}.tsx)`]);
}

/** Baut das Client-Bundle und das Server-Bundle (Vite) in ein Arbeitsverzeichnis, liefert die Pfade. */
async function baueBundles(p, arbeit) {
  const { build } = await import("vite");
  const aktiveUi = p.module.filter((m) => m.ui?.bloecke);
  const szene = existsSync(join(p.ordner, "scene.ts"));
  const webKit = p.module.find((m) => m.name === "web-kit");
  const wkCfg = webKit ? (p.kernel.module.find((m) => m.manifest.name === "web-kit").kontext.config ?? {}) : null;
  const bloeckeImporte = aktiveUi.map((m, i) => `import { bloecke as b${i} } from ${JSON.stringify(uiDatei(m.name, m.ui.bloecke))};`).join("\n");
  const moduleListe = `[${aktiveUi.map((m, i) => `{ name: ${JSON.stringify(m.name)}, bloecke: b${i} }`).join(", ")}]`;
  const webKitUi = join(WURZEL, "module/web-kit/ui/index.ts");
  const nutzeLightbox = !!webKit && wkCfg.lightbox !== false;
  const nutzeReveal = !!webKit && wkCfg.motion !== false;
  const css = [join(WURZEL, "packages/web/css/navigation.css"), join(WURZEL, "packages/web/css/layout.css"), join(WURZEL, "packages/web/css/atome.css"), ...p.module.flatMap((m) => cssDateien(m.name))]
    .map((f) => `import ${JSON.stringify(f)};`).join("\n");
  mkdirSync(arbeit, { recursive: true });
  writeFileSync(join(arbeit, "tsconfig.json"), JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler", target: "es2022" } }));
  writeFileSync(join(arbeit, "insel.tsx"), `${css}
import { starteInsel } from ${JSON.stringify(join(WURZEL, "packages/web/dist/statisch/insel.js"))};
${bloeckeImporte}
${nutzeLightbox || nutzeReveal ? `import { ${[nutzeLightbox && "Lightbox", nutzeReveal && "reveal"].filter(Boolean).join(", ")} } from ${JSON.stringify(webKitUi)};` : ""}
starteInsel({
  module: ${moduleListe},
  ${nutzeLightbox ? "lightbox: Lightbox," : ""}
  ${nutzeReveal ? "reveal: (el) => reveal(el)," : ""}
  ${szene ? 'szene: () => import("@kunde/szene"),' : ""}
});
`);
  writeFileSync(join(arbeit, "server.tsx"), `${bloeckeImporte}
import { baueRegistry, rendereSeite } from ${JSON.stringify(join(WURZEL, "packages/web/dist/statisch/index.js"))};
export const registry = baueRegistry(${moduleListe});
export { rendereSeite };
`);
  const alias = [
    { find: "@studio", replacement: join(WURZEL, "packages/web/src/buehne/studio.ts") },
    ...(szene ? [{ find: "@kunde/szene", replacement: join(p.ordner, "scene.ts") }] : []),
  ];
  const gemeinsam = { configFile: false, root: arbeit, logLevel: "warn", publicDir: false, resolve: { alias }, oxc: { jsx: { runtime: "automatic" } } };
  const client = join(arbeit, "client");
  await build({
    ...gemeinsam,
    build: { outDir: client, emptyOutDir: true, manifest: true, target: "es2022", assetsInlineLimit: 0, rollupOptions: { input: join(arbeit, "insel.tsx") } },
  });
  const server = join(arbeit, "server");
  await build({
    ...gemeinsam,
    ssr: { noExternal: [/^@mylib\//] },
    build: { ssr: join(arbeit, "server.tsx"), outDir: server, emptyOutDir: true, target: "node22", rollupOptions: { output: { format: "esm", entryFileNames: "server.mjs" } } },
  });
  const manifest = JSON.parse(readFileSync(join(client, ".vite", "manifest.json"), "utf8"));
  const eintrag = Object.values(manifest).find((e) => e.isEntry);
  const assets = { js: [`/${eintrag.file}`], css: (eintrag.css ?? []).map((c) => `/${c}`) };
  return { client, serverDatei: join(server, "server.mjs"), assets };
}

/**
 * Mandanten-App (U-s2, auslieferung "kernel"): die SPA für Modul-Seiten (Warenkorb, Kasse, Status, Verwaltung) und die Anmeldung.
 * Ein zweites Client-Bundle mit eigenem Einstieg; Caddy liefert `app.html` für diese Pfade. Nur wenn ein aktives Modul Seiten hat.
 */
async function baueApp(p, arbeit) {
  const mitSeiten = p.module.filter((m) => m.ui?.seiten || m.ui?.admin || m.ui?.bloecke || m.ui?.layouts);
  // auslieferung "app": die App ist die ganze Seite (Anmeldung, Konto); kernel: nur wenn ein Modul Seiten oder Verwaltung hat
  if (p.auslieferung !== "app" && !p.module.some((m) => m.ui?.seiten || m.ui?.admin)) return null;
  const { build } = await import("vite");
  const quellen = (feld) => `{ ${mitSeiten.filter((m) => m.ui?.[feld]).map((m) => `${JSON.stringify(m.name)}: () => import(${JSON.stringify(uiDatei(m.name, m.ui[feld]))})`).join(", ")} }`;
  const css = [join(WURZEL, "packages/web/css/navigation.css"), join(WURZEL, "packages/web/css/layout.css"), join(WURZEL, "packages/web/css/atome.css"), join(WURZEL, "packages/web/css/admin.css"), join(WURZEL, "packages/web/css/konto.css"), ...p.module.flatMap((m) => cssDateien(m.name))]
    .map((f) => `import ${JSON.stringify(f)};`).join("\n");
  const { erlaubt: _e, ...rahmen } = p.rahmen;
  const dir = join(arbeit, "app-quelle");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.tsx"), `${css}
import { starteApp } from ${JSON.stringify(join(WURZEL, "packages/web/dist/app.js"))};
starteApp({ rahmen: ${JSON.stringify(rahmen)}, quellen: { seiten: ${quellen("seiten")}, admin: ${quellen("admin")}, bloecke: ${quellen("bloecke")}, layouts: ${quellen("layouts")} }, startseite: ${p.auslieferung !== "app"} });
`);
  const out = join(arbeit, "app-client");
  await build({
    configFile: false, root: dir, logLevel: "warn", publicDir: false, oxc: { jsx: { runtime: "automatic" } },
    build: { outDir: out, emptyOutDir: true, manifest: true, target: "es2022", assetsInlineLimit: 0, rollupOptions: { input: join(dir, "app.tsx") } },
  });
  const manifest = JSON.parse(readFileSync(join(out, ".vite", "manifest.json"), "utf8"));
  const eintrag = Object.values(manifest).find((e) => e.isEntry);
  return { client: out, assets: { js: [`/${eintrag.file}`], css: (eintrag.css ?? []).map((c) => `/${c}`) } };
}

/** HTML-Hülle der App: kein Inhalt vom Server, die SPA rendert (noindex). `favicon`: Pfad im Web oder undefined. */
function appHuelle(p, assets, favicon = p.rahmen.logo) {
  return `<!doctype html>
<html lang="${esc(p.sprache)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(p.name)}</title>
${favicon ? `<link rel="icon" href="${esc(favicon)}">\n` : ""}<link rel="stylesheet" href="/api/kernel/theme.css">
${assets.css.map((c) => `<link rel="stylesheet" href="${esc(c)}">`).join("\n")}
${assets.js.map((j) => `<script type="module" src="${esc(j)}"></script>`).join("\n")}
</head>
<body>
<div id="app"></div>
</body>
</html>
`;
}

/** Schreibt den Export. `p` kommt von pruefe(). */
export async function exportiere(p, { aus, url }) {
  const ziel = resolve(aus);
  if (existsSync(ziel) && readdirSync(ziel).length > 0) {
    if (!existsSync(join(ziel, MARKER))) throw new ExportFehler([`${ziel} ist nicht leer und kein früherer Export (Marker ${MARKER} fehlt). Anderen Ordner wählen oder leeren.`]);
    for (const f of readdirSync(ziel)) rmSync(join(ziel, f), { recursive: true, force: true });
  }
  mkdirSync(ziel, { recursive: true });

  let basis;
  if (url) {
    let u;
    try { u = new URL(url); } catch { throw new ExportFehler([`--url '${url}' ist keine Adresse`]); }
    if (!/^https?:$/.test(u.protocol) || u.pathname !== "/" || u.search || u.hash) throw new ExportFehler([`--url '${url}': nur http(s)://host[:port] ohne Pfad`]);
    if (u.protocol === "https:") basis = u.origin;
  }

  const cache = join(WURZEL, "node_modules", ".cache", "mylib-export");
  mkdirSync(cache, { recursive: true });
  const arbeit = mkdtempSync(join(cache, `${basename(p.ordner)}-`));
  try {
    const istApp = p.auslieferung === "app";
    const b = istApp ? null : await baueBundles(p, arbeit);
    const app = p.auslieferung === "statisch" ? null : await baueApp(p, arbeit);
    const logo = p.rahmen.logo;
    const sichtbar = p.seiten.filter((s) => s.veroeffentlicht);
    if (!istApp) {
      const server = await import(pathToFileURL(b.serverDatei).href);
      const g = p.cfg.geschaeft;

      for (const s of sichtbar) {
        const istStart = s.pfad === p.cfg.startseite;
        const urlPfad = istStart ? "/" : `/${s.pfad}`;
        const bild = vorschaubild(s.bloecke);
        const html = server.rendereSeite({
          sprache: p.sprache, urlPfad, registry: server.registry, rahmen: p.rahmen, assets: b.assets,
          seite: { pfad: s.pfad, titel: s.titel, beschreibung: s.beschreibung, bloecke: s.bloecke },
          ...(basis ? { basisUrl: basis } : {}), ...(bild ? { bild } : {}), ...(logo ? { favicon: logo } : {}),
          ...(istStart && g ? { jsonLd: geschaeftJsonLd(g, p.name, basis, bild, logo) } : {}),
        });
        writeFileSync(join(ziel, istStart ? "index.html" : `${s.pfad}.html`), html);
      }
      // 404
      writeFileSync(join(ziel, "404.html"), server.rendereSeite({
        sprache: p.sprache, urlPfad: "/404", registry: server.registry, rahmen: { ...p.rahmen, navigation: [] }, assets: b.assets, robots: "noindex",
        seite: { pfad: "404", titel: `${p.texte.nf} · ${p.name}`, beschreibung: "", bloecke: [{ typ: "inhalte.text", daten: { titel: p.texte.nf, text: p.texte.nfText } }] },
        ...(logo ? { favicon: logo } : {}),
      }));
    } else {
      // App ohne Seiten: `/` und jeder unbekannte Pfad liefern dieselbe Hülle (Caddy gibt `app.html` für die App-Pfade, 404.html mit Status 404)
      const favicon = kundendatei(p.ordner, "favicon.png") ? "/favicon.png" : logo;
      for (const f of ["index.html", "404.html", "app.html"]) writeFileSync(join(ziel, f), appHuelle(p, app.assets, favicon));
    }
    // Client-Bundle (assets/, ohne Vite-Manifest) und Dateien des Kunden
    if (b) cpSync(join(b.client, "assets"), join(ziel, "assets"), { recursive: true });
    if (app) {
      cpSync(join(app.client, "assets"), join(ziel, "assets"), { recursive: true });
      if (!istApp) writeFileSync(join(ziel, "app.html"), appHuelle(p, app.assets));
    }
    const pub = join(p.ordner, "public");
    if (existsSync(pub)) cpSync(pub, ziel, { recursive: true });
    // App: Logo und Favicon liegen in der Wurzel des Kundenordners (nur diese zwei Dateien, nie der ganze Ordner), public/ geht vor
    if (istApp) for (const d of ["logo.svg", "favicon.png"]) { const q = kundendatei(p.ordner, d); if (q && !existsSync(join(ziel, d))) cpSync(q, join(ziel, d)); }
    // Kernel-Dateien: Theme (gleicher Pfad wie im laufenden Kernel), Schriften, Rechtsseiten
    mkdirSync(join(ziel, "api", "kernel"), { recursive: true });
    writeFileSync(join(ziel, "api", "kernel", "theme.css"), p.kernel.theme.css);
    if (p.schriften.length) mkdirSync(join(ziel, "fonts"), { recursive: true });
    for (const s of p.schriften) cpSync(s.quelle, join(ziel, "fonts", s.datei));
    mkdirSync(join(ziel, "dsgvo"), { recursive: true });
    const { rechtsseiteHtml, RECHTSSEITE_CSS } = (await import(pathToFileURL(join(WURZEL, "packages/kernel/dist/index.js")).href)).default;
    writeFileSync(join(ziel, "dsgvo", "rechtsseite.css"), RECHTSSEITE_CSS);
    for (const [art, r] of Object.entries(p.rechtstexte).filter(([a]) => a !== "agb")) {
      writeFileSync(join(ziel, "dsgvo", `${art}.html`), rechtsseiteHtml({ art, version: r.version, sprache: r.sprache, titel: r.titel, inhalt: r.inhalt, gueltigAb: new Date(r.gueltigAb ?? Date.now()), sprachen: [r.sprache] }));
    }
    // robots.txt und sitemap.xml nur mit https-Adresse
    if (basis && !istApp) {
      const urls = [...sichtbar.map((s) => (s.pfad === p.cfg.startseite ? "/" : `/${s.pfad}`)), ...Object.keys(p.rechtstexte).map((a) => `/dsgvo/${a}`)];
      writeFileSync(join(ziel, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${esc(basis + u)}</loc></url>`).join("\n")}\n</urlset>\n`);
      writeFileSync(join(ziel, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${basis}/sitemap.xml\n`);
    }
    writeFileSync(join(ziel, MARKER), `${new Date().toISOString()}\n`);
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

async function main() {
  let a;
  try {
    a = parseArgs({ options: { tenant: { type: "string" }, aus: { type: "string" }, url: { type: "string" }, "nur-pruefen": { type: "boolean" }, ablaufplan: { type: "boolean" }, caddy: { type: "string" } } }).values;
  } catch (e) { console.error(e.message); process.exit(2); }
  if (!a.tenant || (!a.aus && !a["nur-pruefen"] && !a.ablaufplan)) {
    console.error("Aufruf: node bin/kernel-export.mjs --tenant <slug|pfad> --aus <ordner> [--url https://…] [--caddy <datei>] [--nur-pruefen] [--ablaufplan]");
    process.exit(2);
  }
  try {
    const p = await pruefe({ tenant: a.tenant });
    for (const w of p.warnungen) console.warn(`Warnung: ${w}`);
    if (a.caddy) writeFileSync(resolve(a.caddy), `# Von bin/kernel-export.mjs erzeugt (--caddy): diese Pfade liefern die App-Hülle aus (app.html). Nicht von Hand ändern.\n@app path ${p.appPfade.join(" ")}\n`);
    if (a.ablaufplan) { console.log(p.kernel.ablaufplan.markdown); process.exit(0); }
    if (a["nur-pruefen"]) {
      console.log(`${p.name}: ok (${p.seiten.filter((s) => s.veroeffentlicht).length} Seite(n), auslieferung ${p.auslieferung}, Module: ${p.module.map((m) => m.name).join(", ")})`);
      process.exit(0);
    }
    await exportiere(p, { aus: a.aus, url: a.url });
    console.log(`${p.name}: Export in ${resolve(a.aus)}`);
    process.exit(0);
  } catch (e) {
    if (e instanceof ExportFehler) { for (const z of e.zeilen) console.error(`Fehler: ${z}`); }
    else console.error(`Export fehlgeschlagen: ${e.stack ?? e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
