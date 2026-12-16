import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { Readable } from "node:stream";
import { after, before, describe, test } from "node:test";
import { defineModul, erstelleHost, HttpFehler, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import { z } from "zod";
import { abholen } from "./abholen";
import { einstufen } from "./einstufen";
import { FakePostfach, mail } from "./fake-postfach.test-hilfe";
import mailEingangStandard, { mailEingangModul, MailEingangConfig } from "./index";
import { ImapPostfach, istAutoAntwort, textTeil, type ImapClient } from "./postfach";

/*
 * Akzeptanztests (docs/kernel/module/mail-eingang.md, Plan N-mail-eingang). automation ist ein Test-Modul mit denselben
 * Port-Schemas wie das echte (ausloesen/korrigieren); so steuert der Test die Einstufung und sieht, was gefragt wurde.
 * Das Postfach ist ein Fake, der Mail-Transport ist unter node --test immer ein Trockenlauf.
 */

const DB = "mail_eingang_test";
const CFG = { imap: { host: "imap.beispiel.test" } };
const ENV = { MAIL_EINGANG_IMAP_USER: "benutzer", MAIL_EINGANG_IMAP_PASS: "geheim-passwort" };
const KATEGORIEN = ["anfrage", "rechnung", "spam", "sonstiges"];

// ---- Test-Modul automation ---------------------------------------------------------------------------------------
interface Aufruf { quelle: string; ref: string; text: string; erzeugen: boolean | undefined }
const aufrufe: Aufruf[] = [];
const laeufe = new Map<string, { lauf: string; text: string; kategorie: string | null }>();
const korrekturen: { lauf: string; kategorie: string; text: string }[] = [];
type Urteil = { kategorie: string | null; verfahren: "regel" | "modell" | "fehler"; entwurf: string | null };
const automationZustand: { wirft: boolean; urteil: (ein: Aufruf) => Urteil } = {
  wirft: false,
  urteil: () => ({ kategorie: "anfrage", verfahren: "modell", entwurf: "Guten Tag, danke für Ihre Nachricht." }),
};
const shaSync = (t: string) => createHash("sha256").update(t).digest("hex");

const automation = defineModul({
  name: "automation", version: "0.1.0", zweck: "Test-Ersatz für automation.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "automation.aktion": z.object({ lauf: z.uuid(), quelle: z.string(), ref: z.string(), kategorie: z.string(), aktion: z.string() }).strict() } },
  ports: {
    ausloesen: {
      ein: z.object({ quelle: z.string(), ref: z.string().min(1).max(200), text: z.string().min(1).max(20_000), erzeugen: z.boolean().optional() }).strict(),
      aus: z.object({ lauf: z.uuid(), kategorie: z.string().nullable(), verfahren: z.enum(["regel", "modell", "fehler"]), entwurf: z.string().nullable() }).strict(),
      fn: async (ein: Aufruf) => {
        aufrufe.push(ein);
        if (automationZustand.wirft) throw new Error("llm ist aus");
        const schluessel = `${ein.quelle}:${ein.ref}`;
        const alt = laeufe.get(schluessel);
        if (alt) return { lauf: alt.lauf, kategorie: alt.kategorie, verfahren: "regel" as const, entwurf: null };
        const u = automationZustand.urteil(ein);
        const lauf = randomUUID();
        laeufe.set(lauf, { lauf, text: ein.text, kategorie: u.kategorie });
        laeufe.set(schluessel, { lauf, text: ein.text, kategorie: u.kategorie });
        return { lauf, kategorie: u.kategorie, verfahren: u.verfahren, entwurf: ein.erzeugen ? u.entwurf : null };
      },
    },
    korrigieren: {
      ein: z.object({ lauf: z.uuid(), kategorie: z.string().min(1).max(100), text: z.string().min(1).max(20_000) }).strict(),
      aus: z.object({ label: z.uuid() }).strict(),
      fn: async (ein: { lauf: string; kategorie: string; text: string }) => {
        const l = laeufe.get(ein.lauf);
        if (!l) throw new HttpFehler("nicht_gefunden", "Lauf gibt es nicht");
        if (!KATEGORIEN.includes(ein.kategorie)) throw new HttpFehler("ungueltig", "Kategorie gibt es nicht");
        if (shaSync(l.text) !== shaSync(ein.text)) throw new HttpFehler("konflikt", "Der Text gehört nicht zu diesem Lauf");
        korrekturen.push(ein);
        return { label: randomUUID() };
      },
    },
  },
});

const NUTZER: Record<string, { id: string; rechte: ReadonlySet<string> }> = {
  chef: { id: "9c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["mail-eingang.lesen", "mail-eingang.freigeben"]) },
  leser: { id: "2c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["mail-eingang.lesen"]) },
  nix: { id: "4c8f5c1e-1111-4222-8333-444455556666", rechte: new Set() },
};

describe("mail-eingang ohne DB", () => {
  test("Manifest gültig, kein Import aus anderen Modulen, Rechte, Events, Jobs und Secrets wie im Entwurf", () => {
    const m = mailEingangStandard;
    assert.deepEqual(pruefeManifest(m), []);
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
    assert.equal(m.name, "mail-eingang");
    assert.deepEqual(m.braucht, ["automation"]);
    assert.deepEqual(m.nutzt ?? [], []);
    assert.deepEqual([...m.rechte].sort(), ["mail-eingang.freigeben", "mail-eingang.lesen"]);
    assert.deepEqual(Object.keys(m.events!.sendet!).sort(), ["mail-eingang.eingegangen", "mail-eingang.entwurf_erstellt"]);
    assert.deepEqual(m.secrets, ["MAIL_EINGANG_IMAP_USER", "MAIL_EINGANG_IMAP_PASS"]);
    assert.deepEqual(Object.keys(m.jobs!).sort(), ["abholen", "aufraeumen"]);
    assert.equal(m.jobs!.abholen!.cron, "*/5 * * * *");
    assert.deepEqual((m.daten as readonly { tabelle: string }[]).map((d) => d.tabelle), ["received_mails", "outgoing_drafts"]);
  });

  test("Config: Standardwerte (auto_send false, aufbewahrungTage null), tls: false nur lokal, Fremdfelder und Wertebereiche", () => {
    const ok = MailEingangConfig.parse(CFG);
    assert.deepEqual(ok, { imap: { host: "imap.beispiel.test", port: 993, ordner: "INBOX", tls: true }, auto_send: false, aufbewahrungTage: null, proLauf: 50 });
    assert.equal(MailEingangConfig.safeParse({ imap: { host: "localhost", tls: false } }).success, true);
    assert.equal(MailEingangConfig.safeParse({ imap: { host: "127.0.0.1", tls: false } }).success, true);
    const schlecht: unknown[] = [
      {}, { imap: { host: "imap.beispiel.test", tls: false } }, { imap: { host: "" } }, { imap: { host: "x", port: 0 } }, { imap: { host: "x", port: 70000 } },
      { imap: { host: "x", extra: 1 } }, { ...CFG, extra: 1 }, { ...CFG, aufbewahrungTage: 0 }, { ...CFG, proLauf: 0 }, { ...CFG, proLauf: 501 },
      { ...CFG, auto_send: "ja" }, { imap: { host: "x", ordner: "" } },
    ];
    for (const c of schlecht) assert.equal(MailEingangConfig.safeParse(c).success, false, JSON.stringify(c));
  });

  test("Kernel lädt nur mit automation, gültiger Config und beiden Secrets", async () => {
    const lade = (o: { manifeste?: any[]; env?: Record<string, string>; config?: unknown }) => ladeKernel({
      manifeste: o.manifeste ?? [mailEingangModul({ postfach: () => new FakePostfach() }), automation], env: o.env ?? ENV, log: () => {},
      tenant: { module: { "mail-eingang": o.config ?? CFG, automation: {} } },
    });
    await assert.rejects(lade({ manifeste: [mailEingangModul()] }), /automation/);
    await assert.rejects(lade({ env: {} }), /MAIL_EINGANG_IMAP_USER/);
    await assert.rejects(lade({ env: { MAIL_EINGANG_IMAP_USER: "u" } }), /MAIL_EINGANG_IMAP_PASS/);
    await assert.rejects(lade({ config: {} }), /mail-eingang/);
    const k = await lade({});
    await k.stoppen();
  });
});

describe("IMAP-Adapter: nur lesend", () => {
  /** Zeichnet jeden Aufruf auf; alles, was der Adapter nicht kennen soll (Flags, Löschen, Verschieben, Anhängen …), landet als "unerlaubt:". */
  function aufzeichner(mails: { uid: number; m: object }[], texte: Record<string, string> = {}) {
    const log: string[] = [];
    const echt = {
      connect: async () => { log.push("connect"); },
      mailboxOpen: async (pfad: string, opt: unknown) => { log.push(`mailboxOpen:${pfad}:${JSON.stringify(opt)}`); return { uidValidity: 77n }; },
      search: async (q: unknown, opt: unknown) => { log.push(`search:${JSON.stringify(q)}:${JSON.stringify(opt)}`); return mails.map((x) => x.uid); },
      fetch: async function* (range: string, q: unknown, opt: unknown) { log.push(`fetch:${range}:${JSON.stringify(opt)}:${Object.keys(q as object).join(",")}`); for (const x of mails) yield { uid: x.uid, ...x.m }; },
      download: async (range: string, teil: string, opt: unknown) => {
        log.push(`download:${range}:${teil}:${JSON.stringify(opt)}`);
        return { meta: {}, content: Readable.from([Buffer.from(texte[`${range}:${teil}`] ?? "", "utf8")]) };
      },
      logout: async () => { log.push("logout"); },
      close: () => { log.push("close"); },
    };
    const client = new Proxy(echt, { get: (t, p) => (p in t ? (t as any)[p] : (...a: unknown[]) => { log.push(`unerlaubt:${String(p)}(${a.length})`); }) });
    return { log, client: client as unknown as ImapClient };
  }
  const zugang = { host: "imap.beispiel.test", port: 993, ordner: "Eingang", tls: true, user: "u", pass: "p" };

  test("Ordner nur lesend geöffnet (readOnly), nur lesende Befehle, Abmelden am Ende", async () => {
    const a = aufzeichner([
      { uid: 3, m: { envelope: { from: [{ address: "a@beispiel.test" }], replyTo: [{ address: "r@beispiel.test" }], subject: "Hallo", messageId: "<x@y>", date: new Date("2026-12-01T10:00:00Z") },
        bodyStructure: { type: "multipart/alternative", childNodes: [{ part: "1", type: "text/plain" }, { part: "2", type: "text/html" }] },
        headers: Buffer.from("Auto-Submitted: auto-replied\r\n") } },
      { uid: 4, m: { envelope: { from: [{ address: "b@beispiel.test" }], subject: "Nur HTML" }, bodyStructure: { type: "text/html" } } },
      { uid: 5, m: { envelope: { from: [{ address: "c@beispiel.test" }], subject: "Einfach" }, bodyStructure: { type: "text/plain" } } },
    ], { "3:1": "Hallo Welt äöü", "5:1": "Einfacher Text" });
    const p = new ImapPostfach(zugang, () => a.client);
    const offen = await p.oeffne();
    assert.equal(offen.uidValidity, "77");
    const mails = [];
    for await (const m of offen.neue(2, 10)) mails.push(m);
    await offen.schliesse();

    assert.equal(a.log.filter((l) => l.startsWith("unerlaubt")).length, 0, a.log.join("\n"));
    assert.deepEqual(a.log.filter((l) => l.startsWith("mailboxOpen")), ['mailboxOpen:Eingang:{"readOnly":true}']);
    for (const verboten of ["messageFlagsAdd", "messageFlagsSet", "messageFlagsRemove", "messageDelete", "messageMove", "messageCopy", "append", "mailboxCreate", "mailboxDelete", "mailboxRename"]) {
      assert.ok(!a.log.some((l) => l.includes(verboten)), verboten);
    }
    assert.ok(a.log.every((l) => /^(connect|mailboxOpen|search|fetch|download|logout)/.test(l)), a.log.join("\n"));
    assert.equal(a.log.at(-1), "logout");
    assert.ok(a.log.some((l) => l.startsWith('search:{"uid":"3:*"}')), "ab UID 3");

    assert.deepEqual(mails.map((m) => m.uid), [3, 4, 5]);
    assert.equal(mails[0]!.text, "Hallo Welt äöü");
    assert.equal(mails[0]!.von, "a@beispiel.test");
    assert.equal(mails[0]!.antwortAn, "r@beispiel.test");
    assert.equal(mails[0]!.messageId, "<x@y>");
    assert.equal(mails[0]!.autoAntwort, true);
    assert.equal(mails[1]!.text, null, "HTML ohne text/plain: kein Text, keine Umwandlung");
    assert.equal(mails[2]!.text, "Einfacher Text");
    assert.ok(a.log.includes('download:3:1:{"uid":true,"maxBytes":100000}'));
    assert.ok(!a.log.some((l) => l.startsWith("download:4")), "HTML-Teil wird nicht geladen");
  });

  test("Höchstens `max` Mails, UID-Filter (n:* liefert immer die letzte), leeres Postfach", async () => {
    const eine = (uid: number) => ({ uid, m: { envelope: { from: [{ address: "a@b.test" }] }, bodyStructure: { type: "text/plain" } } });
    const a = aufzeichner([eine(8), eine(9), eine(10)]);
    const offen = await new ImapPostfach(zugang, () => a.client).oeffne();
    const uids = [];
    for await (const m of offen.neue(8, 1)) uids.push(m.uid);
    assert.deepEqual(uids, [9]);
    assert.ok(a.log.some((l) => l.startsWith("fetch:9:")), "nur die gewählte UID wird geholt");
    const leer = [];
    for await (const m of (await new ImapPostfach(zugang, () => aufzeichner([eine(8)]).client).oeffne()).neue(8, 5)) leer.push(m);
    assert.deepEqual(leer, []);
  });

  test("Fehler beim Verbinden: Meldung ohne Serverantwort", async () => {
    const kaputt = { connect: async () => { throw Object.assign(new Error("Server sagte: user geheim@beispiel.test unbekannt"), { code: "ECONNREFUSED" }); }, close: () => {} } as unknown as ImapClient;
    await assert.rejects(new ImapPostfach(zugang, () => kaputt).oeffne(), (e: Error) => /ECONNREFUSED/.test(e.message) && !/geheim/.test(e.message));
  });

  test("textTeil und istAutoAntwort", () => {
    assert.equal(textTeil({ type: "text/plain" }), "1");
    assert.equal(textTeil({ type: "text/html" }), null);
    assert.equal(textTeil({ type: "multipart/mixed", childNodes: [{ part: "1", type: "text/plain", disposition: "attachment" }, { part: "2", type: "text/plain" }] }), "2");
    assert.equal(textTeil({ type: "multipart/mixed", childNodes: [{ part: "1", type: "multipart/alternative", childNodes: [{ part: "1.1", type: "text/plain" }] }] }), "1.1");
    assert.equal(textTeil(undefined), null);
    const h = (s: string) => istAutoAntwort(Buffer.from(s));
    assert.equal(h(""), false);
    assert.equal(h("Auto-Submitted: no\r\n"), false);
    assert.equal(h("Auto-Submitted: auto-replied\r\n"), true);
    assert.equal(h("Precedence: bulk\r\n"), true);
    assert.equal(h("Precedence: junk\r\n"), true);
    assert.equal(h("Precedence: normal\r\n"), false);
    assert.equal(h("List-Id: <liste.beispiel.test>\r\n"), true);
    assert.equal(h("auto-submitted:\r\n  auto-generated\r\n"), true, "gefaltete Zeile");
    assert.equal(istAutoAntwort(undefined), false);
  });
});

describe("mail-eingang gegen Postgres", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis = "";
  let ctx: ModulKontext<MailEingangConfig>;
  const fake = new FakePostfach();
  const modul = mailEingangModul({ postfach: () => fake });
  const meldungen: string[] = [];

  before(async () => {
    t = await testDb(DB, ["mail_eingang", "automation"]);
    k = await ladeKernel({
      manifeste: [modul, automation], db: t.db, queue: false, env: ENV,
      log: (stufe, nachricht, daten) => { meldungen.push(`${stufe} ${nachricht} ${JSON.stringify(daten ?? {})}`); },
      tenant: { module: { "mail-eingang": CFG, automation: {} } },
    });
    ctx = k.module.find((m) => m.manifest.name === "mail-eingang")!.kontext as ModulKontext<MailEingangConfig>;
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => NUTZER[String(req.headers["x-test"])] ?? null });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const sql = async (s: string) => (await admin(s, DB)).rows;
  const holen = (c: ModulKontext<MailEingangConfig> = ctx) => abholen(c as never, fake);
  const job = (name: string, c: ModulKontext<MailEingangConfig> = ctx) => modul.jobs![name]!.handler({}, c as never);
  const mitConfig = (teil: Record<string, unknown>) => ({ ...ctx, config: { ...ctx.config, ...teil } }) as ModulKontext<MailEingangConfig>;
  const api = async (methode: string, pfad: string, body?: unknown, wer = "chef") => {
    const r = await fetch(`${basis}/api/mail-eingang${pfad}`, {
      method: methode, headers: { "x-test": wer, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const eventZahl = async (name: string) => (await sql(`SELECT count(*)::int AS n FROM kernel.outbox WHERE name = '${name}'`))[0].n as number;
  const ausgang = async () => (await sql("SELECT an, vorlage, schluessel, daten FROM kernel.mail_outbox WHERE modul = 'mail-eingang' ORDER BY id")) as { an: string; vorlage: string; schluessel: string; daten: any }[];

  /** Leerer Anfangszustand für jeden Test. Das Audit ist append-only und bleibt, Tests filtern dort nach IDs. */
  async function neu() {
    await sql("TRUNCATE mail_eingang.received_mails CASCADE");
    await sql("UPDATE mail_eingang.postfach_stand SET uid_validity = NULL, letzte_uid = 0");
    await sql("DELETE FROM kernel.outbox");
    await sql("DELETE FROM kernel.mail_outbox WHERE modul = 'mail-eingang'");
    fake.uidValidity = "1";
    fake.mails = [];
    fake.ereignisse.length = 0;
    fake.kaputt = false;
    aufrufe.length = 0;
    laeufe.clear();
    korrekturen.length = 0;
    meldungen.length = 0;
    automationZustand.wirft = false;
    automationZustand.urteil = () => ({ kategorie: "anfrage", verfahren: "modell", entwurf: "Guten Tag, danke für Ihre Nachricht." });
  }

  test("Manifest und smoke im Kernel grün; Tabellen nur im Schema mail_eingang", async () => {
    await neu();
    assert.equal((await k.smoke()).ok, true);
    const tabellen = await sql("SELECT table_schema, table_name FROM information_schema.tables WHERE table_name IN ('received_mails','outgoing_drafts','postfach_stand') ORDER BY 2");
    assert.deepEqual(tabellen.map((r) => `${r.table_schema}.${r.table_name}`), ["mail_eingang.outgoing_drafts", "mail_eingang.postfach_stand", "mail_eingang.received_mails"]);
    assert.equal((await sql("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'mail_eingang'"))[0].n, 3);
  });

  test("Smoke nur Dry-Run: keine Zeile in received_mails, keine Mail in der Outbox, Postfach nur geöffnet und geschlossen", async () => {
    await neu();
    fake.mails = [mail(1), mail(2)];
    const bericht = await k.smoke();
    assert.equal(bericht.ok, true);
    assert.deepEqual(fake.ereignisse, ["oeffne", "schliesse"]);
    assert.equal((await sql("SELECT count(*)::int AS n FROM mail_eingang.received_mails"))[0].n, 0);
    assert.equal((await ausgang()).length, 0);
    assert.equal(aufrufe.length, 0, "kein Einstufen");
    fake.kaputt = true;
    assert.equal((await k.smoke()).ok, false, "Postfach nicht erreichbar = rot");
  });

  test("Abholen: 3 neue Mails → 3 Zeilen und 3 Events, letzte_uid = höchste UID; zweiter Lauf ohne neue Mails ändert nichts", async () => {
    await neu();
    fake.mails = [mail(5), mail(7, { text: "Zweite Mail" }), mail(6)];
    await holen();
    const z = await sql("SELECT uid, absender, betreff, text, status, eingegangen FROM mail_eingang.received_mails ORDER BY uid");
    assert.deepEqual(z.map((r) => Number(r.uid)), [5, 6, 7]);
    assert.equal(z[0].absender, "absender5@beispiel.test");
    assert.equal(z[0].betreff, "Betreff 5");
    assert.equal(z[1].text, "Text der Mail 6");
    assert.ok(z.every((r) => r.status === "neu"));
    assert.equal(await eventZahl("mail-eingang.eingegangen"), 3);
    const ev = await sql("SELECT daten FROM kernel.outbox WHERE name = 'mail-eingang.eingegangen'");
    const ids = new Set((await sql("SELECT id FROM mail_eingang.received_mails")).map((r) => r.id));
    assert.deepEqual(new Set(ev.map((e) => e.daten.id)), ids);
    assert.ok(ev.every((e) => Object.keys(e.daten).join() === "id"), "Event trägt nur die ID");
    const stand = (await sql("SELECT uid_validity, letzte_uid FROM mail_eingang.postfach_stand"))[0];
    assert.deepEqual({ v: stand.uid_validity, u: Number(stand.letzte_uid) }, { v: "1", u: 7 });

    fake.ereignisse.length = 0;
    await holen();
    assert.equal((await sql("SELECT count(*)::int AS n FROM mail_eingang.received_mails"))[0].n, 3);
    assert.equal(await eventZahl("mail-eingang.eingegangen"), 3);
    assert.deepEqual(fake.ereignisse, ["oeffne", "neue:7:50", "schliesse"]);
  });

  test("proLauf = 2: erst 2 Mails, beim nächsten Lauf der Rest", async () => {
    await neu();
    fake.mails = [mail(1), mail(2), mail(3), mail(4), mail(5)];
    const c = mitConfig({ proLauf: 2 });
    await holen(c);
    assert.deepEqual((await sql("SELECT uid FROM mail_eingang.received_mails ORDER BY uid")).map((r) => Number(r.uid)), [1, 2]);
    await holen(c);
    await holen(c);
    assert.deepEqual((await sql("SELECT uid FROM mail_eingang.received_mails ORDER BY uid")).map((r) => Number(r.uid)), [1, 2, 3, 4, 5]);
  });

  test("Doppelt: gleiche Message-ID nach UIDVALIDITY-Wechsel → eine Zeile, Zählung beginnt von vorn", async () => {
    await neu();
    fake.mails = [mail(1), mail(2)];
    await holen();
    fake.uidValidity = "2";
    fake.mails = [mail(1), mail(2), mail(3)]; // gleiche Message-IDs, neue Zählung
    await holen();
    assert.equal((await sql("SELECT count(*)::int AS n FROM mail_eingang.received_mails"))[0].n, 3);
    assert.equal(await eventZahl("mail-eingang.eingegangen"), 3, "nur für wirklich neue Mails ein Event");
    const stand = (await sql("SELECT uid_validity, letzte_uid FROM mail_eingang.postfach_stand"))[0];
    assert.deepEqual({ v: stand.uid_validity, u: Number(stand.letzte_uid) }, { v: "2", u: 3 });
  });

  test("Abholen: Absender aus Reply-To vor From, NUL-Zeichen und Überlängen werden bereinigt, HTML-only → ohne_text", async () => {
    await neu();
    fake.mails = [
      mail(1, { von: "ich@beispiel.test", antwortAn: "antwort@beispiel.test" }),
      mail(2, { betreff: "A\u0000B".padEnd(1500, "x"), text: "T\u0000" + "y".repeat(30_000) }),
      mail(3, { text: null }),
    ];
    await holen();
    const z = await sql("SELECT uid, absender, betreff, length(text) AS l, status FROM mail_eingang.received_mails ORDER BY uid");
    assert.equal(z[0].absender, "antwort@beispiel.test");
    assert.equal(z[1].betreff.length, 1000);
    assert.ok(!z[1].betreff.includes("\u0000"));
    assert.equal(z[1].l, 20_000);
    assert.equal(z[2].status, "ohne_text");
  });

  test("Postfach nicht erreichbar: Job wirft ohne Inhalt, Stand bleibt", async () => {
    await neu();
    fake.kaputt = true;
    await assert.rejects(holen(), (e: Error) => e.message === "Abholen fehlgeschlagen");
    assert.equal((await sql("SELECT count(*)::int AS n FROM mail_eingang.received_mails"))[0].n, 0);
  });

  test("Keine Personendaten im Log: weder Absender noch Betreff noch Text, auch nicht bei Fehlern; keine Secrets", async () => {
    await neu();
    fake.mails = [mail(1, { von: "geheim.person@beispiel.test", betreff: "GEHEIMER BETREFF", text: "GEHEIMER TEXT" })];
    await holen();
    fake.kaputt = true;
    await holen().catch(() => {});
    assert.ok(meldungen.length >= 2, "es wird geloggt");
    const alles = meldungen.join("\n");
    assert.ok(!/geheim\.person|GEHEIMER|ECONNREFUSED|geheim-passwort/.test(alles), alles);
  });
  // ---- Schritt 2: Einstufen, Korrektur, Hörer, Leseroutes ------------------------------------------------------------
  const stufe = (c: ModulKontext<MailEingangConfig> = ctx) => einstufen(c as never);
  const zeilen = async () => (await sql("SELECT id, uid, status, kategorie, lauf_id FROM mail_eingang.received_mails ORDER BY uid")) as { id: string; uid: string; status: string; kategorie: string | null; lauf_id: string | null }[];

  test("Einstufen: Port liefert Kategorie → eingestuft mit lauf_id; Text = Betreff + Mailtext; quelle und ref stimmen", async () => {
    await neu();
    automationZustand.urteil = () => ({ kategorie: "rechnung", verfahren: "regel", entwurf: null });
    fake.mails = [mail(1)];
    await holen();
    await stufe();
    const [z] = await zeilen();
    assert.deepEqual({ s: z!.status, k: z!.kategorie }, { s: "eingestuft", k: "rechnung" });
    assert.ok(z!.lauf_id);
    assert.equal(aufrufe.length, 1);
    assert.deepEqual(aufrufe[0], { quelle: "mail-eingang", ref: z!.id, text: "Betreff: Betreff 1\n\nText der Mail 1", erzeugen: true });
    await stufe();
    assert.equal(aufrufe.length, 1, "eingestufte Mails werden nicht noch einmal gefragt");
  });

  test("Einstufen: verfahren = fehler → Status fehler ohne Kategorie; Port wirft → bleibt neu, nächster Lauf stuft ein; text = null → ohne_text ohne Portaufruf", async () => {
    await neu();
    fake.mails = [mail(1), mail(2, { text: null }), mail(3)];
    await holen();
    automationZustand.urteil = (ein) => (ein.text.includes("Mail 1") ? { kategorie: null, verfahren: "fehler", entwurf: null } : { kategorie: "spam", verfahren: "modell", entwurf: null });
    automationZustand.wirft = true;
    await stufe();
    assert.deepEqual((await zeilen()).map((z) => z.status), ["neu", "ohne_text", "neu"]);
    assert.ok(meldungen.some((m) => m.includes("Einstufen nicht möglich")));
    automationZustand.wirft = false;
    aufrufe.length = 0;
    await stufe();
    assert.deepEqual((await zeilen()).map((z) => [z.status, z.kategorie]), [["fehler", null], ["ohne_text", null], ["eingestuft", "spam"]]);
    assert.equal(aufrufe.length, 2, "die Mail ohne Text wurde nie gefragt");
    assert.ok(aufrufe.every((a) => !a.text.includes("Mail 2")));
  });

  test("Einstufen: höchstens proLauf Mails je Lauf, älteste zuerst", async () => {
    await neu();
    fake.mails = [mail(1), mail(2), mail(3)];
    await holen();
    await stufe(mitConfig({ proLauf: 2 }));
    assert.deepEqual((await zeilen()).map((z) => z.status), ["eingestuft", "eingestuft", "neu"]);
  });

  test("Entwurf: Port liefert Text → outgoing_drafts offen (Empfänger = Absender, Betreff Re: …) und Event entwurf_erstellt; ohne Freigabe keine Mail", async () => {
    await neu();
    fake.mails = [mail(1)];
    await holen();
    await stufe();
    const d = await sql("SELECT d.id, d.mail_id, d.empfaenger, d.betreff, d.text, d.status, d.freigegeben_von FROM mail_eingang.outgoing_drafts d");
    assert.equal(d.length, 1);
    assert.deepEqual({ ...d[0], id: undefined, mail_id: undefined }, { id: undefined, mail_id: undefined, empfaenger: "absender1@beispiel.test", betreff: "Re: Betreff 1", text: "Guten Tag, danke für Ihre Nachricht.", status: "offen", freigegeben_von: null });
    assert.equal(d[0].mail_id, (await zeilen())[0]!.id);
    const ev = await sql("SELECT daten FROM kernel.outbox WHERE name = 'mail-eingang.entwurf_erstellt'");
    assert.deepEqual(ev.map((e) => e.daten), [{ id: d[0].id, mail: d[0].mail_id }]);
    assert.equal((await ausgang()).length, 0, "ohne Freigabe geht nichts raus");
    await stufe();
    assert.equal((await sql("SELECT count(*)::int AS n FROM mail_eingang.outgoing_drafts"))[0].n, 1);
  });

  test("Kein Entwurf bei fehler und bei leerem Entwurfstext", async () => {
    await neu();
    fake.mails = [mail(1), mail(2)];
    await holen();
    automationZustand.urteil = (ein) => (ein.text.includes("Mail 1") ? { kategorie: null, verfahren: "fehler", entwurf: "Sollte nie gespeichert werden" } : { kategorie: "anfrage", verfahren: "modell", entwurf: "   " });
    await stufe();
    assert.equal((await sql("SELECT count(*)::int AS n FROM mail_eingang.outgoing_drafts"))[0].n, 0);
    assert.equal(await eventZahl("mail-eingang.entwurf_erstellt"), 0);
  });

  test("Schleifenschutz: automatische Mails und ungültige Absender → erzeugen: false, kein Entwurf, aber eingestuft", async () => {
    await neu();
    fake.mails = [
      mail(1, { autoAntwort: true }), mail(2, { von: "Nur Name ohne Adresse" }), mail(3, { von: "liste@beispiel.test", autoAntwort: true }), mail(4),
    ];
    await holen();
    await stufe();
    assert.deepEqual(aufrufe.map((a) => a.erzeugen), [false, false, false, true]);
    assert.deepEqual((await zeilen()).map((z) => z.status), ["eingestuft", "eingestuft", "eingestuft", "eingestuft"]);
    assert.equal((await sql("SELECT count(*)::int AS n FROM mail_eingang.outgoing_drafts"))[0].n, 1);
    assert.equal((await sql("SELECT empfaenger FROM mail_eingang.outgoing_drafts"))[0].empfaenger, "absender4@beispiel.test");
  });

  test("Job abholen: holt, stuft ein; ist das Postfach weg, werden vorhandene neu-Mails trotzdem eingestuft und der Job wirft", async () => {
    await neu();
    fake.mails = [mail(1)];
    await job("abholen");
    assert.deepEqual((await zeilen()).map((z) => z.status), ["eingestuft"]);
    await sql("UPDATE mail_eingang.received_mails SET status = 'neu', lauf_id = NULL, kategorie = NULL");
    laeufe.clear();
    fake.kaputt = true;
    await assert.rejects(job("abholen"), (e: Error) => e.message === "Abholen fehlgeschlagen");
    assert.deepEqual((await zeilen()).map((z) => z.status), ["eingestuft"]);
  });

  test("Keine Personendaten im Log auch beim Einstufen (Port wirft mit Inhalt in der Meldung)", async () => {
    await neu();
    fake.mails = [mail(1, { von: "geheim.person@beispiel.test", betreff: "GEHEIMER BETREFF", text: "GEHEIMER TEXT" })];
    await holen();
    automationZustand.urteil = () => { throw new Error("GEHEIMER TEXT im Fehler"); };
    await stufe();
    assert.ok(meldungen.some((m) => m.includes("Einstufen nicht möglich")));
    assert.ok(!/geheim\.person|GEHEIMER/.test(meldungen.join("\n")), meldungen.join("\n"));
  });

  test("Korrektur: ruft automation.korrigieren mit demselben Text (Hash passt), zieht die Kategorie der Mail nach, Audit mit Akteur ohne Text", async () => {
    await neu();
    fake.mails = [mail(1)];
    await holen();
    await stufe();
    const id = (await zeilen())[0]!.id;
    const r = await api("POST", `/${id}/kategorie`, { kategorie: "rechnung" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { kategorie: "rechnung" });
    assert.equal(korrekturen.length, 1);
    assert.equal(korrekturen[0]!.text, aufrufe[0]!.text);
    assert.equal(korrekturen[0]!.lauf, (await zeilen())[0]!.lauf_id);
    assert.equal((await zeilen())[0]!.kategorie, "rechnung");
    const audit = await sql(`SELECT akteur, aktion, details FROM kernel.audit WHERE modul = 'mail_eingang' AND aktion = 'kategorie_korrigiert' AND ziel = '${id}'`);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].akteur, NUTZER.chef!.id);
    assert.ok(!JSON.stringify(audit).includes("Text der Mail"));
  });

  test("Korrektur: unbekannte Kategorie 400, Text weicht ab 409, ohne Lauf 409, unbekannte Mail 404, nur lesen 403; Fehlermeldung ohne Interna", async () => {
    await neu();
    fake.mails = [mail(1), mail(2, { text: null })];
    await holen();
    await stufe();
    const [a, b] = await zeilen();
    const unbekannt = await api("POST", `/${a!.id}/kategorie`, { kategorie: "gibtsnicht" });
    assert.equal(unbekannt.status, 400);
    assert.ok(!/Lauf|automation|hash/i.test(JSON.stringify(unbekannt.json)));
    await sql(`UPDATE mail_eingang.received_mails SET text = 'ganz anderer Text' WHERE id = '${a!.id}'`);
    assert.equal((await api("POST", `/${a!.id}/kategorie`, { kategorie: "spam" })).status, 409);
    assert.equal((await api("POST", `/${b!.id}/kategorie`, { kategorie: "spam" })).status, 409, "ohne Lauf");
    assert.equal((await api("POST", `/${randomUUID()}/kategorie`, { kategorie: "spam" })).status, 404);
    assert.equal((await api("POST", `/${a!.id}/kategorie`, { kategorie: "spam" }, "leser")).status, 403);
    assert.equal(korrekturen.length, 0);
  });

  test("Hörer automation.aktion: quelle mail-eingang setzt aktion (idempotent); fremde Quelle, unbekannte ID oder fremdes ref ändern nichts", async () => {
    await neu();
    fake.mails = [mail(1), mail(2)];
    await holen();
    const [a, b] = await zeilen();
    const hoere = modul.events!.hoert!["automation.aktion"]!;
    const ev = (ref: string, quelle = "mail-eingang", aktion = "rechnung_pruefen") => ({ lauf: randomUUID(), quelle, ref, kategorie: "rechnung", aktion });
    await hoere(ev(a!.id), ctx);
    await hoere(ev(a!.id), ctx);
    await hoere(ev(b!.id, "kontakt"), ctx);
    await hoere(ev(randomUUID()), ctx);
    await hoere(ev("keine-uuid"), ctx);
    const aktionen = (await sql("SELECT aktion FROM mail_eingang.received_mails ORDER BY uid")).map((r) => r.aktion);
    assert.deepEqual(aktionen, ["rechnung_pruefen", null]);
    await assert.rejects(hoere({ quatsch: 1 }, ctx));
  });

  test("Posteingang: Liste ohne Volltext, Filter, Blättern mit 50 je Seite; Detail mit Text und Entwurf; 404", async () => {
    await neu();
    await sql(`INSERT INTO mail_eingang.received_mails (uid_validity, uid, absender, betreff, text, eingegangen, status, kategorie)
               SELECT '1', g, 'a' || g || '@beispiel.test', 'B' || g, 'GEHEIMTEXT' || g, '2026-12-01T10:00:00Z'::timestamptz + (g / 2) * interval '1 minute',
                      CASE WHEN g % 3 = 0 THEN 'fehler' ELSE 'eingestuft' END, CASE WHEN g % 2 = 0 THEN 'spam' ELSE 'rechnung' END FROM generate_series(1, 60) g`);
    const s1 = await api("GET", "");
    assert.equal(s1.status, 200);
    assert.equal(s1.json.mails.length, 50);
    assert.equal(s1.json.autoSend, false);
    assert.ok(s1.json.weiter);
    assert.ok(!JSON.stringify(s1.json).includes("GEHEIMTEXT"), "Liste ohne Volltext");
    assert.deepEqual(Object.keys(s1.json.mails[0]).sort(), ["absender", "aktion", "betreff", "eingegangen", "entwurf", "id", "kategorie", "status"]);
    const zeiten = s1.json.mails.map((m: any) => m.eingegangen);
    assert.deepEqual([...zeiten].sort().reverse(), zeiten, "neueste zuerst");
    const s2 = await api("GET", `?vor=${s1.json.weiter}`);
    assert.equal(s2.json.mails.length, 10);
    assert.equal(s2.json.weiter, null);
    const alle = new Set([...s1.json.mails, ...s2.json.mails].map((m: any) => m.id));
    assert.equal(alle.size, 60, "keine Mail doppelt oder verloren");
    assert.equal((await api("GET", "?status=fehler")).json.mails.length, 20);
    assert.equal((await api("GET", "?kategorie=spam&status=fehler")).json.mails.length, 10);
    assert.equal((await api("GET", "", undefined, "leser")).status, 200);

    fake.mails = [mail(100, { text: "Sichtbarer Volltext" })];
    await holen();
    await stufe();
    const id = (await sql("SELECT id FROM mail_eingang.received_mails WHERE uid = 100"))[0].id;
    const d = await api("GET", `/${id}`);
    assert.equal(d.status, 200);
    assert.equal(d.json.text, "Sichtbarer Volltext");
    assert.equal(d.json.autoSend, false);
    assert.equal(d.json.entwurf.status, "offen");
    assert.equal(d.json.entwurf.empfaenger, "absender100@beispiel.test");
    assert.equal((await api("GET", `/${randomUUID()}`)).status, 404);
  });

  test("Rechte und Eingaben: ohne Recht 403, ungültige Eingaben 400 (keine UUID, fremde Felder, falsche Werte, kaputter Blätterzeiger)", async () => {
    await neu();
    assert.equal((await api("GET", "", undefined, "nix")).status, 403);
    assert.equal((await api("GET", `/${randomUUID()}`, undefined, "nix")).status, 403);
    assert.equal((await api("POST", `/${randomUUID()}/kategorie`, { kategorie: "spam" }, "nix")).status, 403);
    assert.equal((await api("GET", "/keine-uuid")).status, 400);
    assert.equal((await api("GET", "?status=unbekannt")).status, 400);
    assert.equal((await api("GET", "?fremd=1")).status, 400);
    assert.equal((await api("GET", "?kategorie=Gross")).status, 400);
    assert.equal((await api("GET", "?vor=aaaaaaaaaaaaaaaaaaaaaaaaaaaa")).status, 400);
    assert.equal((await api("POST", `/${randomUUID()}/kategorie`, { kategorie: "spam", extra: 1 })).status, 400);
    assert.equal((await api("POST", `/${randomUUID()}/kategorie`, { kategorie: "Gross" })).status, 400);
    assert.equal((await api("POST", "/keine-uuid/kategorie", { kategorie: "spam" })).status, 400);
  });
  // ---- Schritt 3: Freigabe, auto_send, Löschen, Aufräumen ------------------------------------------------------------
  /** Mail mit offenem Entwurf, bereit zur Freigabe. */
  async function mitEntwurf(n = 1) {
    await neu();
    fake.mails = Array.from({ length: n }, (_, i) => mail(i + 1));
    await holen();
    await stufe();
    return (await sql("SELECT d.id, d.mail_id, d.empfaenger FROM mail_eingang.outgoing_drafts d JOIN mail_eingang.received_mails m ON m.id = d.mail_id ORDER BY m.uid")) as { id: string; mail_id: string; empfaenger: string }[];
  }
  const freigeben = (id: string, body: unknown = {}, wer = "chef") => api("POST", `/entwuerfe/${id}/freigeben`, body, wer);

  test("auto_send: Standard false, ohne Freigabe keine Mail; mit true geht der Entwurf ohne Route in die Outbox, Audit auto_gesendet", async () => {
    assert.equal(ctx.config.auto_send, false);
    const [aus] = await mitEntwurf();
    assert.equal((await ausgang()).length, 0);
    assert.equal((await sql(`SELECT status FROM mail_eingang.outgoing_drafts WHERE id = '${aus!.id}'`))[0].status, "offen");

    await neu();
    fake.mails = [mail(1)];
    await holen();
    await stufe(mitConfig({ auto_send: true }));
    const out = await ausgang();
    assert.equal(out.length, 1);
    assert.equal(out[0]!.an, "absender1@beispiel.test");
    const d = (await sql("SELECT id, status, freigegeben_von FROM mail_eingang.outgoing_drafts"))[0];
    assert.deepEqual({ s: d.status, v: d.freigegeben_von }, { s: "gesendet", v: null });
    assert.equal(out[0]!.schluessel, `antwort-${d.id}`);
    const audit = await sql(`SELECT akteur FROM kernel.audit WHERE modul = 'mail_eingang' AND aktion = 'auto_gesendet' AND ziel = '${d.id}'`);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].akteur, null);
  });

  test("Freigabe: genau eine Mail an den Absender, Betreff Re: …, bearbeiteter Text gewinnt; zweites Freigeben 409, weiter eine Mail; Audit mit Akteur", async () => {
    const [e] = await mitEntwurf();
    const r = await freigeben(e!.id, { text: "Bearbeiteter Text\n\nZweiter Absatz" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { id: e!.id, status: "gesendet" });
    const out = await ausgang();
    assert.equal(out.length, 1);
    assert.equal(out[0]!.an, "absender1@beispiel.test");
    assert.equal(out[0]!.vorlage, "antwort");
    assert.deepEqual(out[0]!.daten, { betreff: "Re: Betreff 1", text: "Bearbeiteter Text\n\nZweiter Absatz" });
    assert.equal(out[0]!.schluessel, `antwort-${e!.id}`);
    const d = (await sql(`SELECT status, text, freigegeben_von, freigegeben FROM mail_eingang.outgoing_drafts WHERE id = '${e!.id}'`))[0];
    assert.deepEqual({ s: d.status, t: d.text, v: d.freigegeben_von, z: d.freigegeben !== null }, { s: "gesendet", t: "Bearbeiteter Text\n\nZweiter Absatz", v: NUTZER.chef!.id, z: true });

    assert.equal((await freigeben(e!.id)).status, 409);
    assert.equal((await freigeben(e!.id, { text: "Anderer Text" })).status, 409);
    assert.equal((await ausgang()).length, 1);
    const audit = await sql(`SELECT akteur, details FROM kernel.audit WHERE modul = 'mail_eingang' AND aktion = 'entwurf_freigegeben' AND ziel = '${e!.id}'`);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].akteur, NUTZER.chef!.id);
    assert.ok(!JSON.stringify(audit).includes("Bearbeiteter"), "kein Text im Audit");
  });

  test("Freigabe ohne neuen Text sendet den Entwurf; gleichzeitig freigeben ergibt genau eine Mail", async () => {
    const [e] = await mitEntwurf();
    const alle = await Promise.all([freigeben(e!.id), freigeben(e!.id), freigeben(e!.id)]);
    assert.deepEqual(alle.map((x) => x.status).sort(), [200, 409, 409]);
    const out = await ausgang();
    assert.equal(out.length, 1);
    assert.equal(out[0]!.daten.text, "Guten Tag, danke für Ihre Nachricht.");
  });

  test("Freigabe: scheitert das Einreihen (kaputte Adresse), bleibt der Entwurf offen und es geht nichts raus (Rollback)", async () => {
    const [e] = await mitEntwurf();
    await sql(`UPDATE mail_eingang.outgoing_drafts SET empfaenger = 'keine adresse' WHERE id = '${e!.id}'`);
    const r = await freigeben(e!.id);
    assert.equal(r.status, 500);
    assert.ok(!/adresse|Mail/i.test(JSON.stringify(r.json.fehler.nachricht)), "keine Interna in der Meldung");
    assert.equal((await ausgang()).length, 0);
    assert.equal((await sql(`SELECT status FROM mail_eingang.outgoing_drafts WHERE id = '${e!.id}'`))[0].status, "offen");
    assert.equal((await sql(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'mail_eingang' AND aktion = 'entwurf_freigegeben' AND ziel = '${e!.id}'`))[0].n, 0);
  });

  test("Freigabe: unbekannter Entwurf 404, nur lesen 403, ungültige Eingaben 400 (keine UUID, zu langer Text, leerer Text, fremdes Feld)", async () => {
    const [e] = await mitEntwurf();
    assert.equal((await freigeben(randomUUID())).status, 404);
    assert.equal((await freigeben(e!.id, {}, "leser")).status, 403);
    assert.equal((await freigeben(e!.id, {}, "nix")).status, 403);
    assert.equal((await freigeben("keine-uuid")).status, 400);
    assert.equal((await freigeben(e!.id, { text: "x".repeat(20_001) })).status, 400);
    assert.equal((await freigeben(e!.id, { text: "" })).status, 400);
    assert.equal((await freigeben(e!.id, { text: "ok", extra: 1 })).status, 400);
    assert.equal((await ausgang()).length, 0);
  });

  test("Vorlage antwort: sensibel, Text escaped (kein HTML aus dem Entwurf), Absätze, Betreff einzeilig", async () => {
    const v = modul.mails!.antwort!;
    assert.equal(v.sensibel, true);
    const m = await v.erstelle({ betreff: "Re: Hallo", text: "Erster <script>alert(1)</script> Absatz\n\nZweiter & letzter" }, ctx);
    assert.equal(m.betreff, "Re: Hallo");
    assert.ok(m.html && !m.html.includes("<script>") && m.html.includes("&lt;script&gt;"));
    assert.ok(m.html!.includes("Zweiter &amp; letzter"));
    assert.ok(m.text.includes("Zweiter & letzter"));
    assert.equal(v.daten.safeParse({ betreff: "x", text: "y", extra: 1 }).success, false);
    // Betreff mit Zeilenumbruch aus einem Subject-Header: beim Abholen bereinigt.
    await neu();
    fake.mails = [mail(1, { betreff: "Zeile eins\r\nBcc: fremd@beispiel.test" })];
    await holen();
    assert.equal((await sql("SELECT betreff FROM mail_eingang.received_mails"))[0].betreff, "Zeile eins Bcc: fremd@beispiel.test");
  });

  test("Mail löschen: Mail samt Entwurf weg, Audit nur ID; unbekannt 404, nur lesen 403", async () => {
    const [e] = await mitEntwurf(2);
    assert.equal((await api("DELETE", `/${e!.mail_id}`, undefined, "leser")).status, 403);
    assert.equal((await api("DELETE", "/keine-uuid")).status, 400);
    assert.equal((await api("DELETE", `/${randomUUID()}`)).status, 404);
    assert.equal((await api("DELETE", `/${e!.mail_id}`)).status, 200);
    assert.equal((await sql("SELECT count(*)::int AS n FROM mail_eingang.received_mails"))[0].n, 1);
    assert.equal((await sql("SELECT count(*)::int AS n FROM mail_eingang.outgoing_drafts"))[0].n, 1);
    const audit = await sql(`SELECT akteur, details FROM kernel.audit WHERE modul = 'mail_eingang' AND aktion = 'mail_geloescht' AND ziel = '${e!.mail_id}'`);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].akteur, NUTZER.chef!.id);
  });

  test("Aufräumen: aufbewahrungTage = null löscht nichts; mit Frist gehen alte Mails samt Entwurf, neue bleiben; Audit nur Anzahl", async () => {
    await mitEntwurf(3);
    await sql("UPDATE mail_eingang.received_mails SET erstellt = now() - interval '40 days' WHERE uid IN (1, 2)");
    await job("aufraeumen");
    assert.equal((await sql("SELECT count(*)::int AS n FROM mail_eingang.received_mails"))[0].n, 3, "ohne Frist bleibt alles");
    const vorher = (await sql("SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'mail_eingang' AND aktion = 'abgelaufene_geloescht'"))[0].n;
    await job("aufraeumen", mitConfig({ aufbewahrungTage: 30 }));
    assert.deepEqual((await sql("SELECT uid FROM mail_eingang.received_mails")).map((r) => Number(r.uid)), [3]);
    assert.equal((await sql("SELECT count(*)::int AS n FROM mail_eingang.outgoing_drafts"))[0].n, 1);
    const audit = await sql("SELECT details FROM kernel.audit WHERE modul = 'mail_eingang' AND aktion = 'abgelaufene_geloescht' ORDER BY id DESC LIMIT 1");
    assert.deepEqual(audit[0].details, { anzahl: 2 });
    assert.equal((await sql("SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'mail_eingang' AND aktion = 'abgelaufene_geloescht'"))[0].n, vorher + 1);
    await job("aufraeumen", mitConfig({ aufbewahrungTage: 30 }));
    assert.equal((await sql("SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'mail_eingang' AND aktion = 'abgelaufene_geloescht'"))[0].n, vorher + 1, "nichts mehr zu löschen: kein Audit");
  });

  test("DSGVO: export liefert nichts und loeschen tut nichts (Absender sind Dritte ohne Nutzer-ID); Verzeichnis nennt beide Tabellen", async () => {
    assert.deepEqual(await modul.export!(randomUUID(), ctx as never), []);
    await modul.loeschen!(randomUUID(), ctx as never);
    assert.deepEqual(k.verarbeitungsverzeichnis.eintraege.filter((x) => x.modul === "mail-eingang").map((x) => x.tabelle).sort(), ["mail-eingang.outgoing_drafts", "mail-eingang.received_mails"]);
  });
});
