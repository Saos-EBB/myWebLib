import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { z } from "zod";
import { erstelleHost } from "./http/host";
import { ladeKernel, KernelStartFehler } from "./kernel";
import { defineModul, pruefeManifest, type ModulManifest } from "./manifest";

const basis = (name: string, extra: Partial<ModulManifest<any>> = {}): ModulManifest<any> => ({
  name, version: "0.1.0", zweck: `Modul ${name}.`, braucht: [], rechte: [], routen: () => [],
  migrationen: [], ui: {}, daten: "keine", smoke: async () => {}, ...extra,
});

const rechnungen = defineModul({
  name: "rechnungen", version: "1.2.0", zweck: "Rechnungen schreiben.", braucht: ["kunden"],
  config: z.object({ nummernPrefix: z.string().default("RE-"), zahlungszielTage: z.number().int().default(14) }).strict(),
  rechte: ["rechnungen.lesen", "rechnungen.erstellen"],
  routen: (ctx) => [
    { methode: "GET", pfad: "/api/rechnungen/einstellung", recht: "rechnungen.lesen", handler: () => ctx.config },
  ],
  migrationen: [], ui: { navigation: [{ label: "Rechnungen", pfad: "/rechnungen", recht: "rechnungen.lesen" }] },
  events: { sendet: { "rechnungen.erstellt": z.object({ id: z.string() }) }, hoert: { "zahlung.eingegangen": async () => {} } },
  daten: [{ tabelle: "rechnungen", personenbezug: ["name", "adresse"], zweck: "Rechnungsstellung", aufbewahrung: "gesetzlich" }],
  export: async () => ({}), loeschen: async () => {}, smoke: async () => {},
  secrets: ["RECHNUNG_SIGNATUR"],
});

describe("Manifest", () => {
  test("gültiges Manifest hat keine Fehler", () => {
    assert.deepEqual(pruefeManifest(rechnungen), []);
    assert.deepEqual(pruefeManifest(basis("web-kit")), []);
  });
  test("ohne daten wird es nicht geladen (Nachr. 27)", () => {
    const { daten: _, ...ohne } = basis("aa");
    assert.match(pruefeManifest(ohne).join("\n"), /^daten:/m);
  });
  test("Personendaten ohne export/loeschen", () => {
    const f = pruefeManifest(basis("aa", { daten: [{ tabelle: "t", personenbezug: ["email"], zweck: "z", aufbewahrung: { tage: 30 } }] }));
    assert.ok(f.some((x) => x.startsWith("export:")));
    assert.ok(f.some((x) => x.startsWith("loeschen:")));
  });
  test("Rechte, Events, Navigation brauchen das eigene Präfix bzw. eigene Rechte", () => {
    const f = pruefeManifest(basis("aa", {
      rechte: ["bb.lesen"], events: { sendet: { "bb.x": z.object({}) } }, ui: { navigation: [{ label: "x", pfad: "/x", recht: "aa.fehlt" }] },
    })).join("\n");
    assert.match(f, /Recht 'bb.lesen' muss mit 'aa.' beginnen/);
    assert.match(f, /Event 'bb.x' muss mit 'aa.' beginnen/);
    assert.match(f, /Recht 'aa.fehlt' steht nicht in rechte/);
  });
  test("unbekanntes Feld, Unterstrich im Namen, falsche Version, config ohne zod", () => {
    const f = pruefeManifest({ ...basis("aa_b"), version: "1", config: { x: 1 }, extra: 1 }).join("\n");
    assert.match(f, /^name:/m);
    assert.match(f, /^version:/m);
    assert.match(f, /^config: muss ein zod-Schema sein/m);
    assert.match(f, /extra/);
  });
});

