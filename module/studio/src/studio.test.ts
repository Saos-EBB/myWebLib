import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, modulImporte, pruefeManifest, type Host, type Kernel } from "@mylib/kernel";
import { admin, testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import studio from "./index";
import { aktivesLayout, pruefeStil, stilCss } from "./stil";

// Ersatz für `inhalte` (kein Import zwischen Modulen): gleiche Ports und derselbe Hörer, nur im Speicher.
// Die echte Prüfung und der echte Hörer stehen in module/inhalte (inhalte.test.ts: Ports, Hörer, gleiche Fehlerpfade wie der PUT).
type FakeSeite = { titel: string; beschreibung: string; bloecke: unknown[]; veroeffentlicht: boolean; version: number };
const SEITEN = new Map<string, FakeSeite>();
const ERLAUBT = ["inhalte.text", "inhalte.bild"];
const fakePruefen = (bloecke: unknown): { pfad: string; meldung: string }[] => {
  if (!Array.isArray(bloecke)) return [{ pfad: "", meldung: "Liste erwartet" }];
  return bloecke.flatMap((b, i) => (b && typeof b === "object" && ERLAUBT.includes((b as { typ: string }).typ)) ? [] : [{ pfad: `${i}.typ`, meldung: "Block-Typ unbekannt oder nicht erlaubt" }]);
};
const inhalte = defineModul({
  name: "inhalte", version: "0.1.0", zweck: "Fake für den studio-Test.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
  events: {
    sendet: { "inhalte.seite_geaendert": z.unknown() },
    hoert: {
      "studio.freigegeben": async (d) => {
        const e = d as { pfad: string; titel: string; beschreibung: string; bloecke: unknown[] };
        const alt = SEITEN.get(e.pfad);
        if (alt && alt.titel === e.titel && alt.beschreibung === e.beschreibung && JSON.stringify(alt.bloecke) === JSON.stringify(e.bloecke)) return;
        SEITEN.set(e.pfad, { titel: e.titel, beschreibung: e.beschreibung, bloecke: e.bloecke, veroeffentlicht: true, version: (alt?.version ?? 0) + 1 });
      },
    },
  },
  ports: {
    bloecke_schema: { ein: z.object({}), aus: z.object({ typen: z.array(z.object({ typ: z.string(), titel: z.string().optional(), schema: z.record(z.string(), z.unknown()) })) }), fn: () => ({ typen: ERLAUBT.map((typ) => ({ typ, titel: typ, schema: { type: "object", properties: {} } })) }) },
    bloecke_pruefen: { ein: z.object({ bloecke: z.unknown() }), aus: z.unknown(), fn: ({ bloecke }: { bloecke: unknown }) => { const f = fakePruefen(bloecke); return f.length ? { ok: false, fehler: f } : { ok: true }; } },
    seiten: { ein: z.object({}), aus: z.unknown(), fn: () => [...SEITEN].map(([pfad, s]) => ({ pfad, titel: s.titel, veroeffentlicht: s.veroeffentlicht, version: s.version })) },
    seite_lesen: { ein: z.object({ pfad: z.string() }), aus: z.unknown(), fn: ({ pfad }: { pfad: string }) => { const s = SEITEN.get(pfad); return s ? { pfad, ...s, geaendert: new Date().toISOString() } : null; } },
  },
});

const TEXT = { typ: "inhalte.text", daten: { titel: "Über uns", text: "Seit 1998 am Platz." } };
const BILD = { typ: "inhalte.bild", daten: { src: "/bilder/ofen.webp", alt: "Holzofen" } };
const seiteBody = (extra: object = {}) => ({ titel: "Start", beschreibung: "Pizzeria", bloecke: [TEXT], stand: 0, ...extra });
const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Manifest und Struktur", () => {
  test("Manifest ist gültig; Grenzen der Config haben sichere Standardwerte", () => {
    assert.deepEqual(pruefeManifest(studio), []);
    assert.deepEqual(studio.config!.parse({}), { farben: [], layouts: [] });
    assert.throws(() => studio.config!.parse({ farben: ["font-display"] }));
    assert.throws(() => studio.config!.parse({ module: ["x"] }));
  });

  test("kein Import aus anderen Modulen (k02/k14)", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });

  test("braucht inhalte: ohne startet der Kernel nicht", async () => {
    await assert.rejects(ladeKernel({ manifeste: [studio], tenant: { module: { studio: {} } }, log: () => {} }), /inhalte/);
  });

  test("ohne medien und ohne DB lädt das Manifest; alle Routen liegen unter /api/studio", async () => {
    const k = await ladeKernel({ manifeste: [inhalte, studio], tenant: { module: { inhalte: {}, studio: {} } }, log: () => {} });
    try {
      const routen = k.module.find((m) => m.manifest.name === "studio")!.routen;
      assert.ok(routen.length >= 12);
      for (const r of routen) assert.match(r.pfad, /^\/api\/studio\//, r.pfad);
      assert.deepEqual(routen.filter((r) => r.oeffentlich).map((r) => r.pfad).sort(), ["/api/studio/stil/aktiv", "/api/studio/theme.css"]);
    } finally { await k.stoppen(); }
  });
});

