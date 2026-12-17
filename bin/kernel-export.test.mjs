// Tests für bin/kernel-export.mjs: Temp-Kunde unter MYLIB_CLIENTS, nie in clients/. Braucht gebaute Pakete und Module.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const WURZEL = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKRIPT = join(WURZEL, "bin", "kernel-export.mjs");
let wurzel;

const text = (titel, t) => ({ typ: "inhalte.text", daten: { titel, text: t } });
const rechts = (art) => ({ art, version: "1", sprache: "de", titel: art, inhalt: `Platzhalter ${art}`, gueltigAb: "2026-12-16T00:00:00Z" });
const TENANT = {
  slug: "demo", auslieferung: "statisch", marke: { name: "Demo Lokal" },
  theme: { tokens: { bg: "#ffffff", text: "#111111", accent: "#005500", "on-accent": "#ffffff", glow: "#005500", "text-soft": "#333333" },
    schriften: [{ familie: "Manrope Variable", datei: "/fonts/manrope-latin-wght-normal.woff2", gewicht: "200 800" }] },
  module: {
    inhalte: {
      startseite: "start",
      rahmen: { logo: "/logo.svg", fusszeile: "© Demo", navigation: [{ label: "Karte", pfad: "#karte" }] },
      geschaeft: { typ: "Restaurant", adresse: { strasse: "Gasse 1", plz: "1010", ort: "Wien", land: "AT" } },
    },
    "web-kit": { consent: false },
  },
};

