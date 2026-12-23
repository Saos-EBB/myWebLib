import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { migrate, MigrationError, KERNEL_MIGRATIONS, type MigrateModule } from "./migrator";

/** Anzahl Kernel-Migrationen, damit eine neue nicht jeden Zähl-Test anfasst. */
const K = readdirSync(KERNEL_MIGRATIONS).filter((f) => /^\d{3}\.sql$/.test(f)).length;
import { ModuleDb } from "./module-db";
import { ladeKernel } from "../kernel";
import { smokeCli } from "../smoke-cli";
import { fkOhneIndex } from "../struktur";
import { Trockenlauf, type MailNachricht } from "../mail";
import { defineModul } from "../manifest";
import { z } from "zod";

// Braucht einen Postgres-Superuser: KERNEL_TEST_PG=postgres://postgres:pw@localhost:5432/postgres
// Ohne die Variable werden die Tests übersprungen (CI-Job "kernel" setzt sie).
const ADMIN = process.env.KERNEL_TEST_PG;
const skip = ADMIN ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "kernel_migrator_test";
const SECRET = "s".repeat(40);
const ROLES = ["shop", "blog", "evil", "member", "nomig", "mail_eingang", "verkauf", "rechnung", "konto", "dsgvo", "mylib_kernel", "mylib_migrator"];

let dir = "";
let dbUrl = "";       // Basis-URL der Test-DB ohne Benutzer
let migratorUrl = "";
let kernelUrl = "";

async function admin(sql: string, db = "postgres") {
  const u = new URL(ADMIN!); u.pathname = `/${db}`;
  const c = new Client({ connectionString: u.toString() });
  await c.connect();
  try { return await c.query(sql); } finally { await c.end(); }
}

