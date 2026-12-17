// U-s4: S4-Kunden kiez und campus-match auf dem Kernel. Teil A: Kunden-Konfiguration (ohne DB). Teil B: Datenumzug
// bin/umzug-s4.mjs gegen eine alte Demo-Datenbank (alt-schema.sql + demo-alt.mjs) und einen echten Kernel-Start.
// Liegt in bin/, weil kein Modul ein anderes importieren darf. Braucht gebaute Module (npm run build -w module) und für Teil B KERNEL_TEST_PG.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { manifeste } from "./kernel-module.mjs";
import { ERWARTET, legeAltDbAn, TEST_SCHLUESSEL, verschluessele } from "./umzug-s4/demo-alt.mjs";
import { berichtText, entschluesseleMail, rechtstexteAusMarke, umzug } from "./umzug-s4/lib.mjs";

const wurzel = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const kernel = require(join(wurzel, "packages/kernel/dist/index.js"));
const { admin, testDb, TEST_PG } = require(join(wurzel, "packages/kernel/dist/testdb.js"));
const lies = (p) => JSON.parse(readFileSync(join(wurzel, p), "utf8"));
const ALTCHA = "u".repeat(40);

const MODULE = {
  kiez: ["konto", "profil", "medien", "benachrichtigungen", "moderation", "support", "chat", "orte", "board"],
  "campus-match": ["konto", "profil", "medien", "benachrichtigungen", "moderation", "support", "chat", "orte", "matching"],
};
const MAP = { bg: "--color-background", text: "--color-on-surface", "text-soft": "--color-on-surface-variant", accent: "--color-primary-fixed-dim", glow: "--color-nav-badge-glow", "on-accent": "--color-on-primary-container" };

describe("Teil A: Kunden-Konfiguration", () => {
  for (const slug of Object.keys(MODULE)) {
    const neu = lies(`clients/${slug}/tenant.json`);
    const alt = lies(`bin/umzug-s4/fixtures/${slug}.alt.json`);

    test(`${slug}: Kernel-Format, Kernel lädt ohne DB, aktive Module genau laut Tabelle, kein Kontrast-Warnung`, async () => {
      assert.equal("modules" in neu, false);
      assert.equal(neu.slug, slug);
      assert.deepEqual(Object.keys(neu.module).sort(), [...MODULE[slug]].sort());
      const log = [];
      const k = await kernel.ladeKernel({ manifeste, tenant: neu, env: { KERNEL_ALTCHA_SCHLUESSEL: ALTCHA }, log: (s, n, d) => log.push([s, n, d]) });
      try {
        assert.deepEqual(k.module.map((m) => m.manifest.name).filter((n) => n !== "dsgvo"), ["konto", ...MODULE[slug].filter((n) => n !== "konto")].sort((a, b) => k.module.findIndex((m) => m.manifest.name === a) - k.module.findIndex((m) => m.manifest.name === b)));
        assert.deepEqual(kernel.kontrastWarnungen(k.theme), []);
        assert.deepEqual(log.filter(([s]) => s === "warn"), []);
      } finally { await k.stoppen(); }
    });

    test(`${slug}: marke und theme entsprechen den alten Werten (eingefrorene Fixture)`, () => {
      assert.equal(neu.marke.name, alt.brand.name);
      assert.deepEqual([neu.marke.rechtlicherName, neu.marke.adresse, neu.marke.email], [alt.legal.name, alt.legal.address, alt.legal.email]);
      for (const [neuName, altName] of Object.entries(MAP)) {
        assert.equal(neu.theme.tokens[neuName], alt.theme.light[altName], `hell ${neuName}`);
        assert.equal(neu.theme.dunkel[neuName], alt.theme.dark[altName], `dunkel ${neuName}`);
      }
      assert.equal(neu.theme.standardLook ?? "hell", alt.theme.default === "dark" ? "dunkel" : "hell");
      assert.deepEqual(neu.sprachen, ["de"]);
      assert.equal(neu.module.konto.registrierung, true);
      assert.deepEqual(neu.module.konto.standardRollen, ["mitglied"]);
      assert.equal(neu.module.medien.speicher.pfad, `clients/${slug}/daten/medien`);
      for (const w of ["wortliste", "autoSperre"]) assert.equal(neu.module.moderation[w], undefined, "Saos-Wert bleibt offen");
    });

    test(`${slug}: client.json-Name = marke.name, Logo und Favicon liegen im Kundenordner`, () => {
      assert.equal(lies(`clients/${slug}/client.json`).name, neu.marke.name);
      for (const d of ["logo.svg", "favicon.png"]) assert.ok(readFileSync(join(wurzel, "clients", slug, d)).length > 0);
    });
  }

  for (const slug of Object.keys(MODULE)) {
    test(`${slug} (U-app): auslieferung app, Rechtstexte als Entwurf aus der Marke, Dateien = Ausgabe von rechtstexteAusMarke`, () => {
      const neu = lies(`clients/${slug}/tenant.json`);
      assert.equal(neu.auslieferung, "app");
      assert.equal("inhalte" in neu.module, false);
      const soll = rechtstexteAusMarke(neu.marke);
      for (const art of ["impressum", "datenschutz"]) {
        assert.deepEqual(lies(`clients/${slug}/rechtstexte/${art}.json`), soll[art], art);
        const r = kernel.NeuerRechtstext.safeParse(soll[art]);
        assert.ok(r.success, JSON.stringify(r.error?.issues));
        assert.match(soll[art].inhalt, /Entwurf/);
        assert.match(soll[art].inhalt, /nicht rechtlich geprüft/);
      }
      for (const wert of [neu.marke.rechtlicherName, neu.marke.adresse, neu.marke.email]) assert.ok(soll.impressum.inhalt.includes(wert), wert);
    });
  }

  test("rechtstexteAusMarke erfindet nichts: fehlt ein Feld der Marke, steht ein Platzhalter, kein Wert", () => {
    const r = rechtstexteAusMarke({ name: "X" });
    assert.match(r.impressum.inhalt, /\[ausfüllen\]/);
    assert.ok(kernel.NeuerRechtstext.safeParse(r.impressum).success);
  });

  test("smoke-matrix.sh nimmt beide auf: Schlüssel module vorhanden", () => {
    for (const slug of Object.keys(MODULE)) assert.ok("module" in lies(`clients/${slug}/tenant.json`));
  });
});

