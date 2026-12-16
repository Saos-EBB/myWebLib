import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, ladeKernel, modulImporte, PortFehler, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { z } from "zod";
import automation, { AutomationConfig, satzFuerId } from "./index";
import { korrigiere } from "./labels";

/*
 * Akzeptanztests (docs/kernel/module/automation.md, Plan N-automation). llm und kontakt sind Test-Module mit denselben Ports
 * wie die echten (llm.einstufen/erzeugen, kontakt.anfrage_lesen); so steuert der Test die Modellantworten und zählt Aufrufe.
 */

const DB = "automation_test";
const KATEGORIEN = [
  { name: "rechnung", aktion: "rechnung_pruefen" },
  { name: "spam" },
  { name: "anfrage", prompt: "Antworte höflich und kurz." },
  { name: "sonstiges" },
];
const SHA = (t: string) => createHash("sha256").update(t).digest("hex");

// ---- Test-Modul llm ----------------------------------------------------------------------------------------------
/**
 * Antwortlogik des Test-Modells (Text = [Kontext + "\n\n"] + Fall):
 *  - "WIRR" im Text → keine gültige Antwort (wirft)
 *  - Kontext "k-gut" → immer richtig, "k-schlecht" → immer falsch
 *  - sonst (ohne Kontext oder "k-gleich"): richtig nur bei geraden Fällen "#n", sonst falsch
 *  - richtig = das Wort nach "w:" im Fall, sonst "sonstiges"
 */
const llmLog: { art: "einstufen" | "erzeugen"; text: string }[] = [];
function modellUrteil(text: string, labels: string[]): string {
  if (text.includes("WIRR")) throw new Error("keine gültige Kategorie");
  const wahr = /w:([a-z_]+)/.exec(text)?.[1] ?? "sonstiges";
  const falsch = labels.find((l) => l !== wahr)!;
  const n = Number(/#(\d+)/.exec(text)?.[1] ?? 0);
  if (text.includes("k-gut")) return wahr;
  if (text.includes("k-schlecht")) return falsch;
  return n % 2 === 0 ? wahr : falsch;
}
const llm = defineModul({
  name: "llm", version: "0.1.0", zweck: "Test-Ersatz für llm.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  ports: {
    einstufen: {
      ein: z.object({ text: z.string(), labels: z.array(z.string()) }).strict(),
      aus: z.object({ label: z.string(), ausCache: z.boolean() }).strict(),
      fn: async ({ text, labels }: { text: string; labels: string[] }) => {
        llmLog.push({ art: "einstufen", text });
        return { label: modellUrteil(text, labels), ausCache: false };
      },
    },
    erzeugen: {
      ein: z.object({ nachrichten: z.array(z.object({ rolle: z.string(), text: z.string() })), maxTokens: z.number().optional() }).strict(),
      aus: z.object({ text: z.string() }).strict(),
      fn: async ({ nachrichten }: { nachrichten: { rolle: string; text: string }[] }) => {
        llmLog.push({ art: "erzeugen", text: nachrichten.map((n) => `${n.rolle}:${n.text}`).join("|") });
        return { text: `Entwurf zu: ${nachrichten.at(-1)!.text}` };
      },
    },
  },
});

// ---- Test-Modul kontakt ------------------------------------------------------------------------------------------
const anfragen = new Map<string, string>();
const kontakt = defineModul({
  name: "kontakt", version: "0.1.0", zweck: "Test-Ersatz für kontakt.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "kontakt.anfrage_eingegangen": z.object({ id: z.uuid() }).strict() } },
  ports: { anfrage_lesen: {
    ein: z.object({ id: z.uuid() }).strict(),
    aus: z.object({ nachricht: z.string() }).strict().nullable(),
    fn: async ({ id }: { id: string }) => (anfragen.has(id) ? { nachricht: anfragen.get(id)! } : null),
  } },
});

const portNutzer = defineModul({
  name: "portnutzer", version: "0.1.0", zweck: "Test-Nutzer der automation-Ports.", braucht: [], nutzt: ["automation"], rechte: [], routen: () => [], migrationen: [], ui: {},
  daten: "keine", smoke: async () => {},
});

