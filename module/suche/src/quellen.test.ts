import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, ladeKernel, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { z } from "zod";
import suche, { indexiere } from "./index";

const DB = "suche_quellen_test";
const ADMIN = "9c8f5c1e-1111-4222-8333-444455556666";
const GAST_MIT_ACCOUNT = "2c8f5c1e-1111-4222-8333-444455556666";
// ---- Fake-Modul inhalte (kein Import zwischen Modulen): gleicher Port suchindex und gleiches Event wie das echte ----------
interface FakeSeite { titel: string; text: string; veroeffentlicht: boolean }
const seitenSpeicher = new Map<string, FakeSeite>();
const eintragVon = (pfad: string, s: FakeSeite) => ({ refId: pfad, titel: s.titel, text: s.text, pfad: `/${pfad}`, sichtbarkeit: "oeffentlich" as const, besitzer: null });
const inhalte = defineModul({
  name: "inhalte", version: "0.1.0", zweck: "Test-Ersatz für inhalte.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
  events: { sendet: { "inhalte.seite_geaendert": z.object({ pfad: z.string(), version: z.number().int(), veroeffentlicht: z.boolean() }).strict() } },
  ports: { suchindex: {
    ein: z.object({ id: z.string().min(1).max(200).optional(), nach: z.string().min(1).max(200).optional() }).strict(),
    aus: z.object({ eintraege: z.array(z.any()).max(500), weiter: z.string().nullable() }),
    fn: async (ein: { id?: string; nach?: string }) => {
      if (ein.id !== undefined) {
        const s = seitenSpeicher.get(ein.id);
        return { eintraege: s?.veroeffentlicht ? [eintragVon(ein.id, s)] : [], weiter: null };
      }
      const alle = [...seitenSpeicher].filter(([p, s]) => s.veroeffentlicht && (ein.nach === undefined || p > ein.nach)).sort(([a], [b]) => (a < b ? -1 : 1));
      const seite = alle.slice(0, 200);
      return { eintraege: seite.map(([p, s]) => eintragVon(p, s)), weiter: alle.length > 200 ? seite[199]![0] : null };
    },
  } },
});

const warte = async (f: () => Promise<boolean>, was: string) => {
  for (let i = 0; i < 100; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); }
  assert.fail(`Zeit abgelaufen: ${was}`);
};