describe("Mail-Entschlüsselung", () => {
  test("v2-GCM und Alt-CBC lesbar, normalisiert; falscher Schlüssel, kaputte Daten → null", () => {
    assert.equal(entschluesseleMail(verschluessele("  Anna@Beispiel.AT "), TEST_SCHLUESSEL), "anna@beispiel.at");
    assert.equal(entschluesseleMail(verschluessele("anna@beispiel.at", TEST_SCHLUESSEL, true), TEST_SCHLUESSEL), "anna@beispiel.at");
    const falsch = "ff".repeat(32);
    assert.equal(entschluesseleMail(verschluessele("anna@beispiel.at"), falsch), null);
    assert.equal(entschluesseleMail(verschluessele("anna@beispiel.at", TEST_SCHLUESSEL, true), falsch), null);
    assert.equal(entschluesseleMail(Buffer.from("v2:kaputt"), TEST_SCHLUESSEL), null);
    assert.equal(entschluesseleMail(null, TEST_SCHLUESSEL), null);
    assert.equal(entschluesseleMail(verschluessele("kein-mail"), TEST_SCHLUESSEL), null);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const ALT = "umzug_s4_alt";
const NEU = "umzug_s4_neu";
const urlVon = (db) => { const u = new URL(TEST_PG); u.pathname = `/${db}`; return u.toString(); };
const sql = async (s, db = NEU) => (await admin(s, db)).rows;
const einzel = async (s, db = NEU) => Object.values((await sql(s, db))[0])[0];
const pruefsumme = async () => {
  const tabs = ["users", "profiles", "conversations", "messages", "swipes", "matches", "reports", "admin_tickets", "board_posts", "board_public_consents"];
  const out = [];
  for (const t of tabs) out.push(await einzel(`SELECT coalesce(md5(string_agg(x::text, '' ORDER BY x::text)), '') FROM ${t} x`, ALT));
  return createHash("sha256").update(out.join("|")).digest("hex");
};

/** Kernel für einen Kunden starten (Queue an, damit Events verteilt werden), alte Demo-DB anlegen. */
async function umgebung(slug, rollen) {
  const t = await testDb(NEU, rollen);
  await admin(`DROP DATABASE IF EXISTS ${ALT} WITH (FORCE)`);
  await admin(`CREATE DATABASE ${ALT}`);
  await legeAltDbAn(urlVon(ALT));
  const tenant = lies(`clients/${slug}/tenant.json`);
  tenant.module.medien.speicher.pfad = mkdtempSync(join(tmpdir(), "umzug-medien-"));
  tenant.module.konto = { ...tenant.module.konto, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 };
  const starte = (queue) => kernel.ladeKernel({ manifeste, tenant, env: { KERNEL_ALTCHA_SCHLUESSEL: ALTCHA }, db: t.db, queue, log: () => {} });
  let k = await starte(false); // ohne Queue: die Events bleiben in kernel.outbox liegen und lassen sich zählen
  const ziel = { modulUrl: t.db.modulUrl, moduleSecret: t.db.moduleSecret };
  const lauf = (opt = {}) => umzug({ tenant, quelleUrl: urlVon(ALT), ziel, schluessel: TEST_SCHLUESSEL, ...opt });
  return { t, get k() { return k; }, tenant, lauf, mitQueue: async () => { await k.stoppen(); k = await starte(true); return k; }, ende: async () => { await k.stoppen(); await t.abraeumen(); await admin(`DROP DATABASE IF EXISTS ${ALT} WITH (FORCE)`); } };
}
const warte = async (k, bis) => {
  for (let i = 0; i < 200; i++) { await k.queue.verteilen(); if (await bis()) return; await new Promise((r) => setTimeout(r, 100)); }
  assert.fail("Zeitüberschreitung");
};
const ROLLEN_KIEZ = ["konto", "profil", "medien", "benachrichtigungen", "moderation", "support", "chat", "orte", "board"];
const ROLLEN_CAMPUS = ["konto", "profil", "medien", "benachrichtigungen", "moderation", "support", "chat", "orte", "matching"];

describe("Teil B: Umzug für kiez", { skip }, () => {
  let u, b1, b2, vorher, outbox1, outbox2;
  before(async () => {
    u = await umgebung("kiez", ROLLEN_KIEZ);
    vorher = await pruefsumme();
    // 8: falscher Schlüssel bricht ab, bevor etwas geschrieben wird; die Meldung nennt keine Mail-Adresse
    await assert.rejects(u.lauf({ schluessel: "ee".repeat(32) }), (e) => {
      assert.match(e.message, /nicht entschlüsselbar/);
      assert.doesNotMatch(e.message, /@|demo\.example/);
      return true;
    });
    assert.equal(await einzel("SELECT count(*)::int FROM konto.nutzer"), 0);
    b1 = await u.lauf();
    outbox1 = await einzel("SELECT count(*)::int FROM kernel.outbox") + 0;
    b2 = await u.lauf();
    outbox2 = await einzel("SELECT count(*)::int FROM kernel.outbox");
  });
  after(async () => { await u?.ende(); });

  test("6: Zahlen je Schritt stimmen mit der Fixture", async () => {
    const s = b1.schritte;
    assert.equal(s.konto.geschrieben, ERWARTET.konten);
    assert.equal(s.profil.geschrieben, ERWARTET.profile);
    assert.equal(s.chat.geschrieben, ERWARTET.unterhaltungen);
    assert.equal(s.nachrichten.geschrieben, ERWARTET.nachrichten);
    assert.equal(s.board.geschrieben, ERWARTET.beitraege);
    assert.equal(s.meldungen.geschrieben, ERWARTET.meldungen);
    assert.equal(s.sperren.geschrieben, ERWARTET.sperren);
    assert.equal(s.support.geschrieben, ERWARTET.tickets);
    for (const [tab, n] of [["konto.nutzer", ERWARTET.konten], ["profil.profile", ERWARTET.profile], ["chat.unterhaltungen", ERWARTET.unterhaltungen], ["chat.nachrichten", ERWARTET.nachrichten],
      ["board.beitraege", ERWARTET.beitraege], ["moderation.meldungen", ERWARTET.meldungen], ["moderation.sperren", ERWARTET.sperren], ["support.tickets", ERWARTET.tickets], ["support.nachrichten", ERWARTET.tickets]]) {
      assert.equal(await einzel(`SELECT count(*)::int FROM ${tab}`), n, tab);
    }
  });

  test("7: gelöschte Konten, ihre Chats, abgelaufene und gelöschte Aushänge, Prüftickets fehlen", async () => {
    assert.equal(await einzel("SELECT count(*)::int FROM konto.nutzer WHERE id = '00000000-0000-4000-8000-000000000009'"), 0);
    assert.equal(await einzel("SELECT count(*)::int FROM chat.unterhaltungen WHERE id IN ('00000000-0000-4000-8000-000000000104', '00000000-0000-4000-8000-000000000105')"), 0);
    assert.deepEqual((await sql("SELECT titel FROM board.beitraege ORDER BY titel")).map((r) => r.titel), ["Fahrrad zu verschenken", "Spieleabend im Hof", "Suche Leiter"]);
    // gelöschte Nachricht ohne Inhalt, Bildnachricht ohne Text fehlt, Chat 103: nur die nicht gelöschte Seite ist Teilnehmer
    assert.equal(await einzel("SELECT count(*)::int FROM chat.nachrichten WHERE geloescht IS NOT NULL AND inhalt IS NULL"), 1);
    assert.equal(await einzel("SELECT count(*)::int FROM chat.nachrichten WHERE id = '00000000-0000-4000-8000-000000000204'"), 0);
    assert.deepEqual((await sql("SELECT user_id FROM chat.teilnehmer WHERE unterhaltung_id = '00000000-0000-4000-8000-000000000103'")).map((r) => r.user_id), ["00000000-0000-4000-8000-000000000006"]);
    assert.equal(await einzel("SELECT count(*)::int FROM support.tickets WHERE kategorie = 'sonstiges'"), 1);
  });

  test("9: ohne --demo-passwort ist bei allen Konten kein Passwort gesetzt", async () => {
    assert.equal(await einzel("SELECT count(*)::int FROM konto.nutzer WHERE passwort IS NOT NULL"), 0);
    assert.equal(await einzel("SELECT count(*)::int FROM konto.nutzer WHERE email = 'saos43@demo.example.com'"), 1, "Alt-CBC-Mail gelesen");
  });

  test("10: Abbildungen (Rollen, Board, Meldegründe, Treffer-Reihenfolge, privates Profil, Sperre)", async () => {
    assert.deepEqual((await sql("SELECT n.name, nr.rolle FROM konto.nutzer n JOIN konto.nutzer_rollen nr ON nr.nutzer_id = n.id WHERE n.name IN ('gandalf', 'gutz', 'sid') ORDER BY n.name")).map((r) => `${r.name}:${r.rolle}`), ["gandalf:owner", "gutz:admin", "sid:mitglied"]);
    assert.deepEqual((await sql("SELECT rechte FROM konto.rollen WHERE name = 'admin'"))[0].rechte.sort(), ["board.moderieren", "chat.moderieren", "moderation.bearbeiten", "profil.moderieren", "support.bearbeiten"]);
    assert.deepEqual((await sql("SELECT rechte FROM konto.rollen WHERE name = 'mitglied'"))[0].rechte, ["medien.hochladen"]);
    const board = Object.fromEntries((await sql("SELECT titel, kategorie, sichtbarkeit FROM board.beitraege")).map((r) => [r.titel, `${r.kategorie}/${r.sichtbarkeit}`]));
    assert.deepEqual(board, { "Fahrrad zu verschenken": "biete/oeffentlich", "Suche Leiter": "suche/angemeldet", "Spieleabend im Hof": "treffen/angemeldet" });
    assert.equal(await einzel("SELECT count(*)::int FROM board.zustimmungen"), 1);
    const m = Object.fromEntries((await sql("SELECT grund, status, notiz, quelle FROM moderation.meldungen")).map((r) => [`${r.grund}`, `${r.status}/${r.notiz}/${r.quelle}`]));
    assert.deepEqual(m, { sonstiges: "offen/Alter Grund: abuse/chat", spam: "erledigt/null/null" });
    assert.equal(await einzel("SELECT sichtbarkeit FROM profil.profile WHERE anzeigename = 'tifa'"), "privat");
    assert.equal(await einzel("SELECT sichtbarkeit FROM profil.profile WHERE anzeigename = 'sid'"), "angemeldet");
    assert.deepEqual((await sql("SELECT felder FROM profil.profile WHERE anzeigename IN ('madi', 'robin') ORDER BY anzeigename")).map((r) => r.felder), [{}, {}], "show_bio aus und leere Bio: kein Feld");
    assert.deepEqual((await sql("SELECT felder FROM profil.profile WHERE anzeigename = 'sid'"))[0].felder, { ueber_mich: "Hallo, ich bin sid." });
    assert.equal(await einzel("SELECT count(*)::int FROM moderation.sperren WHERE grund = 'Spam im Brett' AND bis > now()"), 1);
  });

  test("11: zweiter Lauf ändert nichts, keine neuen Events", () => {
    for (const [name, s] of Object.entries(b2.schritte)) assert.equal(s.geschrieben, 0, name);
    assert.equal(outbox2, outbox1);
    assert.ok(outbox1 >= ERWARTET.profile + ERWARTET.sperren, `Events da (${outbox1})`);
  });

  test("12: Quelle unverändert, Lese-Transaktion READ ONLY", async () => {
    assert.equal(b1.quelleReadOnly, true);
    assert.equal(await pruefsumme(), vorher);
  });

  test("13: nach Kernel-Verteilung sind chat.personen und board.autoren über profil.geaendert gefüllt, Gesperrte in chat.sperren", async () => {
    await warte(await u.mitQueue(), async () => (await einzel("SELECT count(*)::int FROM chat.personen")) === ERWARTET.profile && (await einzel("SELECT count(*)::int FROM board.autoren")) === ERWARTET.profile
      && (await einzel("SELECT count(*)::int FROM chat.sperren")) === 1);
    assert.equal(await einzel("SELECT anzeigename FROM chat.personen WHERE user_id = '00000000-0000-4000-8000-000000000004'"), "sid");
    assert.equal(await einzel("SELECT user_id FROM chat.sperren"), "00000000-0000-4000-8000-000000000010");
  });

  test("14 (kiez): nur aktive Module, kein matching-Schritt", () => {
    assert.deepEqual(Object.keys(b1.schritte), ["konto", "profil", "chat", "nachrichten", "board", "meldungen", "sperren", "support"]);
  });

  test("15: Bericht enthält keine Mail, keinen Namen, keinen Nachrichtentext", () => {
    const text = berichtText(b1) + JSON.stringify(b1);
    for (const verboten of ["@", "gandalf", "sid", "Hi sid", "Fahrrad", "Erfundenstr", "demo.example"]) assert.ok(!text.includes(verboten), verboten);
    assert.match(text, /konto: 10 gelesen, 9 geschrieben, übersprungen: 1× gelöscht oder pseudonymisiert/);
  });
});

describe("Teil B: Umzug für campus-match (mit Demo-Passwort)", { skip }, () => {
  let u, b, host, url;
  before(async () => {
    u = await umgebung("campus-match", ROLLEN_CAMPUS);
    // Orte: Berlin kommt genau einmal vor, Hamburg doppelt (nicht eindeutig) → nur Berlin bekommt einen Standort
    await admin(`INSERT INTO orte.ort (name, land, einwohner, lat, lng, punkt) VALUES
      ('Berlin', 'Germany', 3600000, 52.52, 13.405, ST_SetSRID(ST_MakePoint(13.405, 52.52), 4326)::geography),
      ('Hamburg', 'Germany', 1800000, 53.55, 10.0, ST_SetSRID(ST_MakePoint(10.0, 53.55), 4326)::geography),
      ('Hamburg', 'Austria', 1000, 47.0, 14.0, ST_SetSRID(ST_MakePoint(14.0, 47.0), 4326)::geography)`, NEU);
    b = await u.lauf({ demoPasswort: "Demo1234!" });
    host = kernel.erstelleHost({ router: u.k.router, log: () => {}, authentifiziere: (r) => u.k.authentifiziere(r), altcha: u.k.altcha });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => { await host?.stoppen(); await u?.ende(); });

  test("14 (campus-match): matching-Schritte statt board; Swipes und Treffer (user_a < user_b)", async () => {
    assert.deepEqual(Object.keys(b.schritte), ["konto", "profil", "standort", "chat", "nachrichten", "swipes", "treffer", "meldungen", "sperren", "support"]);
    assert.equal(b.schritte.swipes.geschrieben, ERWARTET.swipes);
    assert.equal(b.schritte.treffer.geschrieben, ERWARTET.treffer);
    assert.equal(await einzel("SELECT count(*)::int FROM matching.swipes"), ERWARTET.swipes);
    const t = (await sql("SELECT user_a, user_b FROM matching.treffer"))[0];
    assert.ok(t.user_a < t.user_b);
  });

  test("Standort nur bei eindeutigem Ort", async () => {
    const r = await sql("SELECT p.anzeigename FROM matching.standort s JOIN profil.profile p ON p.user_id = s.user_id ORDER BY 1");
    assert.deepEqual(r.map((x) => x.anzeigename), ["gutz", "robin", "sid"]);
  });

  test("9: mit --demo-passwort geht die Anmeldung über POST /api/konto/anmelden", async () => {
    const r = await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "sid@demo.example.com", passwort: "Demo1234!" }) });
    assert.equal(r.status, 200);
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const ich = await (await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).json();
    assert.equal(ich.nutzer.name, "sid");
    // Hero-Konto sieht seine Chats
    const chats = await (await fetch(`${url}/api/chat`, { headers: { cookie } })).json();
    assert.ok(JSON.stringify(chats).length > 20);
  });

  test("13: gesperrte Person in chat.sperren und matching.sperren, Kandidaten gefüllt", async () => {
    await warte(await u.mitQueue(), async () => (await einzel("SELECT count(*)::int FROM chat.sperren")) === 1 && (await einzel("SELECT count(*)::int FROM matching.sperren")) === 1
      && (await einzel("SELECT count(*)::int FROM matching.kandidaten")) === ERWARTET.profile);
  });
});
