import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { defineModul, erstelleHost, fkOhneIndex, HttpFehler, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { z } from "zod";
import auftraege, { AuftraegeConfig } from "./index";
import { waehle, type AuftragZeile } from "./zuweisen";

/*
 * Akzeptanztests (docs/kernel/module/auftraege.md, Plan N-auftraege). automation und kalender sind Test-Module mit denselben
 * Ports wie die echten (automation.ausloesen/korrigieren, kalender.verfuegbar); das Test-Modul steuert Kategorie, Fehler und
 * Verfügbarkeit und zählt Aufrufe. Es läuft kein Modell.
 */

const DB = "auftraege_test";
const BASIS = {
  anforderungen: { elektro: ["elektro", "pruefung"], dach: ["dach"], leitung: ["elektro"] },
};

// ---- Test-Modul automation ---------------------------------------------------------------------------------------
const ausloesenLog: { quelle: string; ref: string; text: string }[] = [];
const korrigierenLog: { lauf: string; kategorie: string; text: string }[] = [];
const laeufe = new Map<string, { lauf: string; kategorie: string | null; verfahren: "regel" | "modell" | "fehler" }>();
const automation = defineModul({
  name: "automation", version: "0.1.0", zweck: "Test-Ersatz für automation.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  ports: {
    // Kategorie = Wort nach "w:" im Text; "WIRR" = Modellfehler. Gleiches (quelle, ref): derselbe Lauf, kein neuer Aufruf.
    ausloesen: {
      ein: z.object({ quelle: z.string(), ref: z.string(), text: z.string().min(1).max(20000) }).strict(),
      aus: z.object({ lauf: z.uuid(), kategorie: z.string().nullable(), verfahren: z.enum(["regel", "modell", "fehler"]), entwurf: z.string().nullable() }).strict(),
      fn: async (e: { quelle: string; ref: string; text: string }) => {
        const k = `${e.quelle}/${e.ref}`;
        if (!laeufe.has(k)) {
          ausloesenLog.push(e);
          const kat = /w:([a-z_]+)/.exec(e.text)?.[1] ?? "sonstiges";
          laeufe.set(k, e.text.includes("WIRR") ? { lauf: randomUUID(), kategorie: null, verfahren: "fehler" } : { lauf: randomUUID(), kategorie: kat, verfahren: "modell" });
        }
        return { ...laeufe.get(k)!, entwurf: null };
      },
    },
    korrigieren: {
      ein: z.object({ lauf: z.uuid(), kategorie: z.string(), text: z.string() }).strict(),
      aus: z.object({ label: z.uuid() }).strict(),
      fn: async (e: { lauf: string; kategorie: string; text: string }) => {
        if (e.kategorie === "gibtsnicht") throw new HttpFehler("ungueltig", "Kategorie gibt es nicht");
        korrigierenLog.push(e);
        return { label: randomUUID() };
      },
    },
  },
});

// ---- Test-Modul kalender -----------------------------------------------------------------------------------------
const belegt = new Set<string>();
const kalenderLog: string[] = [];
const kalender = defineModul({
  name: "kalender", version: "0.1.0", zweck: "Test-Ersatz für kalender.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  ports: {
    verfuegbar: {
      ein: z.object({ person: z.uuid(), von: z.string(), bis: z.string() }).strict(),
      aus: z.object({ verfuegbar: z.boolean() }).strict(),
      fn: async (e: { person: string }) => { kalenderLog.push(e.person); return { verfuegbar: !belegt.has(e.person) }; },
    },
  },
});

const P = [1, 2, 3, 4, 5].map((n) => `0000000${n}-0000-4000-8000-00000000000${n}`);
const [P1, P2, P3, P4] = P as [string, string, string, string];
const CHEF = "c0000000-0000-4000-8000-000000000001";
const NUTZER: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
  chef: { id: CHEF, rechte: new Set(["auftraege.verwalten", "auftraege.regeln", "kernel.admin"]) },
  verwalter: { id: "c0000000-0000-4000-8000-000000000002", rechte: new Set(["auftraege.verwalten"]) },
  regeln: { id: "c0000000-0000-4000-8000-000000000003", rechte: new Set(["auftraege.regeln"]) },
  nix: { id: "c0000000-0000-4000-8000-000000000004", rechte: new Set() },
  ...Object.fromEntries(P.map((id, i) => [`p${i + 1}`, { id, rechte: new Set(["auftraege.bearbeiten"]) }])),
};
const wer = (id: string) => `p${P.indexOf(id) + 1}`;

const laden = (config: unknown, manifeste = [auftraege, automation, kalender]) =>
  ladeKernel({
    manifeste, tenant: { module: { auftraege: config, automation: {}, ...(manifeste.includes(kalender) ? { kalender: {} } : {}) } }, env: {}, log: () => {},
  });

