import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { z } from "zod";
import { erstelleHost } from "./http/host";
import { ladeKernel } from "./kernel";
import { defineModul, type ModulManifest } from "./manifest";

const m = (name: string, extra: Partial<ModulManifest<any>> = {}): ModulManifest<any> => ({
  name, version: "0.1.0", zweck: `Zweck von ${name}.`, braucht: [], rechte: [], routen: () => [],
  migrationen: [], ui: {}, daten: "keine", smoke: async () => {}, ...extra,
});

// Ausschnitt aus docs/kernel/beispiele.md (halde), verkleinert.
const medien = m("medien");
const katalog = m("katalog", { braucht: ["medien"], rechte: ["katalog.bearbeiten"],
  routen: () => [{ methode: "GET", pfad: "/api/katalog/produkte", oeffentlich: true, handler: () => [] },
                 { methode: "POST", pfad: "/api/katalog/produkte", recht: "katalog.bearbeiten", body: z.object({}), handler: () => ({}) }],
  events: { sendet: { "katalog.produkt_geaendert": z.object({}) }, hoert: { "bestellung.aufgegeben": async () => {} } } });
const zahlung = m("zahlung", { secrets: ["STRIPE_SECRET_KEY"], events: { sendet: { "zahlung.eingegangen": z.object({}) }, hoert: { "reklamation.erstattung_angefordert": async () => {} } },
  jobs: { abgleichen: { cron: "0 4 * * *", handler: async () => {} } } });
const bestellung = defineModul({ ...m("bestellung"), braucht: ["katalog", "zahlung"],
  events: { sendet: { "bestellung.aufgegeben": z.object({}) }, hoert: { "zahlung.eingegangen": async () => {} } },
  daten: [{ tabelle: "bestellungen", personenbezug: ["name", "email", "adresse"], zweck: "Vertragserfüllung", aufbewahrung: "gesetzlich" }],
  export: async () => ({}), loeschen: async () => {} });
const inhalte = m("inhalte", { nutzt: ["medien", "studio"] });
const env = { STRIPE_SECRET_KEY: "x" };

describe("Ablaufplan", () => {
  test("Reihenfolge mit Grund, Routen, Jobs, Event-Fluss, Personendaten, Graph", async () => {
    const k = await ladeKernel({ manifeste: [bestellung, inhalte, katalog, medien, zahlung, m("studio")],
      tenant: { slug: "halde", module: { bestellung: {}, inhalte: {}, katalog: {}, medien: {}, zahlung: {} } }, env, log: () => {} });
    const p = k.ablaufplan.markdown;
    assert.match(p, /^# Ablaufplan halde$/m);
    const reihenfolge = [...p.matchAll(/^\d+\. \*\*([a-z-]+)\*\*/gm)].map((x) => x[1]);
    assert.deepEqual(reihenfolge, ["konto", "medien", "inhalte", "katalog", "zahlung", "bestellung"]);
    assert.match(p, /^2\. \*\*medien\*\*: Zweck von medien\. \(wartet auf nichts\)$/m);
    assert.match(p, /^6\. \*\*bestellung\*\*: Zweck von bestellung\. \(braucht `katalog`, `zahlung`\)$/m);
    assert.match(p, /^3\. \*\*inhalte\*\*: .*\(nutzt `medien`\)$/m);
    assert.match(p, /Nicht aktiv, aber optional nutzbar: `inhalte` → `studio`/);
    assert.match(p, /- `POST \/api\/katalog\/produkte` \(Recht `katalog.bearbeiten`\)/);
    assert.match(p, /- Jobs: `abgleichen` \(Cron `0 4 \* \* \*`\)/);
    assert.match(p, /- Secrets: `STRIPE_SECRET_KEY`/);
    assert.match(p, /^- `zahlung.eingegangen`: zahlung → bestellung$/m);
    assert.match(p, /^- `bestellung.aufgegeben`: bestellung → katalog$/m);
    assert.match(p, /ohne Hörer in diesem Mandanten: `konto.angelegt`, `konto.geloescht`, `katalog.produkt_geaendert`/);
    assert.match(p, /kein aktives Modul sendet es: `reklamation.erstattung_angefordert`/);
    assert.match(p, /- `bestellung.bestellungen`: name, email, adresse\. Zweck: Vertragserfüllung\. Aufbewahrung: gesetzliche Aufbewahrung/);
    assert.match(k.ablaufplan.mermaid, /^ {2}katalog --> bestellung$/m);
    assert.match(k.ablaufplan.mermaid, /^ {2}zahlung -\. eingegangen \.-> bestellung$/m);
  });

  test("passt sich an: ohne bestellung fallen Event-Fluss und Personendaten weg", async () => {
    const k = await ladeKernel({ manifeste: [bestellung, katalog, medien, zahlung],
      tenant: { module: { katalog: {}, medien: {}, zahlung: {} } }, env, log: () => {} });
    const p = k.ablaufplan.markdown;
    assert.doesNotMatch(p, /\*\*bestellung\*\*/);
    assert.match(p, /keine Events zwischen den aktiven Modulen/);
    assert.match(p, /ohne Hörer in diesem Mandanten: `konto.angelegt`, `konto.geloescht`, `katalog.produkt_geaendert`, `zahlung.eingegangen`/);
    assert.match(p, /## Personendaten \(Auszug Verarbeitungsverzeichnis\)\n\n- `konto.nutzer`: [^\n]+\n- `konto.sitzungen`: [^\n]+\n\n/);
  });

  test("Datei und Route mit Recht kernel.admin", async () => {
    const datei = join(mkdtempSync(join(tmpdir(), "plan-")), "ablaufplan.md");
    const k = await ladeKernel({ manifeste: [medien], tenant: { module: { medien: {} } }, ablaufplanDatei: datei, log: () => {} });
    assert.equal(readFileSync(datei, "utf8"), k.ablaufplan.markdown);
    let rechte = new Set<string>();
    const host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async () => ({ id: "u", rechte }) });
    const { port } = await host.starten(0);
    try {
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/kernel/ablaufplan`)).status, 403);
      rechte = new Set(["kernel.admin"]);
      const r = await fetch(`http://127.0.0.1:${port}/api/kernel/ablaufplan`);
      assert.equal((await r.json()).markdown, k.ablaufplan.markdown);
    } finally {
      await host.stoppen();
    }
  });
});
