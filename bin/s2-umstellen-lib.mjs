// Umstellung S2 → Kernel (U-s2, Spec docs/plan/status/U-s2.md, docs/kernel/umstellung/u01-s2.md). Reine Funktionen (getestet) und der
// Datenschritt gegen die öffentlichen Modul-APIs. Quelle ist der Steckbrief client.json (tier s2) im Ordner --quelle; er liegt seit U-loeschen nicht mehr in clients/<slug>/.
// Saos-Werte (Steuersätze, Versandsteuer, Link-Tage, Pfandsteuer) werden NIE erfunden: sie bleiben null.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { variants } = require(join(wurzel, "packages/core/dist/index.js"));
const inhalte = require(join(wurzel, "module/inhalte/dist/index.js"));
const { seiteAusClient, themeAusS2 } = inhalte;

export const FREMDE_BLOECKE = ["bestellung.kaufen", "bestellung.zubehoer"];

/** Fontsource-Pakete (alle OFL-1.1, nur gemeldet): Schriftfamilie, Datei im Paket und Gewichtsbereich. */
export const SCHRIFTEN = {
  "@fontsource/gloock": { familie: "Gloock", datei: "gloock-latin-400-normal.woff2", gewicht: "400" },
  "@fontsource-variable/hanken-grotesk": { familie: "Hanken Grotesk Variable", datei: "hanken-grotesk-latin-wght-normal.woff2", gewicht: "100 900" },
  "@fontsource-variable/schibsted-grotesk": { familie: "Schibsted Grotesk Variable", datei: "schibsted-grotesk-latin-wght-normal.woff2", gewicht: "400 900" },
  "@fontsource-variable/gabarito": { familie: "Gabarito Variable", datei: "gabarito-latin-wght-normal.woff2", gewicht: "400 900" },
  "@fontsource-variable/rethink-sans": { familie: "Rethink Sans Variable", datei: "rethink-sans-latin-wght-normal.woff2", gewicht: "300 800" },
};

export function schriftenAusClient(client) {
  return (client.theme.fonts ?? []).map((f) => {
    const paket = f.replace(/\/[a-z0-9-]+\.css$/, "");
    const s = SCHRIFTEN[paket];
    if (!s) throw new Error(`Schrift '${f}' ist nicht in der Tabelle (bin/s2-umstellen-lib.mjs)`);
    return { familie: s.familie, datei: `/fonts/${s.datei}`, gewicht: s.gewicht };
  });
}