describe("auftraege ohne DB", () => {
  test("Manifest gültig, kein Import aus anderen Modulen, Rechte, Events, Jobs und Abhängigkeiten wie in der Spec", () => {
    assert.deepEqual(pruefeManifest(auftraege), []);
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
    assert.deepEqual(auftraege.braucht, ["automation"]);
    assert.deepEqual(auftraege.nutzt, ["kalender"]);
    assert.deepEqual([...auftraege.rechte].sort(), ["auftraege.bearbeiten", "auftraege.regeln", "auftraege.verwalten"]);
    assert.deepEqual(Object.keys(auftraege.events!.sendet!).sort(), ["auftraege.abgeschlossen", "auftraege.engpass", "auftraege.zugewiesen"]);
    assert.deepEqual(Object.keys(auftraege.events!.hoert!), ["konto.geloescht"]);
    assert.deepEqual(Object.keys(auftraege.jobs!).sort(), ["aufraeumen", "einstufen", "engpass"]);
    assert.deepEqual(auftraege.laufzeit, ["reihenfolge", "anforderungen"]);
    assert.equal(auftraege.ports, undefined);
  });

  test("Config: Standard-Reihenfolge = Spec, Frist bleibt null; Doppel, reihum nicht zuletzt, unbekannte Regel, Formate ungültig", () => {
    const c = AuftraegeConfig.parse({});
    assert.deepEqual(c.reihenfolge, ["qualifikation", "verfuegbar", "wenigste_offene", "reihum"]);
    assert.deepEqual(c.anforderungen, {});
    assert.equal(c.aufbewahrungTage, null);
    assert.deepEqual(AuftraegeConfig.parse({ reihenfolge: ["reihum"] }).reihenfolge, ["reihum"]);
    const schlecht: unknown[] = [
      { reihenfolge: ["reihum", "qualifikation"] }, { reihenfolge: ["qualifikation"] }, { reihenfolge: [] }, { reihenfolge: ["qualifikation", "qualifikation", "reihum"] },
      { reihenfolge: ["zufall", "reihum"] }, { aufbewahrungTage: 0 }, { aufbewahrungTage: 3651 }, { extra: 1 },
      { anforderungen: { Gross: ["a"] } }, { anforderungen: { a: ["Gross"] } }, { anforderungen: { a: Array.from({ length: 21 }, (_, i) => `q${i}`) } },
    ];
    for (const s of schlecht) assert.equal(AuftraegeConfig.safeParse(s).success, false, JSON.stringify(s));
  });

  test("Kernel lädt mit automation (mit und ohne kalender), ohne automation Startfehler, smoke grün", async () => {
    await assert.rejects(laden(BASIS, [auftraege]), /automation/);
    const k = await laden(BASIS);
    await auftraege.smoke(k.module.find((m) => m.manifest.name === "auftraege")!.kontext as never);
    await k.stoppen();
    const k2 = await laden(BASIS, [auftraege, automation]);
    await k2.stoppen();
  });
});

