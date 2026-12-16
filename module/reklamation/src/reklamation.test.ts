import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { z } from "zod";
import { defineModul, erstelleHost, fkOhneIndex, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import reklamation from "./index";

/**
 * Akzeptanztests N-reklamation. Fake-Module `bestellung` (Port `fuer_reklamation` mit dem Vertrag aus docs/kernel/verbindungen.md),
 * `medien` (sendet die Events) und `zahlung` (hört `reklamation.erstattung_angefordert`). Strukturregel: kein Import zwischen Modulen;
 * der Durchlauf mit den echten Modulen steht in bin/durchlauf-reklamation.test.mjs.
 */
const DB = "reklamation_test";
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TEAM = U(901);
const KUNDIN = U(903);
const ANDERE = U(904);
const OHNE = U(905);
const TAG = 86_400_000;
const vor = (tage: number) => new Date(Date.now() - tage * TAG).toISOString();

// ---- Fake bestellung: Port fuer_reklamation
interface Best {
  id: string; nutzerId: string | null; status: "offen" | "bezahlt" | "versendet" | "verfallen" | "erstattet"; waehrung: string; gesamtCent: number; erstattetCent: number;
  bezahltAm: string | null; versendetAm: string | null; name: string | null; email: string | null; zahlungReferenz: string;
}
const BESTELLUNGEN = new Map<string, Best>();
const TOKEN = new Map<string, string>();
const GESPERRT = new Set<string>();
let zaehler = 0;
/** Neue Bestellung (Standard: bezahlt, gestern) mit eigenem Token. */
function bestellung(o: Partial<Best> = {}): { id: string; token: string } {
  const id = U(10_000 + ++zaehler);
  const token = `tok-${id}`;
  BESTELLUNGEN.set(id, { id, nutzerId: null, status: "bezahlt", waehrung: "EUR", gesamtCent: 5000, erstattetCent: 0, bezahltAm: vor(1), versendetAm: null, name: "Rita Rekl", email: "rita@example.at", zahlungReferenz: `bestellung:${id}`, ...o });
  TOKEN.set(token, id);
  return { id, token };
}
const leer = { version: "0.1.0", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {} } as const;
const PortEin = z.object({ token: z.string().min(1).max(200) }).strict().or(z.object({ id: z.uuid() }).strict());
const fakeBestellung = defineModul({
  ...leer, name: "bestellung", zweck: "Test-Anbieter von fuer_reklamation.",
  ports: {
    fuer_reklamation: {
      ein: PortEin,
      aus: z.any(),
      fn: (ein: { token?: string; id?: string }) => {
        const id = ein.token !== undefined ? TOKEN.get(ein.token) : ein.id;
        return { bestellung: id && !GESPERRT.has(id) ? BESTELLUNGEN.get(id) ?? null : null };
      },
    },
  },
});
// ---- Fake medien: nur die Event-Namen (die Test-Aufrufe gehen direkt an die Hörer von reklamation)
const fakeMedien = defineModul({ ...leer, name: "medien", zweck: "Test-Anbieter.", events: { sendet: { "medien.hochgeladen": z.any(), "medien.geloescht": z.any() } } });
// ---- Fake zahlung: hört die Anforderung (wie das echte Modul) und sendet zahlung.erstattet
const angefordert: any[] = [];
const fakeZahlung = defineModul({
  ...leer, name: "zahlung", zweck: "Test-Hörer von reklamation.erstattung_angefordert.",
  events: { sendet: { "zahlung.erstattet": z.any() }, hoert: { "reklamation.erstattung_angefordert": async (d) => { angefordert.push(d); } } },
});
// ---- Hörer von reklamation.eroeffnet
const eroeffnet: any[] = [];
const hoerer = defineModul({
  ...leer, name: "hoerer", zweck: "Hört auf reklamation.eroeffnet.", braucht: ["reklamation"],
  events: { hoert: { "reklamation.eroeffnet": async (d) => { eroeffnet.push(d); } } },
});

describe("reklamation ohne DB", () => {
  test("Manifest gültig; Kernel lädt es mit und ohne medien, ohne bestellung nicht; falsche Config nicht", async () => {
    assert.deepEqual(pruefeManifest(reklamation), []);
    for (const mit of [[], [fakeMedien]]) {
      const k = await ladeKernel({ manifeste: [fakeBestellung, reklamation, ...mit], tenant: { module: { bestellung: {}, reklamation: {}, ...(mit.length ? { medien: {} } : {}) } }, log: () => {} });
      const ctx = k.module.find((m) => m.manifest.name === "reklamation")!.kontext as ModulKontext<any>;
      assert.deepEqual(ctx.config, { fristTage: null, rate: { schreibenMax: 10, leseMax: 60 } });
      await k.stoppen();
    }
    await assert.rejects(ladeKernel({ manifeste: [reklamation], tenant: { module: { reklamation: {} } }, log: () => {} }));
    for (const config of [{ fristTage: 0 }, { fristTage: 1.5 }, { fristTage: "30" }, { rate: { schreibenMax: 0 } }, { extra: 1 }]) {
      await assert.rejects(ladeKernel({ manifeste: [fakeBestellung, reklamation], tenant: { module: { bestellung: {}, reklamation: config } }, log: () => {} }), JSON.stringify(config));
    }
  });
  test("Manifest: Personendaten und Events wie im Entwurf", () => {
    assert.deepEqual(reklamation.braucht, ["bestellung"]);
    assert.deepEqual(reklamation.nutzt, ["medien"]);
    assert.deepEqual(reklamation.rechte, ["reklamation.bearbeiten"]);
    assert.deepEqual(reklamation.secrets ?? [], []);
    assert.deepEqual(Object.keys(reklamation.events!.sendet!).sort(), ["reklamation.eroeffnet", "reklamation.erstattung_angefordert"]);
    assert.deepEqual(Object.keys(reklamation.events!.hoert!).sort(), ["medien.geloescht", "medien.hochgeladen", "zahlung.erstattet"]);
    assert.deepEqual((reklamation.daten as unknown as { tabelle: string }[]).map((d) => d.tabelle).sort(), ["faelle", "medien", "nachrichten"]);
  });
  test("Strukturtest: kein Modul importiert ein anderes", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";

describe("reklamation gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let kLeer: Kernel; // fristTage null, ohne medien
  let host: Host;
  let hostLeer: Host;
  let url = "";
  let urlLeer = "";
  const ctxVon = (kk: Kernel) => kk.module.find((m) => m.manifest.name === "reklamation")!.kontext as ModulKontext<any>;
  let ctx: ModulKontext<any>;

  const auth = async (req: { headers: Record<string, string | string[] | undefined> }) => {
    const w = req.headers["x-test"];
    if (w === "team") return { id: TEAM, rechte: new Set(["reklamation.bearbeiten"]) };
    if (w === "kundin") return { id: KUNDIN, rechte: new Set<string>() };
    if (w === "andere") return { id: ANDERE, rechte: new Set<string>() };
    if (w === "ohne") return { id: OHNE, rechte: new Set<string>() };
    return null;
  };
  before(async () => {
    t = await testDb(DB, ["bestellung", "medien", "zahlung", "reklamation", "hoerer"], { fakes: ["bestellung", "medien", "zahlung"] });
    const rate = { schreibenMax: 10_000, leseMax: 10_000 };
    k = await ladeKernel({ manifeste: [fakeBestellung, fakeMedien, fakeZahlung, reklamation, hoerer], tenant: { module: { bestellung: {}, medien: {}, zahlung: {}, reklamation: { fristTage: 30, rate }, hoerer: {} } }, db: t.db, queue: true, log: () => {} });
    kLeer = await ladeKernel({ manifeste: [fakeBestellung, reklamation], tenant: { module: { bestellung: {}, reklamation: {} } }, db: t.db, queue: false, log: () => {} });
    ctx = ctxVon(k);
    const starte = async (kk: Kernel) => { const h = erstelleHost({ router: kk.router, log: () => {}, authentifiziere: auth as never }); return { h, u: `http://127.0.0.1:${(await h.starten(0)).port}` }; };
    ({ h: host, u: url } = await starte(k));
    ({ h: hostLeer, u: urlLeer } = await starte(kLeer));
  });
  after(async () => {
    for (const h of [host, hostLeer]) await h?.stoppen();
    for (const kk of [k, kLeer]) await kk?.stoppen();
    await t?.abraeumen();
  });

  const api = (pfad: string, methode = "GET", body?: unknown, o: { wer?: string; basis?: string } = {}) => fetch((o.basis ?? url) + pfad, {
    method: methode,
    headers: { ...(o.wer ? { "x-test": o.wer } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sql = async (s: string) => (await admin(s, DB)).rows;
  const zahl = async (s: string) => (await sql(s))[0].n as number;
  const warte = async (bis: () => boolean) => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !bis(); i++) { await new Promise((r) => setTimeout(r, 100)); await k.queue!.verteilen(); }
    assert.ok(bis(), "Zeitüberschreitung");
  };
  const ruhe = async () => { await k.queue!.verteilen(); await new Promise((r) => setTimeout(r, 400)); await k.queue!.verteilen(); };
  const hoeren = (name: string, d: unknown) => reklamation.events!.hoert![name]!(d, ctx);
  const text = "Die Tasse kam mit einem Sprung an.";
  const melden = (token: string, extra: Record<string, unknown> = {}, wer?: string, basis?: string) =>
    api("/api/reklamation", "POST", { token, grund: "beschaedigt", beschreibung: text, ...extra }, { wer, basis });
  /** Fall anlegen (201), liefert ID und Token. */
  async function fall(best: Partial<Best> = {}, extra: Record<string, unknown> = {}, wer?: string) {
    const b = bestellung(best);
    const r = await melden(b.token, extra, wer);
    const j = await r.json();
    assert.equal(r.status, 201, JSON.stringify(j));
    return { ...b, fallId: j.id as string };
  }
  const status = async (id: string) => (await sql(`SELECT status AS s FROM reklamation.faelle WHERE id = '${id}'`))[0].s as string;
  const erstatten = (id: string, body: unknown = { betragCent: 1500 }, wer = "team") => api(`/api/reklamation/${id}/erstatten`, "POST", body, { wer });
  const fehler = async (r: Response) => (await r.json()).fehler;

  test("Schema nur reklamation, Fremdschlüssel mit Index, Smoke grün; ohne fristTage: Anlegen 409 nicht_eingerichtet, Ansehen und Admin gehen", async () => {
    assert.deepEqual(await sql("SELECT DISTINCT table_schema AS s FROM information_schema.tables WHERE table_name IN ('faelle','nachrichten','medien','uebergaenge')"), [{ s: "reklamation" }]);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema <> 'reklamation' AND table_name IN ('faelle','nachrichten','uebergaenge') AND table_schema NOT IN ('information_schema','pg_catalog')"), 0);
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["reklamation"]), []); } finally { await c.end(); }
    await reklamation.smoke(ctx);
    await reklamation.smoke(ctxVon(kLeer));
    const b = bestellung();
    const o = { basis: urlLeer };
    const r = await melden(b.token, {}, undefined, urlLeer);
    assert.equal(r.status, 409);
    assert.equal((await fehler(r)).details.grund, "nicht_eingerichtet");
    const a = await api("/api/reklamation/ansehen", "POST", { token: b.token }, o);
    assert.equal(a.status, 200);
    const j = await a.json();
    assert.equal(j.fristBis, null);
    assert.deepEqual(j.faelle, []);
    assert.equal((await api("/api/reklamation", "GET", undefined, { ...o, wer: "team" })).status, 200);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM reklamation.faelle"), 0);
  });

  test("Fremder, manipulierter, abgelaufener oder gesperrter Token → 404 mit gleicher Meldung; Antwort auf fremden Fall → 404", async () => {
    const a = await fall();
    const b = await fall();
    const gesperrt = bestellung();
    GESPERRT.add(gesperrt.id);
    const meldungen = new Set<string>();
    for (const token of ["unbekannt", `${a.token}x`, gesperrt.token, "x".repeat(200)]) {
      for (const [pfad, body] of [["/api/reklamation", { token, grund: "beschaedigt", beschreibung: text }], ["/api/reklamation/ansehen", { token }], ["/api/reklamation/antworten", { token, fallId: a.fallId, text: "Hallo" }]] as const) {
        const r = await api(pfad, "POST", body);
        assert.equal(r.status, 404, `${pfad} ${token.slice(0, 10)}`);
        const f = await fehler(r);
        assert.ok(!JSON.stringify(f).includes(a.id));
        meldungen.add(f.nachricht);
      }
    }
    assert.equal(meldungen.size, 1, "immer dieselbe Meldung (kein Abklopfen)");
    // gültiger Token, aber Fall einer anderen Bestellung
    const r = await api("/api/reklamation/antworten", "POST", { token: a.token, fallId: b.fallId, text: "Fremd" });
    assert.equal(r.status, 404);
    assert.equal((await fehler(r)).nachricht, [...meldungen][0]);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM reklamation.nachrichten WHERE fall_id = '${b.fallId}'`), 0);
    assert.equal((await api("/api/reklamation/antworten", "POST", { token: a.token, fallId: U(4040), text: "Nirgends" })).status, 404);
  });

  test("Anlegen: Eingaben streng, nur bezahlte/versendete reklamierbar, Event eroeffnet ohne Personendaten, Name und E-Mail aus der Bestellung", async () => {
    const b = bestellung({ nutzerId: ANDERE, name: "Karl Käufer", email: "karl@example.at" });
    for (const schlecht of [{ grund: "egal" }, { beschreibung: "zu kurz" }, { beschreibung: "x".repeat(2001) }, { extra: 1 }, { fotos: "kaputt" }, { name: "Eigener Name" }]) {
      assert.equal((await melden(b.token, schlecht)).status, 400, JSON.stringify(schlecht));
    }
    assert.equal((await api("/api/reklamation", "POST", { grund: "beschaedigt", beschreibung: text })).status, 400, "ohne Token");
    assert.equal(await zahl("SELECT count(*)::int AS n FROM reklamation.faelle WHERE bestellung_id = '" + b.id + "'"), 0);
    for (const s of ["offen", "verfallen", "erstattet"] as const) {
      const x = bestellung({ status: s });
      const r = await melden(x.token);
      assert.equal(r.status, 409, s);
      assert.equal((await fehler(r)).details.grund, "nicht_reklamierbar");
    }
    const ganz = bestellung({ erstattetCent: 5000 });
    assert.equal((await fehler(await melden(ganz.token))).details.grund, "nicht_reklamierbar", "ganz erstattet");
    const r = await melden(b.token, { grund: "falscher_artikel" });
    assert.equal(r.status, 201);
    const { id } = await r.json();
    const z = (await sql(`SELECT status, grund, name, email, nutzer_id, waehrung, beschreibung, fotos FROM reklamation.faelle WHERE id = '${id}'`))[0];
    assert.deepEqual(z, { status: "offen", grund: "falscher_artikel", name: "Karl Käufer", email: "karl@example.at", nutzer_id: ANDERE, waehrung: "EUR", beschreibung: text, fotos: [] });
    await warte(() => eroeffnet.some((e) => e.id === id));
    assert.deepEqual(eroeffnet.find((e) => e.id === id), { id, bestellungId: b.id, grund: "falscher_artikel" });
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'reklamation' AND aktion = 'eroeffnet' AND ziel = '${id}'`), 1);
    // angemeldet, aber andere Person als die der Bestellung: die Sitzung zählt
    const y = await fall({ nutzerId: ANDERE }, {}, "kundin");
    assert.equal((await sql(`SELECT nutzer_id FROM reklamation.faelle WHERE id = '${y.fallId}'`))[0].nutzer_id, KUNDIN);
    // Gast ohne Konto an der Bestellung: nutzer_id leer
    const g = await fall();
    assert.equal((await sql(`SELECT nutzer_id FROM reklamation.faelle WHERE id = '${g.fallId}'`))[0].nutzer_id, null);
  });

  test("Frist ab versendetAm, sonst ab bezahltAm; zweite offene Meldung 409 schon_offen, nach abgeschlossen wieder möglich", async () => {
    const fristAb = async (best: Partial<Best>) => melden(bestellung(best).token);
    assert.equal((await fristAb({ bezahltAm: vor(40), versendetAm: null })).status, 409);
    assert.equal((await fehler(await fristAb({ bezahltAm: vor(40) }))).details.grund, "frist_abgelaufen");
    assert.equal((await fehler(await fristAb({ status: "versendet", bezahltAm: vor(2), versendetAm: vor(31) }))).details.grund, "frist_abgelaufen", "ab versendetAm");
    assert.equal((await fristAb({ status: "versendet", bezahltAm: vor(40), versendetAm: vor(5) })).status, 201, "versendetAm zählt vor bezahltAm");
    assert.equal((await fristAb({ bezahltAm: vor(29) })).status, 201);
    // Ansehen nennt das Fristende
    const b = bestellung({ status: "versendet", bezahltAm: vor(9), versendetAm: vor(3) });
    const j = await (await api("/api/reklamation/ansehen", "POST", { token: b.token })).json();
    assert.equal(Math.round((new Date(j.fristBis).getTime() - new Date(b.token ? BESTELLUNGEN.get(b.id)!.versendetAm! : "").getTime()) / TAG), 30);
    // eine offene Meldung je Bestellung
    const a = await fall();
    const zweite = await melden(a.token);
    assert.equal(zweite.status, 409);
    const f = await fehler(zweite);
    assert.equal(f.details.grund, "schon_offen");
    assert.equal(f.details.fallId, a.fallId);
    const gleichzeitig = bestellung();
    const rs = await Promise.all([melden(gleichzeitig.token), melden(gleichzeitig.token), melden(gleichzeitig.token)]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409]);
    assert.equal((await api(`/api/reklamation/${a.fallId}/abschliessen`, "POST", { ergebnis: "Kein Mangel feststellbar." }, { wer: "team" })).status, 200);
    assert.equal((await melden(a.token)).status, 201, "nach abgeschlossen wieder möglich");
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM reklamation.faelle WHERE bestellung_id = '${a.id}'`), 2);
  });

  test("Fotos: angemeldet mit eigenen Medien gespeichert; fremde oder unbekannte ID, Gast mit Fotos, mehr als 5, Doppelte → 400; medien.geloescht entfernt die ID (zweimal gleich)", async () => {
    const M = (n: number) => U(7000 + n);
    for (const [n, besitzer] of [[1, KUNDIN], [2, KUNDIN], [3, ANDERE]] as const) await hoeren("medien.hochgeladen", { id: M(n), besitzer, varianten: ["klein", "gross"] });
    await hoeren("medien.hochgeladen", { id: M(1), besitzer: ANDERE, varianten: ["x"] }); // zweimal = Zeile bleibt, Besitzer ändert sich nicht
    assert.deepEqual(await sql(`SELECT besitzer, varianten FROM reklamation.medien WHERE id = '${M(1)}'`), [{ besitzer: KUNDIN, varianten: ["klein", "gross"] }]);
    for (const [n, fotos, wer, warum] of [
      [1, [M(3)], "kundin", "Foto einer anderen Person"], [2, [U(7999)], "kundin", "unbekannte ID"], [3, [M(1)], undefined, "Gast mit Foto"],
      [4, [M(1), M(1)], "kundin", "doppelt"], [5, [1, 2, 3, 4, 5, 6].map(M), "kundin", "mehr als 5"],
    ] as const) {
      const b = bestellung();
      assert.equal((await melden(b.token, { fotos }, wer)).status, 400, `${n} ${warum}`);
      assert.equal(await zahl(`SELECT count(*)::int AS n FROM reklamation.faelle WHERE bestellung_id = '${b.id}'`), 0);
    }
    const ok = await fall({}, { fotos: [M(1), M(2)] }, "kundin");
    assert.deepEqual((await sql(`SELECT fotos FROM reklamation.faelle WHERE id = '${ok.fallId}'`))[0].fotos, [M(1), M(2)]);
    const ansicht = await (await api("/api/reklamation/ansehen", "POST", { token: ok.token })).json();
    assert.deepEqual(ansicht.faelle[0].fotos.map((f: { id: string }) => f.id), [M(1), M(2)]);
    assert.deepEqual(ansicht.faelle[0].fotos[0].varianten, { klein: `/medien/${M(1)}/klein`, gross: `/medien/${M(1)}/gross` });
    for (let i = 0; i < 2; i++) await hoeren("medien.geloescht", { id: M(1), besitzer: KUNDIN });
    assert.deepEqual((await sql(`SELECT fotos FROM reklamation.faelle WHERE id = '${ok.fallId}'`))[0].fotos, [M(2)]);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM reklamation.medien WHERE id = '${M(1)}'`), 0);
    assert.equal((await melden(bestellung().token, { fotos: [M(1)] }, "kundin")).status, 400, "gelöschtes Foto");
  });

  test("Verlauf: Kundin sieht keine internen Notizen, Team sieht alles; Antwort und Notiz auf abgeschlossenen Fall → 409", async () => {
    const a = await fall();
    const n = (body: unknown, wer = "team") => api(`/api/reklamation/${a.fallId}/nachricht`, "POST", body, { wer });
    assert.equal((await n({ text: "Wir prüfen das." })).status, 201);
    assert.equal((await n({ text: "Intern: Lieferant fragen", intern: true })).status, 201);
    for (const schlecht of [{ text: "" }, { text: "x".repeat(2001) }, { text: "ok", extra: 1 }]) assert.equal((await n(schlecht)).status, 400, JSON.stringify(schlecht));
    const k1 = await api("/api/reklamation/antworten", "POST", { token: a.token, fallId: a.fallId, text: "Danke, hier das Foto folgt." });
    assert.equal(k1.status, 201);
    assert.equal((await api("/api/reklamation/antworten", "POST", { token: a.token, fallId: a.fallId, text: "" })).status, 400);
    const ansicht = await (await api("/api/reklamation/ansehen", "POST", { token: a.token })).json();
    assert.deepEqual(ansicht.faelle[0].nachrichten.map((x: { von: string; text: string }) => [x.von, x.text]), [["team", "Wir prüfen das."], ["kundin", "Danke, hier das Foto folgt."]]);
    assert.ok(!JSON.stringify(ansicht).includes("Lieferant"));
    assert.ok(!JSON.stringify(ansicht).includes("rita@example.at"), "keine E-Mail in der Ansicht");
    const d = await (await api(`/api/reklamation/admin/${a.fallId}`, "GET", undefined, { wer: "team" })).json();
    assert.equal(d.nachrichten.length, 3);
    assert.deepEqual(d.nachrichten.map((x: { intern: boolean }) => x.intern), [false, true, false]);
    assert.equal(d.email, "rita@example.at");
    assert.equal(d.beschreibung, text);
    assert.equal((await sql(`SELECT autor_id FROM reklamation.nachrichten WHERE fall_id = '${a.fallId}' AND von = 'team' ORDER BY erstellt LIMIT 1`))[0].autor_id, TEAM);
    assert.equal((await api(`/api/reklamation/${a.fallId}/abschliessen`, "POST", { ergebnis: "Ersatz verschickt." }, { wer: "team" })).status, 200);
    assert.equal((await api("/api/reklamation/antworten", "POST", { token: a.token, fallId: a.fallId, text: "Noch was" })).status, 409);
    assert.equal((await n({ text: "Noch was" })).status, 409);
    assert.equal((await api(`/api/reklamation/${U(4041)}/nachricht`, "POST", { text: "x" }, { wer: "team" })).status, 404);
    const ab = await (await api("/api/reklamation/ansehen", "POST", { token: a.token })).json();
    assert.equal(ab.faelle[0].ergebnis, "Ersatz verschickt.");
    assert.equal(ab.faelle[0].status, "abgeschlossen");
  });

  test("Erstattung nur einmal pro Fall: zweimal nacheinander 202 und 409, gleichzeitig genau ein Event; Betrag über dem Rest → 400; Event im Vertrag von zahlung", async () => {
    const a = await fall({ gesamtCent: 5000, erstattetCent: 1000 });
    const rest = (await (await erstatten(a.fallId, { betragCent: 4001 })).json()).fehler;
    assert.equal(rest.code, "ungueltig");
    assert.equal(rest.details.hoechstens, 4000);
    assert.equal(await status(a.fallId), "offen");
    for (const schlecht of [{ betragCent: 0 }, { betragCent: 1.5 }, { betragCent: 100, extra: 1 }, { betragCent: 100, notiz: "" }, {}]) assert.equal((await erstatten(a.fallId, schlecht)).status, 400, JSON.stringify(schlecht));
    const r1 = await erstatten(a.fallId, { betragCent: 1500, notiz: "Tasse kaputt" });
    assert.equal(r1.status, 202);
    assert.deepEqual(await r1.json(), { status: "erstattung_angefordert" });
    const r2 = await erstatten(a.fallId, { betragCent: 1500 });
    assert.equal(r2.status, 409);
    assert.equal((await fehler(r2)).details.grund, "schon_erstattet");
    assert.deepEqual((await sql(`SELECT status, erstattung_cent, erstattung_notiz, angefordert_am IS NOT NULL AS am FROM reklamation.faelle WHERE id = '${a.fallId}'`))[0], { status: "erstattung_angefordert", erstattung_cent: 1500, erstattung_notiz: "Tasse kaputt", am: true });
    await warte(() => angefordert.some((e) => e.schluessel === a.fallId));
    assert.deepEqual(angefordert.find((e) => e.schluessel === a.fallId), { referenz: `bestellung:${a.id}`, betragCent: 1500, grund: `Reklamation ${a.fallId}`, schluessel: a.fallId });
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'reklamation' AND aktion = 'erstattung_angefordert' AND ziel = '${a.fallId}'`), 1);
    // gleichzeitig
    const g = await fall();
    const rs = await Promise.all([erstatten(g.fallId, { betragCent: 700 }), erstatten(g.fallId, { betragCent: 700 }), erstatten(g.fallId, { betragCent: 800 })]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [202, 409, 409]);
    await warte(() => angefordert.some((e) => e.schluessel === g.fallId));
    await ruhe();
    assert.equal(angefordert.filter((e) => e.schluessel === g.fallId).length, 1);
    // Bestellung inzwischen gesperrt oder nicht mehr reklamierbar; unbekannter Fall; abgeschlossen ohne Erstattung
    const s = await fall();
    GESPERRT.add(s.id);
    assert.equal((await fehler(await erstatten(s.fallId))).details.grund, "nicht_reklamierbar");
    assert.equal(await status(s.fallId), "offen");
    assert.equal((await erstatten(U(4042))).status, 404);
    const c = await fall();
    await api(`/api/reklamation/${c.fallId}/abschliessen`, "POST", { ergebnis: "Kein Mangel." }, { wer: "team" });
    assert.equal((await erstatten(c.fallId)).status, 409);
    await ruhe();
    assert.equal(angefordert.filter((e) => e.schluessel === c.fallId).length, 0);
  });

  test("Statuswechsel nur entlang der Übergangstabelle: jedes Paar per UPDATE als Modulrolle; abschließen entlang der Tabelle", async () => {
    const STATI = ["offen", "erstattung_angefordert", "erstattet", "abgeschlossen"];
    const erlaubt = new Set(["offen>erstattung_angefordert", "offen>abgeschlossen", "erstattung_angefordert>erstattet", "erstattung_angefordert>abgeschlossen", "erstattet>abgeschlossen"]);
    assert.deepEqual((await sql("SELECT von || '>' || nach AS p FROM reklamation.uebergaenge ORDER BY 1")).map((r) => r.p), [...erlaubt].sort());
    let n = 0;
    for (const von of STATI) for (const nach of STATI) {
      const id = U(30_000 + n);
      await admin(`INSERT INTO reklamation.faelle (id, bestellung_id, status, grund, beschreibung, waehrung, erstattung_cent) VALUES ('${id}', '${U(31_000 + n++)}', '${von}', 'sonstiges', '${text}', 'EUR', 100)`, DB);
      const versuch = ctx.db!.tx(null, (c) => c.query("UPDATE faelle SET status = $2 WHERE id = $1", [id, nach]));
      if (von === nach || erlaubt.has(`${von}>${nach}`)) { await versuch; assert.equal(await status(id), nach, `${von} → ${nach}`); }
      else { await assert.rejects(versuch, /nicht erlaubt/, `${von} → ${nach}`); assert.equal(await status(id), von); }
    }
    // Erstattung nur einmal: ein Fall im Erstattungsstatus ohne Betrag ist nicht möglich
    await assert.rejects(admin(`INSERT INTO reklamation.faelle (bestellung_id, status, grund, beschreibung, waehrung) VALUES ('${U(39_001)}', 'erstattung_angefordert', 'sonstiges', '${text}', 'EUR')`, DB));
    // Route abschließen
    const a = await fall();
    const ab = (i: string, body: unknown = { ergebnis: "Erledigt und ersetzt." }) => api(`/api/reklamation/${i}/abschliessen`, "POST", body, { wer: "team" });
    assert.equal((await ab(a.fallId, { ergebnis: "kurz" })).status, 400);
    assert.equal((await ab(a.fallId, { ergebnis: "Erledigt", extra: 1 })).status, 400);
    assert.equal((await ab(a.fallId)).status, 200);
    assert.equal(await status(a.fallId), "abgeschlossen");
    assert.equal((await ab(a.fallId)).status, 409, "schon abgeschlossen");
    assert.equal((await ab(U(4043))).status, 404);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'reklamation' AND aktion = 'abgeschlossen' AND ziel = '${a.fallId}'`), 1);
  });

  test("Hörer zahlung.erstattet: passende Quelle und Schlüssel → erstattet mit Betrag, doppelt einmal; fremde Quelle oder Schlüssel ignoriert; nach abgeschlossen bleibt der Status", async () => {
    const ereignis = (fallId: string, extra: Record<string, unknown> = {}) => ({ zahlungId: U(8), referenz: "bestellung:x", erstattungId: U(8001), betragCent: 1500, waehrung: "EUR", schluessel: `reklamation-${fallId}`, quelle: "reklamation", ...extra });
    const a = await fall();
    await erstatten(a.fallId, { betragCent: 2000 });
    // fremde Quelle, fremder Schlüssel, kaputter Schlüssel: nichts
    await hoeren("zahlung.erstattet", ereignis(a.fallId, { quelle: "admin" }));
    await hoeren("zahlung.erstattet", ereignis(a.fallId, { schluessel: `reklamation-${U(4044)}` }));
    await hoeren("zahlung.erstattet", ereignis(a.fallId, { schluessel: "reklamation-kaputt" }));
    await hoeren("zahlung.erstattet", ereignis(a.fallId, { schluessel: "admin-1" }));
    assert.deepEqual((await sql(`SELECT status, erstattet_cent FROM reklamation.faelle WHERE id = '${a.fallId}'`))[0], { status: "erstattung_angefordert", erstattet_cent: null });
    await hoeren("zahlung.erstattet", ereignis(a.fallId, { betragCent: 1800 }));
    assert.deepEqual((await sql(`SELECT status, erstattet_cent, erstattet_am IS NOT NULL AS am FROM reklamation.faelle WHERE id = '${a.fallId}'`))[0], { status: "erstattet", erstattet_cent: 1800, am: true });
    const am = (await sql(`SELECT erstattet_am FROM reklamation.faelle WHERE id = '${a.fallId}'`))[0].erstattet_am;
    await hoeren("zahlung.erstattet", ereignis(a.fallId, { betragCent: 1800 }));
    await hoeren("zahlung.erstattet", ereignis(a.fallId, { betragCent: 999, erstattungId: U(8002) }));
    assert.deepEqual((await sql(`SELECT status, erstattet_cent, erstattet_am FROM reklamation.faelle WHERE id = '${a.fallId}'`))[0], { status: "erstattet", erstattet_cent: 1800, erstattet_am: am }, "zweites Mal ändert nichts");
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'reklamation' AND aktion = 'erstattet' AND ziel = '${a.fallId}'`), 1);
    const j = await (await api("/api/reklamation/ansehen", "POST", { token: a.token })).json();
    assert.equal(j.faelle[0].erstattetCent, 1800);
    assert.equal(j.faelle[0].status, "erstattet");
    // Team schließt vor dem Eingang ab: Betrag wird gesetzt, der Status bleibt
    const b = await fall();
    await erstatten(b.fallId, { betragCent: 500 });
    assert.equal((await api(`/api/reklamation/${b.fallId}/abschliessen`, "POST", { ergebnis: "Erstattung läuft separat." }, { wer: "team" })).status, 200);
    await hoeren("zahlung.erstattet", ereignis(b.fallId, { betragCent: 500, erstattungId: U(8003) }));
    assert.deepEqual((await sql(`SELECT status, erstattet_cent FROM reklamation.faelle WHERE id = '${b.fallId}'`))[0], { status: "abgeschlossen", erstattet_cent: 500 });
    // unbekannter Fall: kein Fehler
    await hoeren("zahlung.erstattet", ereignis(U(4045)));
  });

  test("Rechte: Admin-Routen anonym 401, ohne Recht 403, mit Recht erreichbar", async () => {
    const f = await fall();
    const routen: [string, string, unknown][] = [
      ["GET", "/api/reklamation", undefined], ["GET", `/api/reklamation/admin/${f.fallId}`, undefined], ["POST", `/api/reklamation/${f.fallId}/nachricht`, { text: "x" }],
      ["POST", `/api/reklamation/${f.fallId}/erstatten`, { betragCent: 100 }], ["POST", `/api/reklamation/${f.fallId}/abschliessen`, { ergebnis: "Erledigt." }],
    ];
    for (const [m, p, b] of routen) {
      assert.equal((await api(p, m, b)).status, 401, `anonym ${m} ${p}`);
      assert.equal((await api(p, m, b, { wer: "ohne" })).status, 403, `ohne Recht ${m} ${p}`);
      assert.equal((await api(p, m, b, { wer: "kundin" })).status, 403, `Kundin ${m} ${p}`);
    }
    assert.equal(await status(f.fallId), "offen");
    assert.equal((await api("/api/reklamation", "GET", undefined, { wer: "team" })).status, 200);
    assert.equal((await api("/api/reklamation/admin/kaputt", "GET", undefined, { wer: "team" })).status, 404);
    assert.equal((await api(`/api/reklamation/admin/${U(4046)}`, "GET", undefined, { wer: "team" })).status, 404);
    // öffentliche Routen brauchen keine Anmeldung, der Token steht nie in der URL
    assert.equal((await api(`/api/reklamation/${f.token}`)).status, 404);
  });

  test("Admin-Liste: Standard ohne abgeschlossene, Statusfilter, Blättern ohne Doppelte, nur Kopfdaten", async () => {
    await sql("TRUNCATE reklamation.nachrichten, reklamation.faelle CASCADE");
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await fall()).fallId);
    await api(`/api/reklamation/${ids[0]}/nachricht`, "POST", { text: "eins" }, { wer: "team" });
    await api(`/api/reklamation/${ids[0]}/nachricht`, "POST", { text: "zwei", intern: true }, { wer: "team" });
    await api(`/api/reklamation/${ids[4]}/abschliessen`, "POST", { ergebnis: "Erledigt." }, { wer: "team" });
    await erstatten(ids[3]!, { betragCent: 100 });
    const liste = async (q = "") => (await (await api(`/api/reklamation${q}`, "GET", undefined, { wer: "team" })).json()) as { faelle: any[]; weiter: string | null };
    const standard = await liste();
    assert.equal(standard.faelle.length, 4);
    assert.ok(!standard.faelle.some((f) => f.id === ids[4]));
    assert.deepEqual(Object.keys(standard.faelle[0]).sort(), ["anzahlNachrichten", "bestellungId", "erstellt", "grund", "id", "name", "status"]);
    assert.equal(standard.faelle.find((f) => f.id === ids[0])!.anzahlNachrichten, 2);
    assert.deepEqual((await liste("?status=abgeschlossen")).faelle.map((f) => f.id), [ids[4]]);
    assert.deepEqual((await liste("?status=erstattung_angefordert")).faelle.map((f) => f.id), [ids[3]]);
    const alle: string[] = [];
    let nach: string | null = null;
    for (let i = 0; i < 6; i++) {
      const s = await liste(`?limit=2${nach ? `&nach=${nach}` : ""}`);
      alle.push(...s.faelle.map((f) => f.id));
      nach = s.weiter;
      if (!nach) break;
    }
    assert.equal(alle.length, 4);
    assert.equal(new Set(alle).size, 4, "keine Doppelten");
    for (const schlecht of ["?limit=0", "?limit=101", "?status=egal", "?nach=%25%25", "?extra=1"]) assert.equal((await api(`/api/reklamation${schlecht}`, "GET", undefined, { wer: "team" })).status, 400, schlecht);
  });

  test("DSGVO: export nur eigene Fälle ohne interne Notizen; loeschen sperrt, löst Konto und Autor, leert Fotos, Snapshot weg; über den Link nicht mehr sichtbar; zweimal gleich", async () => {
    await hoeren("medien.hochgeladen", { id: U(7100), besitzer: ANDERE, varianten: ["klein"] });
    const mein = await fall({ name: "Anna Konto" }, { fotos: [U(7100)] }, "andere");
    const meinZweiter = await fall({}, {}, "andere");
    const fremd = await fall({}, {}, "kundin");
    for (const f of [mein, fremd]) {
      await api(`/api/reklamation/${f.fallId}/nachricht`, "POST", { text: "Sichtbar" }, { wer: "team" });
      await api(`/api/reklamation/${f.fallId}/nachricht`, "POST", { text: "Geheim intern", intern: true }, { wer: "team" });
      await api("/api/reklamation/antworten", "POST", { token: f.token, fallId: f.fallId, text: "Antwort der Kundin" }, { wer: f === mein ? "andere" : "kundin" });
    }
    const ex = (await reklamation.export!(ANDERE, ctx)) as { faelle: any[] };
    assert.deepEqual(ex.faelle.map((f) => f.id).sort(), [mein.fallId, meinZweiter.fallId].sort());
    const e = ex.faelle.find((f) => f.id === mein.fallId);
    assert.deepEqual(e.fotos, [U(7100)]);
    assert.equal(e.nachrichten.length, 2);
    assert.ok(!JSON.stringify(ex).includes("Geheim intern"));
    assert.ok(!JSON.stringify(ex).includes(fremd.fallId));
    assert.deepEqual(((await reklamation.export!(OHNE, ctx)) as any).faelle, []);
    for (let i = 0; i < 2; i++) await reklamation.loeschen!(ANDERE, ctx);
    const z = (await sql(`SELECT nutzer_id, fotos, gesperrt_am IS NOT NULL AS gesperrt, status FROM reklamation.faelle WHERE id = '${mein.fallId}'`))[0];
    assert.deepEqual(z, { nutzer_id: null, fotos: [], gesperrt: true, status: "offen" });
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM reklamation.nachrichten WHERE autor_id = '${ANDERE}'`), 0);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM reklamation.medien WHERE besitzer = '${ANDERE}'`), 0);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM reklamation.nachrichten WHERE fall_id = '${mein.fallId}'`), 3, "Verlauf bleibt für die gesetzliche Frist");
    assert.equal((await sql(`SELECT nutzer_id FROM reklamation.faelle WHERE id = '${fremd.fallId}'`))[0].nutzer_id, KUNDIN);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM reklamation.nachrichten WHERE autor_id = '${KUNDIN}'`), 1);
    assert.deepEqual(((await reklamation.export!(ANDERE, ctx)) as any).faelle, []);
    const j = await (await api("/api/reklamation/ansehen", "POST", { token: mein.token })).json();
    assert.deepEqual(j.faelle, [], "gesperrte Fälle erscheinen nicht mehr über den Link");
    assert.equal((await api("/api/reklamation/antworten", "POST", { token: mein.token, fallId: mein.fallId, text: "Noch ich" })).status, 404);
    // eine gesperrte offene Meldung blockiert keine neue nicht: sie bleibt offen und zählt (eine offene je Bestellung)
    assert.equal((await melden(mein.token)).status, 409);
  });

  test("Events in derselben Transaktion: schlägt etwas nach dem Senden fehl, gibt es weder Fall noch Event noch Audit", async () => {
    await admin(`
      CREATE FUNCTION reklamation.test_bumm() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.beschreibung LIKE 'BUMM%' THEN RAISE EXCEPTION 'bumm'; END IF; RETURN NULL; END $$;
      CREATE CONSTRAINT TRIGGER test_bumm AFTER INSERT ON reklamation.faelle DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reklamation.test_bumm();`, DB);
    const b = bestellung();
    await ruhe();
    const e0 = eroeffnet.length;
    const r = await melden(b.token, { beschreibung: "BUMM diese Beschreibung löst den Fehler aus" });
    assert.equal(r.status, 500);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM reklamation.faelle WHERE bestellung_id = '${b.id}'`), 0);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.outbox WHERE name = 'reklamation.eroeffnet' AND daten->>'bestellungId' = '${b.id}'`), 0);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'reklamation' AND aktion = 'eroeffnet' AND details->>'bestellungId' = '${b.id}'`), 0);
    await ruhe();
    assert.equal(eroeffnet.length, e0);
    assert.equal((await melden(b.token)).status, 201, "danach geht es normal");
  });
});