/** Legt einen Kunden an; `aendere` darf Dateien vorher verändern. */
function kunde(name, aendere = () => {}) {
  const ordner = join(wurzel, name);
  mkdirSync(join(ordner, "inhalte"), { recursive: true });
  mkdirSync(join(ordner, "rechtstexte"), { recursive: true });
  mkdirSync(join(ordner, "public"), { recursive: true });
  const dat = {
    tenant: structuredClone(TENANT),
    seiten: {
      start: { titel: "Demo Start", beschreibung: "Eine Demo & mehr", veroeffentlicht: true, bloecke: [{ ...text("Karte", "Hallo </script>"), anker: "karte" }] },
      ueber: { titel: "Über", beschreibung: "", veroeffentlicht: true, bloecke: [text("Über uns", "Text")] },
      entwurf: { titel: "Entwurf", beschreibung: "", veroeffentlicht: false, bloecke: [text("Geheim", "Text")] },
    },
    rechtstexte: { impressum: rechts("impressum"), datenschutz: rechts("datenschutz") },
    paket: { name: `@clients/${name}`, private: true, dependencies: { "@fontsource-variable/manrope": "5.3.0" } },
  };
  aendere(dat);
  dat.tenant.slug = name;
  writeFileSync(join(ordner, "tenant.json"), JSON.stringify(dat.tenant));
  for (const [p, s] of Object.entries(dat.seiten)) writeFileSync(join(ordner, "inhalte", `${p}.json`), JSON.stringify(s));
  for (const [a, r] of Object.entries(dat.rechtstexte)) writeFileSync(join(ordner, "rechtstexte", `${a}.json`), JSON.stringify(r));
  writeFileSync(join(ordner, "package.json"), JSON.stringify(dat.paket));
  writeFileSync(join(ordner, "public", "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  return name;
}
const lauf = (...args) => spawnSync("node", [SKRIPT, ...args], { env: { ...process.env, MYLIB_CLIENTS: wurzel }, encoding: "utf8", timeout: 120_000 });
const lies = (...p) => readFileSync(join(...p), "utf8");

before(() => { wurzel = mkdtempSync(join(tmpdir(), "export-test-")); });
after(() => rmSync(wurzel, { recursive: true, force: true }));

describe("kernel-export: Export", () => {
  let aus;
  before(() => { kunde("ok"); aus = join(wurzel, "aus-ok"); });

  test("veröffentlichte Seiten als HTML mit lang, title, description, Theme-Link, Seitendaten, JSON-LD", () => {
    const r = lauf("--tenant", "ok", "--aus", aus, "--url", "https://demo.example");
    assert.equal(r.status, 0, r.stderr);
    const h = lies(aus, "index.html");
    assert.match(h, /<html lang="de">/);
    assert.match(h, /<title>Demo Start<\/title>/);
    assert.match(h, /<meta name="description" content="Eine Demo &amp; mehr">/);
    assert.match(h, /<link rel="stylesheet" href="\/api\/kernel\/theme\.css">/);
    assert.match(h, /<section class="inhalte-text" id="karte">/);
    assert.match(h, /<script id="seiten-daten" type="application\/json">/);
    assert.match(h, /"@type":"Restaurant"/);
    assert.match(h, /<link rel="canonical" href="https:\/\/demo\.example\/">/);
    assert.doesNotMatch(h, /<\/script>[^<]*<\/section>/);
    assert.match(lies(aus, "ueber.html"), /<link rel="canonical" href="https:\/\/demo\.example\/ueber">/);
  });

  test("unveröffentlichte Seite fehlt in Ausgabe und Sitemap; Sitemap/robots mit https-URL", () => {
    assert.equal(existsSync(join(aus, "entwurf.html")), false);
    const sm = lies(aus, "sitemap.xml");
    assert.match(sm, /https:\/\/demo\.example\/<\/loc>/);
    assert.match(sm, /demo\.example\/ueber</);
    assert.match(sm, /demo\.example\/dsgvo\/impressum</);
    assert.doesNotMatch(sm, /entwurf/);
    assert.match(lies(aus, "robots.txt"), /Sitemap: https:\/\/demo\.example\/sitemap\.xml/);
  });

  test("Theme, Schriften, public/, Rechtsseiten ohne Verzeichnis-Tabelle, 404 mit noindex, kein three im Bundle", () => {
    assert.match(lies(aus, "api", "kernel", "theme.css"), /--accent:#005500/);
    assert.equal(existsSync(join(aus, "fonts", "manrope-latin-wght-normal.woff2")), true);
    assert.equal(existsSync(join(aus, "logo.svg")), true);
    const d = lies(aus, "dsgvo", "datenschutz.html");
    assert.match(d, /Platzhalter datenschutz/);
    assert.doesNotMatch(d, /<table/);
    assert.equal(existsSync(join(aus, "dsgvo", "impressum.html")), true);
    assert.match(lies(aus, "404.html"), /name="robots" content="noindex"/);
    for (const f of readdirSync(join(aus, "assets")).filter((x) => x.endsWith(".js"))) assert.doesNotMatch(lies(aus, "assets", f), /WebGLRenderer/);
  });

  test("zweiter Lauf leert den eigenen früheren Export; fremder nicht leerer Ordner wird abgelehnt", () => {
    assert.equal(lauf("--tenant", "ok", "--aus", aus).status, 0);
    assert.equal(existsSync(join(aus, "sitemap.xml")), false);
    const fremd = join(wurzel, "fremd");
    mkdirSync(fremd);
    writeFileSync(join(fremd, "wichtig.txt"), "x");
    const r = lauf("--tenant", "ok", "--aus", fremd);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /kein früherer Export/);
    assert.equal(existsSync(join(fremd, "wichtig.txt")), true);
  });

  test("ohne --url: weder Sitemap noch Canonical; http-URL: auch nicht", () => {
    const o = join(wurzel, "aus-ohne");
    assert.equal(lauf("--tenant", "ok", "--aus", o, "--url", "http://localhost:8080").status, 0);
    assert.equal(existsSync(join(o, "robots.txt")), false);
    assert.doesNotMatch(lies(o, "index.html"), /canonical/);
  });
});

describe("kernel-export: Seiten mit Fußlinks, AGB und Formular auf eigener Seite (U-s3)", () => {
  test("agb.json ist freiwillig und kommt als Fußlink; fusslinks stehen in der Fußzeile; Navigation darf /katalog nennen, wenn das Modul aktiv ist", () => {
    kunde("agb", (d) => {
      d.tenant.auslieferung = "kernel";
      d.tenant.module.katalog = { waehrung: "EUR", steuersaetze: null };
      d.tenant.module.medien = {};
      d.tenant.module.inhalte.rahmen.fusslinks = [{ label: "Widerruf", pfad: "/ueber" }];
      d.tenant.module.inhalte.rahmen.navigation.push({ label: "Shop", pfad: "/katalog" });
      d.rechtstexte.agb = rechts("agb");
    });
    const aus = join(wurzel, "aus-agb");
    const r = lauf("--tenant", "agb", "--aus", aus);
    assert.equal(r.status, 0, r.stderr);
    const h = lies(aus, "index.html");
    assert.match(h, /<a[^>]*href="\/dsgvo\/agb"[^>]*>AGB<\/a>/);
    assert.match(h, /<a[^>]*href="\/ueber"[^>]*>Widerruf<\/a>/);
    assert.match(h, /href="\/katalog"/);
    assert.equal(existsSync(join(aus, "dsgvo", "agb.html")), false, "/dsgvo/agb liefert der Kernel aus der Datenbank");
    kunde("agb-falsch", (d) => { d.rechtstexte.agb = { art: "impressum", version: "1", sprache: "de", titel: "x", inhalt: "x" }; });
    const f = lauf("--tenant", "agb-falsch", "--nur-pruefen");
    assert.equal(f.status, 1);
    assert.match(f.stderr, /rechtstexte\/agb\.json: art ist 'impressum'/);
  });
  test("Navigation auf ein nicht aktives Modul bleibt ein Fehler", () => {
    kunde("nav-falsch", (d) => { d.tenant.module.inhalte.rahmen.navigation.push({ label: "Shop", pfad: "/katalog" }); });
    const r = lauf("--tenant", "nav-falsch", "--nur-pruefen");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /'\/katalog' ist nicht veröffentlicht/);
  });
});

describe("kernel-export: Prüfung", () => {
  const fehler = (name, aendere, erwartet) => {
    kunde(name, aendere);
    const r = lauf("--tenant", name, "--nur-pruefen");
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, erwartet);
  };

  test("--nur-pruefen: Exit 0 und nichts geschrieben", () => {
    kunde("pr");
    const r = lauf("--tenant", "pr", "--nur-pruefen");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /2 Seite\(n\)/);
  });
  test("unbekannter Block-Typ: Exit 1 mit Datei und Pfad", () => fehler("bt", (d) => { d.seiten.start.bloecke.push({ typ: "inhalte.video", daten: {} }); }, /inhalte\/start\.json: bloecke\.1\.typ/));
  test("doppelter Anker: Exit 1", () => fehler("da", (d) => { d.seiten.start.bloecke.push({ ...text("B", "b"), anker: "karte" }); }, /bloecke\.1\.anker/));
  test("statisch mit Modul kontakt: Exit 1", () => fehler("sk", (d) => { d.tenant.module.kontakt = {}; }, /auslieferung "statisch" geht nicht mit Modul 'kontakt'/));
  test("unbekanntes Theme-Token: Exit 1 (Kernel)", () => fehler("tt", (d) => { d.tenant.theme.tokens.flaeche = "#eee"; }, /unbekanntes Token 'flaeche'/));
  test("fehlende Schriftdatei: Exit 1", () => fehler("sf", (d) => { d.tenant.theme.schriften[0].datei = "/fonts/gibt-es-nicht.woff2"; }, /gibt-es-nicht\.woff2 nicht in den Fontsource-Paketen/));
  test("fehlender Rechtstext: Exit 1", () => fehler("rt", (d) => { delete d.rechtstexte.impressum; }, /rechtstexte\/impressum\.json fehlt/));
  test("Navigation auf unbekannten Anker: Exit 1", () => fehler("na", (d) => { d.tenant.module.inhalte.rahmen.navigation = [{ label: "X", pfad: "#nirgends" }]; }, /Anker '#nirgends' gibt es auf der Startseite nicht/));
  test("Startseite nicht veröffentlicht: Exit 1", () => fehler("sv", (d) => { d.seiten.start.veroeffentlicht = false; }, /Startseite .* nicht veröffentlicht/));
  test("ungültiger Slug: Exit 1", () => {
    const r = lauf("--tenant", "../x", "--nur-pruefen");
    assert.equal(r.status, 1);
  });
  test("--ablaufplan liefert Markdown", () => {
    kunde("ap");
    const r = lauf("--tenant", "ap", "--ablaufplan");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /# Ablaufplan ap/);
    assert.match(r.stdout, /\*\*inhalte\*\*/);
  });
});