describe("ladeKernel", () => {
  const env = { RECHNUNG_SIGNATUR: "geheim" };
  const kunden = basis("kunden");

  test("lädt in Reihenfolge, parst Config mit Defaults, hängt Routen ein", async () => {
    const k = await ladeKernel({
      manifeste: [rechnungen, kunden, basis("nicht-aktiv")],
      tenant: { slug: "x", module: { rechnungen: { zahlungszielTage: 30 }, kunden: {} } },
      env, log: () => {},
    });
    assert.deepEqual(k.module.map((m) => m.manifest.name), ["konto", "dsgvo", "kunden", "rechnungen"]);
    assert.deepEqual(k.module[3]!.nach, ["kunden"]);
    assert.deepEqual(k.module[3]!.kontext.config, { nummernPrefix: "RE-", zahlungszielTage: 30 });
    assert.deepEqual(k.module[3]!.kontext.secrets, { RECHNUNG_SIGNATUR: "geheim" });
    assert.deepEqual([...k.rechte].sort(), ["dsgvo.rechtstexte", "kernel.admin", "konto.admin", "rechnungen.erstellen", "rechnungen.lesen"]);

    const host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async () => ({ id: "u", rechte: k.rechte }) });
    const { port } = await host.starten(0);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/rechnungen/einstellung`);
      assert.deepEqual(await r.json(), { nummernPrefix: "RE-", zahlungszielTage: 30 });
    } finally {
      await host.stoppen();
    }
  });

  test("sammelt alle Fehler: Tippfehler in tenant.json, fehlendes Secret", async () => {
    await assert.rejects(
      ladeKernel({ manifeste: [rechnungen, kunden], tenant: { module: { rechnungen: { zahlungszielTag: 30 }, kunden: { x: 1 } } }, env: {}, log: () => {} }),
      (e: unknown) => {
        assert.ok(e instanceof KernelStartFehler);
        const t = e.fehler.join("\n");
        assert.match(t, /tenant.json module.rechnungen: .*zahlungszielTag/);
        assert.match(t, /tenant.json module.kunden: .*x/);
        assert.match(t, /Secret RECHNUNG_SIGNATUR fehlt/);
        return true;
      },
    );
  });

  test("braucht nicht aktiv, unbekanntes Modul in tenant.json, ungültiges Manifest, tenant ohne module", async () => {
    await assert.rejects(ladeKernel({ manifeste: [rechnungen, kunden], tenant: { module: { rechnungen: {} } }, env, log: () => {} }), /braucht 'kunden', das ist nicht aktiv/);
    await assert.rejects(ladeKernel({ manifeste: [kunden], tenant: { module: { kunde: {} } }, log: () => {} }), /'kunde' ist aktiviert, aber nicht vorhanden/);
    await assert.rejects(ladeKernel({ manifeste: [{ ...kunden, daten: undefined } as any], tenant: { module: {} }, log: () => {} }), /Modul 'kunden': daten:/);
    await assert.rejects(ladeKernel({ manifeste: [kunden], tenant: { modules: { kunden: true } }, log: () => {} }), /tenant.json: module:/);
  });

  test("Routen außerhalb des eigenen Pfads oder mit fremdem Recht werden abgelehnt", async () => {
    const boese = basis("boese", {
      rechte: ["boese.x"],
      routen: () => [
        { methode: "GET", pfad: "/api/kunden/alle", recht: "boese.x", handler: () => 1 },
        { methode: "GET", pfad: "/api/boese/a", recht: "kunden.admin", handler: () => 1 },
        { methode: "GET", pfad: "/api/boesewicht", oeffentlich: true, handler: () => 1 },
      ],
    });
    await assert.rejects(ladeKernel({ manifeste: [boese], tenant: { module: { boese: {} } }, log: () => {} }), (e: unknown) => {
      const t = (e as KernelStartFehler).fehler.join("\n");
      assert.match(t, /\/api\/kunden\/alle liegt nicht unter \/api\/boese/);
      assert.match(t, /Recht 'kunden.admin', das nicht in rechte steht/);
      assert.match(t, /\/api\/boesewicht liegt nicht unter/);
      return true;
    });
  });
});