const NUTZER: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
  chef: { id: "9c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["automation.regeln", "automation.korrigieren"]) },
  regeln: { id: "2c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["automation.regeln"]) },
  korrigierer: { id: "3c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["automation.korrigieren"]) },
  nix: { id: "4c8f5c1e-1111-4222-8333-444455556666", rechte: new Set() },
};

const laden = (config: unknown) =>
  ladeKernel({ manifeste: [automation, llm], tenant: { module: { automation: config, llm: {} } }, env: {}, log: () => {} });

describe("automation ohne DB", () => {
  test("Manifest gültig, kein Import aus anderen Modulen, Rechte und Ports wie in der Spec", () => {
    assert.deepEqual(pruefeManifest(automation), []);
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
    assert.deepEqual(automation.braucht, ["llm"]);
    assert.deepEqual(automation.nutzt, ["kontakt"]);
    assert.deepEqual([...automation.rechte].sort(), ["automation.korrigieren", "automation.regeln"]);
    assert.deepEqual(Object.keys(automation.ports!).sort(), ["ausloesen", "korrigieren"]);
    assert.deepEqual(Object.keys(automation.events!.sendet!).sort(), ["automation.aktion", "automation.eingestuft"]);
    assert.deepEqual(Object.keys(automation.events!.hoert!), ["kontakt.anfrage_eingegangen"]);
    assert.deepEqual(Object.keys(automation.jobs!).sort(), ["aufraeumen", "bench"]);
  });

  test("Config: Kategorien Pflicht (2 bis 26, eindeutig, Namensregel), Standardwerte, Saos-Werte bleiben null", () => {
    const ok = AutomationConfig.parse({ kategorien: KATEGORIEN });
    assert.equal(ok.pruefJeder, null);
    assert.equal(AutomationConfig.parse({ kategorien: KATEGORIEN, pruefJeder: null }).pruefJeder, null);
    assert.equal(AutomationConfig.parse({ kategorien: KATEGORIEN, pruefJeder: 1000 }).pruefJeder, 1000);
    assert.equal(AutomationConfig.safeParse({ kategorien: KATEGORIEN, pruefJeder: 1001 }).success, false);
    assert.equal(ok.laeufeTage, 90);
    assert.equal(ok.labelsTage, null);
    const schlecht: unknown[] = [
      {}, { kategorien: [{ name: "a" }] }, { kategorien: [{ name: "Gross" }, { name: "b" }] }, { kategorien: [{ name: "a" }, { name: "a" }] },
      { kategorien: KATEGORIEN, pruefJeder: 1 }, { kategorien: KATEGORIEN, laeufeTage: 0 }, { kategorien: KATEGORIEN, labelsTage: 0 },
      { kategorien: KATEGORIEN, extra: 1 }, { kategorien: [{ name: "a", prompt: "x".repeat(4001) }, { name: "b" }] },
      { kategorien: Array.from({ length: 27 }, (_, i) => ({ name: `k${String.fromCharCode(97 + (i % 26))}${i}` })) },
    ];
    for (const c of schlecht) assert.equal(AutomationConfig.safeParse(c).success, false, JSON.stringify(c)?.slice(0, 80));
  });

  test("Kernel lädt automation nur mit llm und gültiger Config", async () => {
    await assert.rejects(ladeKernel({ manifeste: [automation], tenant: { module: { automation: { kategorien: KATEGORIEN } } }, env: {}, log: () => {} }), /llm/);
    await assert.rejects(laden({}), /automation/);
    const k = await laden({ kategorien: KATEGORIEN });
    const ctx = k.module.find((m) => m.manifest.name === "automation")!.kontext;
    await automation.smoke(ctx as never);
    await k.stoppen();
  });

  test("Ohne pruefJeder (null) kommt nie ein Label ins Prüfset", () => {
    for (let i = 0; i < 200; i++) assert.equal(satzFuerId(randomUUID(), null), "beispiel");
  });

  test("Satz hängt nur an der ID: erstes Byte von SHA-256(id) mod pruefJeder", () => {
    for (let i = 0; i < 200; i++) {
      const id = randomUUID();
      const erwartet = createHash("sha256").update(id).digest()[0]! % 5 === 0 ? "pruefung" : "beispiel";
      assert.equal(satzFuerId(id, 5), erwartet);
      assert.equal(satzFuerId(id, 5), satzFuerId(id, 5));
    }
    const anteil = Array.from({ length: 2000 }, () => satzFuerId(randomUUID(), 5)).filter((s) => s === "pruefung").length;
    assert.ok(anteil > 250 && anteil < 550, `Anteil Prüfset ${anteil}/2000`);
  });
});

describe("automation gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis = "";
  let ctx: ModulKontext<AutomationConfig>;
  let ports: Record<string, Record<string, (e: unknown) => Promise<any>>>;

  before(async () => {
    t = await testDb(DB, ["automation", "llm", "kontakt", "portnutzer"]);
    k = await ladeKernel({
      manifeste: [automation, llm, kontakt, portNutzer], db: t.db, queue: false, env: {}, log: () => {},
      tenant: { module: { automation: { kategorien: KATEGORIEN }, llm: {}, kontakt: {}, portnutzer: {} } },
    });
    ctx = k.module.find((m) => m.manifest.name === "automation")!.kontext as ModulKontext<AutomationConfig>;
    ports = (k.module.find((m) => m.manifest.name === "portnutzer")!.kontext as any).ports;
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => NUTZER[String(req.headers["x-test"])] ?? null });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const api = async (methode: string, pfad: string, body?: unknown, wer = "chef") => {
    const r = await fetch(`${basis}/api/automation${pfad}`, {
      method: methode, headers: { "x-test": wer, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const sql = async (s: string) => (await admin(s, DB)).rows;
  const ausloesen = (ein: unknown) => ports.automation!.ausloesen!(ein);
  const aufrufe = () => llmLog.filter((l) => l.art === "einstufen").length;
  const events = async () => sql("SELECT name, daten FROM kernel.outbox WHERE name LIKE 'automation.%' ORDER BY id");

  test("Manifest und smoke im Kernel grün; Tabellen nur im Schema automation", async () => {
    assert.equal((await k.smoke()).ok, true);
    const tabellen = await sql("SELECT table_schema, table_name FROM information_schema.tables WHERE table_name IN ('regeln','laeufe','labels','prompt_versionen') ORDER BY 2");
    assert.deepEqual(tabellen.map((r) => `${r.table_schema}.${r.table_name}`), ["automation.labels", "automation.laeufe", "automation.prompt_versionen", "automation.regeln"]);
    assert.equal((await sql("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'automation'"))[0].n, 4);
  });

  test("Regel passt: Kategorie ohne Modellaufruf, Events eingestuft + aktion (Kategorie mit Aktion)", async () => {
    const put = await api("PUT", "/regeln", { regeln: [
      { muster: "rechnung\\s+nr\\.?\\s*\\d+", kategorie: "rechnung" },
      { muster: "gewinn", kategorie: "spam", grossKlein: false },
      { muster: "NurGross", kategorie: "sonstiges", grossKlein: true },
      { muster: "aus", kategorie: "spam", aktiv: false },
    ] });
    assert.equal(put.status, 200);
    const vorher = aufrufe();
    const r = await ausloesen({ quelle: "mail-eingang", ref: "m-1", text: "Ihre Rechnung Nr. 4711 ist fällig" });
    assert.deepEqual({ ...r, lauf: undefined }, { lauf: undefined, kategorie: "rechnung", verfahren: "regel", entwurf: null });
    assert.equal(aufrufe(), vorher, "kein Modellaufruf");
    const r2 = await ausloesen({ quelle: "mail-eingang", ref: "m-2", text: "GEWINN gewonnen" });
    assert.equal(r2.kategorie, "spam");
    assert.equal((await ausloesen({ quelle: "mail-eingang", ref: "m-3", text: "nurgross #0" })).verfahren, "modell", "gross_klein = true beachtet Schreibweise");
    assert.equal((await ausloesen({ quelle: "mail-eingang", ref: "m-4", text: "NurGross" })).kategorie, "sonstiges");
    assert.equal((await ausloesen({ quelle: "mail-eingang", ref: "m-5", text: "etwas aus Wien #0" })).verfahren, "modell", "inaktive Regel greift nicht");

    const ev = (await events()).filter((e) => e.daten.ref === "m-1");
    assert.deepEqual(ev.map((e) => e.name), ["automation.eingestuft", "automation.aktion"]);
    assert.deepEqual(ev[0].daten, { lauf: r.lauf, quelle: "mail-eingang", ref: "m-1", kategorie: "rechnung", verfahren: "regel" });
    assert.deepEqual(ev[1].daten, { lauf: r.lauf, quelle: "mail-eingang", ref: "m-1", kategorie: "rechnung", aktion: "rechnung_pruefen" });
    const ohneAktion = (await events()).filter((e) => e.daten.ref === "m-2");
    assert.deepEqual(ohneAktion.map((e) => e.name), ["automation.eingestuft"]);
    const lauf = (await sql(`SELECT verfahren, regel_id FROM automation.laeufe WHERE id = '${r.lauf}'`))[0];
    assert.equal(lauf.verfahren, "regel");
    assert.ok(lauf.regel_id);
  });

  test("Keine Regel: Modell liefert Kategorie; unklare Antwort → Lauf 'fehler', kein Event", async () => {
    await api("PUT", "/regeln", { regeln: [] });
    const vorher = (await events()).length;
    const r = await ausloesen({ quelle: "mail-eingang", ref: "m-10", text: "Hallo w:anfrage #0" });
    assert.equal(r.kategorie, "anfrage");
    assert.equal(r.verfahren, "modell");
    assert.equal((await events()).length, vorher + 1);
    const f = await ausloesen({ quelle: "mail-eingang", ref: "m-11", text: "WIRR" });
    assert.equal(f.kategorie, null);
    assert.equal(f.verfahren, "fehler");
    assert.equal(f.entwurf, null);
    assert.equal((await events()).length, vorher + 1, "kein Event bei Fehler");
    const z = (await sql(`SELECT kategorie, verfahren FROM automation.laeufe WHERE id = '${f.lauf}'`))[0];
    assert.deepEqual(z, { kategorie: null, verfahren: "fehler" });
  });

  test("Gleiches (quelle, ref) zweimal: ein Lauf, ein Modellaufruf; Hörer kontakt doppelt zugestellt: ein Lauf", async () => {
    const vorher = aufrufe();
    const a = await ausloesen({ quelle: "web", ref: "x-1", text: "w:spam #0" });
    const b = await ausloesen({ quelle: "web", ref: "x-1", text: "w:spam #0" });
    assert.equal(a.lauf, b.lauf);
    assert.equal(aufrufe(), vorher + 1);
    assert.equal((await sql("SELECT count(*)::int AS n FROM automation.laeufe WHERE quelle = 'web' AND ref = 'x-1'"))[0].n, 1);
    assert.equal(b.entwurf, null);

    const id = randomUUID();
    anfragen.set(id, "Ich hätte gern ein Angebot w:anfrage #0");
    const h = automation.events!.hoert!["kontakt.anfrage_eingegangen"]!;
    const v2 = aufrufe();
    await h({ id }, ctx);
    await h({ id }, ctx);
    assert.equal((await sql(`SELECT count(*)::int AS n FROM automation.laeufe WHERE quelle = 'kontakt' AND ref = '${id}'`))[0].n, 1);
    assert.equal(aufrufe(), v2 + 1);
    assert.equal((await sql(`SELECT kategorie FROM automation.laeufe WHERE quelle = 'kontakt' AND ref = '${id}'`))[0].kategorie, "anfrage");
  });

  test("Hörer kontakt: ohne aktives kontakt oder bei unbekannter ID kein Lauf und kein Fehler", async () => {
    const h = automation.events!.hoert!["kontakt.anfrage_eingegangen"]!;
    const vorher = (await sql("SELECT count(*)::int AS n FROM automation.laeufe"))[0].n;
    await h({ id: randomUUID() }, ctx);
    const id = randomUUID();
    anfragen.set(id, "w:spam #0");
    await h({ id }, { ...ctx, ports: { llm: ctx.ports.llm! } } as never);
    assert.equal((await sql("SELECT count(*)::int AS n FROM automation.laeufe"))[0].n, vorher);
    await assert.rejects(h({ id: "kein-uuid" }, ctx));
  });

  test("laeufe enthält keinen Klartext: feste Spalten, nur Hash; auch Audit und Events ohne Text", async () => {
    const text = "GEHEIMTEXT Frau Muster w:spam #0";
    const r = await ausloesen({ quelle: "web", ref: "x-geheim", text });
    const spalten = (await sql("SELECT column_name FROM information_schema.columns WHERE table_schema = 'automation' AND table_name = 'laeufe' ORDER BY 1")).map((x) => x.column_name);
    assert.deepEqual(spalten, ["erstellt", "id", "kategorie", "korrigiert", "prompt_id", "quelle", "ref", "regel_id", "text_sha256", "verfahren"]);
    const z = (await sql(`SELECT row_to_json(l)::text AS j, text_sha256 FROM automation.laeufe l WHERE id = '${r.lauf}'`))[0];
    assert.equal(z.text_sha256, SHA(text));
    assert.ok(!/GEHEIM|Muster/.test(z.j));
    for (const tabelle of ["kernel.audit", "kernel.outbox"]) {
      const dump = (await sql(`SELECT row_to_json(x)::text AS j FROM ${tabelle} x`)).map((y) => y.j).join("\n");
      assert.ok(!/GEHEIMTEXT/.test(dump), tabelle);
    }
  });

  test("Nie auf eigenen Urteilen lernen: 10 Läufe ohne Korrektur → 0 Labels", async () => {
    const vorher = (await sql("SELECT count(*)::int AS n FROM automation.labels"))[0].n;
    for (let i = 0; i < 10; i++) await ausloesen({ quelle: "web", ref: `lauf-${i}`, text: `w:rechnung #${i}` });
    assert.equal((await sql("SELECT count(*)::int AS n FROM automation.labels"))[0].n, vorher);
    assert.equal((await sql("SELECT count(*)::int AS n FROM automation.labels"))[0].n, 0);
  });

  test("Korrektur: falscher Text → 409 ohne Label; richtiger Text → Label, korrigiert = true; erneut korrigieren ersetzt die Kategorie", async () => {
    const text = "Bitte w:rechnung #1 prüfen";
    const r = await ausloesen({ quelle: "web", ref: "kor-1", text });
    const falsch = await api("POST", "/korrektur", { lauf: r.lauf, kategorie: "rechnung", text: text + " anders" });
    assert.equal(falsch.status, 409);
    assert.equal((await sql("SELECT count(*)::int AS n FROM automation.labels"))[0].n, 0);
    assert.equal((await sql(`SELECT korrigiert FROM automation.laeufe WHERE id = '${r.lauf}'`))[0].korrigiert, false);

    const ok = await api("POST", "/korrektur", { lauf: r.lauf, kategorie: "rechnung", text });
    assert.equal(ok.status, 200);
    const l = await sql("SELECT lauf_id, text, kategorie, satz FROM automation.labels");
    assert.equal(l.length, 1);
    assert.deepEqual({ ...l[0], satz: undefined }, { lauf_id: r.lauf, text, kategorie: "rechnung", satz: undefined });
    assert.equal((await sql(`SELECT korrigiert FROM automation.laeufe WHERE id = '${r.lauf}'`))[0].korrigiert, true);

    assert.equal((await api("POST", "/korrektur", { lauf: r.lauf, kategorie: "spam", text })).status, 200);
    const l2 = await sql("SELECT kategorie, satz FROM automation.labels");
    assert.deepEqual(l2.map((x) => x.kategorie), ["spam"]);
    assert.equal(l2[0].satz, l[0].satz, "Satz bleibt");
    const audit = await sql("SELECT aktion, details FROM kernel.audit WHERE modul = 'automation' AND aktion = 'korrigiert' ORDER BY id");
    assert.equal(audit.length, 2);
    assert.ok(!JSON.stringify(audit).includes("prüfen"), "kein Text im Audit");
  });

  test("Korrektur: unbekannter Lauf 404, unbekannte Kategorie 400, Text fehlt: bei kontakt über den Port, sonst 400; Port korrigieren", async () => {
    assert.equal((await api("POST", "/korrektur", { lauf: randomUUID(), kategorie: "spam", text: "x" })).status, 404);
    const r = await ausloesen({ quelle: "web", ref: "kor-2", text: "w:spam #3" });
    assert.equal((await api("POST", "/korrektur", { lauf: r.lauf, kategorie: "gibtsnicht", text: "w:spam #3" })).status, 400);
    assert.equal((await api("POST", "/korrektur", { lauf: r.lauf, kategorie: "spam" })).status, 400, "ohne Text und nicht kontakt");

    const id = randomUUID();
    const nachricht = "Rückruf bitte w:anfrage #5";
    anfragen.set(id, nachricht);
    await automation.events!.hoert!["kontakt.anfrage_eingegangen"]!({ id }, ctx);
    const lauf = (await sql(`SELECT id FROM automation.laeufe WHERE quelle = 'kontakt' AND ref = '${id}'`))[0].id;
    const k = await api("POST", "/korrektur", { lauf, kategorie: "anfrage" });
    assert.equal(k.status, 200);
    assert.equal((await sql(`SELECT text FROM automation.labels WHERE lauf_id = '${lauf}'`))[0].text, nachricht);

    const p = await ports.automation!.korrigieren!({ lauf: r.lauf, kategorie: "spam", text: "w:spam #3" });
    assert.ok(z.uuid().safeParse(p.label).success);
    await assert.rejects(ports.automation!.korrigieren!({ lauf: r.lauf, kategorie: "spam", text: "anderer Text" }), (e: { status?: number }) => e.status === 409);
    await assert.rejects(ports.automation!.korrigieren!({ lauf: "x", kategorie: "spam", text: "t" }), PortFehler);
  });

  test("Prüfset nie als Beispiel: satz nur aus der ID, UPDATE von satz wirft, Beispiel-Abfrage liefert nie 'pruefung'", async () => {
    await sql("DELETE FROM automation.labels");
    const erwartet: Record<string, string> = {};
    for (let i = 0; i < 30; i++) {
      const r = await ausloesen({ quelle: "web", ref: `satz-${i}`, text: `w:spam #${i}` });
      assert.equal((await api("POST", "/korrektur", { lauf: r.lauf, kategorie: "spam", text: `w:spam #${i}` })).status, 200);
    }
    const labels = await sql("SELECT id, satz FROM automation.labels");
    assert.equal(labels.length, 30);
    for (const l of labels) {
      assert.equal(l.satz, satzFuerId(l.id, ctx.config.pruefJeder));
      erwartet[l.id] = l.satz;
    }
    assert.ok(labels.some((l) => l.satz === "beispiel"));
    await assert.rejects(admin(`UPDATE automation.labels SET satz = CASE WHEN satz = 'beispiel' THEN 'pruefung' ELSE 'beispiel' END WHERE id = '${labels[0].id}'`, DB), /fest/);
    // anderes Feld ändern geht, satz bleibt
    await admin(`UPDATE automation.labels SET kategorie = 'anfrage' WHERE id = '${labels[0].id}'`, DB);
    assert.equal((await sql(`SELECT satz FROM automation.labels WHERE id = '${labels[0].id}'`))[0].satz, labels[0].satz);

    await admin("INSERT INTO automation.labels (text, kategorie, satz) VALUES ('nur Prüfung', 'spam', 'pruefung')", DB);
    const b = await api("GET", "/beispiele");
    assert.equal(b.status, 200);
    assert.ok(b.json.beispiele.length > 0);
    for (const x of b.json.beispiele) assert.equal(erwartet[x.id] ?? "beispiel", "beispiel");
    assert.ok(!b.json.beispiele.some((x: { text: string }) => x.text === "nur Prüfung"));
    const nurP = await api("GET", "/labels?satz=pruefung");
    assert.ok(nurP.json.labels.every((x: { satz: string }) => x.satz === "pruefung"));
    assert.equal((await api("GET", "/labels?satz=quatsch")).status, 400);
  });

  test("Label löschen (Personendaten): nur mit Recht, 404 bei unbekannt, Audit ohne Text", async () => {
    const [l] = await sql("SELECT id FROM automation.labels LIMIT 1");
    assert.equal((await api("DELETE", `/labels/${l.id}`, undefined, "regeln")).status, 403);
    assert.equal((await api("DELETE", `/labels/${l.id}`)).status, 200);
    assert.equal((await api("DELETE", `/labels/${l.id}`)).status, 404);
    assert.equal((await api("DELETE", "/labels/kein-uuid")).status, 400);
  });

  describe("Nacht-Bench", () => {
    const pruef = async (n: number) => {
      await sql("DELETE FROM automation.labels");
      for (let i = 0; i < n; i++) {
        await admin("INSERT INTO automation.labels (text, kategorie, satz) VALUES ($$w:rechnung #" + i + "$$, 'rechnung', 'pruefung')", DB);
      }
      await admin("INSERT INTO automation.labels (text, kategorie, satz) VALUES ('w:spam #1 Beispiel', 'spam', 'beispiel')", DB);
    };
    const kandidat = async (kontext: string) => {
      const r = await api("POST", "/prompts", { kontext });
      assert.equal(r.status, 201);
      return r.json.id as string;
    };
    const stand = async () => Object.fromEntries((await sql("SELECT id, status, treffer, geprueft FROM automation.prompt_versionen")).map((r) => [r.id, r]));
    const bench = () => automation.jobs!.bench!.handler({}, ctx);

    test("ohne Prüfset oder ohne Kandidat passiert nichts", async () => {
      await sql("DELETE FROM automation.prompt_versionen");
      await sql("DELETE FROM automation.labels");
      const id = await kandidat("k-gut");
      const v = aufrufe();
      await bench();
      assert.equal(aufrufe(), v, "kein Prüfset: kein Modellaufruf");
      assert.equal((await stand())[id].status, "kandidat");
      await pruef(6);
      await sql("DELETE FROM automation.prompt_versionen");
      const v2 = aufrufe();
      await bench();
      assert.equal(aufrufe(), v2);
      assert.equal((await sql("SELECT count(*)::int AS n FROM automation.prompt_versionen"))[0].n, 0);
    });

    test("Kandidat schlechter → abgelehnt, aktive bleibt; Gleichstand → abgelehnt", async () => {
      await sql("DELETE FROM automation.prompt_versionen");
      await pruef(6);
      await sql("INSERT INTO automation.prompt_versionen (id, kontext, status) VALUES ('11111111-1111-4111-8111-111111111111', 'k-gleich', 'aktiv')");
      const schlecht = await kandidat("k-schlecht");
      await bench();
      let s = await stand();
      assert.equal(s[schlecht].status, "abgelehnt");
      assert.equal(s["11111111-1111-4111-8111-111111111111"].status, "aktiv");
      assert.equal(s[schlecht].geprueft, 6);
      assert.equal(s[schlecht].treffer, 0);
      assert.equal(s["11111111-1111-4111-8111-111111111111"].treffer, 3);
      const gleich = await kandidat("k-gleich nochmal");
      await bench();
      s = await stand();
      assert.equal(s[gleich].status, "abgelehnt", "Gleichstand reicht nicht");
      assert.equal(s["11111111-1111-4111-8111-111111111111"].status, "aktiv");
    });

    test("Kandidat strikt besser → aktiv, alte → abgeloest; ohne aktive Version zählt die Grundlinie (nur Text)", async () => {
      await sql("DELETE FROM automation.prompt_versionen");
      await pruef(6);
      const erste = await kandidat("k-gut");
      await bench();
      let s = await stand();
      assert.equal(s[erste].status, "aktiv");
      assert.equal(s[erste].treffer, 6);
      const zweite = await kandidat("k-schlecht");
      await bench();
      s = await stand();
      assert.equal(s[zweite].status, "abgelehnt");
      assert.equal(s[erste].status, "aktiv");
      // Aktive Version wird beim Einstufen genutzt (Kontext vor dem Text), Lauf merkt sich die Version
      const r = await ausloesen({ quelle: "web", ref: "mit-prompt", text: "w:spam #1" });
      assert.equal(r.kategorie, "spam", "k-gut: richtig trotz ungerader Nummer");
      assert.equal(llmLog.at(-1)!.text, "k-gut\n\nw:spam #1");
      assert.equal((await sql(`SELECT prompt_id FROM automation.laeufe WHERE id = '${r.lauf}'`))[0].prompt_id, erste);
    });

    test("nur ein offener Kandidat (409); Kontext 1 bis 4000 Zeichen; Recht automation.regeln", async () => {
      await sql("DELETE FROM automation.prompt_versionen");
      await kandidat("noch einer");
      assert.equal((await api("POST", "/prompts", { kontext: "zweiter" })).status, 409);
      await sql("DELETE FROM automation.prompt_versionen");
      assert.equal((await api("POST", "/prompts", { kontext: "" })).status, 400);
      assert.equal((await api("POST", "/prompts", { kontext: "x".repeat(4001) })).status, 400);
      assert.equal((await api("POST", "/prompts", { kontext: "ok" }, "korrigierer")).status, 403);
    });

    test("Fehler des Modells mitten im Bench: Job wirft, keine halbe Entscheidung", async () => {
      await sql("DELETE FROM automation.prompt_versionen");
      await pruef(2);
      await admin("INSERT INTO automation.labels (text, kategorie, satz) VALUES ('WIRR', 'spam', 'pruefung')", DB);
      const id = await kandidat("k-gut");
      await assert.rejects(bench());
      assert.equal((await stand())[id].status, "kandidat");
    });
  });

  test("Erzeugen über den Port: Entwurf kommt zurück und steht in keiner Tabelle; Kategorie ohne prompt → null", async () => {
    await sql("DELETE FROM automation.prompt_versionen");
    const text = "ENTWURFSANLASS w:anfrage #0";
    const r = await ausloesen({ quelle: "mail-eingang", ref: "erz-1", text, erzeugen: true });
    assert.equal(r.kategorie, "anfrage");
    assert.equal(r.entwurf, `Entwurf zu: ${text}`);
    const erz = llmLog.at(-1)!;
    assert.equal(erz.art, "erzeugen");
    assert.equal(erz.text, `system:Antworte höflich und kurz.|nutzer:${text}`);
    for (const tabelle of ["automation.laeufe", "automation.labels", "automation.regeln", "automation.prompt_versionen", "kernel.outbox", "kernel.audit"]) {
      const dump = (await sql(`SELECT row_to_json(x)::text AS j FROM ${tabelle} x`)).map((y) => y.j).join("\n");
      assert.ok(!dump.includes("Entwurf zu"), tabelle);
    }
    const ohnePrompt = await ausloesen({ quelle: "mail-eingang", ref: "erz-2", text: "w:spam #0", erzeugen: true });
    assert.equal(ohnePrompt.entwurf, null);
    const ohneFlag = await ausloesen({ quelle: "mail-eingang", ref: "erz-3", text: "w:anfrage #0" });
    assert.equal(ohneFlag.entwurf, null);
    const wiederholt = await ausloesen({ quelle: "mail-eingang", ref: "erz-1", text, erzeugen: true });
    assert.equal(wiederholt.entwurf, null, "zweiter Aufruf: kein neuer Entwurf");
  });

  test("Port ausloesen prüft die Eingabe (quelle, ref, text bis 20000)", async () => {
    for (const ein of [
      { quelle: "Gross", ref: "r", text: "t" }, { quelle: "a", ref: "r", text: "t" }, { quelle: "ok", ref: "", text: "t" }, { quelle: "ok", ref: "r".repeat(201), text: "t" },
      { quelle: "ok", ref: "r", text: "" }, { quelle: "ok", ref: "r", text: "x".repeat(20001) }, { quelle: "ok", ref: "r", text: "t", extra: 1 },
    ]) await assert.rejects(ausloesen(ein), PortFehler, JSON.stringify(ein).slice(0, 60));
    assert.equal((await ausloesen({ quelle: "ok", ref: "lang", text: "x".repeat(20000) })).verfahren, "modell");
  });

  test("Rechte: jede Route ohne Recht 403, ohne Anmeldung 401", async () => {
    const id = randomUUID();
    const routen: [string, string, unknown, string][] = [
      ["GET", "/regeln", undefined, "korrigierer"], ["PUT", "/regeln", { regeln: [] }, "korrigierer"], ["POST", "/prompts", { kontext: "x" }, "korrigierer"],
      ["GET", "/beispiele", undefined, "korrigierer"],
      ["GET", "/laeufe", undefined, "regeln"], ["POST", "/korrektur", { lauf: id, kategorie: "spam", text: "t" }, "regeln"],
      ["GET", "/labels", undefined, "regeln"], ["DELETE", `/labels/${id}`, undefined, "regeln"],
    ];
    for (const [m, p, b, wer] of routen) {
      assert.equal((await api(m, p, b, wer)).status, 403, `${m} ${p}`);
      assert.equal((await api(m, p, b, "nix")).status, 403, `${m} ${p} nix`);
      assert.equal((await api(m, p, b, "gibtsnicht")).status, 401, `${m} ${p} anonym`);
    }
  });

  test("Ungültige Eingaben → 400: Regex kompiliert nicht, Kategorie unbekannt, zu viele Regeln, Text zu lang, falsche Filter", async () => {
    const regel = (r: object) => api("PUT", "/regeln", { regeln: [{ muster: "x", kategorie: "spam", ...r }] });
    assert.equal((await regel({ muster: "(unzu" })).status, 400);
    assert.equal((await regel({ muster: "\\p{Unbekannt}" })).status, 400, "Flag u: ungültige Escape-Folge");
    assert.equal((await regel({ muster: "" })).status, 400);
    assert.equal((await regel({ muster: "x".repeat(201) })).status, 400);
    assert.equal((await regel({ kategorie: "gibtsnicht" })).status, 400);
    assert.equal((await regel({ extra: 1 })).status, 400);
    assert.equal((await api("PUT", "/regeln", { regeln: Array.from({ length: 201 }, () => ({ muster: "x", kategorie: "spam" })) })).status, 400);
    assert.equal((await api("PUT", "/regeln", {})).status, 400);
    const r = await ausloesen({ quelle: "web", ref: "zu-lang", text: "w:spam #0" });
    assert.equal((await api("POST", "/korrektur", { lauf: r.lauf, kategorie: "spam", text: "x".repeat(20001) })).status, 400);
    assert.equal((await api("POST", "/korrektur", { lauf: "x", kategorie: "spam", text: "t" })).status, 400);
    assert.equal((await api("POST", "/korrektur", { lauf: r.lauf, kategorie: "spam", text: "t", mehr: 1 })).status, 400);
    for (const q of ["verfahren=quatsch", "korrigiert=vielleicht", "vor=gestern", "kategorie=A!"]) assert.equal((await api("GET", `/laeufe?${q}`)).status, 400, q);
    // Fehlgeschlagene Ersetzung lässt die alte Liste stehen
    await api("PUT", "/regeln", { regeln: [{ muster: "behalten", kategorie: "spam" }] });
    assert.equal((await regel({ muster: "(kaputt" })).status, 400);
    const g = await api("GET", "/regeln");
    assert.deepEqual(g.json.regeln.map((x: { muster: string }) => x.muster), ["behalten"]);
  });

  test("GET /regeln: Kategorien aus der Config (ohne interne Felder), Regeln nach prio, Prompt-Versionen mit Bench-Ergebnis", async () => {
    await api("PUT", "/regeln", { regeln: [{ muster: "b", kategorie: "spam" }, { muster: "a", kategorie: "rechnung", grossKlein: true, aktiv: false }] });
    const g = await api("GET", "/regeln");
    assert.equal(g.status, 200);
    assert.deepEqual(g.json.kategorien.map((x: { name: string }) => x.name), ["rechnung", "spam", "anfrage", "sonstiges"]);
    assert.deepEqual(g.json.regeln.map((x: { muster: string; prio: number; grossKlein: boolean; aktiv: boolean }) => [x.muster, x.prio, x.grossKlein, x.aktiv]), [["b", 0, false, true], ["a", 1, true, false]]);
    assert.ok(Array.isArray(g.json.prompts));
    const audit = await sql("SELECT details FROM kernel.audit WHERE modul = 'automation' AND aktion = 'regeln_ersetzt' ORDER BY id DESC LIMIT 1");
    assert.deepEqual(audit[0].details, { anzahl: 2 });
  });

  test("Läufe: neueste zuerst, 50 je Seite, Blättern mit vor, Filter", async () => {
    await sql("DELETE FROM automation.laeufe");
    for (let i = 0; i < 55; i++) {
      await admin(`INSERT INTO automation.laeufe (quelle, ref, text_sha256, kategorie, verfahren, korrigiert, erstellt)
        VALUES ('web', 'l-${i}', '${SHA(String(i))}', '${i % 2 ? "spam" : "rechnung"}', '${i % 5 === 0 ? "regel" : "modell"}', ${i % 3 === 0}, now() - interval '${i} minutes')`, DB);
    }
    const s1 = await api("GET", "/laeufe");
    assert.equal(s1.status, 200);
    assert.equal(s1.json.laeufe.length, 50);
    assert.equal(s1.json.laeufe[0].ref, "l-0");
    assert.ok(s1.json.weiter);
    const s2 = await api("GET", `/laeufe?vor=${encodeURIComponent(s1.json.weiter)}`);
    assert.deepEqual(s2.json.laeufe.map((x: { ref: string }) => x.ref), ["l-50", "l-51", "l-52", "l-53", "l-54"]);
    assert.equal(s2.json.weiter, null);
    const f = await api("GET", "/laeufe?verfahren=regel&kategorie=rechnung&korrigiert=true");
    assert.ok(f.json.laeufe.length > 0);
    for (const x of f.json.laeufe) {
      assert.equal(x.verfahren, "regel"); assert.equal(x.kategorie, "rechnung"); assert.equal(x.korrigiert, true);
      assert.ok(!("text" in x));
    }
  });

  test("Aufräumen: Läufe älter als laeufeTage weg, Labels nur wenn labelsTage gesetzt (Standard: nie)", async () => {
    await sql("DELETE FROM automation.laeufe");
    await sql("DELETE FROM automation.labels");
    await admin(`INSERT INTO automation.laeufe (quelle, ref, text_sha256, kategorie, verfahren, erstellt) VALUES
      ('web', 'alt', '${SHA("a")}', 'spam', 'modell', now() - interval '91 days'), ('web', 'neu', '${SHA("b")}', 'spam', 'modell', now() - interval '89 days')`, DB);
    await admin("INSERT INTO automation.labels (text, kategorie, satz, erstellt) VALUES ('alt', 'spam', 'beispiel', now() - interval '1000 days')", DB);
    await automation.jobs!.aufraeumen!.handler({}, ctx);
    assert.deepEqual((await sql("SELECT ref FROM automation.laeufe")).map((x) => x.ref), ["neu"]);
    assert.equal((await sql("SELECT count(*)::int AS n FROM automation.labels"))[0].n, 1, "labelsTage null: Labels bleiben");

    const mitFrist = { ...ctx, config: { ...ctx.config, labelsTage: 30, laeufeTage: 1 } } as ModulKontext<AutomationConfig>;
    await admin("INSERT INTO automation.labels (text, kategorie, satz) VALUES ('frisch', 'spam', 'beispiel')", DB);
    await automation.jobs!.aufraeumen!.handler({}, mitFrist);
    assert.deepEqual((await sql("SELECT text FROM automation.labels")).map((x) => x.text), ["frisch"]);
    assert.equal((await sql("SELECT count(*)::int AS n FROM automation.laeufe"))[0].n, 0, "laeufeTage = 1: auch der 89 Tage alte Lauf ist weg");
  });

  test("Mit gesetztem pruefJeder wirkt die Aufteilung auf neue Labels", async () => {
    await sql("DELETE FROM automation.labels");
    const ctx2 = { ...ctx, config: { ...ctx.config, pruefJeder: 2 } } as ModulKontext<AutomationConfig>;
    for (let i = 0; i < 30; i++) {
      const r = await ausloesen({ quelle: "web", ref: `pj-${i}`, text: `w:spam pj ${i}` });
      await korrigiere(ctx2, { lauf: r.lauf, kategorie: "spam", text: `w:spam pj ${i}` }, null);
    }
    const labels = await sql("SELECT id, satz FROM automation.labels");
    assert.equal(labels.length, 30);
    for (const l of labels) assert.equal(l.satz, satzFuerId(l.id, 2));
    assert.ok(labels.some((l) => l.satz === "pruefung"));
    await sql("DELETE FROM automation.labels");
  });

  test("export und loeschen: keine Nutzer-ID in den Tabellen, also nichts zu tun", async () => {
    assert.deepEqual(await automation.export!(NUTZER.chef!.id, ctx), []);
    await automation.loeschen!(NUTZER.chef!.id, ctx);
  });

  test("Modul-Rolle liest kein fremdes Schema", async () => {
    await assert.rejects(admin("SET ROLE automation; SELECT 1 FROM kernel.audit LIMIT 1", DB));
  });
});