// ---------- U-app: auslieferung "app" (ohne inhalte), Caddy-Pfade ----------

const APP_TENANT = { auslieferung: "app", marke: { name: "Kiez Test" }, module: { konto: { registrierung: true }, profil: {}, board: {}, orte: {} } };

/** Kunde ohne Seiten: tenant.json, Rechtstexte, Logo im Kundenordner (nicht in public/). */
function appKunde(name, aendere = () => {}) {
  const ordner = join(wurzel, name);
  mkdirSync(join(ordner, "rechtstexte"), { recursive: true });
  const dat = { tenant: structuredClone(APP_TENANT), rechtstexte: { impressum: rechts("impressum"), datenschutz: rechts("datenschutz") }, dateien: { "logo.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' } };
  aendere(dat);
  dat.tenant.slug = name;
  writeFileSync(join(ordner, "tenant.json"), JSON.stringify(dat.tenant));
  for (const [a, r] of Object.entries(dat.rechtstexte)) writeFileSync(join(ordner, "rechtstexte", `${a}.json`), JSON.stringify(r));
  for (const [f, inhalt] of Object.entries(dat.dateien)) writeFileSync(join(ordner, f), inhalt);
  return name;
}

describe("kernel-export: auslieferung app (U-app)", () => {
  let aus;
  before(() => { appKunde("app-ok"); aus = join(wurzel, "aus-app"); });

  test("check: ok ohne inhalte, Auslieferung steht in der Meldung", () => {
    const r = lauf("--tenant", "app-ok", "--nur-pruefen");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Kiez Test: ok/);
    assert.match(r.stdout, /auslieferung app/);
  });

  test("Export: index.html, 404.html und app.html sind die App-Hülle; App-Bundle; Rechtsseiten; Logo aus der Wurzel", () => {
    const r = lauf("--tenant", "app-ok", "--aus", aus);
    assert.equal(r.status, 0, r.stderr);
    for (const f of ["index.html", "404.html", "app.html"]) {
      const h = lies(aus, f);
      assert.match(h, /<title>Kiez Test<\/title>/, f);
      assert.match(h, /<div id="app"><\/div>/, f);
      assert.match(h, /<link rel="stylesheet" href="\/api\/kernel\/theme\.css">/, f);
      assert.match(h, /<meta name="robots" content="noindex">/, f);
      assert.match(h, /<script type="module" src="\/assets\/[^"]+\.js">/, f);
      assert.match(h, /<link rel="icon" href="\/logo\.svg">/, f);
    }
    assert.ok(readdirSync(join(aus, "assets")).some((f) => f.endsWith(".js")));
    assert.match(lies(aus, "dsgvo", "impressum.html"), /Platzhalter impressum/);
    assert.match(lies(aus, "api", "kernel", "theme.css"), /--bg/);
    assert.match(lies(aus, "logo.svg"), /<svg/);
    assert.equal(existsSync(join(aus, "ueber.html")), false);
  });

  test("favicon.png aus der Wurzel wird Favicon der Hülle; public/ geht vor der Wurzel", () => {
    appKunde("app-fav", (d) => { d.dateien["favicon.png"] = "PNG"; });
    mkdirSync(join(wurzel, "app-fav", "public"));
    writeFileSync(join(wurzel, "app-fav", "public", "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><title>public</title></svg>");
    const a = join(wurzel, "aus-fav");
    const r = lauf("--tenant", "app-fav", "--aus", a);
    assert.equal(r.status, 0, r.stderr);
    assert.match(lies(a, "index.html"), /<link rel="icon" href="\/favicon\.png">/);
    assert.match(lies(a, "logo.svg"), /public/);
    assert.equal(lies(a, "favicon.png"), "PNG");
  });

  test("auslieferung app mit Modul inhalte: Exit 1 mit Hinweis auf kernel", () => {
    appKunde("app-inh", (d) => { d.tenant.module.inhalte = {}; });
    const r = lauf("--tenant", "app-inh", "--nur-pruefen");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /auslieferung "app" geht nicht mit Modul 'inhalte'.*auslieferung "kernel"/);
  });

  test("kernel ohne inhalte: Exit 1 mit Hinweis auf auslieferung app", () => {
    appKunde("kern-ohne", (d) => { d.tenant.auslieferung = "kernel"; });
    const r = lauf("--tenant", "kern-ohne", "--nur-pruefen");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Modul 'inhalte' fehlt.*auslieferung "app"/);
  });

  test("unbekannte Auslieferung: Exit 1", () => {
    appKunde("app-xx", (d) => { d.tenant.auslieferung = "hybrid"; });
    const r = lauf("--tenant", "app-xx", "--nur-pruefen");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /auslieferung 'hybrid' unbekannt \(statisch, kernel oder app\)/);
  });

  test("app: fehlender Rechtstext ist weiter ein Fehler", () => {
    appKunde("app-rt", (d) => { delete d.rechtstexte.datenschutz; });
    const r = lauf("--tenant", "app-rt", "--nur-pruefen");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /rechtstexte\/datenschutz\.json fehlt/);
  });
});

