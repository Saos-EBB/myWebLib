import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { migrate, MigrationError, type MigrateModule } from "./migrator";
import { ModuleDb } from "./module-db";
import { ladeKernel } from "../kernel";
import { defineModul } from "../manifest";

// Braucht einen Postgres-Superuser: KERNEL_TEST_PG=postgres://postgres:pw@localhost:5432/postgres
// Ohne die Variable werden die Tests übersprungen (CI-Job "kernel" setzt sie).
const ADMIN = process.env.KERNEL_TEST_PG;
const skip = ADMIN ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "kernel_migrator_test";
const SECRET = "s".repeat(40);
const ROLES = ["shop", "blog", "evil", "member", "nomig", "mail_eingang", "mylib_kernel", "mylib_migrator"];

let dir = "";
let dbUrl = "";       // Basis-URL der Test-DB ohne Benutzer
let migratorUrl = "";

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
  assert.deepEqual(lines, ["Migration kernel/001: kernel.current_user_id() liest den User der laufenden Transaktion",
    "Migration shop/001: legt orders an", "Migration blog/001: legt posts an"]);
  assert.equal(await count(), 3);
  await run();
  assert.equal(await count(), 3);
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
  assert.equal(await count(), 3);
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
  assert.equal(Number((await admin("SELECT count(*) AS n FROM kernel.migrations WHERE module IN ('kernel','shop','blog')", DB)).rows[0].n), 3);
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
    db: { migratorUrl, modulUrl: dbUrl, moduleSecret: SECRET },
  });
  try {
    const db = k.module[0]!.kontext.db!;
    await db.tx(null, (c) => c.query("INSERT INTO eingang VALUES (1)"));
    const n = await db.tx(null, (c) => c.query("SELECT count(*)::int AS n FROM eingang"));
    assert.equal(n.rows[0].n, 1);
    const schema = (await admin("SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'mail_eingang'", DB)).rowCount;
    assert.equal(schema, 1);
  } finally {
    await k.stoppen();
  }
});