/** Navigation: `#step-<n>` → `#story-<n>` (Anker der Bühne), `#details` bleibt. */
export const navigationAusClient = (client) => (client.nav ?? []).map((n) => ({ label: n.label, pfad: n.href.replace(/^#step-(\d+)$/, "#story-$1") }));

/** tenant.json im Kernel-Format. `webPort` für die lokale Basis-URL (http://localhost:<port>), der Betrieb setzt die echte Domain. */
export function tenantAusClient(client, { schriften = schriftenAusClient(client), webPort = 8080 } = {}) {
  const module = client.modules ?? [];
  const basisUrl = `http://localhost:${webPort}`;
  const tokens = themeAusS2(client.theme.tokens);
  // S2 kennt nur einen hellen Look. Ohne eigenes `glow` nähme der Dunkel-Modus des Kernels ein fremdes Blau: der Akzent ersetzt es.
  if (!tokens.glow && tokens.accent) tokens.glow = tokens.accent;
  const navigation = navigationAusClient(client);
  return {
    slug: client.slug,
    auslieferung: "kernel",
    sprachen: [client.lang],
    marke: { name: client.name, rechtlicherName: client.owner.legalName, adresse: client.owner.address.replace(/\n/g, ", "), email: client.owner.email },
    theme: { tokens, ...(schriften.length ? { schriften } : {}) },
    module: {
      inhalte: {
        startseite: "start",
        fremdeBloecke: FREMDE_BLOECKE,
        rahmen: { ...(client.page.footer ? { fusszeile: client.page.footer } : {}), navigation: [...navigation, { label: "Warenkorb", pfad: "/bestellung/warenkorb" }] },
      },
      // S2 lädt nichts von fremden Servern; der Warenkorb liegt im Browser (nötiger Speicher), kein Banner.
      "web-kit": { consent: false },
      medien: {},
      // Saos-Werte: null, bis sie festgelegt sind (Steuersätze je Mandant und je Produkt). Ohne sie ist die Kasse „nicht eingerichtet“.
      katalog: { waehrung: client.commerce.currency.toUpperCase(), steuersaetze: null, bestandswarnungAb: null },
      bestellung: {
        gastCheckout: true,
        versandarten: null,
        linkTage: null,
        verfallStunden: null,
        nachfassStunden: null,
        pfandSteuersatz: null,
        // Lieferländer aus S2 `shippingCountries` (kein Saos-Wert: stand so im Steckbrief).
        lieferlaender: client.commerce.shippingCountries,
        inhaberMail: client.owner.email,
        basisUrl,
        // Merkhilfe für Saos (nur Doku, kein Konfig-Feld): Versandpreis aus S2 = commerce.shippingCents, Steuersatz fehlt.
      },
      zahlung: { anbieter: "fake", waehrung: client.commerce.currency.toUpperCase() },
      ...(module.includes("contact") ? { kontakt: { empfaenger: client.owner.email } } : {}),
      ...(module.includes("newsletter") ? { newsletter: { basisUrl } } : {}),
    },
  };
}

/** Versandart aus S2 (Preis steht fest, der Steuersatz ist ein Saos-Wert und fehlt). Für die Doku/Status-Datei, nicht für die Config. */
export const versandAusClient = (client) => ({ id: "standard", name: "Versand", preisCent: client.commerce.shippingCents, steuersatz: null });

/** Seite `start` im Format von PUT /api/inhalte/seiten/:pfad (Datei clients/<slug>/inhalte/start.json). */
export function startSeiteAusClient(client) {
  const { seite, ausgelassen } = seiteAusClient(client, "start", { fremdeBloecke: FREMDE_BLOECKE });
  return { seite: { titel: seite.titel, beschreibung: seite.beschreibung, bloecke: seite.bloecke, veroeffentlicht: true }, ausgelassen };
}

export function rechtstexteAusClient(client, gueltigAb = "2026-12-16T00:00:00Z") {
  const recht = (art, titel) => ({
    art, version: "1", sprache: client.lang, titel, gueltigAb,
    inhalt: (client.legal?.[art] ?? []).join("\n\n") || `Platzhalter: ${titel}.`,
  });
  return { impressum: recht("impressum", "Impressum"), datenschutz: recht("datenschutz", "Datenschutzerklärung") };
}

/** Produkte aus client.json → Bodies für katalog (ohne Steuersatz: den setzt der Aufrufer, solange er Saos gehört). */
export function katalogAusClient(client) {
  const zubehoer = new Set(client.page.steps.flatMap((s) => (s.blocks ?? []).filter((b) => b.type === "products").flatMap((b) => b.items)));
  return client.products.map((p) => {
    const optionen = (p.options ?? []).map((o) => ({
      schluessel: o.key, label: o.label,
      werte: o.values.map((v) => ({ wert: v.value, label: v.label, ...(v.color ? { farbe: v.color } : {}) })),
    }));
    const vs = (p.options ?? []).length ? variants(p) : [];
    return {
      produkt: {
        sku: p.slug, slug: p.slug, titel: p.name, beschreibung: "", kategorie: zubehoer.has(p.slug) ? "zubehoer" : "produkt",
        preisCent: p.priceCents, optionen, pfandCent: p.depositCents ?? null, bestand: null, aktiv: true,
      },
      varianten: vs.map((v, i) => ({ sku: v.sku, label: v.label.slice(0, 60), aufpreisCent: v.priceCents - p.priceCents, merkmale: v.attributes, aktiv: true, bestand: null, position: i })),
    };
  });
}

/** Gleicher Inhalt, egal in welcher Schlüsselreihenfolge (jsonb in der DB sortiert um). */
const kanon = (v) => (Array.isArray(v) ? v.map(kanon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, kanon(v[k])])) : v);
const gleichJson = (a, b) => JSON.stringify(kanon(a)) === JSON.stringify(kanon(b));

/**
 * Überträgt Katalog, Seite und Rechtstexte über die öffentlichen APIs. Idempotent: ein zweiter Lauf schreibt nichts.
 * `api(methode, pfad, body?)` → { status, json }. `steuersatz`: Wert für alle Produkte (Saos; ohne ihn wird der Katalog übersprungen).
 * Gibt eine Bilanz zurück, wirft nur bei unerwarteten Antworten.
 */
export async function uebertrage(client, api, { steuersatz = null, log = () => {}, seite: seiteVorgabe, rechtstexte: rechtstexteVorgabe } = {}) {
  const bilanz = { katalog: "uebersprungen", produkte: 0, varianten: 0, seite: "unveraendert", rechtstexte: 0, ausgelassen: [] };
  class NichtEingerichtet extends Error {}
  const erwarte = (r, ok, was) => {
    if (r.status === 409 && r.json?.fehler?.details?.grund === "nicht_eingerichtet") throw new NichtEingerichtet(was);
    if (!ok.includes(r.status)) throw new Error(`${was}: Status ${r.status} ${JSON.stringify(r.json?.fehler ?? r.json).slice(0, 300)}`);
    return r;
  };

  // Katalog
  if (steuersatz === null) {
    log("Steuersätze fehlen (Saos): Katalog wird übersprungen");
  } else try {
    bilanz.katalog = "geschrieben";
    for (const { produkt, varianten } of katalogAusClient(client)) {
      const sku = produkt.sku;
      const gesucht = erwarte(await api("GET", `/api/katalog/admin/produkte?q=${encodeURIComponent(sku)}&limit=50`), [200], `Produkt ${sku} suchen`);
      const hit = gesucht.json.produkte.find((x) => x.sku === sku);
      const body = { ...produkt, steuersatz };
      let id;
      if (!hit) {
        const r = erwarte(await api("POST", "/api/katalog/produkte", body), [201], `Produkt ${sku} anlegen`);
        id = r.json.id; bilanz.produkte++;
      } else {
        id = hit.id;
        const d = erwarte(await api("GET", `/api/katalog/admin/produkte/${id}`), [200], `Produkt ${sku} lesen`).json;
        const gleich = d.titel === body.titel && d.kategorie === body.kategorie && d.preisCent === body.preisCent && d.steuersatz === body.steuersatz && d.slug === body.slug
          && d.aktiv === body.aktiv && (d.pfandCent ?? null) === body.pfandCent && gleichJson(d.optionen ?? [], body.optionen) && d.bestand === body.bestand && (d.beschreibung ?? "") === body.beschreibung;
        if (!gleich) {
          const { sku: _s, ...ersetzen } = body;
          erwarte(await api("PUT", `/api/katalog/produkte/${id}`, ersetzen), [200], `Produkt ${sku} ersetzen`);
          bilanz.produkte++;
        }
      }
      const d = erwarte(await api("GET", `/api/katalog/admin/produkte/${id}`), [200], `Produkt ${sku} lesen`).json;
      for (const v of varianten) {
        const da = d.varianten.find((x) => x.sku === v.sku);
        const body2 = { label: v.label, sku: v.sku, aufpreisCent: v.aufpreisCent, merkmale: v.merkmale, bestand: v.bestand, aktiv: v.aktiv };
        if (!da) { erwarte(await api("POST", `/api/katalog/produkte/${id}/varianten`, body2), [201], `Variante ${v.sku} anlegen`); bilanz.varianten++; }
        else if (da.label !== v.label || da.aufpreisCent !== v.aufpreisCent || !gleichJson(da.merkmale ?? {}, v.merkmale) || da.aktiv !== v.aktiv || da.bestand !== v.bestand) {
          erwarte(await api("PUT", `/api/katalog/produkte/${id}/varianten/${da.id}`, body2), [200], `Variante ${v.sku} ändern`); bilanz.varianten++;
        }
      }
    }
  } catch (e) {
    if (!(e instanceof NichtEingerichtet)) throw e;
    // Der Katalog des Mandanten hat noch keine Steuersätze (Wert von Saos in der tenant.json): überspringen, der Rest läuft.
    bilanz.katalog = "uebersprungen";
    log("Steuersätze fehlen (Saos): katalog antwortet 409 nicht_eingerichtet, Katalog wird übersprungen");
  }

  // Seite
  // `seite`/`rechtstexte` aus den Dateien des Kernel-Kunden (clients/<slug>/inhalte, rechtstexte), sonst aus dem Steckbrief
  const { seite, ausgelassen } = seiteVorgabe ? { seite: seiteVorgabe, ausgelassen: [] } : startSeiteAusClient(client);
  bilanz.ausgelassen = ausgelassen;
  const vorhanden = await api("GET", "/api/inhalte/admin/seiten/start");
  if (vorhanden.status === 200 && gleichJson({ titel: vorhanden.json.titel, beschreibung: vorhanden.json.beschreibung, bloecke: vorhanden.json.bloecke, veroeffentlicht: vorhanden.json.veroeffentlicht }, seite)) {
    bilanz.seite = "unveraendert";
  } else {
    erwarte(await api("PUT", "/api/inhalte/seiten/start", seite), [200], "Seite start speichern");
    bilanz.seite = "geschrieben";
  }

  // Rechtstexte: nur, wenn die gültige Fassung anders ist
  for (const [art, t] of Object.entries(rechtstexteVorgabe ?? rechtstexteAusClient(client))) {
    const g = await api("GET", `/api/dsgvo/rechtstexte/${art}`);
    if (g.status === 200 && g.json?.inhalt === t.inhalt && g.json?.titel === t.titel) continue;
    const v = Number(g.json?.version ?? 0);
    const { gueltigAb: _g, ...ohneDatum } = t; // gilt ab jetzt (der Kernel lehnt Vergangenheit ab)
    erwarte(await api("POST", "/api/dsgvo/rechtstexte", { ...ohneDatum, version: String(Number.isFinite(v) ? v + 1 : 1) }), [200, 201], `Rechtstext ${art}`);
    bilanz.rechtstexte++;
  }
  return bilanz;
}
