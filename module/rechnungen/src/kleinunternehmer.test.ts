import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { ladeKernel, Trockenlauf, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import rechnungen, { erstelleRechnung, pdfDaten, storniere, type RechnungenConfig } from "./index";
import { rechnungPdf } from "./pdf";

/** U-s3b: Kleinunternehmer-Option (`kleinunternehmerHinweis`): keine USt, Hinweis auf PDF und Mail, Snapshot in der Zeile. */
const HINWEIS = "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";
const CONFIG = { firma: { name: "Muster GmbH", adresse: "Hauptplatz 1, 1010 Wien" } };
const pdfText = (pdf: Buffer) => (pdf.toString("latin1").match(/<[0-9a-f]+>/g) ?? []).map((h) => Buffer.from(h.slice(1, -1), "hex").toString("latin1")).join("");

describe("rechnungen Kleinunternehmer ohne DB", () => {
  test("PDF mit Hinweis: Hinweis und Gesamtbetrag, keine USt- und Netto-Zeilen, keine Spalte USt", async () => {
    const pdf = await rechnungPdf({
      art: "rechnung", nummer: "RE-2026-00042", datum: "2026-12-07", faellig: "2026-12-21", firma: { name: "Muster", adresse: "Wien" },
      empfaenger: { name: "Anna", adresse: "Graz" }, nettoCent: 2400, steuerCent: 0, bruttoCent: 2400, waehrung: "EUR", steuerhinweis: HINWEIS,
      positionen: [{ bezeichnung: "Mütze", menge: 2, einzelBruttoCent: 1200, steuersatz: 0, bruttoCent: 2400, steuerCent: 0 }],
    }, { komprimieren: false });
    const text = pdfText(pdf);
    for (const t of ["Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.", "Gesamtbetrag", "Mütze", "24,00"]) assert.ok(text.includes(t), t);
    for (const t of ["USt", "Netto"]) assert.ok(!text.replace("UStG", "").includes(t), `kein ${t}`);
  });

  test("PDF ohne Hinweis: unverändert mit USt-Spalte und Zeilen", async () => {
    const pdf = await rechnungPdf({
      art: "rechnung", nummer: "RE-2026-00042", datum: "2026-12-07", faellig: "2026-12-21", firma: { name: "Muster", adresse: "Wien" },
      empfaenger: { name: "Anna", adresse: "Graz" }, nettoCent: 2000, steuerCent: 400, bruttoCent: 2400, waehrung: "EUR",
      positionen: [{ bezeichnung: "Tasse", menge: 2, einzelBruttoCent: 1200, steuersatz: 20, bruttoCent: 2400, steuerCent: 400 }],
    }, { komprimieren: false });
    const text = pdfText(pdf);
    for (const t of ["USt 20 %", "Netto 20 %", "Gesamt USt"]) assert.ok(text.includes(t), t);
    assert.ok(!text.includes("§ 19"));
  });

  test("Config: Hinweis höchstens 300 Zeichen, wird getrimmt, Standard leer", async () => {
    await assert.rejects(ladeKernel({ manifeste: [rechnungen], tenant: { module: { rechnungen: { ...CONFIG, kleinunternehmerHinweis: "x".repeat(301) } } }, log: () => {} }), /kleinunternehmerHinweis/);
    const k = await ladeKernel({ manifeste: [rechnungen], tenant: { module: { rechnungen: { ...CONFIG, kleinunternehmerHinweis: `  ${HINWEIS} ` } } }, log: () => {} });
    assert.equal((k.module.find((m) => m.manifest.name === "rechnungen")!.kontext.config as RechnungenConfig).kleinunternehmerHinweis, HINWEIS);
    await k.stoppen();
    const k2 = await ladeKernel({ manifeste: [rechnungen], tenant: { module: { rechnungen: CONFIG } }, log: () => {} });
    assert.equal((k2.module.find((m) => m.manifest.name === "rechnungen")!.kontext.config as RechnungenConfig).kleinunternehmerHinweis, "");
    await k2.stoppen();
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const DB = "modul_rechnungen_ku_test";

describe("rechnungen Kleinunternehmer gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel | undefined;
  let ctx: ModulKontext<RechnungenConfig>;
  const trocken = new Trockenlauf();
  const start = async (extra: Record<string, unknown>) => {
    await k?.stoppen();
    k = await ladeKernel({ manifeste: [rechnungen], log: () => {}, db: t.db, mailTransport: trocken, tenant: { module: { rechnungen: { ...CONFIG, ...extra } } } });
    ctx = k.module.find((m) => m.manifest.name === "rechnungen")!.kontext as ModulKontext<RechnungenConfig>;
  };
  const eingabe = (quelleId: string, satz = 19) => ({
    quelle: "bestellung", quelleId, userId: null, empfaenger: { name: "Anna Muster", adresse: "Gasse 2, 8010 Graz", email: "anna@example.at" },
    positionen: [{ bezeichnung: "Mütze", menge: 2, einzelBruttoCent: 1200, steuersatz: satz }], datum: "2026-12-07",
  });
  const pdfVon = async (id: string) => {
    return pdfText(await rechnungPdf((await pdfDaten(ctx, id))!, { komprimieren: false }));
  };
  const mailText = async (betreff: string) => {
    await k!.mail.versand!.versenden();
    for (let i = 0; i < 50 && !trocken.gesendet.some((m) => m.betreff === betreff); i++) await new Promise((r) => setTimeout(r, 100));
    return trocken.gesendet.find((m) => m.betreff === betreff)!;
  };

  before(async () => {
    t = await testDb(DB, ["rechnungen"]);
    await start({});
  });
  after(async () => {
    await k?.stoppen();
    await t?.abraeumen();
  });

  test("ohne Option: Rechnung unverändert, Spalte steuerhinweis NULL, PDF mit USt, Mail ohne Hinweis", async () => {
    const r = await erstelleRechnung(ctx, eingabe("O-1"));
    assert.deepEqual([r.bruttoCent, r.steuerCent, r.nettoCent], [2400, 383, 2017]);
    const z = await admin(`SELECT steuerhinweis FROM rechnungen.rechnungen WHERE id = '${r.id}'`, DB);
    assert.equal(z.rows[0].steuerhinweis, null);
    const text = await pdfVon(r.id);
    assert.ok(text.includes("USt 19 %") && !text.includes("§ 19"));
    const m = await mailText(`Rechnung ${r.nummer}`);
    assert.ok(!m.text.includes("§ 19") && !m.html!.includes("§ 19"));
  });

  test("mit Option: Satz 19 aus der Eingabe wird 0, keine Steuer, Hinweis gespeichert, PDF und Mail mit Hinweis", async () => {
    await start({ kleinunternehmerHinweis: HINWEIS });
    const r = await erstelleRechnung(ctx, eingabe("K-1", 19));
    assert.deepEqual([r.bruttoCent, r.steuerCent, r.nettoCent, r.neu], [2400, 0, 2400, true]);
    const z = await admin(`SELECT steuerhinweis, steuer_cent, netto_cent, positionen FROM rechnungen.rechnungen WHERE id = '${r.id}'`, DB);
    assert.equal(z.rows[0].steuerhinweis, HINWEIS);
    assert.equal(z.rows[0].positionen[0].steuersatz, 0);
    assert.equal(z.rows[0].positionen[0].steuerCent, 0);
    const text = await pdfVon(r.id);
    assert.ok(text.includes(HINWEIS) && text.includes("Gesamtbetrag"));
    assert.ok(!text.replace("UStG", "").includes("USt") && !text.includes("Netto"));
    const m = await mailText(`Rechnung ${r.nummer}`);
    assert.ok(m.text.includes(HINWEIS), "Text");
    assert.ok(m.html!.includes("Gemäß § 19 UStG"), "HTML");
    assert.equal(m.anhaenge!.length, 1);
  });

  test("Port offen_anlegen mit Option: steuerCent 0", async () => {
    const r = await rechnungen.ports!.offen_anlegen!.fn({ ...eingabe("K-2", 20), quelle: "mitglied" }, ctx);
    assert.equal((r as { steuerCent: number }).steuerCent, 0);
    assert.equal((r as { nettoCent: number }).nettoCent, 2400);
  });

  test("Storno trägt den Hinweis der Rechnung (Snapshot), auch wenn die Config wieder leer ist; alte Rechnung druckt nach dem Einschalten weiter USt", async () => {
    const ku = await erstelleRechnung(ctx, eingabe("K-3", 19));
    await start({});
    const st = (await ctx.db!.tx(null, (c) => storniere(ctx, ku.id, "Test", c)))!;
    const z = await admin(`SELECT steuerhinweis, steuer_cent FROM rechnungen.rechnungen WHERE id = '${st.id}'`, DB);
    assert.deepEqual(z.rows[0], { steuerhinweis: HINWEIS, steuer_cent: 0 });
    assert.ok((await pdfVon(st.id)).includes(HINWEIS));
    const m = await mailText(`Stornorechnung ${st.nummer}`);
    assert.ok(m.text.includes(HINWEIS));
    // Rechnung von vor der Option (O-1) bleibt mit USt, auch wenn die Option jetzt an ist.
    await start({ kleinunternehmerHinweis: HINWEIS });
    const alt = await admin("SELECT id FROM rechnungen.rechnungen WHERE quelle_id = 'O-1'", DB);
    const text = await pdfVon(alt.rows[0].id);
    assert.ok(text.includes("USt 19 %") && !text.includes("§ 19"));
  });

  test("DB: Hinweis zusammen mit Steuer scheitert am CHECK; UPDATE bleibt verboten", async () => {
    await assert.rejects(admin(
      `INSERT INTO rechnungen.rechnungen (nummer, art, empfaenger, positionen, netto_cent, steuer_cent, brutto_cent, waehrung, datum, faellig, quelle, quelle_id, steuerhinweis)
       VALUES ('X-1', 'rechnung', '{}', '[]', 90, 10, 100, 'EUR', '2026-01-01', '2026-01-01', 'x', 'x1', 'Hinweis')`, DB), /check/i);
    await assert.rejects(admin("UPDATE rechnungen.rechnungen SET steuerhinweis = NULL", DB), /unveränderlich/);
  });
});