describe("auftraege gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis = "";
  let ctx: ModulKontext<AuftraegeConfig>;
  const logs: string[] = [];

  before(async () => {
    t = await testDb(DB, ["auftraege", "automation", "kalender"]);
    k = await ladeKernel({
      manifeste: [auftraege, automation, kalender], db: t.db, queue: false, env: {}, log: (...a: unknown[]) => { logs.push(JSON.stringify(a)); },
      tenant: { module: { auftraege: BASIS, automation: {}, kalender: {} } },
    });
    ctx = k.module.find((m) => m.manifest.name === "auftraege")!.kontext as ModulKontext<AuftraegeConfig>;
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => NUTZER[String(req.headers["x-test"])] ?? null });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });
  beforeEach(async () => {
    await sql("TRUNCATE auftraege.zuweisungen, auftraege.auftraege, auftraege.qualifikationen, auftraege.personen CASCADE");
    outboxAb = (await sql("SELECT COALESCE(max(id), 0)::int AS n FROM kernel.outbox"))[0].n;
    belegt.clear();
    kalenderLog.length = 0;
    ausloesenLog.length = 0;
    korrigierenLog.length = 0;
    laeufe.clear();
  });

  const api = async (methode: string, pfad: string, body?: unknown, als = "chef") => {
    const r = await fetch(`${basis}${pfad}`, {
      method: methode, headers: { "x-test": als, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const sql = async (s: string) => (await admin(s, DB)).rows;
  const job = (name: string, daten?: unknown) => auftraege.jobs![name]!.handler(daten ?? {}, ctx);
  const team = async (id: string, name: string, qualifikationen: string[] = [], aktiv = true) => {
    const r = await api("PUT", `/api/auftraege/team/${id}`, { name, aktiv, qualifikationen }, "regeln");
    assert.equal(r.status, 200, JSON.stringify(r.json));
  };
  const einstufen = (id: string) => job("einstufen", { auftrag: id });
  /** Legt an und stuft ein (der Job läuft im Test von Hand, die Queue ist aus). */
  const neu = async (titel: string, extra: Record<string, unknown> = {}) => {
    const r = await api("POST", "/api/auftraege", { titel, ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    await einstufen(r.json.id);
    return r.json.id as string;
  };
  const zeile = async (id: string) => (await sql(`SELECT * FROM auftraege.auftraege WHERE id = '${id}'`))[0];
  const aktive = async (id: string) => (await sql(`SELECT * FROM auftraege.zuweisungen WHERE auftrag_id = '${id}' AND aktiv`));
  let outboxAb = 0;
  const events = async (name?: string) => (await sql(`SELECT name, daten FROM kernel.outbox WHERE name LIKE 'auftraege.%' AND id > ${outboxAb} ORDER BY id`)).filter((e) => !name || e.name === name);

  test("Manifest und smoke im Kernel grün; Tabellen nur im Schema auftraege, kein Fremdschlüssel ohne Index", async () => {
    assert.equal((await k.smoke()).ok, true);
    const tabellen = await sql("SELECT table_schema, table_name FROM information_schema.tables WHERE table_name IN ('personen','qualifikationen','auftraege','zuweisungen') ORDER BY 2");
    assert.deepEqual(tabellen.map((r) => `${r.table_schema}.${r.table_name}`), ["auftraege.auftraege", "auftraege.personen", "auftraege.qualifikationen", "auftraege.zuweisungen"]);
    assert.equal((await sql("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'auftraege'"))[0].n, 4);
    const pg = await import("pg");
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["auftraege"]), []); } finally { await c.end(); }
  });

  test("Keine Leistungsdaten: keine Spalte nach Tempo, Dauer, Bewertung, Quote …; Antworten ohne Kennzahlen je Person", async () => {
    const spalten = await sql("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'auftraege'");
    const verboten = /leistung|tempo|dauer|bewert|quote|annahme|score|rang|produktiv|geschwind|abgeschlossen_am|erledigt_am/i;
    assert.deepEqual(spalten.filter((s) => verboten.test(s.column_name)), []);
    assert.ok(spalten.length > 15);
    await team(P1, "Anna", ["elektro", "pruefung"]);
    await neu("Sicherung w:elektro");
    const liste = (await api("GET", "/api/auftraege")).json;
    assert.deepEqual(Object.keys(liste).sort(), ["auftraege", "weiter"]);
    assert.deepEqual(Object.keys(liste.auftraege[0]).sort(), ["bis", "erstellt", "id", "kategorie", "status", "titel", "verfahren", "von", "zuweisung"]);
    assert.deepEqual(Object.keys(liste.auftraege[0].zuweisung).sort(), ["grund", "name", "person", "regel"]);
    const t2 = (await api("GET", "/api/auftraege/team")).json;
    assert.deepEqual(Object.keys(t2).sort(), ["anforderungen", "personen", "reihenfolge"]);
    assert.deepEqual(Object.keys(t2.personen[0]).sort(), ["aktiv", "name", "person", "qualifikationen"]);
    const meine = (await api("GET", "/api/auftraege/meine", undefined, "p1")).json;
    assert.deepEqual(Object.keys(meine), ["auftraege"]);
  });

  test("Einstufen über den Port: quelle auftraege, ref = ID, Text = Titel + Beschreibung; Kategorie gespeichert, Status neu → zugewiesen", async () => {
    await team(P1, "Anna");
    const r = await api("POST", "/api/auftraege", { titel: "Heizung prüfen w:sonstiges", beschreibung: "Keller" });
    assert.equal(r.status, 201);
    const id = r.json.id;
    assert.equal((await zeile(id)).status, "neu");
    await einstufen(id);
    assert.deepEqual(ausloesenLog, [{ quelle: "auftraege", ref: id, text: "Heizung prüfen w:sonstiges\n\nKeller" }]);
    const a = await zeile(id);
    assert.equal(a.kategorie, "sonstiges");
    assert.equal(a.verfahren, "modell");
    assert.ok(a.lauf);
    assert.equal(a.status, "zugewiesen");
  });

  test("Job doppelt zugestellt: ein Port-Aufruf, eine Zuweisung", async () => {
    await team(P1, "Anna");
    const r = await api("POST", "/api/auftraege", { titel: "Zählen w:sonstiges" });
    await Promise.all([einstufen(r.json.id), einstufen(r.json.id)]);
    await einstufen(r.json.id);
    assert.equal(ausloesenLog.length, 1);
    assert.equal((await sql(`SELECT count(*)::int AS n FROM auftraege.zuweisungen WHERE auftrag_id = '${r.json.id}'`))[0].n, 1);
    assert.equal((await events("auftraege.zugewiesen")).length, 1);
  });

  test("Modell-Fehler: Status offen, keine Zuweisung; PUT kategorie → korrigieren mit Lauf, Kategorie und genau dem Text, danach zugewiesen", async () => {
    await team(P1, "Anna");
    const id = await neu("WIRR Text", { beschreibung: "ohne Sinn" });
    const a = await zeile(id);
    assert.equal(a.status, "offen");
    assert.equal(a.kategorie, null);
    assert.equal(a.verfahren, "fehler");
    assert.equal((await aktive(id)).length, 0);

    const put = await api("PUT", `/api/auftraege/${id}/kategorie`, { kategorie: "sonstiges" });
    assert.equal(put.status, 200);
    assert.deepEqual(korrigierenLog, [{ lauf: a.lauf, kategorie: "sonstiges", text: "WIRR Text\n\nohne Sinn" }]);
    const b = await zeile(id);
    assert.equal(b.status, "zugewiesen");
    assert.equal(b.kategorie, "sonstiges");
    assert.equal(b.verfahren, "hand");
    assert.equal((await aktive(id)).length, 1);
    // Zugewiesen bleibt zugewiesen: die Zuweisung ändert sich nicht ungefragt.
    const vorher = (await aktive(id))[0].id;
    assert.equal((await api("PUT", `/api/auftraege/${id}/kategorie`, { kategorie: "elektro" })).status, 200);
    assert.equal((await aktive(id))[0].id, vorher);
    assert.equal((await zeile(id)).kategorie, "elektro");
  });

  test("Kategorie von Hand: unbekannte Kategorie (automation wirft) → 400, nichts geändert; ohne Lauf nur speichern; Format; abgeschlossen → 409", async () => {
    await team(P1, "Anna");
    const id = await neu("WIRR");
    const vorher = await zeile(id);
    const r = await api("PUT", `/api/auftraege/${id}/kategorie`, { kategorie: "gibtsnicht" });
    assert.equal(r.status, 400);
    assert.deepEqual(await zeile(id), vorher);
    assert.equal((await api("PUT", `/api/auftraege/${id}/kategorie`, { kategorie: "Gross!" })).status, 400);
    assert.equal((await api("PUT", `/api/auftraege/${randomUUID()}/kategorie`, { kategorie: "a" })).status, 404);
    // noch nicht eingestuft (kein Lauf): von Hand, kein korrigieren
    const roh = (await api("POST", "/api/auftraege", { titel: "Roh" })).json.id;
    assert.equal((await api("PUT", `/api/auftraege/${roh}/kategorie`, { kategorie: "sonstiges" })).status, 200);
    assert.equal(korrigierenLog.length, 0);
    const z = await zeile(roh);
    assert.deepEqual([z.status, z.verfahren], ["zugewiesen", "hand"]);
    await job("einstufen", { auftrag: roh });
    assert.equal(ausloesenLog.length, 1, "nur der erste Auftrag (WIRR) wurde eingestuft; der von Hand eingestufte nicht mehr");
    assert.equal((await api("POST", `/api/auftraege/${roh}/abschliessen`, undefined, "p1")).status, 200);
    assert.equal((await api("PUT", `/api/auftraege/${roh}/kategorie`, { kategorie: "dach" })).status, 409);
  });

  test("Regel qualifikation: nur Personen mit allen Qualifikationen; der Grund nennt sie", async () => {
    await team(P1, "Anna", ["elektro", "pruefung"]);
    await team(P2, "Ben", ["elektro"]);
    await team(P3, "Cem", ["dach"]);
    await team(P4, "Dora", ["elektro", "pruefung", "dach"]);
    for (let i = 0; i < 4; i++) {
      const id = await neu(`Anlage ${i} w:elektro`);
      const z = (await aktive(id))[0];
      assert.ok([P1, P4].includes(z.person_id), `${z.person_id} hat nicht alle Qualifikationen`);
      assert.match(z.grund, /Qualifikation elektro \+ pruefung: 2 von 4/);
    }
    const dach = await neu("Dach w:dach");
    const z = (await aktive(dach))[0];
    assert.ok([P3, P4].includes(z.person_id));
    assert.match(z.grund, /Qualifikation dach: 2 von 4/);
    // nur eine Person passt: Regel = qualifikation
    await team(P4, "Dora", ["pruefung"]);
    const allein = await neu("Dach allein w:dach");
    const a = (await aktive(allein))[0];
    assert.deepEqual([a.person_id, a.regel], [P3, "qualifikation"]);
    // Kategorie ohne Anforderung: Schritt ohne Wirkung, steht nicht im Grund
    const frei = await neu("Frei w:egal");
    assert.doesNotMatch((await aktive(frei))[0].grund, /Qualifikation/);
  });

  test("Regel verfuegbar: Belegte werden übersprungen; ohne von/bis oder ohne kalender kein Port-Aufruf, Grund „nicht geprüft“", async () => {
    await team(P1, "Anna");
    await team(P2, "Ben");
    belegt.add(P1);
    const zeit = { von: "2027-02-03T08:00:00+01:00", bis: "2027-02-03T12:00:00+01:00" };
    const id = await neu("Termin w:sonstiges", zeit);
    const z = (await aktive(id))[0];
    assert.deepEqual([z.person_id, z.regel], [P2, "verfuegbar"]);
    assert.match(z.grund, /verfügbar im Zeitraum des Auftrags: 1 von 2/);
    assert.deepEqual([...kalenderLog].sort(), [P1, P2]);

    kalenderLog.length = 0;
    const ohne = await neu("Ohne Zeit w:sonstiges");
    assert.equal(kalenderLog.length, 0);
    assert.match((await aktive(ohne))[0].grund, /verfügbar: nicht geprüft/);

    // ohne aktives kalender: ctx.ports ohne kalender
    const ohneKalender = { ...ctx, ports: { automation: ctx.ports.automation! } } as unknown as typeof ctx;
    const auftrag = (await sql(`SELECT * FROM auftraege.auftraege WHERE id = '${id}'`))[0];
    const a: AuftragZeile = { ...auftrag, von: auftrag.von, bis: auftrag.bis };
    kalenderLog.length = 0;
    const w = await ctx.db!.tx(null, (c) => waehle(ohneKalender, c, a, []));
    assert.equal(kalenderLog.length, 0);
    assert.ok(w && /nicht geprüft/.test(w.grund));

    // alle belegt → niemand
    belegt.add(P2);
    const keiner = await neu("Alle belegt w:sonstiges", zeit);
    assert.equal((await zeile(keiner)).status, "offen");
    assert.equal((await aktive(keiner)).length, 0);
  });

  test("Regeln wenigste_offene und reihum: drei gleiche Personen, sechs Aufträge → je zwei, Gleichstand deterministisch", async () => {
    for (const [i, p] of [P3, P1, P2].entries()) await team(p, `Person ${i}`);
    const folge: string[] = [];
    for (let i = 0; i < 6; i++) folge.push((await aktive(await neu(`Auftrag ${i} w:sonstiges`)))[0].person_id);
    assert.deepEqual(folge, [P1, P2, P3, P1, P2, P3]);
    const n = await sql("SELECT person_id, count(*)::int AS n FROM auftraege.zuweisungen GROUP BY 1");
    assert.deepEqual(n.map((x) => x.n), [2, 2, 2]);
    // Regel steht in der Zuweisung, der Grund nennt die Zahl
    const z = await sql("SELECT regel, grund FROM auftraege.zuweisungen ORDER BY erstellt");
    assert.match(z[3].grund, /wenigste offene \(1\): 3 von 3/);
    assert.equal(z[3].regel, "reihum");
  });

  test("Reihenfolge aus den Einstellungen (laufzeit) wirkt ohne Neustart", async () => {
    await team(P1, "Anna");
    await team(P2, "Ben");
    const a1 = await neu("Eins w:sonstiges");
    assert.equal((await aktive(a1))[0].person_id, P1);
    const a2 = await neu("Zwei w:sonstiges");
    assert.equal((await aktive(a2))[0].person_id, P2);
    assert.equal((await api("POST", `/api/auftraege/${a2}/abschliessen`, undefined, wer(P2))).status, 200);
    // Anna hat 1 offene, Ben 0: wenigste_offene wählt Ben
    const a3 = await neu("Drei w:sonstiges");
    assert.equal((await aktive(a3))[0].person_id, P2);
    assert.equal((await api("POST", `/api/auftraege/${a3}/abschliessen`, undefined, wer(P2))).status, 200);
    const put = await api("PUT", "/api/kernel/einstellungen/auftraege", { werte: { reihenfolge: ["reihum"] } });
    assert.ok([200, 204].includes(put.status), JSON.stringify(put.json));
    try {
      // nur reihum: Annas letzte Zuweisung liegt am längsten zurück
      const a4 = await neu("Vier w:sonstiges");
      assert.equal((await aktive(a4))[0].person_id, P1);
      assert.match((await aktive(a4))[0].grund, /^reihum/);
    } finally {
      await api("PUT", "/api/kernel/einstellungen/auftraege", { werte: { reihenfolge: ["qualifikation", "verfuegbar", "wenigste_offene", "reihum"] } });
    }
  });

  test("Niemand passt: Auftrag offen, keine Zuweisung; Job engpass versucht neu und sendet Zahlen ohne Personen; alles zugewiesen → kein Event", async () => {
    await team(P1, "Anna", ["elektro"]);
    const id = await neu("Dach undicht w:dach");
    assert.equal((await zeile(id)).status, "offen");
    assert.equal((await aktive(id)).length, 0);
    await job("engpass");
    const e = await events("auftraege.engpass");
    assert.equal(e.length, 1);
    assert.deepEqual(e[0].daten, { anzahl: 1, kategorien: ["dach"] });
    assert.ok(!JSON.stringify(e[0].daten).includes(P1));
    const audit = await sql("SELECT details FROM kernel.audit WHERE modul = 'auftraege' AND aktion = 'engpass'");
    assert.deepEqual(audit.map((x) => x.details), [{ anzahl: 1 }]);

    // Jemand mit Qualifikation kommt dazu: der Nachlauf verteilt, kein neues Engpass-Event
    await team(P2, "Ben", ["dach"]);
    await job("engpass");
    assert.equal((await events("auftraege.engpass")).length, 1);
    const z = (await aktive(id))[0];
    assert.equal(z.person_id, P2);
    assert.ok(z.grund.length > 0 && z.regel);
    assert.equal((await zeile(id)).status, "zugewiesen");
  });

  test("Engpass-Job holt einen liegengebliebenen neuen Auftrag nach (Einreihen verloren), noch nicht eingestufte jüngere nicht", async () => {
    await team(P1, "Anna");
    const alt = (await api("POST", "/api/auftraege", { titel: "Alt w:sonstiges" })).json.id;
    const jung = (await api("POST", "/api/auftraege", { titel: "Jung w:sonstiges" })).json.id;
    await sql(`UPDATE auftraege.auftraege SET erstellt = now() - interval '1 hour' WHERE id = '${alt}'`);
    await job("engpass");
    assert.equal((await zeile(alt)).status, "zugewiesen");
    assert.equal((await zeile(jung)).status, "neu");
  });

  test("Zurückgeben: nur die zugewiesene Person (andere 404), Grund Pflicht; neue Person ≠ alte, Verlauf zeigt beide mit Gründen; sonst niemand → offen", async () => {
    await team(P1, "Anna");
    await team(P2, "Ben");
    const id = await neu("Rückgabe w:sonstiges");
    const erste = (await aktive(id))[0].person_id as string;
    const zweite = erste === P1 ? P2 : P1;
    assert.equal((await api("POST", `/api/auftraege/${id}/zurueckgeben`, { grund: "x" }, wer(zweite))).status, 404);
    assert.equal((await api("POST", `/api/auftraege/${id}/zurueckgeben`, { grund: "x" }, "nix")).status, 403);
    assert.equal((await api("POST", `/api/auftraege/${id}/zurueckgeben`, {}, wer(erste))).status, 400);
    assert.equal((await api("POST", `/api/auftraege/${id}/zurueckgeben`, { grund: "  " }, wer(erste))).status, 400);
    assert.equal((await api("POST", `/api/auftraege/${id}/zurueckgeben`, { grund: "Urlaub", extra: 1 }, wer(erste))).status, 400);
    assert.equal((await api("POST", `/api/auftraege/${id}/zurueckgeben`, { grund: "Zu wenig Zeit" }, wer(erste))).status, 200);
    assert.equal((await zeile(id)).status, "zugewiesen");
    assert.equal((await aktive(id))[0].person_id, zweite);
    const v = (await api("GET", `/api/auftraege/${id}/verlauf`)).json;
    assert.equal(v.verlauf.length, 2);
    assert.deepEqual(v.verlauf.map((x: any) => [x.person, x.aktiv, x.rueckgabeGrund]), [[erste, false, "Zu wenig Zeit"], [zweite, true, null]]);
    assert.ok(v.verlauf.every((x: any) => x.grund && x.regel));
    // Einzige Person gibt zurück: niemand sonst → offen
    await team(erste, "A", [], false);
    assert.equal((await api("POST", `/api/auftraege/${id}/zurueckgeben`, { grund: "Krank" }, wer(zweite))).status, 200);
    assert.equal((await zeile(id)).status, "offen");
    assert.equal((await aktive(id)).length, 0);
    assert.equal((await api("POST", `/api/auftraege/${id}/zurueckgeben`, { grund: "nochmal" }, wer(zweite))).status, 404);
  });

  test("Umhängen: Grund Pflicht, regel manuell, inaktive/unbekannte Person → 400, gleiche Person → 409, nicht zuweisbar (neu) → 409", async () => {
    await team(P1, "Anna");
    await team(P2, "Ben");
    await team(P3, "Cem", [], false);
    const id = await neu("Tausch w:sonstiges");
    const aktuell = (await aktive(id))[0].person_id as string;
    const ziel = aktuell === P1 ? P2 : P1;
    assert.equal((await api("POST", `/api/auftraege/${id}/umhaengen`, { person: ziel }, "verwalter")).status, 400);
    assert.equal((await api("POST", `/api/auftraege/${id}/umhaengen`, { person: ziel, grund: "" }, "verwalter")).status, 400);
    assert.equal((await api("POST", `/api/auftraege/${id}/umhaengen`, { person: P3, grund: "Cem ist inaktiv" }, "verwalter")).status, 400);
    assert.equal((await api("POST", `/api/auftraege/${id}/umhaengen`, { person: randomUUID(), grund: "unbekannt" }, "verwalter")).status, 400);
    assert.equal((await api("POST", `/api/auftraege/${id}/umhaengen`, { person: aktuell, grund: "gleich" }, "verwalter")).status, 409);
    assert.equal((await api("POST", `/api/auftraege/${id}/umhaengen`, { person: ziel, grund: "Kennt den Kunden" }, "verwalter")).status, 200);
    const z = (await aktive(id))[0];
    assert.deepEqual([z.person_id, z.regel, z.grund], [ziel, "manuell", "Kennt den Kunden"]);
    assert.equal((await sql(`SELECT count(*)::int AS n FROM auftraege.zuweisungen WHERE auftrag_id = '${id}'`))[0].n, 2);
    const roh = (await api("POST", "/api/auftraege", { titel: "Noch nicht eingestuft" })).json.id;
    assert.equal((await api("POST", `/api/auftraege/${roh}/umhaengen`, { person: P1, grund: "zu früh" }, "verwalter")).status, 409);
    // Ein offener Auftrag lässt sich von Hand vergeben
    const offen = await neu("WIRR offen");
    assert.equal((await api("POST", `/api/auftraege/${offen}/umhaengen`, { person: P1, grund: "Chef entscheidet" }, "verwalter")).status, 200);
    assert.equal((await zeile(offen)).status, "zugewiesen");
  });

  test("Abschließen: Event in der Outbox, zweites Mal 409; ungültige Übergänge → 409; fremde Person → 404", async () => {
    await team(P1, "Anna");
    await team(P2, "Ben");
    const id = await neu("Fertig w:sonstiges");
    const wem = (await aktive(id))[0].person_id as string;
    const anderer = wem === P1 ? P2 : P1;
    assert.equal((await api("POST", `/api/auftraege/${id}/abschliessen`, undefined, wer(anderer))).status, 404);
    assert.equal((await api("POST", `/api/auftraege/${id}/abschliessen`, undefined, wer(wem))).status, 200);
    assert.equal((await zeile(id)).status, "abgeschlossen");
    assert.deepEqual((await events("auftraege.abgeschlossen")).map((e) => e.daten), [{ auftrag: id, kategorie: "sonstiges" }]);
    assert.equal((await api("POST", `/api/auftraege/${id}/abschliessen`, undefined, wer(wem))).status, 409);
    assert.equal((await api("POST", `/api/auftraege/${id}/zurueckgeben`, { grund: "zu spät" }, wer(wem))).status, 409);
    assert.equal((await api("POST", `/api/auftraege/${id}/umhaengen`, { person: anderer, grund: "zu spät" }, "verwalter")).status, 409);
    assert.equal((await api("GET", "/api/auftraege/meine", undefined, wer(wem))).json.auftraege.length, 0);
    // Event und Zustandswechsel gehören zusammen: nach einem Rollback gibt es kein Event
    const roh = (await api("POST", "/api/auftraege", { titel: "Noch neu" })).json.id;
    assert.equal((await api("POST", `/api/auftraege/${roh}/abschliessen`, undefined, wer(P1))).status, 404);
    assert.equal((await events("auftraege.abgeschlossen")).length, 1);
  });

  test("Gleichzeitig: 10 parallele Zuweisungen → nie zwei aktive je Auftrag, reihum gleichmäßig", async () => {
    for (const p of [P1, P2, P3]) await team(p, `P ${p.slice(0, 2)}`);
    const ids = await Promise.all(Array.from({ length: 10 }, async (_, i) => (await api("POST", "/api/auftraege", { titel: `Parallel ${i} w:sonstiges` })).json.id as string));
    await Promise.all(ids.map((id) => einstufen(id)));
    const ja = await sql("SELECT auftrag_id, count(*)::int AS n FROM auftraege.zuweisungen WHERE aktiv GROUP BY 1");
    assert.equal(ja.length, 10);
    assert.ok(ja.every((x) => x.n === 1));
    const n = (await sql("SELECT person_id, count(*)::int AS n FROM auftraege.zuweisungen GROUP BY 1")).map((x) => x.n).sort();
    assert.deepEqual(n, [3, 3, 4]);
  });

  test("Rechte: jede Route ohne Recht 403; bearbeiten sieht fremde Aufträge nicht (404); ungültige Eingaben 400", async () => {
    await team(P1, "Anna");
    await team(P2, "Ben");
    const id = await neu("Recht w:sonstiges");
    const wem = (await aktive(id))[0].person_id as string;
    const anderer = wem === P1 ? P2 : P1;
    const alle: [string, string, unknown?][] = [
      ["GET", "/api/auftraege"], ["POST", "/api/auftraege", { titel: "x" }], ["GET", "/api/auftraege/meine"], ["GET", `/api/auftraege/${id}`], ["GET", `/api/auftraege/${id}/verlauf`],
      ["PUT", `/api/auftraege/${id}/kategorie`, { kategorie: "a" }], ["POST", `/api/auftraege/${id}/zurueckgeben`, { grund: "x" }],
      ["POST", `/api/auftraege/${id}/umhaengen`, { person: P1, grund: "x" }], ["POST", `/api/auftraege/${id}/abschliessen`],
      ["GET", "/api/auftraege/team"], ["PUT", `/api/auftraege/team/${P1}`, { name: "x", aktiv: true, qualifikationen: [] }], ["DELETE", `/api/auftraege/team/${P1}`],
    ];
    for (const [m, p, b] of alle) assert.equal((await api(m, p, b, "nix")).status, 403, `${m} ${p}`);
    // Rechte sind getrennt: verwalten ≠ regeln ≠ bearbeiten
    assert.equal((await api("GET", "/api/auftraege/team", undefined, "verwalter")).status, 403);
    assert.equal((await api("GET", "/api/auftraege", undefined, "regeln")).status, 403);
    assert.equal((await api("GET", "/api/auftraege", undefined, wer(wem))).status, 403);
    assert.equal((await api("GET", `/api/auftraege/${id}`, undefined, wer(anderer))).status, 404);
    assert.equal((await api("GET", `/api/auftraege/${id}`, undefined, wer(wem))).status, 200);
    assert.equal((await api("GET", `/api/auftraege/${id}`, undefined, wer(wem))).json.grund.length > 0, true);
    assert.equal((await api("GET", `/api/auftraege/${randomUUID()}`, undefined, wer(wem))).status, 404);
    assert.equal((await api("GET", "/api/auftraege/kein-uuid", undefined, wer(wem))).status, 404);
    assert.equal((await api("GET", "/api/auftraege/meine", undefined, wer(anderer))).json.auftraege.length, 0);

    const schlecht: [string, unknown][] = [
      ["Titel zu lang", { titel: "x".repeat(201) }], ["Titel leer", { titel: "  " }], ["Beschreibung zu lang", { titel: "a", beschreibung: "x".repeat(19001) }],
      ["bis vor von", { titel: "a", von: "2027-02-03T12:00:00+01:00", bis: "2027-02-03T08:00:00+01:00" }],
      ["bis = von", { titel: "a", von: "2027-02-03T12:00:00+01:00", bis: "2027-02-03T12:00:00+01:00" }],
      ["mehr als 62 Tage", { titel: "a", von: "2027-01-01T00:00:00+01:00", bis: "2027-03-05T00:00:00+01:00" }],
      ["nur von", { titel: "a", von: "2027-02-03T12:00:00+01:00" }], ["ohne Offset", { titel: "a", von: "2027-02-03T12:00:00", bis: "2027-02-03T13:00:00" }],
      ["unbekanntes Feld", { titel: "a", extra: 1 }],
    ];
    for (const [name, b] of schlecht) assert.equal((await api("POST", "/api/auftraege", b)).status, 400, name);
    assert.equal((await api("POST", "/api/auftraege", { titel: "a", von: "2027-01-01T00:00:00+01:00", bis: "2027-03-04T00:00:00+01:00" })).status, 201, "genau 62 Tage gehen");
    assert.equal((await api("PUT", `/api/auftraege/team/${P3}`, { name: "x", aktiv: true, qualifikationen: ["Gross!"] }, "regeln")).status, 400);
    assert.equal((await api("PUT", `/api/auftraege/team/${P3}`, { name: "x", aktiv: true, qualifikationen: ["a", "a"] }, "regeln")).status, 400);
    assert.equal((await api("PUT", `/api/auftraege/team/${P3}`, { name: "x", aktiv: true, qualifikationen: Array.from({ length: 21 }, (_, i) => `q${i}`) }, "regeln")).status, 400);
    assert.equal((await api("PUT", `/api/auftraege/team/${P3}`, { name: "", aktiv: true, qualifikationen: [] }, "regeln")).status, 400);
    assert.equal((await api("PUT", "/api/auftraege/team/kein-uuid", { name: "x", aktiv: true, qualifikationen: [] }, "regeln")).status, 404);
    assert.equal((await api("GET", "/api/auftraege?status=quatsch")).status, 400);
    assert.equal((await api("GET", "/api/auftraege?vor=gestern")).status, 400);
    const sqlText = "'; DROP TABLE auftraege.auftraege; --";
    assert.equal((await api("POST", "/api/auftraege", { titel: sqlText })).status, 201);
    assert.ok((await zeile(id)));
  });

  test("Liste: Filter nach Status, neueste zuerst, Blättern mit Cursor, Zuweisung mit Grund", async () => {
    await team(P1, "Anna");
    for (let i = 0; i < 53; i++) await api("POST", "/api/auftraege", { titel: `Nr ${i}` });
    const s1 = (await api("GET", "/api/auftraege")).json;
    assert.equal(s1.auftraege.length, 50);
    assert.ok(s1.weiter);
    assert.equal(s1.auftraege[0].titel, "Nr 52");
    const s2 = (await api("GET", `/api/auftraege?vor=${encodeURIComponent(s1.weiter)}`)).json;
    assert.deepEqual(s2.auftraege.map((x: any) => x.titel), ["Nr 2", "Nr 1", "Nr 0"]);
    assert.equal(s2.weiter, null);
    await einstufen(s2.auftraege[0].id);
    const z = (await api("GET", "/api/auftraege?status=zugewiesen")).json.auftraege;
    assert.equal(z.length, 1);
    assert.equal(z[0].zuweisung.name, "Anna");
    assert.ok(z[0].zuweisung.grund);
  });

  test("DSGVO: export liefert Person, Qualifikationen, Zuweisungen; loeschen und konto.geloescht (doppelt) entfernen alles, aktive Aufträge werden offen und neu verteilt", async () => {
    await team(P1, "Anna", ["elektro"]);
    await team(P2, "Ben", ["elektro"]);
    const id = await neu("Export w:leitung", { beschreibung: "intern" });
    const wem = (await aktive(id))[0].person_id as string;
    const anderer = wem === P1 ? P2 : P1;
    const ex: any = await auftraege.export!(wem, ctx);
    assert.equal(ex.person.name, wem === P1 ? "Anna" : "Ben");
    assert.deepEqual(ex.qualifikationen, ["elektro"]);
    assert.equal(ex.zuweisungen.length, 1);
    assert.equal(ex.zuweisungen[0].auftrag, id);
    assert.equal(ex.zuweisungen[0].titel, "Export w:leitung");
    assert.ok(ex.zuweisungen[0].grund);
    assert.deepEqual(Object.keys((await auftraege.export!(randomUUID(), ctx)) as object).sort(), ["person", "qualifikationen", "zuweisungen"]);

    const h = auftraege.events!.hoert!["konto.geloescht"]!;
    await h({ id: wem }, ctx);
    await h({ id: wem }, ctx);
    await auftraege.loeschen!(wem, ctx);
    for (const t2 of ["personen", "qualifikationen", "zuweisungen"]) {
      assert.equal((await sql(`SELECT count(*)::int AS n FROM auftraege.${t2} WHERE person_id = '${wem}'`))[0].n, 0, t2);
    }
    assert.equal((await zeile(id)).status, "zugewiesen");
    const neuZ = (await aktive(id))[0];
    assert.equal(neuZ.person_id, anderer, "neu verteilt");
    assert.ok(neuZ.grund);
    await assert.rejects(h({ id: "kein-uuid" }, ctx));

    // Austritt über die Team-Route: ohne weitere Person wird der Auftrag offen
    assert.equal((await api("DELETE", `/api/auftraege/team/${anderer}`, undefined, "regeln")).status, 200);
    assert.equal((await zeile(id)).status, "offen");
    assert.equal((await api("DELETE", `/api/auftraege/team/${anderer}`, undefined, "regeln")).status, 404);
  });

  test("Aufräumen: ohne aufbewahrungTage wird nichts gelöscht; mit Frist nur abgeschlossene, ältere Aufträge samt Zuweisungen", async () => {
    await team(P1, "Anna");
    const alt = await neu("Alt abgeschlossen w:sonstiges");
    const neuer = await neu("Neu abgeschlossen w:sonstiges");
    const offen = await neu("Alt offen w:sonstiges");
    for (const i of [alt, neuer]) await api("POST", `/api/auftraege/${i}/abschliessen`, undefined, "p1");
    await sql(`UPDATE auftraege.auftraege SET erstellt = now() - interval '100 days' WHERE id IN ('${alt}', '${offen}')`);
    await job("aufraeumen");
    assert.equal((await sql("SELECT count(*)::int AS n FROM auftraege.auftraege"))[0].n, 3);
    const mitFrist = { ...ctx, config: { ...ctx.config, aufbewahrungTage: 30 } };
    await auftraege.jobs!.aufraeumen!.handler({}, mitFrist);
    assert.deepEqual((await sql("SELECT id FROM auftraege.auftraege ORDER BY titel")).map((x) => x.id).sort(), [neuer, offen].sort());
    assert.equal((await sql(`SELECT count(*)::int AS n FROM auftraege.zuweisungen WHERE auftrag_id = '${alt}'`))[0].n, 0);
  });

  test("Jede Zuweisung hat einen Grund: nach allen Wegen nicht leer, regel gesetzt; die DB lehnt einen leeren Grund ab", async () => {
    await team(P1, "Anna");
    await team(P2, "Ben");
    const a = await neu("Weg 1 w:sonstiges");
    const b = await neu("Weg 2 w:sonstiges");
    await api("POST", `/api/auftraege/${a}/zurueckgeben`, { grund: "Nein" }, wer((await aktive(a))[0].person_id));
    await api("POST", `/api/auftraege/${b}/umhaengen`, { person: P1, grund: "Weil" }, "verwalter");
    await api("PUT", `/api/auftraege/team/${P3}`, { name: "Cem", aktiv: true, qualifikationen: ["dach"] }, "regeln");
    const c = await neu("Weg 3 w:dach");
    await auftraege.loeschen!(P3, ctx);
    assert.equal((await zeile(c)).status, "offen");
    await team(P4, "Dora", ["dach"]);
    await job("engpass"); // Engpass-Nachlauf
    assert.equal((await aktive(c))[0].person_id, P4);
    const z = await sql("SELECT regel, grund FROM auftraege.zuweisungen");
    assert.ok(z.length >= 5);
    assert.ok(z.every((x) => x.grund.trim().length > 0 && x.regel), JSON.stringify(z));
    await assert.rejects(sql(`INSERT INTO auftraege.zuweisungen (auftrag_id, person_id, regel, grund) VALUES ('${a}', '${P3}', 'reihum', '  ')`));
    await assert.rejects(sql(`INSERT INTO auftraege.zuweisungen (auftrag_id, person_id, regel, grund) VALUES ('${a}', '${P3}', 'reihum', NULL)`));
    await assert.rejects(sql(`INSERT INTO auftraege.zuweisungen (auftrag_id, person_id, regel, grund) VALUES ('${a}', '${P3}', 'zufall', 'x')`));
    // Höchstens eine aktive Zuweisung je Auftrag
    await assert.rejects(sql(`INSERT INTO auftraege.zuweisungen (auftrag_id, person_id, regel, grund) VALUES ('${b}', '${P3}', 'reihum', 'doppelt')`));
  });

  test("Audit, Events und Log enthalten keine Auftragstexte und keine Rückgabegründe", async () => {
    await team(P1, "Anna");
    await team(P2, "Ben");
    const id = await neu("GEHEIMTITEL w:sonstiges", { beschreibung: "GEHEIMBESCHREIBUNG" });
    await api("POST", `/api/auftraege/${id}/zurueckgeben`, { grund: "GEHEIMGRUND" }, wer((await aktive(id))[0].person_id));
    await api("POST", `/api/auftraege/${id}/umhaengen`, { person: P1, grund: "GEHEIMTAUSCH" }, "verwalter");
    await api("PUT", `/api/auftraege/${id}/kategorie`, { kategorie: "sonstiges" });
    await api("POST", `/api/auftraege/${id}/abschliessen`, undefined, "p1");
    const dump = [
      ...(await sql("SELECT row_to_json(x)::text AS j FROM kernel.audit x")).map((r) => r.j),
      ...(await sql("SELECT row_to_json(x)::text AS j FROM kernel.outbox x")).map((r) => r.j),
      ...logs,
    ].join("\n");
    assert.ok(!/GEHEIM/.test(dump));
    assert.ok((await sql("SELECT 1 FROM kernel.audit WHERE modul = 'auftraege'")).length >= 5);
  });
});