describe("suche: Quellen, Events, Neuaufbau (Postgres, mit inhalte)", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;
  let ctx: ModulKontext<any>;
  const nutzer: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
    admin: { id: ADMIN, rechte: new Set(["inhalte.bearbeiten", "suche.verwalten"]) },
    gast: { id: GAST_MIT_ACCOUNT, rechte: new Set() },
  };
  const json = { "content-type": "application/json" };

  const start = async (quellen?: string[]) => {
    k = await ladeKernel({
      manifeste: [inhalte, suche], db: t.db, env: {}, log: () => {},
      tenant: { module: { inhalte: {}, suche: quellen ? { quellen } : {} } },
    });
    ctx = k.module.find((m) => m.manifest.name === "suche")!.kontext;
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => nutzer[String(req.headers["x-test"])] ?? null });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  };
  const stop = async () => { await host?.stoppen(); await k?.stoppen(); };

  // Wie PUT /api/inhalte/seiten/:pfad: Stand ändern, Event in derselben Transaktion.
  const put = async (pfad: string, titel: string, text: string, veroeffentlicht = true) => {
    seitenSpeicher.set(pfad, { titel, text, veroeffentlicht });
    const c = k.module.find((m) => m.manifest.name === "inhalte")!.kontext as ModulKontext<any>;
    await c.db!.tx(null, (x) => c.events.senden(x, "inhalte.seite_geaendert", { pfad, version: 1, veroeffentlicht }));
  };
  const gefunden = async (q: string) => {
    const r = await fetch(`${basis}/api/suche?q=${encodeURIComponent(q)}`);
    return ((await r.json()).treffer as { id: string; pfad: string }[]).map((x) => x.id).sort();
  };
  // Zum Warten nicht die HTTP-Route pollen (Rate-Limit 60/min), sondern den Index per SQL lesen.
  const anzahlMit = async (wort: string) => (await admin(`SELECT count(*)::int AS n FROM suche.eintraege WHERE such_text LIKE '%${wort.replace(/[^a-zäöüß]/g, "")}%'`, DB)).rows[0].n as number;
  const zeilen = async () => (await admin("SELECT modul, ref_id FROM suche.eintraege ORDER BY 1, 2", DB)).rows.map((r) => `${r.modul}:${r.ref_id}`);

  before(async () => {
    t = await testDb(DB, ["inhalte", "suche"]);
    await start();
  });
  after(async () => {
    await stop();
    await t?.abraeumen();
  });

  test("Seite veröffentlicht → per Suche gefunden; Text aus den Blöcken, Pfad relativ", async () => {
    await put("karte", "Speisekarte", "Frische Zirbenschnitzel vom Grill");
    await warte(async () => (await anzahlMit("zirbenschnitzel")) === 1, "Index nach Event");
    const r = await (await fetch(`${basis}/api/suche?q=zirbenschnitzel`)).json();
    assert.deepEqual(r.treffer.map((x: { modul: string; id: string; pfad: string }) => [x.modul, x.id, x.pfad]), [["inhalte", "karte", "/karte"]]);
  });

  test("Änderung ersetzt den Text, Entwurf entfernt den Eintrag samt Termen", async () => {
    await put("karte", "Speisekarte", "Nur noch Kürbissuppe");
    await warte(async () => (await anzahlMit("rbissuppe")) === 1 && (await anzahlMit("zirbenschnitzel")) === 0, "Ersetzen");
    await put("karte", "Speisekarte", "Nur noch Kürbissuppe", false);
    await warte(async () => (await zeilen()).length === 0, "Entfernen");
    assert.equal((await admin("SELECT count(*)::int AS n FROM suche.terme", DB)).rows[0].n, 0);
  });

  test("Event doppelt zugestellt: kein Fehler, gleicher Stand", async () => {
    await put("doppel", "Doppel", "Einmaliger Feldsalat");
    await warte(async () => (await anzahlMit("feldsalat")) === 1, "Index");
    const vorher = (await admin("SELECT count(*)::int AS n FROM suche.terme", DB)).rows[0].n;
    const hoerer = suche.events!.hoert!["inhalte.seite_geaendert"]!;
    await hoerer({ pfad: "doppel", version: 1, veroeffentlicht: true }, ctx);
    await hoerer({ pfad: "doppel", version: 1, veroeffentlicht: true }, ctx);
    assert.deepEqual(await gefunden("feldsalat"), ["doppel"]);
    assert.equal((await admin("SELECT count(*)::int AS n FROM suche.terme", DB)).rows[0].n, vorher);
    await assert.rejects(hoerer({ pfad: 5 }, ctx));
  });

  test("Neuaufbau: veraltetes weg, Fehlendes da, mehrere Seiten, fremdes Modul weg; Route-Rechte", async () => {
    await ctx.db!.tx(null, async (c) => {
      await indexiere(c, { modul: "inhalte", refId: "veraltet", titel: "Veraltet", pfad: "/veraltet", sichtbarkeit: "oeffentlich" });
      await indexiere(c, { modul: "alt-modul", refId: "x", titel: "Altlast", pfad: "/x", sichtbarkeit: "oeffentlich" });
    });
    // 205 Seiten am Event vorbei, damit der Neuaufbau mehrere Port-Seiten (weiter) lesen muss.
    for (let i = 1; i <= 205; i++) seitenSpeicher.set(`massen-${String(i).padStart(3, "0")}`, { titel: `Massenseite ${i}`, text: "Gemeinsamer Brombeerstrauch", veroeffentlicht: true });
    assert.equal((await fetch(`${basis}/api/suche/neuaufbau`, { method: "POST", headers: json, body: "{}" })).status, 401);
    assert.equal((await fetch(`${basis}/api/suche/neuaufbau`, { method: "POST", headers: { ...json, "x-test": "gast" }, body: "{}" })).status, 403);
    assert.equal((await fetch(`${basis}/api/suche/neuaufbau`, { method: "POST", headers: { ...json, "x-test": "admin" }, body: JSON.stringify({ x: 1 }) })).status, 400);
    const r = await fetch(`${basis}/api/suche/neuaufbau`, { method: "POST", headers: { ...json, "x-test": "admin" }, body: "{}" });
    assert.equal(r.status, 202);
    assert.deepEqual(await r.json(), { gestartet: true });
    await warte(async () => (await zeilen()).filter((z) => z.startsWith("inhalte:massen-")).length === 205, "Neuaufbau");
    await warte(async () => !(await zeilen()).includes("inhalte:veraltet") && !(await zeilen()).includes("alt-modul:x"), "Aufräumen");
    assert.ok((await zeilen()).includes("inhalte:doppel"));
    assert.equal((await admin("SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'suche' AND aktion = 'neuaufbau_gestartet'", DB)).rows[0].n, 1);
  });

  test("Port-Antwort mit fremdem Pfad (//host) kommt nicht in den Index", async () => {
    await put("/boese.example/x", "Böse", "Fremdlinkwort");
    await new Promise((r) => setTimeout(r, 1000));
    assert.deepEqual(await gefunden("fremdlinkwort"), []);
    assert.ok(!(await zeilen()).includes("inhalte:/boese.example/x"));
    seitenSpeicher.delete("/boese.example/x");
  });

  test("konto.geloescht entfernt auch die Terme der privaten Einträge", async () => {
    await ctx.db!.tx(null, (c) => indexiere(c, { modul: "notizen", refId: "n1", titel: "Meine Notiz", text: "Tagebuch", pfad: "/n", sichtbarkeit: "notizen.lesen", besitzer: GAST_MIT_ACCOUNT }));
    assert.equal((await admin("SELECT count(*)::int AS n FROM suche.terme WHERE modul = 'notizen'", DB)).rows[0].n, 2);
    const h = suche.events!.hoert!["konto.geloescht"]!;
    await h({ id: GAST_MIT_ACCOUNT }, ctx);
    await h({ id: GAST_MIT_ACCOUNT }, ctx);
    assert.equal((await admin("SELECT count(*)::int AS n FROM suche.terme WHERE modul = 'notizen'", DB)).rows[0].n, 0);
  });

  test("quellen: [] → Event wird ignoriert; Quelle aus quellen entfernt → Neuaufbau löscht ihre Einträge", async () => {
    await stop();
    await start([]);
    await put("ignoriert", "Ignoriert", "Unsichtbares Pampelmusenwort");
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(await gefunden("pampelmusenwort"), []);
    await suche.jobs!.neuaufbau!.handler({}, ctx);
    assert.deepEqual((await zeilen()).filter((z) => z.startsWith("inhalte:")), []);
  });

  test("ohne aktives inhalte tut der Hörer nichts", async () => {
    await stop();
    k = await ladeKernel({ manifeste: [suche], db: t.db, env: {}, queue: false, log: () => {}, tenant: { module: { suche: {} } } });
    const c = k.module.find((m) => m.manifest.name === "suche")!.kontext as ModulKontext<any>;
    await suche.events!.hoert!["inhalte.seite_geaendert"]!({ pfad: "start", version: 1, veroeffentlicht: true }, c);
    await suche.jobs!.neuaufbau!.handler({}, c);
    assert.deepEqual(await zeilen(), []);
    host = undefined as never;
  });
});
