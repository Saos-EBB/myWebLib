import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, ladeKernel, PortFehler, Trockenlauf, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import rechnungen from "./index";

/**
 * Akzeptanztests A4r: Port `rechnungen.offen_anlegen`. Module importieren sich nicht gegenseitig (Strukturregel):
 * der Aufrufer ist ein Fake-Modul `beitrag` mit `braucht: ["rechnungen"]`, das den Port über ctx.ports aufruft.
 */
const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_rechnungen_offen_test";
const NUTZER = "00000000-0000-4000-8000-00000000d001";
const CONFIG = { firma: { name: "Muster GmbH", adresse: "Hauptplatz 1, 1010 Wien" } };

const erstellt: any[] = [];
const beitrag = defineModul({
  name: "beitrag", version: "0.1.0", zweck: "Test-Aufrufer des Ports rechnungen.offen_anlegen.", braucht: ["rechnungen"], rechte: [], routen: () => [],
  migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: {}, hoert: { "rechnungen.erstellt": async (d: unknown) => { erstellt.push(z.any().parse(d)); } } },
} as any);

const heuteWien = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Vienna", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const plusTage = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

describe("rechnungen: Port offen_anlegen", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  const trocken = new Trockenlauf();
  const eingabe = (quelleId: string, extra: Record<string, unknown> = {}) => ({
    quelle: "mitglied", quelleId, userId: NUTZER, empfaenger: { name: "Berta Beispiel", adresse: "Gasse 2, 8010 Graz", email: "berta@example.at" },
    positionen: [{ bezeichnung: "Jahresbeitrag", menge: 1, einzelBruttoCent: 6000, steuersatz: 0 }], datum: "2031-03-05", ...extra,
  });
  const offen = async (e: unknown): Promise<any> => {
    const ctx = k.module.find((m) => m.manifest.name === "beitrag")!.kontext as any;
    const f = ctx.ports?.rechnungen?.offen_anlegen;
    assert.equal(typeof f, "function", "Port rechnungen.offen_anlegen fehlt");
    return f(e);
  };
  const mails = async (quelleId: string) => (await admin(
    `SELECT o.schluessel, o.an FROM kernel.mail_outbox o JOIN rechnungen.rechnungen r ON o.schluessel = 'rechnung-' || r.id::text WHERE r.quelle_id = '${quelleId}'`, DB)).rows;

  before(async () => {
    t = await testDb(DB, ["rechnungen", "beitrag"]);
    k = await ladeKernel({ manifeste: [rechnungen, beitrag], log: () => {}, db: t.db, mailTransport: trocken, tenant: { module: { rechnungen: CONFIG, beitrag: {} } } });
  });
  after(async () => {
    await k?.stoppen();
    await t?.abraeumen();
  });

  test("legt Rechnung an: Nummer im Config-Format, faellig = datum + zahlungszielTage, Beträge, neu, Zeile in der DB", async () => {
    const r = await offen(eingabe("O-1", { positionen: [
      { bezeichnung: "Buch", menge: 3, einzelBruttoCent: 1099, steuersatz: 10 },
      { bezeichnung: "Tasse", menge: 1, einzelBruttoCent: 1200, steuersatz: 20 },
    ] }));
    assert.match(r.id, /^[0-9a-f-]{36}$/);
    assert.equal(r.nummer, "RE-2031-00001");
    assert.deepEqual([r.bruttoCent, r.steuerCent, r.nettoCent, r.waehrung, r.datum, r.faellig, r.neu], [4497, 500, 3997, "EUR", "2031-03-05", "2031-03-19", true]);
    const z = await admin(`SELECT nummer, brutto_cent, steuer_cent, netto_cent, datum::text, faellig::text, waehrung, user_id::text, quelle, quelle_id FROM rechnungen.rechnungen WHERE id = '${r.id}'`, DB);
    assert.deepEqual(z.rows, [{ nummer: "RE-2031-00001", brutto_cent: 4497, steuer_cent: 500, netto_cent: 3997, datum: "2031-03-05", faellig: "2031-03-19", waehrung: "EUR", user_id: NUTZER, quelle: "mitglied", quelle_id: "O-1" }]);
  });

  test("gleiche quelle + quelleId zweimal: dieselbe Rechnung, neu=false, Nummernkreis nur um 1, eine Mail", async () => {
    const a = await offen(eingabe("O-2"));
    const b = await offen(eingabe("O-2"));
    assert.deepEqual([b.id, b.nummer, b.neu], [a.id, a.nummer, false]);
    assert.equal(a.neu, true);
    const c = await offen(eingabe("O-3"));
    assert.equal(Number(c.nummer.slice(-5)), Number(a.nummer.slice(-5)) + 1, "Nummernkreis nur um 1 weiter");
    const n = await admin("SELECT count(*)::int AS n FROM rechnungen.rechnungen WHERE quelle = 'mitglied' AND quelle_id = 'O-2'", DB);
    assert.equal(n.rows[0].n, 1);
    assert.deepEqual(await mails("O-2"), [{ schluessel: `rechnung-${a.id}`, an: "berta@example.at" }]);
  });

  test("mit email: genau eine Mail `rechnung` in der Outbox und Event rechnungen.erstellt; ohne email keine Mail", async () => {
    const a = await offen(eingabe("O-4"));
    assert.deepEqual(await mails("O-4"), [{ schluessel: `rechnung-${a.id}`, an: "berta@example.at" }]);
    await k.mail.versand!.versenden();
    for (let i = 0; i < 50 && !trocken.gesendet.some((m) => m.betreff === `Rechnung ${a.nummer}`); i++) await new Promise((x) => setTimeout(x, 100));
    const m = trocken.gesendet.filter((x) => x.betreff === `Rechnung ${a.nummer}`);
    assert.equal(m.length, 1);
    assert.equal(m[0]!.anhaenge![0]!.name, `${a.nummer}.pdf`);
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !erstellt.some((e) => e.rechnungId === a.id); i++) await new Promise((x) => setTimeout(x, 100));
    assert.deepEqual(erstellt.filter((e) => e.rechnungId === a.id), [{ rechnungId: a.id, nummer: a.nummer, quelle: "mitglied", quelleId: "O-4", bruttoCent: 6000, waehrung: "EUR" }]);

    const ohne = await offen(eingabe("O-5", { empfaenger: { name: "Gast" } }));
    assert.deepEqual(await mails("O-5"), []);
    assert.equal(ohne.neu, true);
  });

  test("ungültige Eingabe: leere positionen, falsche userId, zu viele Positionen, fehlender Empfänger → PortFehler, nichts angelegt", async () => {
    const vorher = (await admin("SELECT count(*)::int AS n FROM rechnungen.rechnungen", DB)).rows[0].n;
    const pos = { bezeichnung: "X", menge: 1, einzelBruttoCent: 100, steuersatz: 20 };
    const schlecht = [
      eingabe("X-1", { positionen: [] }),
      eingabe("X-2", { userId: "kein-uuid" }),
      eingabe("X-3", { positionen: Array.from({ length: 501 }, () => pos) }),
      eingabe("X-4", { empfaenger: undefined }),
      eingabe("X-5", { datum: "gestern" }),
    ];
    for (const e of schlecht) await assert.rejects(() => offen(e), (err: unknown) => err instanceof PortFehler, e.quelleId);
    assert.equal((await admin("SELECT count(*)::int AS n FROM rechnungen.rechnungen", DB)).rows[0].n, vorher);
  });

  test("quelle \"bestellung\" ist verboten → PortFehler, keine Rechnung", async () => {
    await assert.rejects(() => offen(eingabe("B-1", { quelle: "bestellung" })), (err: unknown) => err instanceof PortFehler);
    const n = await admin("SELECT count(*)::int AS n FROM rechnungen.rechnungen WHERE quelle = 'bestellung'", DB);
    assert.equal(n.rows[0].n, 0);
  });

  test("ohne datum: heute (Europe/Vienna), faellig = heute + zahlungszielTage; userId null erlaubt", async () => {
    const vor = heuteWien();
    const { datum: _weg, ...ohneDatum } = eingabe("D-1", { userId: null });
    const r = await offen(ohneDatum);
    const nach = heuteWien();
    assert.ok(r.datum === vor || r.datum === nach, `${r.datum} nicht ${vor}/${nach}`);
    assert.equal(r.faellig, plusTage(r.datum, 14));
    assert.match(r.nummer, new RegExp(`^RE-${r.datum.slice(0, 4)}-\\d{5}$`));
  });
});
