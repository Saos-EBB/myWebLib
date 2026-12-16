import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { z } from "zod";
import { defineModul, erstelleHost, fkOhneIndex, ladeKernel, modulImporte, pruefeManifest, Trockenlauf, type Host, type Kernel, type ModulKontext } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import bestellung from "./index";
import { baueToken, tagVon } from "./link";

/**
 * Akzeptanztests N-bestellung. Fake-Module `katalog` und `zahlung` (Strukturregel: kein Import zwischen Modulen) mit denselben
 * Ports wie die echten; der Durchlauf mit den echten Modulen steht in bin/durchlauf-bestellung.test.mjs.
 */
const DB = "bestellung_test";
const SECRET = "t".repeat(40);
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VERWALTER = U(901);
const RABATTER = U(902);
const KUNDIN = U(903);
const ANDERE = U(904);
const VERSAND = [{ id: "post", name: "Post", preisCent: 490, steuersatz: 20 }, { id: "abholung", name: "Abholung", preisCent: 0, steuersatz: 0 }];
const CONFIG = { gastCheckout: true, versandarten: VERSAND, linkTage: 30, verfallStunden: 48, nachfassStunden: 24, rate: { checkoutMax: 10_000, leseMax: 10_000 } };

// ---- Fake katalog: Port preis wie in module/katalog, Hörer bestellung.aufgegeben
interface Artikel { sku: string; titel: string; variantenLabel: string | null; preisCent: number; steuersatz: number; bestand: number | null; lieferbar: boolean }
const KATALOG = new Map<string, Artikel>();
const key = (p: string, v: string | null = null) => `${p}|${v ?? ""}`;
const artikel = (p: string, a: Partial<Artikel> & { preisCent: number }, v: string | null = null) =>
  KATALOG.set(key(p, v), { sku: `S-${p.slice(-4)}`, titel: `Artikel ${p.slice(-4)}`, variantenLabel: null, steuersatz: 20, bestand: null, lieferbar: true, ...a });
class NichtVerfuegbar extends Error { readonly code = "katalog.nicht_verfuegbar"; constructor(readonly index: number) { super("katalog.nicht_verfuegbar"); } }
const aufgegeben: any[] = [];
const katalog = defineModul({
  name: "katalog", version: "0.1.0", zweck: "Test-Anbieter von katalog.preis.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "katalog.produkt_geaendert": z.any() }, hoert: { "bestellung.aufgegeben": async (d) => { aufgegeben.push(d); } } },
  ports: {
    preis: {
      ein: z.object({ positionen: z.array(z.object({ produktId: z.uuid(), variantenId: z.uuid().nullable() }).strict()).min(1).max(100) }).strict(),
      aus: z.any(),
      fn: (ein: { positionen: { produktId: string; variantenId: string | null }[] }) => ({
        waehrung: "EUR",
        positionen: ein.positionen.map((p, i) => {
          const a = KATALOG.get(key(p.produktId, p.variantenId));
          if (!a) throw new NichtVerfuegbar(i);
          return { produktId: p.produktId, variantenId: p.variantenId, ...a };
        }),
      }),
    },
  },
});

// ---- Fake zahlung: Port starten, sendet die Events
const gestartet: { betragCent: number; waehrung: string; referenz: string }[] = [];
let zahlungKaputt = false;
const zahlung = defineModul({
  name: "zahlung", version: "0.1.0", zweck: "Test-Anbieter von zahlung.starten.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { sendet: { "zahlung.eingegangen": z.any(), "zahlung.erstattet": z.any() } },
  ports: {
    starten: {
      ein: z.object({ betragCent: z.number().int().positive(), waehrung: z.string().regex(/^[A-Z]{3}$/), referenz: z.string().min(1) }).strict(),
      aus: z.object({ id: z.uuid(), url: z.string() }).strict(),
      fn: (ein: { betragCent: number; waehrung: string; referenz: string }) => {
        if (zahlungKaputt) throw new Error("Zahlungsanbieter nicht erreichbar");
        gestartet.push(ein);
        const id = `00000000-0000-4000-9000-${String(ein.referenz.length * 7919 + ein.betragCent).padStart(12, "0").slice(-12)}`;
        return { id, url: `/zahlung/fake/${id}` };
      },
    },
  },
});

// ---- Hörer der Events von bestellung (wie rechnungen und andere)
const BestellungBezahlt = z.object({
  bestellungId: z.string().min(1).max(200),
  userId: z.uuid().nullable(),
  empfaenger: z.object({ name: z.string().min(1).max(200), adresse: z.string().max(500).default(""), email: z.email().optional() }).strict(),
  positionen: z.array(z.object({ bezeichnung: z.string().min(1).max(300), menge: z.number().int().positive().max(1_000_000), einzelBruttoCent: z.number().int().min(0), steuersatz: z.number().min(0).max(100) }).strict()).min(1).max(500),
  datum: z.iso.date().optional(),
});
const bezahlt: z.output<typeof BestellungBezahlt>[] = [];
const versendet: any[] = [];
const storniert: any[] = [];
const hoerer = defineModul({
  name: "hoerer", version: "0.1.0", zweck: "Hört auf bestellung.*.", braucht: ["bestellung"], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: { hoert: {
    "bestellung.bezahlt": async (d) => { bezahlt.push(BestellungBezahlt.parse(d)); },
    "bestellung.versendet": async (d) => { versendet.push(d); },
    "bestellung.storniert": async (d) => { storniert.push(d); },
  } },
});