describe("kernel-export: Caddy-Pfade der App (U-app)", () => {
  const pfade = (name) => /^@app path (.*)$/m.exec(lies(wurzel, name))?.[1].split(" ");

  test("app: Konto, Verwaltung, jedes aktive Modul mit Seiten und die Startseite; Module ohne Seiten (orte, medien) fehlen", () => {
    const r = lauf("--tenant", "app-ok", "--nur-pruefen", "--caddy", join(wurzel, "app.caddy"));
    assert.equal(r.status, 0, r.stderr);
    const p = pfade("app.caddy");
    for (const soll of ["/", "/konto", "/konto/*", "/admin", "/admin/*", "/profil", "/profil/*", "/board", "/board/*"]) assert.ok(p.includes(soll), soll);
    assert.equal(p.some((x) => x.startsWith("/orte")), false);
    assert.equal(new Set(p).size, p.length);
  });

  test("kernel: nicht '/' (die Startseite ist der Export); enthält die bisher feste Liste von maschenwerk-artigen Kunden", () => {
    kunde("ca-kern", (d) => {
      d.tenant.auslieferung = "kernel";
      Object.assign(d.tenant.module, { bestellung: { gastCheckout: true, versandarten: null, linkTage: null, verfallStunden: null, nachfassStunden: null, lieferlaender: ["DE"], inhaberMail: "a@example.org", basisUrl: "http://localhost:8110" }, zahlung: { anbieter: "fake", waehrung: "EUR" }, reklamation: { fristTage: null }, bewertungen: {}, katalog: { waehrung: "EUR", steuersaetze: null, bestandswarnungAb: null }, medien: {} });
    });
    const r = lauf("--tenant", "ca-kern", "--nur-pruefen", "--caddy", join(wurzel, "kern.caddy"));
    if (r.status !== 0) assert.fail(r.stderr);
    const p = pfade("kern.caddy");
    assert.equal(p.includes("/"), false);
    for (const soll of ["/bestellung/*", "/konto/*", "/zahlung/*", "/reklamation", "/reklamation/*", "/bewertungen/*", "/admin", "/admin/*"]) assert.ok(p.includes(soll), soll);
    assert.equal(p.some((x) => x.startsWith("/katalog")), false, "katalog liefert der Kernel");
  });

  test("statisch: nur Konto und Verwaltung (Caddyfile der statischen Auslieferung importiert die Datei nicht)", () => {
    kunde("ca-stat");
    assert.equal(lauf("--tenant", "ca-stat", "--nur-pruefen", "--caddy", join(wurzel, "stat.caddy")).status, 0);
    assert.deepEqual(pfade("stat.caddy"), ["/konto", "/konto/*", "/admin", "/admin/*"]);
  });
});