describe("studio gegen Postgres", { skip: TEST_PG ? false : "KERNEL_TEST_PG fehlt" }, () => {
  const DB = "studio_test";
  const TOKEN = "a".repeat(64);
  const JSON_KOPF = { "content-type": "application/json" };
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let owner = "";
  let redakteur = { id: "", cookie: "" };
  let nobody = "";

  const anfrage = (methode: string, pfad: string, body?: unknown, cookie: string | null = owner) => fetch(url + pfad, {
    method: methode,
    headers: { ...(body === undefined ? {} : JSON_KOPF), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const put = (pfad: string, body: unknown, cookie?: string | null) => anfrage("PUT", `/api/studio/entwuerfe/${pfad}`, body, cookie);
  const zahl = async (sql: string) => (await admin(sql, DB)).rows[0].n as number;
  async function konto(email: string): Promise<{ id: string; cookie: string }> {
    const daten = { email, passwort: "langes-passwort-1" };
    await fetch(`${url}/api/konto/registrieren`, { method: "POST", headers: JSON_KOPF, body: JSON.stringify(daten) });
    const r = await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: JSON_KOPF, body: JSON.stringify(daten) });
    assert.equal(r.status, 200);
    return { id: (await r.json()).nutzer.id, cookie: r.headers.get("set-cookie")!.split(";")[0]! };
  }
  /** Wartet, bis das Event zugestellt ist (Outbox → Hörer von inhalte). */
  async function bisVeroeffentlicht(pfad: string, version: number) {
    for (let i = 0; i < 100; i++) {
      await k.queue?.verteilen();
      if ((SEITEN.get(pfad)?.version ?? 0) >= version) return;
      await warte(100);
    }
    assert.fail(`Seite ${pfad} wurde nicht veröffentlicht`);
  }

  before(async () => {
    t = await testDb(DB, ["konto", "inhalte", "studio"]);
    SEITEN.clear();
    k = await ladeKernel({
      manifeste: [inhalte, studio], log: () => {}, db: t.db, env: { SETUP_TOKEN: TOKEN },
      tenant: {
        theme: { tokens: { accent: "#0b5cc7" } },
        module: {
          konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 },
          inhalte: {},
          studio: { farben: ["accent", "bg", "text"], layouts: ["standard.kopf", "standard.seite"] },
        },
      },
    });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const o = { email: "owner@example.at", passwort: "owner-passwort-1" };
    assert.equal((await fetch(`${url}/api/konto/setup`, { method: "POST", headers: { ...JSON_KOPF, "x-setup-token": TOKEN }, body: JSON.stringify(o) })).status, 201);
    const r = await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: JSON_KOPF, body: JSON.stringify(o) });
    owner = r.headers.get("set-cookie")!.split(";")[0]!;
    redakteur = await konto("redakteur@example.at");
    nobody = (await konto("nobody@example.at")).cookie;
    await admin(`INSERT INTO konto.rollen (name, rechte) VALUES ('redakteur', '{studio.bearbeiten}')`, DB);
    await admin(`INSERT INTO konto.nutzer_rollen (nutzer_id, rolle) VALUES ('${redakteur.id}', 'redakteur')`, DB);
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  test("Tabellen liegen nur im Schema studio; die Rolle darf nicht in fremde Schemas", async () => {
    const tab = await admin("SELECT tablename FROM pg_tables WHERE schemaname = 'studio' ORDER BY 1", DB);
    assert.deepEqual(tab.rows.map((r) => r.tablename), ["entwuerfe", "versionen"]);
    await assert.rejects(admin("SET ROLE studio; SELECT * FROM konto.nutzer", DB), /permission denied/);
    await assert.rejects(admin("SET ROLE studio; UPDATE studio.versionen SET inhalt = '{}'", DB), /permission denied/);
    await assert.rejects(admin("SET ROLE studio; DELETE FROM studio.versionen", DB), /permission denied/);
  });

  test("Rechte: ohne studio.bearbeiten 403 (ohne Login 401), mit bearbeiten ohne freigeben 403 auf freigeben und zurueck; zwei Routen öffentlich", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    const alle: [string, string, unknown?][] = [
      ["GET", "/api/studio/seiten"], ["GET", "/api/studio/bloecke"], ["GET", "/api/studio/entwuerfe/start"],
      ["PUT", "/api/studio/entwuerfe/start", seiteBody()], ["GET", `/api/studio/vorschau/${id}`], ["POST", `/api/studio/freigeben/${id}`],
      ["GET", "/api/studio/versionen?art=seite&pfad=start"], ["POST", "/api/studio/zurueck/1"], ["GET", "/api/studio/stil"], ["PUT", "/api/studio/stil", { stand: 0 }],
    ];
    for (const [m, p, b] of alle) {
      assert.equal((await anfrage(m, p, b, nobody)).status, 403, `${m} ${p}`);
      assert.equal((await anfrage(m, p, b, null)).status, 401, `${m} ${p} ohne Login`);
    }
    for (const [m, p] of [["POST", `/api/studio/freigeben/${id}`], ["POST", "/api/studio/zurueck/1"]] as const) {
      assert.equal((await anfrage(m, p, undefined, redakteur.cookie)).status, 403, `${m} ${p} nur bearbeiten`);
    }
    assert.equal((await anfrage("GET", "/api/studio/seiten", undefined, redakteur.cookie)).status, 200);
    assert.equal((await anfrage("GET", "/api/studio/theme.css", undefined, null)).status, 200);
    assert.equal((await anfrage("GET", "/api/studio/stil/aktiv", undefined, null)).status, 200);
  });

  test("Body mit module/code/fremden Schlüsseln → 400, nichts gespeichert (strict); keine Route nimmt Code oder Moduleschalter", async () => {
    for (const extra of [{ module: { inhalte: false } }, { code: "process.exit()" }, { datei: "../../etc/passwd" }]) {
      assert.equal((await put("start", seiteBody(extra))).status, 400, JSON.stringify(extra));
    }
    assert.equal((await anfrage("PUT", "/api/studio/stil", { stand: 0, module: ["x"] })).status, 400);
    assert.equal((await put("../x", seiteBody())).status, 404);
    assert.equal((await put("Gross", seiteBody())).status, 400);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM studio.entwuerfe"), 0);
  });

  test("fremder und vom Mandanten nicht erlaubter Block-Typ → 400 am Feld bloecke.N.typ, beim PUT und beim Freigeben", async () => {
    for (const [n, x] of [[1, { typ: "fremd.x", daten: {} }], [1, { typ: "inhalte.galerie", daten: { bilder: [{ src: "/a.webp", alt: "" }] } }]] as const) {
      const r = await put("start", seiteBody({ bloecke: [TEXT, x] }));
      assert.equal(r.status, 400);
      const details = (await r.json()).fehler.details as { pfad: string }[];
      assert.deepEqual(details.map((d) => d.pfad), [`bloecke.${n}.typ`]);
    }
    assert.equal(await zahl("SELECT count(*)::int AS n FROM studio.entwuerfe"), 0);
    // Entwurf, der erst nach dem Speichern ungültig wurde (z. B. Config enger): Freigeben prüft noch einmal.
    const e = (await admin(`INSERT INTO studio.entwuerfe (art, pfad, inhalt) VALUES ('seite', 'alt', '{"titel":"Alt","beschreibung":"","bloecke":[{"typ":"fremd.x","daten":{}}]}') RETURNING id`, DB)).rows[0].id;
    const r = await anfrage("POST", `/api/studio/freigeben/${e}`);
    assert.equal(r.status, 400);
    assert.equal((await r.json()).fehler.details[0].pfad, "bloecke.0.typ");
    assert.equal(await zahl("SELECT count(*)::int AS n FROM studio.versionen"), 0);
    await admin(`DELETE FROM studio.entwuerfe WHERE pfad = 'alt'`, DB).catch(() => {});
  });

  let entwurfId = "";
  test("Ablauf: Entwurf → Vorschau → Freigeben → inhalte veröffentlicht (Event), Version +1, Audit", async () => {
    const leer = await (await anfrage("GET", "/api/studio/entwuerfe/start")).json();
    assert.deepEqual([leer.id, leer.stand, leer.quelle], [null, 0, "leer"]);
    const r = await put("start", seiteBody());
    assert.equal(r.status, 200);
    const e = await r.json();
    entwurfId = e.id;
    assert.equal(e.stand, 1);
    const voll = await (await anfrage("GET", "/api/studio/entwuerfe/start")).json();
    assert.deepEqual([voll.quelle, voll.titel, voll.bloecke], ["entwurf", "Start", [TEXT]]);
    const vor = await (await anfrage("GET", `/api/studio/vorschau/${entwurfId}`)).json();
    assert.deepEqual([vor.art, vor.pfad, vor.inhalt.titel], ["seite", "start", "Start"]);
    assert.equal((await anfrage("GET", "/api/studio/vorschau/kein-uuid")).status, 404);
    assert.equal((await anfrage("GET", "/api/studio/vorschau/00000000-0000-4000-8000-000000000000")).status, 404);
    // Noch nichts bei inhalte.
    assert.equal(SEITEN.size, 0);
    const liste = (await (await anfrage("GET", "/api/studio/seiten")).json()).seiten;
    assert.deepEqual(liste.map((s: { pfad: string; entwurf: boolean; veroeffentlicht: boolean }) => [s.pfad, s.entwurf, s.veroeffentlicht]), [["start", true, false]]);

    const f = await anfrage("POST", `/api/studio/freigeben/${entwurfId}`);
    assert.equal(f.status, 200);
    assert.deepEqual(await f.json(), { version: 1 });
    await bisVeroeffentlicht("start", 1);
    const s = SEITEN.get("start")!;
    assert.deepEqual([s.titel, s.veroeffentlicht, s.bloecke, s.version], ["Start", true, [TEXT], 1]);
    assert.equal(await zahl("SELECT count(*)::int AS n FROM studio.versionen"), 1);
    const audit = await admin("SELECT aktion, ziel FROM kernel.audit WHERE modul = 'studio' ORDER BY id", DB);
    assert.deepEqual(audit.rows, [{ aktion: "entwurf_gespeichert", ziel: "start" }, { aktion: "freigegeben", ziel: "start" }]);
    const nachher = (await (await anfrage("GET", "/api/studio/seiten")).json()).seiten;
    assert.deepEqual(nachher.map((x: { pfad: string; entwurf: boolean; veroeffentlicht: boolean }) => [x.pfad, x.entwurf, x.veroeffentlicht]), [["start", false, true]]);
    assert.equal((await anfrage("GET", "/api/studio/bloecke")).status, 200);
  });

  test("Konflikt: zwei PUTs mit demselben stand → 200, dann 409; Neuanlage mit stand > 0 → 409", async () => {
    const a = await put("konflikt", seiteBody({ stand: 0 }));
    assert.equal(a.status, 200);
    const b = await put("konflikt", seiteBody({ stand: 0, titel: "Anders" }));
    assert.equal(b.status, 409);
    assert.equal((await b.json()).fehler.code, "konflikt");
    assert.equal((await put("konflikt", seiteBody({ stand: 1, titel: "Zweit" }))).status, 200);
    assert.equal((await put("neu-x", seiteBody({ stand: 3 }))).status, 409);
    assert.equal((await admin("SELECT inhalt->>'titel' AS t, stand FROM studio.entwuerfe WHERE pfad = 'konflikt'", DB)).rows[0].t, "Zweit");
  });

  test("Zurückrollen: Inhalt der alten Version, neue Versionsnummer, aus_version, inhalte wieder auf dem alten Stand", async () => {
    const v2 = await put("start", seiteBody({ stand: 1, titel: "Start neu", bloecke: [TEXT, BILD] }));
    assert.equal(v2.status, 200);
    assert.deepEqual(await (await anfrage("POST", `/api/studio/freigeben/${entwurfId}`)).json(), { version: 2 });
    await bisVeroeffentlicht("start", 2);
    assert.equal(SEITEN.get("start")!.titel, "Start neu");
    const verlauf = (await (await anfrage("GET", "/api/studio/versionen?art=seite&pfad=start")).json()).versionen;
    assert.deepEqual(verlauf.map((v: { id: number }) => v.id), [2, 1]);
    assert.ok(!("inhalt" in verlauf[0]), "Verlauf ohne Inhalt");

    const z = await anfrage("POST", "/api/studio/zurueck/1");
    assert.equal(z.status, 200);
    assert.deepEqual(await z.json(), { version: 3 });
    const neu = (await admin("SELECT inhalt, aus_version::int AS aus FROM studio.versionen WHERE id = 3", DB)).rows[0];
    const alt = (await admin("SELECT inhalt FROM studio.versionen WHERE id = 1", DB)).rows[0];
    assert.deepEqual(neu.inhalt, alt.inhalt);
    assert.equal(neu.aus, 1);
    await bisVeroeffentlicht("start", 3);
    const s = SEITEN.get("start")!;
    assert.deepEqual([s.titel, s.bloecke], ["Start", [TEXT]]);
    const e = await (await anfrage("GET", "/api/studio/entwuerfe/start")).json();
    assert.deepEqual([e.titel, e.bloecke, e.stand], ["Start", [TEXT], 3]);
    assert.equal((await anfrage("POST", "/api/studio/zurueck/999")).status, 404);
    assert.equal((await anfrage("POST", "/api/studio/zurueck/abc")).status, 404);
    assert.equal((await admin("SELECT aktion FROM kernel.audit WHERE modul = 'studio' AND aktion = 'zurueckgerollt'", DB)).rowCount, 1);
    // Versionen sind nur anfügbar
    await assert.rejects(admin("SET ROLE studio; UPDATE studio.versionen SET inhalt = '{}' WHERE id = 1", DB), /permission denied/);
  });

  describe("Stil", () => {
    const stil = (extra: object, stand = 0) => anfrage("PUT", "/api/studio/stil", { stand, ...extra });
    // Kontrastfehler kommen je Paar; hier zählt, in welchem Look.
    const pfade = async (r: Response) => [...new Set(((await r.json()).fehler.details as { pfad: string }[]).map((d) => d.pfad))];

    test("Token außerhalb des Rahmens → 400: Name, Nicht-Hex, url(, Kontrast je Look, Layout, Partnerfarbe", async () => {
      assert.deepEqual(await pfade(await stil({ hell: { glow: "#ff0000" } })), ["hell.glow"], "Name nicht in config.farben");
      assert.deepEqual(await pfade(await stil({ hell: { "font-display": "#fff" } })), ["hell.font-display"]);
      for (const wert of ["red", "url(https://x.example/a)", "#12", "#gggggg", "#fff;}body{x:y", "var(--x)"]) {
        assert.deepEqual(await pfade(await stil({ hell: { accent: wert } })), ["hell.accent"], wert);
      }
      assert.deepEqual(await pfade(await stil({ hell: { bg: "#0b5cc7" } })), ["hell"], "accent auf bg im hellen Look zu schwach");
      assert.deepEqual(await pfade(await stil({ dunkel: { bg: "#6aa8ff" } })), ["dunkel"], "dunkel getrennt");
      assert.deepEqual(await pfade(await stil({ hell: { bg: "#000000" }, dunkel: { text: "#101010" } })), ["hell", "dunkel"], "beide Looks einzeln gemeldet");
      assert.deepEqual(await pfade(await stil({ layout: "fremd.layout" })), ["layout"]);
      assert.equal(await zahl("SELECT count(*)::int AS n FROM studio.entwuerfe WHERE art = 'stil'"), 0);
    });

    test("Partnerfarbe kein Hex: nicht prüfbar → 400 (Mandanten-Theme mit Nicht-Hex)", async () => {
      const k2 = await ladeKernel({ manifeste: [inhalte, studio], tenant: { module: { inhalte: {}, studio: { farben: ["bg"] } }, theme: { tokens: { text: "rgb(0 0 0)" } } }, log: () => {} });
      try {
        const m = k2.module.find((x) => x.manifest.name === "studio")!;
                const f = pruefeStil({ hell: { bg: "#ffffff" } }, { farben: ["bg"], layouts: [] }, m.kontext.theme);
        assert.deepEqual(f.map((x) => x.pfad), ["hell.bg"]);
        assert.match(f[0]!.nachricht, /nicht prüfbar/);
      } finally { await k2.stoppen(); }
    });

    test("im Rahmen: speichern, Freigabe nur mit Recht, theme.css mit ETag/304, stil/aktiv; Zurückrollen", async () => {
      const css0 = await anfrage("GET", "/api/studio/theme.css", undefined, null);
      assert.equal(await css0.text(), "", "ohne Freigabe leer");
      assert.equal(css0.headers.get("content-type"), "text/css; charset=utf-8");
      assert.equal(css0.headers.get("cache-control"), "public, max-age=300");

      const r = await stil({ hell: { accent: "#8a2be2" }, dunkel: { accent: "#c8a2ff" }, layout: "standard.kopf" });
      assert.equal(r.status, 200);
      const { id, stand } = await r.json();
      assert.equal(stand, 1);
      assert.equal((await anfrage("POST", `/api/studio/freigeben/${id}`, undefined, redakteur.cookie)).status, 403);
      assert.equal(await (await anfrage("GET", "/api/studio/theme.css", undefined, null)).text(), "", "Entwurf ist nicht öffentlich");

      assert.deepEqual(await (await anfrage("POST", `/api/studio/freigeben/${id}`)).json(), { version: 4 });
      const css = await anfrage("GET", "/api/studio/theme.css", undefined, null);
      const text = await css.text();
      assert.equal(text, ':root,:root[data-look="hell"]{--accent:#8a2be2}\n@media (prefers-color-scheme:dark){:root:not([data-look="hell"]){--accent:#c8a2ff}}\n:root[data-look="dunkel"]{--accent:#c8a2ff}\n');
      const etag = css.headers.get("etag")!;
      const nochmal = await fetch(`${url}/api/studio/theme.css`, { headers: { "if-none-match": etag } });
      assert.equal(nochmal.status, 304);
      assert.deepEqual(await (await anfrage("GET", "/api/studio/stil/aktiv", undefined, null)).json(), { layout: "standard.kopf" });
      assert.equal((await anfrage("GET", "/api/studio/stil", undefined, redakteur.cookie)).status, 200);
      const g = await (await anfrage("GET", "/api/studio/stil")).json();
      assert.deepEqual([g.stand, g.aktiv.layout, g.grenzen.farben, g.basis.hell.accent], [1, "standard.kopf", ["accent", "bg", "text"], "#0b5cc7"]);
      assert.equal(await zahl("SELECT count(*)::int AS n FROM kernel.outbox WHERE name = 'studio.freigegeben' AND daten->>'pfad' IS NULL"), 0, "Stil sendet kein Event");

      // veraltet, dann nochmal frei geben und zurückrollen auf leer
      assert.equal((await stil({ hell: { accent: "#123456" } }, 0)).status, 409);
      const zweit = await (await stil({}, 1)).json();
      assert.deepEqual(await (await anfrage("POST", `/api/studio/freigeben/${zweit.id}`)).json(), { version: 5 });
      assert.equal(await (await anfrage("GET", "/api/studio/theme.css", undefined, null)).text(), "");
      assert.deepEqual(await (await anfrage("POST", "/api/studio/zurueck/4")).json(), { version: 6 });
      assert.match(await (await anfrage("GET", "/api/studio/theme.css", undefined, null)).text(), /--accent:#8a2be2/);
      const verlauf = (await (await anfrage("GET", "/api/studio/versionen?art=stil")).json()).versionen;
      assert.deepEqual(verlauf.map((v: { id: number; aus_version: number | null }) => [v.id, v.aus_version]), [[6, 4], [5, null], [4, null]]);
      assert.equal((await anfrage("GET", "/api/studio/versionen?art=stil&pfad=start")).status, 400);
    });

    test("theme.css und stil/aktiv folgen der Config: eine inzwischen verbotene Farbe oder ein entferntes Layout wird nicht ausgeliefert", async () => {
            const s = { hell: { accent: "#8a2be2", glow: "#ff0000", bg: "red" }, layout: "x.y" };
      assert.equal(stilCss(s, { farben: ["accent", "bg"], layouts: [] }), ':root,:root[data-look="hell"]{--accent:#8a2be2}\n');
      assert.equal(aktivesLayout(s, { farben: [], layouts: ["a.b"] }), undefined);
      assert.equal(stilCss(undefined, { farben: [], layouts: [] }), "");
    });
  });

  test("DSGVO: export liefert Einträge der Person ohne Inhalt, loeschen setzt autor_id und freigegeben_von auf NULL, Inhalt bleibt", async () => {
    const ctx = k.module.find((m) => m.manifest.name === "studio")!.kontext;
    const ich = (await admin("SELECT id FROM konto.nutzer WHERE email = 'owner@example.at'", DB)).rows[0].id as string;
    const ex = await studio.export!(ich, ctx as never) as { entwuerfe: Record<string, unknown>[]; versionen: Record<string, unknown>[] };
    assert.ok(ex.entwuerfe.length >= 2 && ex.versionen.length >= 5);
    assert.deepEqual(Object.keys(ex.entwuerfe[0]!).sort(), ["art", "geaendert", "pfad"]);
    assert.deepEqual(Object.keys(ex.versionen[0]!).sort(), ["art", "freigegeben_am", "id", "pfad"]);
    const titelVorher = (await admin("SELECT inhalt FROM studio.versionen WHERE id = 1", DB)).rows[0].inhalt;
    await studio.loeschen!(ich, ctx as never);
    await studio.loeschen!(ich, ctx as never);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM studio.entwuerfe WHERE autor_id = '${ich}'`), 0);
    assert.equal(await zahl(`SELECT count(*)::int AS n FROM studio.versionen WHERE freigegeben_von = '${ich}'`), 0);
    assert.deepEqual((await admin("SELECT inhalt FROM studio.versionen WHERE id = 1", DB)).rows[0].inhalt, titelVorher);
    assert.ok(await zahl("SELECT count(*)::int AS n FROM studio.versionen") >= 6);
    const leer = await studio.export!(ich, ctx as never) as { entwuerfe: unknown[]; versionen: unknown[] };
    assert.deepEqual([leer.entwuerfe.length, leer.versionen.length], [0, 0]);
  });

  test("smoke grün", async () => {
    const bericht = await k.smoke();
    assert.equal(bericht.ok, true, JSON.stringify(bericht));
  });
});