describe("bestellung ohne DB", () => {
  test("Manifest gültig, Kernel lädt es mit katalog und zahlung", async () => {
    assert.deepEqual(pruefeManifest(bestellung), []);
    const k = await ladeKernel({ manifeste: [katalog, zahlung, bestellung], tenant: { module: { katalog: {}, zahlung: {}, bestellung: { gastCheckout: true } } }, env: { BESTELLUNG_LINK_SCHLUESSEL: SECRET }, log: () => {} });
    const ctx = k.module.find((m) => m.manifest.name === "bestellung")!.kontext as ModulKontext<any>;
    assert.deepEqual(ctx.config, { gastCheckout: true, versandarten: null, linkTage: null, verfallStunden: null, nachfassStunden: null, rate: { checkoutMax: 10, leseMax: 60 } });
    await k.stoppen();
  });

  test("Kernel startet nicht ohne Link-Schlüssel oder mit falscher Config", async () => {
    const laden = (config: unknown, env: Record<string, string>) => ladeKernel({ manifeste: [katalog, zahlung, bestellung], tenant: { module: { katalog: {}, zahlung: {}, bestellung: config } }, env, log: () => {} });
    await assert.rejects(laden({ gastCheckout: true }, {}));
    const env = { BESTELLUNG_LINK_SCHLUESSEL: SECRET };
    for (const falsch of [{}, { gastCheckout: true, nachfassStunden: 48, verfallStunden: 48 }, { gastCheckout: true, versandarten: [] },
      { gastCheckout: true, versandarten: [VERSAND[0], VERSAND[0]] }, { gastCheckout: true, versandarten: [{ ...VERSAND[0], steuersatz: 20.123 }] },
      { gastCheckout: true, linkTage: 0 }, { gastCheckout: true, basisUrl: "ftp://x" }, { gastCheckout: true, extra: 1 }]) {
      await assert.rejects(laden(falsch, env), JSON.stringify(falsch));
    }
  });

  test("Strukturtest: kein Modul importiert ein anderes", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";

describe("bestellung gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let kStrikt: Kernel; // gastCheckout false
  let kLeer: Kernel; // alle Werte des Betriebs null
  let host: Host;
  let hostStrikt: Host;
  let hostLeer: Host;
  let url = "";
  let urlStrikt = "";
  let urlLeer = "";
  const trocken = new Trockenlauf();
  const ctxVon = (kk: Kernel) => kk.module.find((m) => m.manifest.name === "bestellung")!.kontext as ModulKontext<any>;
  let ctx: ModulKontext<any>;
  const P = (n: number) => U(100 + n);

  const auth = async (req: { headers: Record<string, string | string[] | undefined> }) => {
    const w = req.headers["x-test"];
    if (w === "verwalter") return { id: VERWALTER, rechte: new Set(["bestellung.verwalten"]) };
    if (w === "rabatter") return { id: RABATTER, rechte: new Set(["bestellung.rabatte"]) };
    if (w === "kundin") return { id: KUNDIN, rechte: new Set<string>() };
    if (w === "andere") return { id: ANDERE, rechte: new Set<string>() };
    return null;
  };

  before(async () => {
    t = await testDb(DB, ["katalog", "zahlung", "bestellung", "hoerer"], { fakes: ["katalog", "zahlung"] });
    const env = { BESTELLUNG_LINK_SCHLUESSEL: SECRET };
    const lade = (config: unknown, queue: boolean) => ladeKernel({ manifeste: [katalog, zahlung, bestellung, hoerer], tenant: { module: { katalog: {}, zahlung: {}, bestellung: config, hoerer: {} } }, env, db: t.db, queue, mailTransport: trocken, log: () => {} });
    k = await lade(CONFIG, true);
    ctx = ctxVon(k);
    kStrikt = await lade({ ...CONFIG, gastCheckout: false }, false);
    kLeer = await lade({ gastCheckout: true }, false);
    const starte = async (kk: Kernel) => { const h = erstelleHost({ router: kk.router, log: () => {}, authentifiziere: auth as never }); return { h, u: `http://127.0.0.1:${(await h.starten(0)).port}` }; };
    ({ h: host, u: url } = await starte(k));
    ({ h: hostStrikt, u: urlStrikt } = await starte(kStrikt));
    ({ h: hostLeer, u: urlLeer } = await starte(kLeer));
    artikel(P(1), { preisCent: 1000 });
    artikel(P(2), { preisCent: 499, steuersatz: 10 });
    artikel(P(3), { preisCent: 250, steuersatz: 0, bestand: 2 });
    artikel(P(4), { preisCent: 800, lieferbar: false, bestand: 0 });
    artikel(P(5), { preisCent: 1500, variantenLabel: "Blau" }, U(500));
  });
  after(async () => {
    for (const h of [host, hostStrikt, hostLeer]) await h?.stoppen();
    for (const kk of [k, kStrikt, kLeer]) await kk?.stoppen();
    await t?.abraeumen();
  });

  const api = (pfad: string, methode = "GET", body?: unknown, o: { wer?: string; key?: string; basis?: string } = {}) => fetch((o.basis ?? url) + pfad, {
    method: methode,
    headers: { ...(o.wer ? { "x-test": o.wer } : {}), ...(o.key ? { "idempotency-key": o.key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sql = async (s: string) => (await admin(s, DB)).rows;
  const zahl = async (s: string) => (await sql(s))[0].n as number;
  let zaehler = 0;
  const neuerKey = () => `schluessel-${++zaehler}-${Math.random().toString(36).slice(2, 8)}`;
  const kasse = (extra: Record<string, unknown> = {}) => ({
    positionen: [{ produktId: P(1), variantenId: null, menge: 2 }], versandart: "post", name: "Anna Muster", email: "anna@example.at",
    lieferadresse: "Hauptstraße 1, 1010 Wien", ...extra,
  });
  const bestelle = async (extra: Record<string, unknown> = {}, o: { wer?: string; key?: string } = {}) => {
    const r = await api("/api/bestellung/checkout", "POST", kasse(extra), { key: neuerKey(), ...o });
    const j = await r.json();
    assert.equal(r.status, 201, JSON.stringify(j));
    return j as { id: string; link: string; zahlungUrl: string };
  };
  const tokenVon = (link: string) => new URL(link, "http://x").searchParams.get("token")!;
  const warte = async (bis: () => boolean) => {
    await k.queue!.verteilen();
    for (let i = 0; i < 150 && !bis(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(bis(), "Zeitüberschreitung");
  };
  const ruhe = async () => { await k.queue!.verteilen(); await new Promise((r) => setTimeout(r, 400)); await k.queue!.verteilen(); };
  const hoeren = (name: string, d: unknown, kk = k) => kk.module.find((m) => m.manifest.name === "bestellung")!.manifest.events!.hoert![name]!(d, ctxVon(kk));
  const eingegangen = (id: string, betragCent: number, waehrung = "EUR", referenz = `bestellung:${id}`) => hoeren("zahlung.eingegangen", { zahlungId: U(7), referenz, betragCent, waehrung });
  const gesamt = async (id: string) => (await sql(`SELECT gesamt_cent AS n FROM bestellung.bestellungen WHERE id = '${id}'`))[0].n as number;
  const status = async (id: string) => (await sql(`SELECT status AS s FROM bestellung.bestellungen WHERE id = '${id}'`))[0].s as string;
  const mailsAn = async (an: string) => { await k.mail.versand!.versenden(); return trocken.gesendet.filter((m) => m.an === an); };
  const rabatt = async (body: Record<string, unknown>) => {
    const r = await api("/api/bestellung/rabatte", "POST", body, { wer: "rabatter" });
    assert.equal(r.status, 201, JSON.stringify(await r.clone().json()));
    return r.json();
  };
  const alterung = (id: string, stunden: number) => admin(`UPDATE bestellung.bestellungen SET erstellt = now() - interval '${stunden} hours' WHERE id = '${id}'`, DB);

  test("Schema nur bestellung, Fremdschlüssel mit Index, Smoke grün; ohne Werte des Betriebs bleibt Lesen offen, Checkout 409", async () => {
    assert.deepEqual(await sql("SELECT DISTINCT table_schema AS s FROM information_schema.tables WHERE table_name IN ('bestellungen','positionen','rabattcodes','erstattungen','uebergaenge')"), [{ s: "bestellung" }]);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema NOT IN ('information_schema','pg_catalog') AND table_name IN ('bestellungen','positionen','rabattcodes','erstattungen','uebergaenge') AND table_schema <> 'bestellung'"), 0);
    const c = new pg.Client({ connectionString: t.db.migratorUrl });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["bestellung"]), []); } finally { await c.end(); }
    await bestellung.smoke(ctx);
    await bestellung.smoke(ctxVon(kLeer));
    const o = { basis: urlLeer };
    assert.equal((await api("/api/bestellung/ansehen", "POST", { token: "x" }, o)).status, 404);
    assert.equal((await api("/api/bestellung", "GET", undefined, { ...o, wer: "verwalter" })).status, 200);
    for (const [pfad, body] of [["/api/bestellung/vorschau", { positionen: [{ produktId: P(1), variantenId: null, menge: 1 }] }], ["/api/bestellung/checkout", kasse()]] as const) {
      const r = await api(pfad, "POST", body, { ...o, key: neuerKey() });
      assert.equal(r.status, 409, pfad);
      assert.equal((await r.json()).fehler.details.grund, "nicht_eingerichtet");
    }
  });

  test("Vorschau: Preise aus dem Katalog, Gesamt mit Versand und Rabatt, Position zusammengefasst; mitgeschickter Preis → 400", async () => {
    await rabatt({ code: "VORSCHAU10", prozent: 10 });
    const r = await api("/api/bestellung/vorschau", "POST", { positionen: [{ produktId: P(1), variantenId: null, menge: 1 }, { produktId: P(1), variantenId: null, menge: 1 }, { produktId: P(2), variantenId: null, menge: 1 }], versandart: "post", rabattcode: " vorschau 10 " });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.positionen.length, 2);
    assert.deepEqual(j.positionen[0], { produktId: P(1), variantenId: null, titel: `Artikel ${P(1).slice(-4)}`, variantenLabel: null, menge: 2, einzelpreisCent: 1000, summeCent: 2000 });
    assert.equal(j.warenwertCent, 2499);
    assert.equal(j.rabattCent, 249);
    assert.equal(j.rabattFehler, null);
    assert.equal(j.versandCent, 490);
    assert.equal(j.gesamtCent, 2499 - 249 + 490);
    assert.deepEqual(j.versandarten.map((v: any) => v.id), ["post", "abholung"]);
    const ohne = await (await api("/api/bestellung/vorschau", "POST", { positionen: [{ produktId: P(1), variantenId: null, menge: 1 }] })).json();
    assert.equal(ohne.versandCent, 0);
    const falsch = await (await api("/api/bestellung/vorschau", "POST", { positionen: [{ produktId: P(1), variantenId: null, menge: 1 }], rabattcode: "GIBTSNICHT" })).json();
    assert.equal(falsch.rabattFehler, "unbekannt");
    assert.equal(falsch.rabattCent, 0);
    assert.equal((await api("/api/bestellung/vorschau", "POST", { positionen: [{ produktId: P(1), variantenId: null, menge: 1, preisCent: 1 }] })).status, 400);
    assert.equal((await api("/api/bestellung/vorschau", "POST", { positionen: [{ produktId: P(1), variantenId: null, menge: 1 }], versandart: "drohne" })).status, 400);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM bestellung.bestellungen"), 0, "Vorschau schreibt nichts");
  });

  test("Checkout: Bestellung mit Snapshot, Zahlung über den Port mit bestellung:<id> und Gesamtbetrag, Mail mit Link, Audit; Preis nur aus dem Katalog", async () => {
    const vorher = gestartet.length;
    const r = await api("/api/bestellung/checkout", "POST", kasse({ positionen: [{ produktId: P(1), variantenId: null, menge: 2 }, { produktId: P(5), variantenId: U(500), menge: 1 }], telefon: "+43 1 234", notiz: "Bitte klingeln" }), { key: neuerKey() });
    const j = await r.json();
    assert.equal(r.status, 201, JSON.stringify(j));
    assert.match(j.link, /^\/bestellung\/status\?token=[0-9a-f-]{36}\.\d+\.[A-Za-z0-9_-]{43}$/);
    assert.equal(j.zahlungUrl.startsWith("/zahlung/fake/"), true);
    const b = (await sql(`SELECT * FROM bestellung.bestellungen WHERE id = '${j.id}'`))[0];
    assert.equal(b.status, "offen");
    assert.equal(b.warenwert_cent, 3500);
    assert.equal(b.versand_cent, 490);
    assert.equal(b.gesamt_cent, 3990);
    assert.equal(b.nutzer_id, null);
    assert.equal(b.zahlung_url, j.zahlungUrl);
    assert.equal(b.versand_steuersatz, "20.00");
    assert.deepEqual(gestartet.slice(vorher), [{ betragCent: 3990, waehrung: "EUR", referenz: `bestellung:${j.id}` }]);
    const pos = await sql(`SELECT position, titel, varianten_label, menge, einzelpreis_cent, steuersatz FROM bestellung.positionen WHERE bestellung_id = '${j.id}' ORDER BY position`);
    assert.deepEqual(pos.map((p) => [p.position, p.menge, p.einzelpreis_cent, p.varianten_label]), [[1, 2, 1000, null], [2, 1, 1500, "Blau"]]);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'bestellung' AND aktion = 'angelegt' AND ziel = '${j.id}'`), 1);
    // Bestellung bleibt ohne Event, bis bezahlt ist (katalog bucht erst dann)
    assert.equal(await zahl("SELECT count(*)::int AS n FROM kernel.outbox WHERE name LIKE 'bestellung.%'"), 0);
    const mails = await mailsAn("anna@example.at");
    const m = mails.find((x) => x.text.includes(tokenVon(j.link)));
    assert.ok(m, "Mail mit dem Bestell-Link");
    assert.match(m!.betreff, /Deine Bestellung/);
    assert.match(m!.text, /2 × Artikel/);
    // Katalogfehler: unbekannter Artikel → 409 mit Index, nichts angelegt
    const n = await zahl("SELECT count(*)::int AS n FROM bestellung.bestellungen");
    const x = await api("/api/bestellung/checkout", "POST", kasse({ positionen: [{ produktId: P(1), variantenId: null, menge: 1 }, { produktId: P(9), variantenId: null, menge: 1 }] }), { key: neuerKey() });
    assert.equal(x.status, 409);
    assert.deepEqual((await x.json()).fehler.details, { grund: "nicht_verfuegbar", index: 1 });
    assert.equal(await zahl("SELECT count(*)::int AS n FROM bestellung.bestellungen"), n);
  });

  test("Preise nur aus dem Katalog: mitgeschickter Preis → 400; Bestand zu klein oder nicht lieferbar → 409 mit Index; Menge 0 und 100 → 400", async () => {
    const post = (body: unknown) => api("/api/bestellung/checkout", "POST", body, { key: neuerKey() });
    assert.equal((await post(kasse({ positionen: [{ produktId: P(1), variantenId: null, menge: 1, preisCent: 1 }] }))).status, 400);
    assert.equal((await post(kasse({ preisCent: 1 }))).status, 400);
    const knapp = await post(kasse({ positionen: [{ produktId: P(1), variantenId: null, menge: 1 }, { produktId: P(3), variantenId: null, menge: 3 }] }));
    assert.equal(knapp.status, 409);
    assert.deepEqual((await knapp.json()).fehler.details, { grund: "nicht_lieferbar", index: 1 });
    assert.equal((await post(kasse({ positionen: [{ produktId: P(3), variantenId: null, menge: 2 }] }))).status, 201);
    const weg = await post(kasse({ positionen: [{ produktId: P(4), variantenId: null, menge: 1 }] }));
    assert.equal(weg.status, 409);
    assert.equal((await weg.json()).fehler.details.grund, "nicht_lieferbar");
    for (const menge of [0, 100]) assert.equal((await post(kasse({ positionen: [{ produktId: P(1), variantenId: null, menge }] }))).status, 400, `Menge ${menge}`);
    // zusammengefasst über 99 → 400
    assert.equal((await post(kasse({ positionen: [{ produktId: P(1), variantenId: null, menge: 60 }, { produktId: P(1), variantenId: null, menge: 60 }] }))).status, 400);
    assert.equal((await post(kasse({ email: "keine-mail" }))).status, 400);
    assert.equal((await post(kasse({ versandart: "drohne" }))).status, 400);
  });

  test("Doppelter Checkout mit gleichem Idempotency-Key = eine Bestellung (nacheinander und gleichzeitig); anderer Inhalt → 409; ohne Schlüssel → 400", async () => {
    const vorher = gestartet.length;
    const key1 = neuerKey();
    const a = await (await api("/api/bestellung/checkout", "POST", kasse(), { key: key1 })).json();
    const b = await (await api("/api/bestellung/checkout", "POST", kasse({ positionen: [{ produktId: P(1), variantenId: null, menge: 1 }, { produktId: P(1), variantenId: null, menge: 1 }] }), { key: key1 })).json();
    assert.equal(a.id, b.id);
    assert.equal(a.link, b.link);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bestellung.bestellungen WHERE idem_schluessel = '${key1}'`), 1);
    assert.equal(gestartet.length - vorher, 2, "die Wiederholung startet dieselbe Zahlung erneut (gleiche Referenz)");
    const key2 = neuerKey();
    const r = await Promise.all([1, 2, 3].map(() => api("/api/bestellung/checkout", "POST", kasse({ name: "Gleichzeitig" }), { key: key2 })));
    assert.deepEqual(r.map((x) => x.status), [201, 201, 201]);
    const js = await Promise.all(r.map((x) => x.json()));
    assert.equal(new Set(js.map((x) => x.id)).size, 1);
    assert.equal(new Set(js.map((x) => x.link)).size, 1);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bestellung.bestellungen WHERE idem_schluessel = '${key2}'`), 1);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bestellung.positionen WHERE bestellung_id = '${js[0].id}'`), 1);
    const anders = await api("/api/bestellung/checkout", "POST", kasse({ name: "Jemand anderes" }), { key: key2 });
    assert.equal(anders.status, 409);
    assert.equal((await anders.json()).fehler.details.grund, "idempotency_key_wiederverwendet");
    assert.equal((await api("/api/bestellung/checkout", "POST", kasse())).status, 400);
    assert.equal((await api("/api/bestellung/checkout", "POST", kasse(), { key: "kurz" })).status, 400);
    assert.equal((await api("/api/bestellung/checkout", "POST", kasse(), { key: "mit leerzeichen drin" })).status, 400);
  });

  test("Zahlung startet nicht: 503 mit ID und Link, Bestellung bleibt offen; Wiederholung mit gleichem Schlüssel startet die Zahlung", async () => {
    const key = neuerKey();
    zahlungKaputt = true;
    let id: string;
    try {
      const r = await api("/api/bestellung/checkout", "POST", kasse(), { key });
      assert.equal(r.status, 503);
      const f = (await r.json()).fehler;
      id = f.details.id;
      assert.match(f.details.link, /^\/bestellung\/status\?token=/);
      assert.ok(!JSON.stringify(f).includes("Zahlungsanbieter"), "keine Interna in der Fehlermeldung");
      assert.equal(await status(id), "offen");
      assert.equal((await sql(`SELECT zahlung_url FROM bestellung.bestellungen WHERE id = '${id}'`))[0].zahlung_url, null);
    } finally { zahlungKaputt = false; }
    const r2 = await api("/api/bestellung/checkout", "POST", kasse(), { key });
    assert.equal(r2.status, 201);
    const j = await r2.json();
    assert.equal(j.id, id);
    assert.ok(j.zahlungUrl.startsWith("/zahlung/fake/"));
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bestellung.bestellungen WHERE idem_schluessel = '${key}'`), 1);
  });

  test("Statuswechsel nur entlang der Übergangstabelle: jedes Paar per UPDATE als Modulrolle, Route versendet nur aus bezahlt", async () => {
    const STATI = ["offen", "bezahlt", "versendet", "verfallen", "erstattet"];
    const erlaubt = new Set(["offen>bezahlt", "offen>verfallen", "verfallen>bezahlt", "bezahlt>versendet", "bezahlt>erstattet", "versendet>erstattet"]);
    assert.deepEqual((await sql("SELECT von || '>' || nach AS p FROM bestellung.uebergaenge ORDER BY 1")).map((r) => r.p), [...erlaubt].sort());
    let n = 0;
    for (const von of STATI) for (const nach of STATI) {
      const id = U(3000 + n++);
      await admin(`INSERT INTO bestellung.bestellungen (id, status, waehrung, warenwert_cent, versandart, versandart_name, versand_cent, versand_steuersatz, gesamt_cent, name, email, lieferadresse, idem_schluessel, idem_hash)
                   VALUES ('${id}', '${von}', 'EUR', 1000, 'post', 'Post', 0, 0, 1000, 'N', 'n@example.at', 'A', 'uebergang-${id}', '${"0".repeat(64)}')`, DB);
      const versuch = ctx.db!.tx(null, (c) => c.query("UPDATE bestellungen SET status = $2 WHERE id = $1", [id, nach]));
      if (von === nach || erlaubt.has(`${von}>${nach}`)) { await versuch; assert.equal(await status(id), nach, `${von} → ${nach}`); }
      else { await assert.rejects(versuch, /nicht erlaubt/, `${von} → ${nach}`); assert.equal(await status(id), von); }
    }
    // Route
    const { id } = await bestelle();
    const v = (i: string) => api(`/api/bestellung/${i}/versendet`, "POST", { sendungsnummer: "AT123" }, { wer: "verwalter" });
    assert.equal((await v(id)).status, 409, "offen");
    await eingegangen(id, await gesamt(id));
    assert.equal((await v(id)).status, 200);
    assert.equal(await status(id), "versendet");
    assert.equal((await v(id)).status, 409, "schon versendet");
    assert.equal((await v(U(999))).status, 404);
    assert.equal((await api(`/api/bestellung/${id}/versendet`, "POST", {}, { wer: "verwalter" })).status, 409);
  });

  test("Versand: Event, Mail mit Sendungsnummer, Audit", async () => {
    const { id } = await bestelle({ email: "versand@example.at" });
    await eingegangen(id, await gesamt(id));
    assert.equal((await api(`/api/bestellung/${id}/versendet`, "POST", { sendungsnummer: "AT-777" }, { wer: "verwalter" })).status, 200);
    await warte(() => versendet.some((e) => e.id === id));
    assert.deepEqual(versendet.filter((e) => e.id === id), [{ id, sendungsnummer: "AT-777" }]);
    const m = (await mailsAn("versand@example.at")).find((x) => /unterwegs/.test(x.betreff));
    assert.ok(m);
    assert.match(m!.text, /AT-777/);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'bestellung' AND aktion = 'versendet' AND ziel = '${id}' AND akteur = '${VERWALTER}'`), 1);
  });

  test("Rabattcode: normalisiert, unbekannt = inaktiv gleiche Meldung, abgelaufen, Mindestwert, nie über Warenwert, nie auf Versand", async () => {
    await rabatt({ code: "sommer 15", prozent: 15, mindestwertCent: 1500 });
    await rabatt({ code: "ALT", prozent: 10, gueltigBis: "2020-01-01T00:00:00Z" });
    await rabatt({ code: "AUS", prozent: 10, aktiv: false });
    await rabatt({ code: "GROSS", betragCent: 1_000_000 });
    await rabatt({ code: "ALLES", prozent: 100 });
    const fehler = async (code: string) => {
      const r = await api("/api/bestellung/checkout", "POST", kasse({ rabattcode: code }), { key: neuerKey() });
      assert.equal(r.status, 409, code);
      const f = (await r.json()).fehler;
      assert.equal(f.details.grund, "rabatt");
      return f.details.rabattFehler as string;
    };
    assert.equal(await fehler("GIBTSNICHT"), "unbekannt");
    assert.equal(await fehler("AUS"), "unbekannt");
    assert.equal(await fehler("ALT"), "abgelaufen");
    const klein = await api("/api/bestellung/checkout", "POST", kasse({ positionen: [{ produktId: P(2), variantenId: null, menge: 1 }], rabattcode: "SOMMER15" }), { key: neuerKey() });
    assert.equal(klein.status, 409);
    assert.equal((await klein.json()).fehler.details.rabattFehler, "mindestwert");
    const a = await bestelle({ rabattcode: " Sommer 15 " });
    assert.equal(await gesamt(a.id), 2000 - 300 + 490, "15 % von 2000, Versand bleibt");
    // fester Betrag über dem Warenwert: nur bis zum Warenwert, der Versand bleibt
    const g = await bestelle({ rabattcode: "GROSS" });
    assert.deepEqual((await sql(`SELECT rabatt_cent, gesamt_cent, rabatt_code FROM bestellung.bestellungen WHERE id = '${g.id}'`))[0], { rabatt_cent: 2000, gesamt_cent: 490, rabatt_code: "GROSS" });
    // 100 % mit Versand 0 → Gesamt 0 → 400
    const gratis = await api("/api/bestellung/checkout", "POST", kasse({ rabattcode: "ALLES", versandart: "abholung" }), { key: neuerKey() });
    assert.equal(gratis.status, 400);
    const ok = await bestelle({ rabattcode: "ALLES" });
    assert.equal(await gesamt(ok.id), 490);
  });

  test("Rabatt verteilt Cent ohne Verlust: Anteile je Position summieren sich zum Rabatt, Rechnungszeilen zum Gesamtbetrag", async () => {
    const steuern = [0, 10, 13, 20];
    const positionen = [];
    for (let i = 0; i < 12; i++) {
      artikel(P(20 + i), { preisCent: 137 + i * 211, steuersatz: steuern[i % 4]! });
      positionen.push({ produktId: P(20 + i), variantenId: null, menge: (i % 5) + 1 + (i % 3) });
    }
    await rabatt({ code: "CENT33", prozent: 33 });
    await rabatt({ code: "FIX777", betragCent: 777 });
    for (const code of ["CENT33", "FIX777"]) {
      const { id } = await bestelle({ positionen, rabattcode: code });
      const b = (await sql(`SELECT rabatt_cent, warenwert_cent, versand_cent, gesamt_cent FROM bestellung.bestellungen WHERE id = '${id}'`))[0];
      const summe = await zahl(`SELECT sum(rabatt_cent)::int AS n FROM bestellung.positionen WHERE bestellung_id = '${id}'`);
      assert.equal(summe, b.rabatt_cent, code);
      assert.ok(b.rabatt_cent > 0);
      assert.equal(await zahl(`SELECT count(*)::int AS n FROM bestellung.positionen WHERE bestellung_id = '${id}' AND rabatt_cent < 0`), 0);
      const vorher = bezahlt.length;
      await eingegangen(id, b.gesamt_cent);
      await warte(() => bezahlt.length > vorher);
      const e = bezahlt.find((x) => x.bestellungId === id)!;
      const rechnung = e.positionen.reduce((a, p) => a + p.menge * p.einzelBruttoCent, 0);
      assert.equal(rechnung, b.gesamt_cent, `${code}: Σ Rechnungszeilen = gesamt_cent`);
      assert.equal(e.positionen.at(-1)!.bezeichnung, "Versand: Post");
      assert.equal(e.positionen.at(-1)!.steuersatz, 20);
    }
  });

  test("max_nutzungen = 1 bei zwei gleichzeitigen Checkouts: genau einer bekommt den Rabatt; eine verfallene Bestellung gibt die Nutzung frei", async () => {
    await rabatt({ code: "EINMAL", prozent: 50, maxNutzungen: 1 });
    const r = await Promise.all([1, 2].map(() => api("/api/bestellung/checkout", "POST", kasse({ rabattcode: "EINMAL" }), { key: neuerKey() })));
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409]);
    const verlierer = r.find((x) => x.status === 409)!;
    assert.equal((await verlierer.json()).fehler.details.rabattFehler, "aufgebraucht");
    const gewinner = (await r.find((x) => x.status === 201)!.json()).id;
    assert.equal(await zahl("SELECT count(*)::int AS n FROM bestellung.bestellungen WHERE rabatt_code = 'EINMAL'"), 1);
    await admin(`UPDATE bestellung.bestellungen SET status = 'verfallen' WHERE id = '${gewinner}'`, DB);
    const wieder = await bestelle({ rabattcode: "EINMAL" });
    assert.equal(await zahl(`SELECT rabatt_cent AS n FROM bestellung.bestellungen WHERE id = '${wieder.id}'`), 1000);
    const liste = await (await api("/api/bestellung/rabatte", "GET", undefined, { wer: "rabatter" })).json();
    assert.equal(liste.rabatte.find((x: any) => x.code === "EINMAL").genutzt, 1, "verfallene zählen nicht");
  });

  test("Rabatt-Verwaltung: Recht bestellung.rabatte, Code doppelt 409, genau eins von prozent/betrag, ändern und deaktivieren, kein Löschen, Audit", async () => {
    const body = { code: "VERW5", prozent: 5 };
    assert.equal((await api("/api/bestellung/rabatte", "POST", body)).status, 401);
    assert.equal((await api("/api/bestellung/rabatte", "POST", body, { wer: "verwalter" })).status, 403);
    const neu = await rabatt(body);
    assert.equal(neu.code, "VERW5");
    assert.equal((await api("/api/bestellung/rabatte", "POST", { code: "verw 5", prozent: 7 }, { wer: "rabatter" })).status, 409);
    for (const falsch of [{ code: "X1", prozent: 5 }, { code: "VERW6" }, { code: "VERW6", prozent: 5, betragCent: 100 }, { code: "VERW6", prozent: 101 }, { code: "VERW6", prozent: 5, extra: 1 }]) {
      assert.equal((await api("/api/bestellung/rabatte", "POST", falsch, { wer: "rabatter" })).status, 400, JSON.stringify(falsch));
    }
    const put = (b: unknown) => api(`/api/bestellung/rabatte/${neu.id}`, "PUT", b, { wer: "rabatter" });
    const g = await put({ aktiv: false, maxNutzungen: 3 });
    assert.equal(g.status, 200);
    const gj = await g.json();
    assert.equal(gj.aktiv, false);
    assert.equal(gj.maxNutzungen, 3);
    assert.equal((await (await put({ maxNutzungen: null })).json()).maxNutzungen, null);
    assert.equal((await put({})).status, 400);
    assert.equal((await put({ prozent: 9 })).status, 400);
    assert.equal((await api(`/api/bestellung/rabatte/${U(998)}`, "PUT", { aktiv: true }, { wer: "rabatter" })).status, 404);
    assert.equal((await api(`/api/bestellung/rabatte/${neu.id}`, "DELETE", undefined, { wer: "rabatter" })).status, 405, "keine Löschroute");
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'bestellung' AND aktion = 'rabatt_angelegt' AND ziel = '${neu.id}'`), 1);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'bestellung' AND aktion = 'rabatt_geaendert' AND ziel = '${neu.id}'`), 2);
    await assert.rejects(ctx.db!.tx(null, (c) => c.query("DELETE FROM rabattcodes WHERE id = $1", [neu.id])), /permission denied/);
  });

  test("zahlung.eingegangen doppelt: einmal bezahlt, je einmal aufgegeben (Format katalog) und bezahlt (Format rechnungen); Mail bezahlt", async () => {
    const { id } = await bestelle({ positionen: [{ produktId: P(1), variantenId: null, menge: 3 }, { produktId: P(5), variantenId: U(500), menge: 1 }], email: "bezahlt@example.at" }, { wer: "kundin" });
    const g = await gesamt(id);
    await eingegangen(id, g);
    await eingegangen(id, g);
    assert.equal(await status(id), "bezahlt");
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'bestellung' AND aktion = 'bezahlt' AND ziel = '${id}'`), 1);
    await warte(() => aufgegeben.some((x) => x.id === id) && bezahlt.some((x) => x.bestellungId === id));
    await ruhe();
    assert.equal(aufgegeben.filter((x) => x.id === id).length, 1);
    assert.equal(bezahlt.filter((x) => x.bestellungId === id).length, 1);
    assert.deepEqual(aufgegeben.find((x) => x.id === id), { id, positionen: [{ produktId: P(1), variantenId: null, menge: 3 }, { produktId: P(5), variantenId: U(500), menge: 1 }] });
    const e = bezahlt.find((x) => x.bestellungId === id)!;
    assert.equal(e.bestellungId, id);
    assert.equal(e.userId, KUNDIN);
    assert.deepEqual(e.empfaenger, { name: "Anna Muster", adresse: "Hauptstraße 1, 1010 Wien", email: "bezahlt@example.at" });
    assert.deepEqual(e.positionen, [
      { bezeichnung: `Artikel ${P(1).slice(-4)}`, menge: 3, einzelBruttoCent: 1000, steuersatz: 20 },
      { bezeichnung: `Artikel ${P(5).slice(-4)} – Blau`, menge: 1, einzelBruttoCent: 1500, steuersatz: 20 },
      { bezeichnung: "Versand: Post", menge: 1, einzelBruttoCent: 490, steuersatz: 20 },
    ]);
    assert.equal(e.positionen.reduce((a, p) => a + p.menge * p.einzelBruttoCent, 0), g);
    assert.match(e.datum!, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok((await mailsAn("bezahlt@example.at")).some((m) => /Zahlung erhalten/.test(m.betreff)));
    // Rechnungsadresse hat Vorrang vor der Lieferadresse
    const r = await bestelle({ rechnungsadresse: "Firmenweg 2, 4020 Linz" });
    await eingegangen(r.id, await gesamt(r.id));
    await warte(() => bezahlt.some((x) => x.bestellungId === r.id));
    assert.equal(bezahlt.find((x) => x.bestellungId === r.id)!.empfaenger.adresse, "Firmenweg 2, 4020 Linz");
  });

  test("zahlung.eingegangen: falscher Betrag oder Währung ändert nichts (Audit), fremde Referenz und unbekannte Bestellung werden ignoriert, nach verfallen → bezahlt", async () => {
    const { id } = await bestelle();
    const g = await gesamt(id);
    const abw = () => zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'bestellung' AND aktion = 'zahlung_abweichend' AND ziel = '${id}'`);
    await eingegangen(id, g - 1);
    await eingegangen(id, g, "USD");
    assert.equal(await status(id), "offen");
    assert.equal(await abw(), 2);
    await eingegangen(id, g, "EUR", `guthaben:${id}`);
    await eingegangen(id, g, "EUR", "bestellung:kein-uuid");
    await eingegangen(U(997), g);
    assert.equal(await status(id), "offen");
    assert.equal(await abw(), 2);
    await admin(`UPDATE bestellung.bestellungen SET status = 'verfallen' WHERE id = '${id}'`, DB);
    await eingegangen(id, g);
    assert.equal(await status(id), "bezahlt", "späte Zahlung nach dem Verfallen");
    await assert.rejects(hoeren("zahlung.eingegangen", { zahlungId: "x" }), "kaputte Daten werfen (Wiederholung, dann kernel.tot)");
  });

  test("Events laufen über die Queue: Zahlung aus dem Anbieter-Modul bezahlt die Bestellung", async () => {
    const { id } = await bestelle();
    const g = await gesamt(id);
    const z = k.module.find((m) => m.manifest.name === "zahlung")!.kontext;
    await z.db!.tx(null, (c) => z.events.senden(c, "zahlung.eingegangen", { zahlungId: U(8), referenz: `bestellung:${id}`, betragCent: g, waehrung: "EUR" }));
    await warte(() => bezahlt.some((x) => x.bestellungId === id));
    assert.equal(await status(id), "bezahlt");
  });

  test("zahlung.erstattet: Teilbetrag zählt und der Status bleibt, der Rest → erstattet + storniert, doppelte erstattungId nur einmal", async () => {
    const { id } = await bestelle();
    const g = await gesamt(id);
    const erst = (n: number, betrag: number, referenz = `bestellung:${id}`) => hoeren("zahlung.erstattet", { zahlungId: U(7), referenz, erstattungId: U(5000 + n), betragCent: betrag, waehrung: "EUR", schluessel: `s${n}`, quelle: "admin" });
    await erst(1, 100);
    assert.equal(await status(id), "offen", "unbezahlte Bestellung: ignoriert");
    await eingegangen(id, g);
    const s0 = storniert.length;
    await erst(2, 100);
    await erst(2, 100);
    assert.equal(await zahl(`SELECT erstattet_cent AS n FROM bestellung.bestellungen WHERE id = '${id}'`), 100);
    assert.equal(await status(id), "bezahlt");
    await erst(3, 50, "guthaben:x");
    assert.equal(await zahl(`SELECT erstattet_cent AS n FROM bestellung.bestellungen WHERE id = '${id}'`), 100);
    await erst(4, g - 100);
    assert.equal(await status(id), "erstattet");
    assert.equal(await zahl(`SELECT erstattet_cent AS n FROM bestellung.bestellungen WHERE id = '${id}'`), g);
    await warte(() => storniert.length > s0);
    await ruhe();
    assert.deepEqual(storniert.slice(s0), [{ id, grund: "erstattet" }]);
    await assert.rejects(erst(5, 1), "mehr als der Gesamtbetrag wirft");
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM bestellung.erstattungen WHERE bestellung_id = '${id}'`), 2);
  });

  test("Jobs: verfallen nur offene Bestellungen älter als verfallStunden mit Event je Bestellung; nachfassen genau eine Mail auch bei gleichzeitigen Läufen", async () => {
    const alt = await bestelle({ email: "alt@example.at" });
    const mittel = await bestelle({ email: "mittel@example.at" });
    const jung = await bestelle({ email: "jung@example.at" });
    const bezahlte = await bestelle({ email: "bezahlt2@example.at" });
    await eingegangen(bezahlte.id, await gesamt(bezahlte.id));
    await alterung(alt.id, 50);
    await alterung(bezahlte.id, 50);
    await alterung(mittel.id, 30);
    const job = (name: string, c = ctx) => bestellung.jobs![name]!.handler({}, c);
    // Nachfass vor dem Verfallen: `alt` (50 h) und `mittel` (30 h) sind älter als 24 h, `jung` und die bezahlte nicht bzw. nicht offen
    await Promise.all([job("nachfassen"), job("nachfassen")]);
    await job("nachfassen");
    const nachfass = async (an: string) => (await mailsAn(an)).filter((m) => /wartet auf die Zahlung/.test(m.betreff)).length;
    assert.equal(await nachfass("mittel@example.at"), 1);
    assert.equal(await nachfass("alt@example.at"), 1);
    assert.equal(await nachfass("jung@example.at"), 0);
    assert.equal(await nachfass("bezahlt2@example.at"), 0);
    const nf = (await mailsAn("mittel@example.at")).find((m) => /wartet auf die Zahlung/.test(m.betreff))!;
    // Der Link der Mail öffnet die Bestellung (der Ablauftag hängt am Erstelldatum, das der Test verschoben hat)
    const linkInMail = /\/bestellung\/status\?token=([^\s"<]+)/.exec(nf.text);
    assert.ok(linkInMail, "Nachfass-Mail trägt den Link zum Bezahlen");
    const gesehen = await api("/api/bestellung/ansehen", "POST", { token: linkInMail![1] });
    assert.equal(gesehen.status, 200);
    assert.equal((await gesehen.json()).id, mittel.id);
    const s0 = storniert.length;
    await Promise.all([job("verfallen"), job("verfallen")]);
    assert.equal(await status(alt.id), "verfallen");
    assert.equal(await status(mittel.id), "offen");
    assert.equal(await status(jung.id), "offen");
    assert.equal(await status(bezahlte.id), "bezahlt");
    await warte(() => storniert.length > s0);
    await ruhe();
    assert.deepEqual(storniert.slice(s0).filter((e) => e.id === alt.id), [{ id: alt.id, grund: "verfallen" }]);
    assert.equal(storniert.slice(s0).filter((e) => e.id === mittel.id).length, 0);
    assert.ok(await zahl("SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'bestellung' AND aktion = 'verfallen'") >= 1);
    // Beide Werte null: nichts passiert
    await alterung(jung.id, 500);
    const leer = ctxVon(kLeer);
    await job("verfallen", leer);
    await job("nachfassen", leer);
    assert.equal(await status(jung.id), "offen");
    assert.equal(await nachfass("jung@example.at"), 0);
  });

  test("Bestell-Link: richtiges Token → Ansicht ohne E-Mail; fremde ID, manipuliert, abgelaufen, gesperrt → 404; bezahlen nur bei offen", async () => {
    const a = await bestelle({ email: "link@example.at", telefon: "123" });
    const b = await bestelle();
    const ansehen = (token: string) => api("/api/bestellung/ansehen", "POST", { token });
    const r = await ansehen(tokenVon(a.link));
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.id, a.id);
    assert.equal(j.status, "offen");
    assert.equal(j.gesamtCent, 2490);
    assert.equal(j.positionen.length, 1);
    assert.equal(j.sendungsnummer, null);
    assert.ok(!JSON.stringify(j).includes("link@example.at"), "keine E-Mail in der Ansicht");
    const [id, tag, mac] = tokenVon(a.link).split(".") as [string, string, string];
    const fremd = `${b.id}.${tag}.${mac}`;
    const abgelaufen = baueToken(SECRET, a.id, tagVon(new Date()) - 1);
    const falscherSchluessel = baueToken("z".repeat(40), a.id, tagVon(new Date()) + 5);
    for (const [grund, token] of [["fremde ID", fremd], ["manipuliert", `${id}.${Number(tag) + 99}.${mac}`], ["abgelaufen", abgelaufen], ["falscher Schlüssel", falscherSchluessel], ["Müll", "abc"], ["leer", ""]] as const) {
      const x = await ansehen(token);
      assert.equal(x.status, 404, grund);
      assert.ok(!JSON.stringify(await x.json()).includes(a.id));
    }
    // bezahlen: offen → URL, bezahlt → 409, gesperrt → 404
    const bez = await api("/api/bestellung/bezahlen", "POST", { token: tokenVon(a.link) });
    assert.equal(bez.status, 200);
    assert.ok((await bez.json()).zahlungUrl.startsWith("/zahlung/fake/"));
    await eingegangen(a.id, await gesamt(a.id));
    assert.equal((await api("/api/bestellung/bezahlen", "POST", { token: tokenVon(a.link) })).status, 409);
    assert.equal((await ansehen(tokenVon(a.link))).status, 200);
    await admin(`UPDATE bestellung.bestellungen SET gesperrt_am = now() WHERE id = '${a.id}'`, DB);
    assert.equal((await ansehen(tokenVon(a.link))).status, 404);
    assert.equal((await api("/api/bestellung/bezahlen", "POST", { token: tokenVon(a.link) })).status, 404);
    // der Token steht in keinem Log-Feld der Route (Body, nicht Pfad)
    assert.equal((await api(`/api/bestellung/${tokenVon(b.link)}`)).status, 404);
  });

  test("Port kauf_pruefen (Vertrag bewertungen): bezahlt mit Position → jüngste ID; unbezahlt, ganz erstattet, gesperrt, fremdes Produkt, unbekanntes Token → null; Zusatzfeld → PortFehler", async () => {
    const kauf = (kaeufer: unknown, produktId = P(1), extra: Record<string, unknown> = {}): Promise<{ bestellungId: string | null }> =>
      (k.module.find((m) => m.manifest.name === "hoerer")!.kontext as any).ports.bestellung.kauf_pruefen({ produktId, kaeufer, ...extra });
    const gast = await bestelle();
    const token = tokenVon(gast.link);
    assert.deepEqual(await kauf({ token }), { bestellungId: null }, "unbezahlt");
    await eingegangen(gast.id, await gesamt(gast.id));
    assert.deepEqual(await kauf({ token }), { bestellungId: gast.id });
    assert.deepEqual(await kauf({ token }, P(2)), { bestellungId: null }, "fremdes Produkt");
    for (const falsch of ["abc", baueToken("z".repeat(40), gast.id, tagVon(new Date()) + 5), baueToken(SECRET, gast.id, tagVon(new Date()) - 1)]) {
      assert.deepEqual(await kauf({ token: falsch }), { bestellungId: null });
    }
    // Konto: die jüngste bezahlte Bestellung; offene zählt nicht
    const alt = await bestelle({}, { wer: "kundin" });
    await eingegangen(alt.id, await gesamt(alt.id));
    const neu = await bestelle({}, { wer: "kundin" });
    await eingegangen(neu.id, await gesamt(neu.id));
    await bestelle({}, { wer: "kundin" });
    assert.deepEqual(await kauf({ konto: KUNDIN }), { bestellungId: neu.id });
    assert.deepEqual(await kauf({ konto: ANDERE }), { bestellungId: null });
    // ganz erstattet zählt nicht, versendet schon
    await hoeren("zahlung.erstattet", { zahlungId: U(7), referenz: `bestellung:${neu.id}`, erstattungId: U(6001), betragCent: await gesamt(neu.id), waehrung: "EUR" });
    assert.deepEqual(await kauf({ konto: KUNDIN }), { bestellungId: alt.id });
    assert.equal((await api(`/api/bestellung/${alt.id}/versendet`, "POST", {}, { wer: "verwalter" })).status, 200);
    await warte(() => versendet.some((e) => e.id === alt.id)); // Event hier abwarten, sonst landet es in einem späteren Test
    assert.deepEqual(await kauf({ konto: KUNDIN }), { bestellungId: alt.id });
    // gesperrt (DSGVO) zählt nicht
    await admin(`UPDATE bestellung.bestellungen SET gesperrt_am = now() WHERE id = '${gast.id}'`, DB);
    assert.deepEqual(await kauf({ token }), { bestellungId: null });
    const PortFehler = (await import("@mylib/kernel")).PortFehler;
    await assert.rejects(kauf({ token }, P(1), { extra: 1 }), PortFehler);
    await assert.rejects(kauf({ konto: KUNDIN, token }), PortFehler);
    await assert.rejects(kauf({ konto: "keine-uuid" }), PortFehler);
  });

  test("Port fuer_reklamation (Vertrag reklamation): Token oder ID → Bestellung mit Zahlungsreferenz; fremd, manipuliert, abgelaufen, gesperrt → null; Teilerstattung sichtbar; strict", async () => {
    const hole = (ein: unknown): Promise<{ bestellung: Record<string, unknown> | null }> =>
      (k.module.find((m) => m.manifest.name === "hoerer")!.kontext as any).ports.bestellung.fuer_reklamation(ein);
    const a = await bestelle({ email: "rekl@example.at", name: "Rita Rekl" }, { wer: "kundin" });
    const token = tokenVon(a.link);
    await eingegangen(a.id, await gesamt(a.id));
    const r = (await hole({ token })).bestellung!;
    assert.equal(r.id, a.id);
    assert.equal(r.nutzerId, KUNDIN);
    assert.equal(r.status, "bezahlt");
    assert.equal(r.waehrung, "EUR");
    assert.equal(r.gesamtCent, 2490);
    assert.equal(r.erstattetCent, 0);
    assert.equal(r.versendetAm, null);
    assert.ok(new Date(r.bezahltAm as string).getTime() > Date.now() - 60_000);
    assert.equal(r.name, "Rita Rekl");
    assert.equal(r.email, "rekl@example.at");
    assert.equal(r.zahlungReferenz, `bestellung:${a.id}`);
    assert.deepEqual((await hole({ id: a.id })).bestellung, r, "nach ID dasselbe");
    // Teilerstattung und Versand
    await hoeren("zahlung.erstattet", { zahlungId: U(7), referenz: `bestellung:${a.id}`, erstattungId: U(6101), betragCent: 500, waehrung: "EUR" });
    assert.equal((await api(`/api/bestellung/${a.id}/versendet`, "POST", {}, { wer: "verwalter" })).status, 200);
    const r2 = (await hole({ token })).bestellung!;
    assert.equal(r2.erstattetCent, 500);
    assert.equal(r2.status, "versendet");
    assert.ok(typeof r2.versendetAm === "string");
    // fremd, manipuliert, abgelaufen, falscher Schlüssel, unbekannte ID
    const b = await bestelle();
    const [id, tag, mac] = token.split(".") as [string, string, string];
    for (const falsch of ["abc", `${b.id}.${tag}.${mac}`, `${id}.${Number(tag) + 99}.${mac}`, baueToken(SECRET, a.id, tagVon(new Date()) - 1), baueToken("z".repeat(40), a.id, tagVon(new Date()) + 5)]) {
      assert.deepEqual(await hole({ token: falsch }), { bestellung: null }, falsch);
    }
    assert.deepEqual(await hole({ id: U(9999) }), { bestellung: null });
    // gesperrt (DSGVO) zählt für Token und ID nicht
    await admin(`UPDATE bestellung.bestellungen SET gesperrt_am = now() WHERE id = '${a.id}'`, DB);
    assert.deepEqual(await hole({ token }), { bestellung: null });
    assert.deepEqual(await hole({ id: a.id }), { bestellung: null });
    const PortFehler = (await import("@mylib/kernel")).PortFehler;
    await assert.rejects(hole({ token, extra: 1 }), PortFehler);
    await assert.rejects(hole({ token, id: a.id }), PortFehler);
    await assert.rejects(hole({ id: "keine-uuid" }), PortFehler);
  });

  test("Rechte: Admin-Routen anonym 401, ohne Recht 403; gastCheckout=false: anonym 401, angemeldet legt nutzer_id an", async () => {
    const id = (await bestelle()).id;
    for (const [m, p, body] of [["GET", "/api/bestellung"], ["GET", `/api/bestellung/admin/${id}`], ["POST", `/api/bestellung/${id}/versendet`, {}], ["GET", "/api/bestellung/rabatte"]] as const) {
      assert.equal((await api(p, m, body)).status, 401, `${m} ${p}`);
      assert.equal((await api(p, m, body, { wer: "kundin" })).status, 403, `${m} ${p}`);
    }
    assert.equal((await api("/api/bestellung/rabatte", "GET", undefined, { wer: "verwalter" })).status, 403, "bestellung.verwalten reicht nicht für Rabatte");
    assert.equal((await api("/api/bestellung", "GET", undefined, { wer: "rabatter" })).status, 403);
    const strikt = { basis: urlStrikt };
    const anonym = await api("/api/bestellung/checkout", "POST", kasse(), { ...strikt, key: neuerKey() });
    assert.equal(anonym.status, 401);
    const mit = await api("/api/bestellung/checkout", "POST", kasse(), { ...strikt, key: neuerKey(), wer: "kundin" });
    assert.equal(mit.status, 201);
    assert.equal((await sql(`SELECT nutzer_id FROM bestellung.bestellungen WHERE id = '${(await mit.json()).id}'`))[0].nutzer_id, KUNDIN);
  });

  test("Admin: Liste mit Statusfilter, Suche und Blättern ohne Doppelte; Detail mit Positionen und Erstattungen", async () => {
    await admin("DELETE FROM bestellung.erstattungen; UPDATE bestellung.bestellungen SET gesperrt_am = gesperrt_am", DB);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await bestelle({ name: `Liste Test ${i}`, email: `liste${i}@example.at` })).id);
    const seiten: string[] = [];
    let nach: string | null = null;
    for (let i = 0; i < 20; i++) {
      const r: Response = await api(`/api/bestellung?limit=2&q=Liste%20Test${nach ? `&nach=${nach}` : ""}`, "GET", undefined, { wer: "verwalter" });
      assert.equal(r.status, 200);
      const j = await r.json();
      assert.ok(j.bestellungen.length <= 2);
      seiten.push(...j.bestellungen.map((x: any) => x.id));
      nach = j.weiter;
      if (!nach) break;
    }
    assert.equal(seiten.length, 5);
    assert.equal(new Set(seiten).size, 5);
    assert.deepEqual([...seiten].sort(), [...ids].sort());
    const eins = await (await api(`/api/bestellung?q=liste3@example&status=offen`, "GET", undefined, { wer: "verwalter" })).json();
    assert.deepEqual(eins.bestellungen.map((x: any) => x.id), [ids[3]]);
    assert.equal(eins.bestellungen[0].anzahlPositionen, 1);
    assert.equal((await (await api(`/api/bestellung?q=${ids[2]!.slice(0, 8)}`, "GET", undefined, { wer: "verwalter" })).json()).bestellungen[0].id, ids[2]);
    assert.equal((await (await api(`/api/bestellung?q=%25%25`, "GET", undefined, { wer: "verwalter" })).json()).bestellungen.length, 0, "Platzhalter in q wirken nicht");
    for (const q of ["status=kaputt", "limit=0", "limit=101", "nach=!!", "q=x", "x=1"]) assert.equal((await api(`/api/bestellung?${q}`, "GET", undefined, { wer: "verwalter" })).status, 400, q);
    const d = await (await api(`/api/bestellung/admin/${ids[0]}`, "GET", undefined, { wer: "verwalter" })).json();
    assert.equal(d.id, ids[0]);
    assert.equal(d.email, "liste0@example.at");
    assert.equal(d.positionen.length, 1);
    assert.deepEqual(d.erstattungen, []);
    assert.equal((await api(`/api/bestellung/admin/${U(996)}`, "GET", undefined, { wer: "verwalter" })).status, 404);
    assert.equal((await api("/api/bestellung/admin/kein-uuid", "GET", undefined, { wer: "verwalter" })).status, 404);
  });

  test("DSGVO: export nur eigene Bestellungen ohne Link; loeschen: offen → Kontaktfelder leer und verfallen, bezahlt → gesperrt und vom Konto gelöst; zweimal gleich", async () => {
    const offen = await bestelle({ name: "Dsgvo Offen", email: "dsgvo1@example.at", telefon: "1", notiz: "n" }, { wer: "andere" });
    const bez = await bestelle({ name: "Dsgvo Bezahlt", email: "dsgvo2@example.at" }, { wer: "andere" });
    const fremd = await bestelle({ name: "Fremd", email: "dsgvo3@example.at" }, { wer: "kundin" });
    await eingegangen(bez.id, await gesamt(bez.id));
    const exp: any = await bestellung.export!(ANDERE, ctx);
    assert.deepEqual(exp.bestellungen.map((b: any) => b.id).sort(), [offen.id, bez.id].sort());
    assert.ok(!JSON.stringify(exp).includes("token"));
    assert.ok(!JSON.stringify(exp).includes(fremd.id));
    assert.equal(exp.bestellungen[0].positionen.length, 1);
    for (let i = 0; i < 2; i++) await bestellung.loeschen!(ANDERE, ctx);
    const o = (await sql(`SELECT status, name, email, telefon, lieferadresse, rechnungsadresse, notiz, nutzer_id, gesperrt_am IS NOT NULL AS gesperrt FROM bestellung.bestellungen WHERE id = '${offen.id}'`))[0];
    assert.deepEqual(o, { status: "verfallen", name: null, email: null, telefon: null, lieferadresse: null, rechnungsadresse: null, notiz: null, nutzer_id: null, gesperrt: true });
    const b = (await sql(`SELECT status, name, nutzer_id, gesperrt_am IS NOT NULL AS gesperrt FROM bestellung.bestellungen WHERE id = '${bez.id}'`))[0];
    assert.deepEqual(b, { status: "bezahlt", name: "Dsgvo Bezahlt", nutzer_id: null, gesperrt: true });
    assert.equal((await api("/api/bestellung/ansehen", "POST", { token: tokenVon(bez.link) })).status, 404);
    assert.equal((await sql(`SELECT nutzer_id FROM bestellung.bestellungen WHERE id = '${fremd.id}'`))[0].nutzer_id, KUNDIN);
    assert.deepEqual(((await bestellung.export!(ANDERE, ctx)) as any).bestellungen, []);
    // späte Zahlung zu einer gelöschten Bestellung ohne Kontakt: keine Rechnung ohne Empfänger
    const b0 = bezahlt.length;
    await eingegangen(offen.id, await gesamt(offen.id));
    assert.equal(await status(offen.id), "verfallen");
    assert.equal(bezahlt.length, b0);
  });

  test("Events in derselben Transaktion: schlägt die Mail nach dem Event fehl, gibt es weder Statuswechsel noch Event", async () => {
    const { id } = await bestelle();
    await eingegangen(id, await gesamt(id));
    await admin(`UPDATE bestellung.bestellungen SET email = 'keine-adresse' WHERE id = '${id}'`, DB);
    const r = await api(`/api/bestellung/${id}/versendet`, "POST", { sendungsnummer: "X1" }, { wer: "verwalter" });
    assert.equal(r.status, 500);
    assert.equal(await status(id), "bezahlt");
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.outbox WHERE name = 'bestellung.versendet' AND daten->>'id' = '${id}'`), 0);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM kernel.audit WHERE modul = 'bestellung' AND aktion = 'versendet' AND ziel = '${id}'`), 0);
    await ruhe();
    assert.deepEqual(versendet.filter((e) => e.id === id), [], "kein versendet-Event für diese Bestellung");
  });
});