async function dropAll() {
  await admin(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  for (const r of ROLES) await admin(`DROP ROLE IF EXISTS ${r}`);
}

function sqlFile(module: string, version: number, text: string) {
  mkdirSync(join(dir, module), { recursive: true });
  writeFileSync(join(dir, module, `${String(version).padStart(3, "0")}.sql`), text);
}

before(async () => {
  if (skip) return;
  await dropAll();
  await admin(`CREATE DATABASE ${DB}`);
  const u = new URL(ADMIN!); u.pathname = `/${DB}`;
  const r = spawnSync("psql", ["-v", "ON_ERROR_STOP=1", "-q", "-v", "migrator_pw=mig", "-v", "kernel_pw=ker", "-d", u.toString(), "-f", join(__dirname, "..", "..", "db", "init.sql")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const base = new URL(ADMIN!); base.pathname = `/${DB}`; base.username = ""; base.password = "";
  dbUrl = base.toString();
  const m = new URL(dbUrl); m.username = "mylib_migrator"; m.password = "mig";
  migratorUrl = m.toString();
  const k = new URL(dbUrl); k.username = "mylib_kernel"; k.password = "ker";
  kernelUrl = k.toString();
  dir = mkdtempSync(join(tmpdir(), "kernel-mig-"));
  sqlFile("shop", 1, "-- legt orders an\nCREATE TABLE orders (id int PRIMARY KEY, owner uuid);\nGRANT SELECT, INSERT ON orders TO shop;\n");
  sqlFile("blog", 1, "-- legt posts an\nCREATE TABLE posts (id int PRIMARY KEY);\nGRANT SELECT ON posts TO blog;\n");
});

after(async () => {
  if (skip) return;
  rmSync(dir, { recursive: true, force: true });
  await dropAll();
});

const mods = () => [{ name: "shop", migrations: join(dir, "shop") }, { name: "blog", migrations: join(dir, "blog") }];
const run = (modules: MigrateModule[] = mods()) => migrate({ url: migratorUrl, moduleSecret: SECRET, modules });
const count = async () => Number((await admin("SELECT count(*) AS n FROM kernel.migrations", DB)).rows[0].n);

test("migriert Kernel und Module, zweiter Lauf ändert nichts", { skip }, async () => {
  const lines: string[] = [];
  await migrate({ url: migratorUrl, moduleSecret: SECRET, modules: mods(), log: (l) => lines.push(l) });
  assert.equal(lines[0], "Migration kernel/001: kernel.current_user_id() liest den User der laufenden Transaktion");
  assert.equal(lines.filter((l) => l.startsWith("Migration kernel/")).length, K);
  assert.deepEqual(lines.slice(K), ["Migration shop/001: legt orders an", "Migration blog/001: legt posts an"]);
  assert.equal(await count(), K + 2);
  await run();
  assert.equal(await count(), K + 2);
  const owner = (await admin("SELECT tableowner FROM pg_tables WHERE schemaname = 'shop' AND tablename = 'orders'", DB)).rows[0].tableowner;
  assert.equal(owner, "mylib_migrator");
});

test("Modul sieht eigene Tabellen, fremde nicht; tx setzt den User", { skip }, async () => {
  const shop = new ModuleDb({ url: dbUrl, module: "shop", moduleSecret: SECRET });
  try {
    const uid = "0190f1d2-0000-7000-8000-000000000001";
    const got = await shop.tx(uid, async (c) => {
      await c.query("INSERT INTO orders VALUES (1, kernel.current_user_id())");
      return (await c.query("SELECT owner FROM orders WHERE id = 1")).rows[0].owner;
    });
    assert.equal(got, uid);
    await assert.rejects(shop.tx(null, (c) => c.query("SELECT * FROM blog.posts")), (e: any) => e.code === "42501");
    await assert.rejects(shop.tx(null, (c) => c.query("DELETE FROM orders")), (e: any) => e.code === "42501");
    const none = await shop.tx(null, async (c) => (await c.query("SELECT kernel.current_user_id() AS u")).rows[0].u);
    assert.equal(none, null);
    // BEGIN und set_config gehen als ein Literal: Anführungszeichen und Backslash kommen unverändert an, nichts wird ausgeführt
    const boese = "x'); DROP TABLE orders; --\\'";
    const gesetzt = await shop.tx(boese, async (c) => (await c.query("SELECT current_setting('app.user_id') AS u")).rows[0].u);
    assert.equal(gesetzt, boese);
    assert.equal((await shop.tx(null, (c) => c.query("SELECT count(*)::int AS n FROM orders"))).rows[0].n, 1, "orders noch da");
  } finally {
    await shop.end();
  }
});

test("geänderte, fehlende und kaputte Dateien brechen ab", { skip }, async () => {
  sqlFile("shop", 1, "-- legt orders an\nCREATE TABLE orders (id int PRIMARY KEY, owner uuid, x int);\nGRANT SELECT, INSERT ON orders TO shop;\n");
  await assert.rejects(run(), /shop\/001 wurde nach dem Anwenden geändert/);
  sqlFile("shop", 1, "-- legt orders an\nCREATE TABLE orders (id int PRIMARY KEY, owner uuid);\nGRANT SELECT, INSERT ON orders TO shop;\n");

  await assert.rejects(run([{ name: "shop", migrations: join(dir, "leer") }]), /shop\/001 ist eingetragen, aber die Datei fehlt/);

  sqlFile("blog", 2, "-- kaputt\nCREATE TABLE ok_vorher (id int);\nCREATE TABLE kaputt (;\n");
  await assert.rejects(run(), (e: any) => e instanceof MigrationError && /blog\/002 fehlgeschlagen/.test(e.message));
  assert.equal(await count(), K + 2);
  const t = await admin("SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'blog' AND tablename = 'ok_vorher'", DB);
  assert.equal(Number(t.rows[0].n), 0);
  rmSync(join(dir, "blog", "002.sql"));

  sqlFile("blog", 2, "CREATE TABLE ohne_kommentar (id int);\n");
  await assert.rejects(run(), /erste Zeile muss ein Kommentar/);
  rmSync(join(dir, "blog", "002.sql"));
  await run();
});

test("vorhandene privilegierte Rolle mit Modulnamen wird abgelehnt", { skip }, async () => {
  await admin("CREATE ROLE evil LOGIN CREATEROLE");
  await assert.rejects(run([{ name: "evil" }]), /Rolle evil existiert schon und ist privilegiert/);
});

test("Rolle mit fremder Mitgliedschaft wird abgelehnt", { skip }, async () => {
  await admin("CREATE ROLE member LOGIN; GRANT pg_read_all_data TO member");
  await assert.rejects(run([{ name: "member" }]), /Mitglied einer anderen Rolle/);
});

test("Modul ohne Migrationen bekommt Rolle und Schema, aber keinen Zugriff auf kernel.migrations", { skip }, async () => {
  await run([{ name: "nomig" }]);
  const db = new ModuleDb({ url: dbUrl, module: "nomig", moduleSecret: SECRET });
  try {
    await assert.rejects(db.tx(null, (c) => c.query("SELECT * FROM kernel.migrations")), (e: any) => e.code === "42501");
    await assert.rejects(db.tx(null, (c) => c.query("CREATE ROLE x")), (e: any) => e.code === "42501");
  } finally {
    await db.end();
  }
});

test("zwei Migratoren gleichzeitig: einer wartet, beide fertig, nichts doppelt", { skip }, async () => {
  await Promise.all([run(), run()]);
  assert.equal(Number((await admin("SELECT count(*) AS n FROM kernel.migrations WHERE module IN ('kernel','shop','blog')", DB)).rows[0].n), K + 2);
});

test("zu kurzes Modul-Secret wird abgelehnt", { skip }, async () => {
  await assert.rejects(migrate({ url: migratorUrl, moduleSecret: "kurz", modules: mods() }), /mindestens 32 Zeichen/);
});

test("ungültiger Modulname wird vor jeder Rolle abgelehnt", { skip }, async () => {
  await assert.rejects(run([{ name: "public" }]), /Modulname 'public' ungültig/);
  await assert.rejects(run([{ name: 'x"; DROP' }]), /ungültig/);
});

test("Modul mit Bindestrich: Rolle und Schema mit Unterstrich, ladeKernel migriert und gibt ctx.db", { skip }, async () => {
  sqlFile("mail-eingang", 1, "-- legt eingang an\nCREATE TABLE eingang (id int PRIMARY KEY);\nGRANT SELECT, INSERT ON eingang TO mail_eingang;\n");
  const modul = defineModul({
    name: "mail-eingang", version: "0.1.0", zweck: "Testmodul mit Bindestrich.", braucht: [], rechte: [],
    routen: () => [], migrationen: join(dir, "mail-eingang"), ui: {}, daten: "keine", smoke: async () => {},
  });
  const k = await ladeKernel({
    manifeste: [modul], tenant: { module: { "mail-eingang": {} } }, log: () => {},
    db: { migratorUrl, modulUrl: dbUrl, moduleSecret: SECRET, kernelUrl },
  });
  try {
    const db = k.module.find((m) => m.manifest.name === "mail-eingang")!.kontext.db!;
    await db.tx(null, (c) => c.query("INSERT INTO eingang VALUES (1)"));
    const n = await db.tx(null, (c) => c.query("SELECT count(*)::int AS n FROM eingang"));
    assert.equal(n.rows[0].n, 1);
    const schema = (await admin("SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'mail_eingang'", DB)).rowCount;
    assert.equal(schema, 1);
  } finally {
    await k.stoppen();
  }
});

async function warte(bis: () => Promise<boolean>, ms = 15_000) {
  const ende = Date.now() + ms;
  while (Date.now() < ende) { if (await bis()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error("Zeitüberschreitung");
}

test("Events über die Outbox, Jobs mit Schlüssel, Cron (k04)", { skip }, async () => {
  sqlFile("verkauf", 1, "-- bestellungen\nCREATE TABLE bestellungen (id int PRIMARY KEY);\nGRANT SELECT, INSERT ON bestellungen TO verkauf;\n");
  sqlFile("rechnung", 1, "-- rechnungen\nCREATE TABLE rechnungen (bestellung int PRIMARY KEY);\nCREATE TABLE laeufe (n int);\nGRANT SELECT, INSERT ON rechnungen, laeufe TO rechnung;\n");
  const jobLaeufe: unknown[] = [];
  const verkauf = defineModul({
    name: "verkauf", version: "0.1.0", zweck: "Bestellt.", braucht: [], rechte: [], routen: () => [],
    migrationen: join(dir, "verkauf"), ui: {}, daten: "keine", smoke: async () => {},
    events: { sendet: { "verkauf.bestellt": z.object({ id: z.number().int() }) } },
  });
  const rechnung = defineModul({
    name: "rechnung", version: "0.1.0", zweck: "Schreibt Rechnungen.", braucht: [], rechte: [], routen: () => [],
    migrationen: join(dir, "rechnung"), ui: {}, daten: "keine", smoke: async () => {},
    events: { hoert: { "verkauf.bestellt": async (d, ctx) => {
      const { id } = d as { id: number };
      await ctx.db!.tx(null, (c) => c.query("INSERT INTO rechnungen VALUES ($1) ON CONFLICT DO NOTHING", [id]));
    } } },
    jobs: {
      mahnen: { policy: "short", handler: async (d) => { jobLaeufe.push(d); } },
      aufraeumen: { cron: "0 3 * * *", handler: async () => {} },
    },
  });
  const k = await ladeKernel({
    manifeste: [verkauf, rechnung], tenant: { module: { verkauf: {}, rechnung: {} } }, log: () => {},
    db: { migratorUrl, modulUrl: dbUrl, moduleSecret: SECRET, kernelUrl },
  });
  try {
    const v = k.module.find((m) => m.manifest.name === "verkauf")!.kontext;
    const r = k.module.find((m) => m.manifest.name === "rechnung")!.kontext;
    const rechnungen = async () => (await admin("SELECT bestellung FROM rechnung.rechnungen ORDER BY 1", DB)).rows.map((x) => x.bestellung);

    // 1. Event nach Commit zugestellt
    await v.db!.tx(null, async (c) => { await c.query("INSERT INTO bestellungen VALUES (1)"); await v.events.senden(c, "verkauf.bestellt", { id: 1 }); });
    await warte(async () => (await rechnungen()).length === 1);

    // 2. Rollback: kein Event
    await assert.rejects(v.db!.tx(null, async (c) => { await v.events.senden(c, "verkauf.bestellt", { id: 2 }); throw new Error("abbruch"); }), /abbruch/);
    await k.queue!.verteilen();
    assert.equal(Number((await admin("SELECT count(*) AS n FROM kernel.outbox", DB)).rows[0].n), 0);

    // 3. fremdes Präfix direkt per SQL, unbekanntes Event, falsche Daten
    await assert.rejects(r.db!.tx(null, (c) => c.query("SELECT kernel.sende_event('verkauf.bestellt', '{}')")), (e: any) => e.code === "42501");
    await assert.rejects(v.db!.tx(null, (c) => v.events.senden(c, "verkauf.storniert", {})), /sendet 'verkauf.storniert' nicht/);
    await assert.rejects(v.db!.tx(null, (c) => v.events.senden(c, "verkauf.bestellt", { id: "x" })), /expected number/);

    // 4. Job mit Schlüssel auf policy short: zweiter wartender Job wird nicht angelegt
    const a = await r.jobs.senden("mahnen", { n: 1 }, { schluessel: "B-1", startNachSekunden: 60 });
    const b = await r.jobs.senden("mahnen", { n: 2 }, { schluessel: "B-1", startNachSekunden: 60 });
    assert.ok(a);
    assert.equal(b, null);
    await r.jobs.senden("mahnen", { n: 3 });
    await warte(async () => jobLaeufe.length === 1);
    assert.deepEqual(jobLaeufe, [{ n: 3 }]);
    await assert.rejects(r.jobs.senden("gibtsnicht"), /keinen Job 'gibtsnicht'/);

    // 5. Cron eingetragen, in Wiener Zeit
    const plaene = await k.queue!.boss.getSchedules();
    const p = plaene.find((x) => x.name === "job.rechnung.aufraeumen");
    assert.equal(p?.cron, "0 3 * * *");
    assert.equal(p?.options?.tz, "Europe/Vienna");
    assert.deepEqual(await rechnungen(), [1]);
  } finally {
    await k.stoppen();
  }
});

test("Smoke-CLI gegen echtes Postgres: smoke liest über ctx.db, fehlende Tabelle → Exit 1 (k14)", { skip }, async () => {

  const modul = (smoke: string) => `export const manifeste = [{ name: "mail-eingang", version: "0.1.0", zweck: "x", braucht: [], rechte: [],
    routen: () => [], migrationen: ${JSON.stringify(join(dir, "mail-eingang"))}, ui: {}, daten: "keine", smoke: ${smoke} }];`;
  writeFileSync(join(dir, "gruen.mjs"), modul(`async (ctx) => { await ctx.db.tx(null, (c) => c.query("SELECT count(*) FROM eingang")); }`));
  writeFileSync(join(dir, "rot.mjs"), modul(`async (ctx) => { await ctx.db.tx(null, (c) => c.query("SELECT count(*) FROM gibtsnicht")); }`));
  writeFileSync(join(dir, "tenant.json"), JSON.stringify({ module: { "mail-eingang": {} } }));
  const env = { KERNEL_MIGRATOR_URL: migratorUrl, KERNEL_MODUL_URL: dbUrl, KERNEL_URL: kernelUrl, KERNEL_DB_MODULE_SECRET: SECRET };
  const z: string[] = [];
  assert.equal(await smokeCli(["--tenant", join(dir, "tenant.json"), "--module", join(dir, "gruen.mjs")], env, (s) => z.push(s)), 0, z.join("\n"));
  assert.equal(await smokeCli(["--tenant", join(dir, "tenant.json"), "--module", join(dir, "rot.mjs")], env, (s) => z.push(s)), 1);
  assert.match(z.join("\n"), /ROT {2}mail-eingang .*gibtsnicht/);
});

test("Fremdschlüssel ohne Index wird gefunden, mit Index (auch mehrspaltig, andere Reihenfolge) nicht (k14)", { skip }, async () => {
  await admin(`CREATE SCHEMA fk_test;
    CREATE TABLE fk_test.eltern (a int, b int, PRIMARY KEY (a, b));
    CREATE TABLE fk_test.ohne (id int PRIMARY KEY, a int, b int, FOREIGN KEY (a, b) REFERENCES fk_test.eltern);
    CREATE TABLE fk_test.mit (id int PRIMARY KEY, a int, b int, FOREIGN KEY (a, b) REFERENCES fk_test.eltern);
    CREATE INDEX ON fk_test.mit (b, a);
    CREATE TABLE fk_test.halb (id int PRIMARY KEY, a int, b int, FOREIGN KEY (a, b) REFERENCES fk_test.eltern);
    CREATE INDEX ON fk_test.halb (a);
    CREATE TABLE fk_test.spaeter (id int PRIMARY KEY, a int, b int, FOREIGN KEY (a, b) REFERENCES fk_test.eltern);
    CREATE INDEX ON fk_test.spaeter (id, a, b);`, DB);
  const u = new URL(ADMIN!); u.pathname = `/${DB}`;
  const c = new Client({ connectionString: u.toString() });
  await c.connect();
  try {
    const f = await fkOhneIndex(c, ["fk_test"]);
    assert.deepEqual(f.map((x) => [x.tabelle, x.spalten]), [["fk_test.halb", ["a", "b"]], ["fk_test.ohne", ["a", "b"]], ["fk_test.spaeter", ["a", "b"]]]);
    assert.deepEqual(await fkOhneIndex(c, ["gibtsnicht"]), []);
  } finally {
    await c.end();
    await admin("DROP SCHEMA fk_test CASCADE", DB);
  }
});

test("Mail über die Outbox: einmal pro Schlüssel, Rollback = keine Mail, Wiederholung, tote Vorlage, kein direkter Zugriff (k10)", { skip }, async () => {
  const trocken = new Trockenlauf();
  let kaputt = 0;
  const transport = { art: "trockenlauf" as const, senden: async (m: MailNachricht) => { if (kaputt > 0) { kaputt--; throw new Error("SMTP 421"); } await trocken.senden(m); } };
  const verkauf = defineModul({
    name: "verkauf", version: "0.1.0", zweck: "Bestellt.", braucht: [], rechte: [], routen: () => [],
    migrationen: join(dir, "verkauf"), ui: {}, daten: "keine", smoke: async () => {},
    mails: {
      bestaetigung: { daten: z.object({ nr: z.number().int() }), erstelle: (d: { nr: number }) => ({ betreff: `Bestellung ${d.nr}`, text: `Danke für Bestellung ${d.nr}.` }) },
      abo: { daten: z.object({ wert: z.string() }), erstelle: (d: { wert: string }) => ({ betreff: "Ausgabe", text: "Hallo.", header: { "List-Unsubscribe": d.wert } }) },
      beleg: { daten: z.object({ typ: z.string() }), erstelle: (d: { typ: string }) => ({ betreff: "Beleg", text: "Anbei.", anhaenge: [{ name: "beleg.pdf", typ: d.typ, inhalt: Buffer.from("%PDF") }] }) },
    },
  });
  const k = await ladeKernel({
    manifeste: [verkauf], tenant: { module: { verkauf: {} } }, log: () => {}, mailTransport: transport,
    db: { migratorUrl, modulUrl: dbUrl, moduleSecret: SECRET, kernelUrl },
  });
  try {
    const v = k.module.find((m) => m.manifest.name === "verkauf")!.kontext;
    const zeilen = async () => (await admin("SELECT schluessel, status, versuche FROM kernel.mail_outbox ORDER BY id", DB)).rows;

    // 1. gleiche Mail zweimal angestoßen → einmal gesendet
    const a = await v.db!.tx(null, (c) => v.mail.senden(c, "bestaetigung", "eva@example.at", { nr: 7 }, { schluessel: "b-7" }));
    const b = await v.db!.tx(null, (c) => v.mail.senden(c, "bestaetigung", "eva@example.at", { nr: 7 }, { schluessel: "b-7" }));
    assert.deepEqual([a, b], [true, false]);
    await warte(async () => trocken.gesendet.length === 1);
    await k.mail.versand!.versenden();
    assert.deepEqual(trocken.gesendet, [{ an: "eva@example.at", betreff: "Bestellung 7", text: "Danke für Bestellung 7." }]);

    // 2. Rollback: keine Mail
    await assert.rejects(v.db!.tx(null, async (c) => { await v.mail.senden(c, "bestaetigung", "x@example.at", { nr: 8 }, { schluessel: "b-8" }); throw new Error("abbruch"); }), /abbruch/);
    assert.equal((await zeilen()).length, 1);

    // 3. Transport fällt aus → wartet mit Versuch 1, später gesendet
    kaputt = 1;
    await v.db!.tx(null, (c) => v.mail.senden(c, "bestaetigung", "max@example.at", { nr: 9 }, { schluessel: "b-9" }));
    await warte(async () => (await zeilen()).some((r) => r.schluessel === "b-9" && r.versuche === 1));
    assert.equal((await zeilen()).find((r) => r.schluessel === "b-9")!.status, "wartet");
    await admin("UPDATE kernel.mail_outbox SET naechster = now() WHERE schluessel = 'b-9'", DB);
    assert.equal(await k.mail.versand!.versenden(), 1);
    assert.deepEqual((await zeilen()).find((r) => r.schluessel === "b-9"), { schluessel: "b-9", status: "gesendet", versuche: 2 });

    // 4. Vorlage gibt es nicht (per SQL eingereiht) → sofort tot; falsche Adresse, unbekannte Vorlage, falsche Daten → Fehler beim Senden
    await v.db!.tx(null, (c) => c.query("SELECT kernel.mail_einreihen('x', 'gibtsnicht', 'a@example.at', '{}')"));
    await warte(async () => (await zeilen()).some((r) => r.schluessel === "x" && r.status === "tot"));
    await assert.rejects(v.db!.tx(null, (c) => v.mail.senden(c, "bestaetigung", "keine-adresse", { nr: 1 })), /Keine gültige Adresse/);
    await assert.rejects(v.db!.tx(null, (c) => v.mail.senden(c, "rechnung", "a@example.at", {})), /keine Mail-Vorlage 'rechnung'/);
    await assert.rejects(v.db!.tx(null, (c) => v.mail.senden(c, "bestaetigung", "a@example.at", { nr: "x" })), /expected number/);

    // 5. Modul-Rolle liest und schreibt die Outbox nicht direkt
    await assert.rejects(v.db!.tx(null, (c) => c.query("SELECT * FROM kernel.mail_outbox")), (e: any) => e.code === "42501");
    await assert.rejects(v.db!.tx(null, (c) => c.query("INSERT INTO kernel.mail_outbox (modul, schluessel, vorlage, an, daten) VALUES ('konto','k','v','a@b.at','{}')")), (e: any) => e.code === "42501");
    assert.equal(trocken.gesendet.length, 2);

    // 6. Header aus der Vorlage: erlaubt → mitgeschickt; mit CRLF (Header-Injection) → sofort tot, nichts gesendet
    await v.db!.tx(null, (c) => v.mail.senden(c, "abo", "eva@example.at", { wert: "<https://a.example/ab/1>" }, { schluessel: "h-ok" }));
    await v.db!.tx(null, (c) => v.mail.senden(c, "abo", "eva@example.at", { wert: "<https://a.example/ab/1>\r\nBcc: boese@example.at" }, { schluessel: "h-crlf" }));
    await warte(async () => (await zeilen()).filter((r) => r.schluessel.startsWith("h-") && r.status !== "wartet").length === 2);
    assert.deepEqual((await zeilen()).filter((r) => r.schluessel.startsWith("h-")).map((r) => [r.schluessel, r.status]), [["h-ok", "gesendet"], ["h-crlf", "tot"]]);
    assert.deepEqual(trocken.gesendet.at(-1), { an: "eva@example.at", betreff: "Ausgabe", text: "Hallo.", header: { "List-Unsubscribe": "<https://a.example/ab/1>" } });
    assert.equal(trocken.gesendet.length, 3);

    // 7. Anhang aus der Vorlage (beim Versand erzeugt, nicht in der Outbox): erlaubt → mitgeschickt; HTML-Anhang → sofort tot
    await v.db!.tx(null, (c) => v.mail.senden(c, "beleg", "eva@example.at", { typ: "application/pdf" }, { schluessel: "a-ok" }));
    await v.db!.tx(null, (c) => v.mail.senden(c, "beleg", "eva@example.at", { typ: "text/html" }, { schluessel: "a-html" }));
    await warte(async () => (await zeilen()).filter((r) => r.schluessel.startsWith("a-") && r.status !== "wartet").length === 2);
    assert.deepEqual((await zeilen()).filter((r) => r.schluessel.startsWith("a-")).map((r) => [r.schluessel, r.status]), [["a-ok", "gesendet"], ["a-html", "tot"]]);
    assert.deepEqual(trocken.gesendet.at(-1), { an: "eva@example.at", betreff: "Beleg", text: "Anbei.", anhaenge: [{ name: "beleg.pdf", typ: "application/pdf", inhalt: Buffer.from("%PDF") }] });
    assert.equal(trocken.gesendet.length, 4);
  } finally {
    await k.stoppen();
  }
});
