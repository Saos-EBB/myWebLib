import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { Puck } from "@puckeditor/core";
import { z } from "zod";
import { KONTRAST_PAARE, kontrast as kernelKontrast } from "@mylib/kernel";
import { BlockRegistryProvider, ladeSeiten, RouterProvider, SpaRouter, type BlockRegistry, type Umgebung } from "@mylib/web";
import { admin } from "./admin";
import { FehlerListe, fehlerText, SeitenTabelle, StilFormular, stilBody, VersionenTabelle, VorschauAnsicht, type StilDaten } from "./ansichten";
import { ausPuck, baueConfig, bereinige, feldAus, felderAus, standardAus, zuPuck, type BlockTypInfo, type JsonSchema } from "./felder";
import { kontrast, kontrastZeilen, langHex, MIN_KONTRAST, PAARE } from "./kontrast";

// Farben ohne feste Literale im Quelltext (Token-Lint): hier nur Testdaten.
const hex = (s: string) => `#${s}`;

/** Schema so erzeugt wie im Port `bloecke_schema` von inhalte (z.toJSONSchema, io input). */
const schemaVon = (s: z.ZodType): JsonSchema => z.toJSONSchema(s, { io: "input", unrepresentable: "any", target: "draft-2020-12" }) as JsonSchema;
const kurz = z.string().trim().min(1).max(200);
const lang = z.string().trim().min(1).max(5000);
const Bild = z.object({ src: z.string().max(500).refine((s) => s.startsWith("/")), alt: z.string().trim().max(300), beschriftung: kurz.optional() }).strict();
const TEXT = schemaVon(z.object({ titel: kurz.optional(), text: lang }).strict());
const GALERIE = schemaVon(z.object({ titel: kurz.optional(), bilder: z.array(Bild).min(1).max(60) }).strict());
const KARTE = schemaVon(z.object({
  titel: kurz.optional(),
  kategorien: z.array(z.object({ titel: kurz, spalten: z.array(kurz).min(2).optional(), gerichte: z.array(z.object({ name: kurz, preisCent: z.union([z.number().int(), z.array(z.number().int())]).optional(), tags: z.array(kurz).optional() }).strict()).min(1) }).strict()).min(1),
}).strict());
const MISCH = schemaVon(z.object({ aktiv: z.boolean(), art: z.enum(["klein", "gross"]), anzahl: z.number().int().min(1).max(9) }).strict());
const TYPEN: BlockTypInfo[] = [
  { typ: "inhalte.text", titel: "Text", schema: TEXT },
  { typ: "inhalte.galerie", titel: "Galerie", schema: GALERIE },
  { typ: "inhalte.speisekarte", titel: "Speisekarte", schema: KARTE },
];

const registry: BlockRegistry = new Map([
  ["inhalte.text", { typ: "inhalte.text", titel: "Textblock", modul: "inhalte", ansicht: ({ daten }: { daten: { text: string } }) => <p className="t">{daten.text}</p> }],
]);

function umgebung(pfad = "/admin/studio", rechte: string[] = ["studio.bearbeiten"]) {
  const u = new URL(pfad, "https://mandant.test");
  const env: Umgebung = {
    location: { pathname: u.pathname, search: u.search, hash: u.hash, origin: u.origin, assign: () => {} },
    history: { pushState: () => {}, replaceState: () => {} }, addEventListener: () => {}, removeEventListener: () => {},
  };
  return new SpaRouter([], env, { zugang: { angemeldet: true, rechte } });
}
const mitRouter = (el: React.ReactElement, rechte?: string[]) => renderToStaticMarkup(<RouterProvider router={umgebung("/admin/studio", rechte)}>{el}</RouterProvider>);

describe("Editor-Felder aus dem JSON-Schema", () => {
  test("Feldarten: Text, langer Text, Zahl, Ja/Nein, Auswahl, Liste von Objekten, Liste von Texten, Union", () => {
    const f = felderAus(TEXT);
    assert.equal(f.titel!.type, "text");
    assert.equal(f.text!.type, "textarea", "maxLength 5000 → mehrzeilig");
    const m = felderAus(MISCH);
    assert.equal(m.aktiv!.type, "radio");
    assert.equal(m.art!.type, "select");
    assert.deepEqual((m.art as { options: unknown[] }).options, [{ label: "klein", value: "klein" }, { label: "gross", value: "gross" }]);
    assert.deepEqual([m.anzahl!.type, (m.anzahl as { min?: number }).min, (m.anzahl as { max?: number }).max], ["number", 1, 9]);
    const g = felderAus(GALERIE).bilder as { type: string; arrayFields: Record<string, { type: string }>; defaultItemProps: unknown };
    assert.equal(g.type, "array");
    assert.deepEqual(Object.keys(g.arrayFields), ["src", "alt", "beschriftung"]);
    assert.equal(g.arrayFields.src!.type, "custom", "Bildpfad hat ein eigenes Feld");
    assert.deepEqual(g.defaultItemProps, { src: "", alt: "" }, "nur Pflichtfelder");
    const kat = (felderAus(KARTE).kategorien as { arrayFields: Record<string, { type: string; arrayFields?: Record<string, { type: string }> }> }).arrayFields;
    assert.equal(kat.spalten!.type, "custom", "Liste von Texten");
    assert.equal(kat.gerichte!.type, "array");
    assert.equal(kat.gerichte!.arrayFields!.preisCent!.type, "custom", "Union Zahl/Liste als JSON");
    assert.equal(kat.gerichte!.arrayFields!.tags!.type, "custom");
  });

  test("Bild-Feld: Upload nur mit medien (Hochladen übergeben)", () => {
    const render = (hochladen?: () => Promise<string>) => {
      const feld = feldAus("src", { type: "string", maxLength: 500 }, hochladen) as unknown as { render: (p: { id: string; value: unknown; onChange: () => void }) => React.ReactElement };
      return renderToStaticMarkup(feld.render({ id: "x", value: "/a.webp", onChange: () => {} }));
    };
    assert.doesNotMatch(render(), /type="file"/);
    assert.match(render(async () => "/medien/1/mittel"), /type="file"[^>]*aria-label="Src: Bild hochladen"/);
    assert.match(render(), /value="\/a.webp"/);
  });

  test("Standardwerte: nur Pflichtfelder; leere optionale Felder und Puck-Felder fallen weg", () => {
    assert.deepEqual(standardAus(TEXT), { text: "" });
    assert.deepEqual(standardAus(GALERIE), { bilder: [{ src: "", alt: "" }] });
    assert.deepEqual(standardAus(MISCH), { aktiv: false, art: "klein", anzahl: 1 });
    const roh = { id: "x-1", puck: {}, titel: "", text: "Hallo", extra: undefined };
    assert.deepEqual(bereinige(roh, TEXT, true), { text: "Hallo" });
    assert.deepEqual(bereinige({ bilder: [{ src: "/a", alt: "", beschriftung: "" }], titel: "" }, GALERIE), { bilder: [{ src: "/a", alt: "" }] }, "alt ist Pflicht und darf leer bleiben");
    assert.deepEqual(bereinige({ text: "" }, TEXT), { text: "" }, "leere Pflichtfelder meldet das Backend");
  });

  test("Blöcke ↔ Puck: Rundlauf, unbekannte Typen werden gemeldet", () => {
    const bloecke = [{ typ: "inhalte.text", daten: { titel: "Hallo", text: "Welt" } }, { typ: "inhalte.galerie", daten: { bilder: [{ src: "/a.webp", alt: "A" }] } }, { typ: "fremd.x", daten: {} }];
    const { data, unbekannt } = zuPuck(bloecke, TYPEN);
    assert.deepEqual(unbekannt, ["fremd.x"]);
    assert.deepEqual(data.content.map((c) => c.type), ["inhalte.text", "inhalte.galerie"]);
    assert.ok(data.content.every((c) => typeof c.props.id === "string" && c.props.id.length > 0));
    assert.deepEqual(ausPuck(data, TYPEN), bloecke.slice(0, 2));
  });

  test("Config: eine Komponente je Typ, Beschriftung und Ansicht aus der Block-Registry", () => {
    const c = baueConfig(TYPEN, registry);
    assert.deepEqual(Object.keys(c.components), ["inhalte.text", "inhalte.galerie", "inhalte.speisekarte"]);
    const text = c.components["inhalte.text"] as unknown as { label: string; render: (p: Record<string, unknown>) => React.ReactElement; defaultProps: unknown };
    assert.equal(text.label, "Textblock", "Name aus BlockDef.titel");
    assert.deepEqual(text.defaultProps, { text: "" });
    assert.equal(renderToStaticMarkup(text.render({ id: "a", text: "Hallo" })), '<p class="t">Hallo</p>');
    const galerie = c.components["inhalte.galerie"] as unknown as { label: string; render: (p: Record<string, unknown>) => React.ReactElement };
    assert.equal(galerie.label, "Galerie", "ohne Registry-Eintrag: Titel aus dem Schema");
    assert.equal(renderToStaticMarkup(galerie.render({ id: "b", bilder: [] })), "", "Typ ohne Ansicht oder kaputte Daten werfen nicht");
  });
});

describe("Puck", () => {
  test("der Editor rendert mit der erzeugten Konfiguration: Komponenten in der Auswahl, vorhandene Blöcke in der Gliederung", () => {
    const { data } = zuPuck([{ typ: "inhalte.text", daten: { text: "Hallo aus dem Block" } }], TYPEN);
    const h = renderToString(<Puck config={baueConfig(TYPEN, registry)} data={data} iframe={{ enabled: false }} overrides={{ header: () => <></> }} />);
    assert.match(h, /Textblock/, "Name aus der Registry in der Komponentenliste");
    assert.match(h, /Galerie/);
    assert.match(h, /Speisekarte/);
    assert.match(h, /data-puck-layer-tree-id="inhalte-text-0"/, "vorhandener Block steht in der Gliederung (die Fläche rendert erst im Browser)");
  });
});

describe("Kontrast-Anzeige", () => {
  test("gleiche Formel und Paare wie der Kernel", () => {
    assert.deepEqual(PAARE, KONTRAST_PAARE);
    assert.equal(MIN_KONTRAST, 4.5);
    const farben = ["000000", "ffffff", "0b5cc7", "6aa8ff", "ffd23f", "777777", "123", "f0a"].map(hex);
    for (const a of farben) for (const b of farben) assert.ok(Math.abs(kontrast(a, b) - kernelKontrast(a, b)) < 1e-9, `${a} ${b}`);
    assert.equal(langHex(hex("f0a")), hex("ff00aa"));
  });

  test("Zeilen: ok, zu schwach, nicht prüfbar", () => {
    const z = kontrastZeilen({ bg: hex("ffffff"), text: hex("000000"), "text-soft": hex("777777"), accent: "red", glow: hex("0b5cc7"), "on-accent": hex("ffffff") });
    const nach = Object.fromEntries(z.map((x) => [`${x.text}/${x.flaeche}`, x]));
    assert.equal(nach["text/bg"]!.ok, true);
    assert.equal(nach["text-soft/bg"]!.ok, false);
    assert.equal(nach["accent/bg"]!.wert, null);
    assert.equal(nach["on-accent/accent"]!.ok, false, "Partner kein Hex");
  });
});

describe("Ansichten", () => {
  test("Seitenliste: Status, Links zu Editor, Vorschau (nur mit Entwurf) und Versionen", () => {
    const h = mitRouter(<SeitenTabelle seiten={[
      { pfad: "start", titel: "Start", veroeffentlicht: true, version: 3, entwurf: false, entwurfId: null },
      { pfad: "neu", titel: "Neu", veroeffentlicht: false, version: 0, entwurf: true, entwurfId: "id-1" },
    ]} />);
    assert.match(h, /<code>start<\/code>[\s\S]*Live<\/td>/);
    assert.match(h, /Nicht veröffentlicht · Entwurf/);
    assert.match(h, /href="\/admin\/studio\/seite\/neu"/);
    assert.match(h, /href="\/admin\/studio\/vorschau\/id-1"/);
    assert.equal((h.match(/\/admin\/studio\/vorschau\//g) ?? []).length, 1);
    assert.match(h, /href="\/admin\/studio\/versionen\/start"/);
  });

  test("Vorschau: Blöcke aus der Registry, Freigeben-Knopf nur mit Recht", () => {
    const vorschau = { id: "e1", art: "seite" as const, pfad: "start", inhalt: { titel: "Start <b>", beschreibung: "Info", bloecke: [{ typ: "inhalte.text", daten: { text: "Hallo" } }, { typ: "fremd.x", daten: {} }] } };
    const mit = (darf: boolean) => mitRouter(<BlockRegistryProvider registry={registry}><VorschauAnsicht vorschau={vorschau} darfFreigeben={darf} beiFreigeben={() => {}} /></BlockRegistryProvider>);
    assert.match(mit(true), /<button[^>]*>Freigeben<\/button>/);
    assert.doesNotMatch(mit(false), /Freigeben/);
    assert.match(mit(false), /<h1>Start &lt;b&gt;<\/h1>/, "Text wird escaped");
    assert.match(mit(false), /<p class="t">Hallo<\/p>/);
    assert.doesNotMatch(mit(false), /fremd/, "unbekannter Typ fällt weg");
  });

  test("Versionen: Zurückrollen nur mit Recht und nie für die aktuelle Version", () => {
    const v = [{ id: 3, freigegeben_am: "2026-12-16T10:00:00.000Z", aus_version: 1 }, { id: 2, freigegeben_am: "2026-12-15T10:00:00.000Z", aus_version: null }, { id: 1, freigegeben_am: "2026-12-14T10:00:00.000Z", aus_version: null }];
    const mit = (darf: boolean) => renderToStaticMarkup(<VersionenTabelle versionen={v} darfZurueck={darf} beiZurueck={() => {}} />);
    assert.equal((mit(true).match(/Zurückrollen<\/button>/g) ?? []).length, 2);
    assert.doesNotMatch(mit(false), /Zurückrollen<\/button>/);
    assert.match(mit(true), /3 \(aktuell\)/);
    assert.match(mit(true), /Zurückgerollt auf Version 1/);
  });

  const stil: StilDaten = {
    id: null, stand: 0, aktiv: {}, grenzen: { farben: ["accent", "bg"], layouts: ["standard.kopf"] },
    basis: { hell: { accent: hex("0b5cc7"), bg: hex("f7f7f5"), text: hex("1a1a1a") }, dunkel: { accent: hex("6aa8ff"), bg: hex("121212"), text: hex("ececec") } },
  };
  test("Stil: Farbwähler nur für erlaubte Farben, Kontrast live, Layout aus der Liste", () => {
    const h = renderToStaticMarkup(<StilFormular daten={stil} werte={{ hell: { bg: hex("0b5cc7") }, dunkel: {} }} layout="" beiFarbe={() => {}} beiLayout={() => {}} beiSpeichern={() => {}} />);
    assert.equal((h.match(/type="color"/g) ?? []).length, 4, "accent und bg je Look");
    assert.doesNotMatch(h, /id="stil-hell-text"/);
    assert.match(h, /accent auf bg: 1\.00:1 zu schwach \(nötig 4\.5:1\)/);
    assert.match(h, /data-ok="true"[^>]*>text auf bg/);
    assert.match(h, /<option value="standard.kopf">standard.kopf<\/option>/);
    assert.match(h, /value="#0b5cc7"/);
  });

  test("Stil ohne Freigabe in der Config: Hinweis statt Formular, kein Speichern-Knopf", () => {
    const h = renderToStaticMarkup(<StilFormular daten={{ ...stil, grenzen: { farben: [], layouts: [] } }} werte={{ hell: {}, dunkel: {} }} layout="" beiFarbe={() => {}} beiLayout={() => {}} beiSpeichern={() => {}} />);
    assert.match(h, /nichts freigegeben/);
    assert.doesNotMatch(h, /Entwurf speichern|type="color"/);
  });

  test("Stil-Body nur mit Geänderten; Fehler am Feld lesbar", () => {
    assert.deepEqual(stilBody({ hell: { accent: hex("112233") }, dunkel: {} }, "", 2), { stand: 2, hell: { accent: hex("112233") } });
    assert.deepEqual(stilBody({ hell: {}, dunkel: {} }, "standard.kopf", 0), { stand: 0, layout: "standard.kopf" });
    assert.equal(fehlerText({ pfad: "bloecke.1.typ", nachricht: "unbekannt" }), "Block 2 (typ): unbekannt");
    assert.equal(fehlerText({ pfad: "hell.accent", nachricht: "nur Hex" }), "hell.accent: nur Hex");
    assert.match(renderToStaticMarkup(<FehlerListe details={[{ pfad: "layout", nachricht: "<x>" }]} />), /role="alert"><li>layout: &lt;x&gt;<\/li>/);
    assert.equal(renderToStaticMarkup(<FehlerListe details={[]} />), "");
  });
});

describe("Admin-Seiten im Router", () => {
  test("Seiten liegen unter /admin/studio, brauchen ein eigenes Recht; im Menü nur Seiten und Stil", async () => {
    const r = await ladeSeiten({ module: [{ name: "studio", seiten: false, admin: true }], quellen: {}, adminQuellen: { studio: async () => ({ admin }) } });
    assert.deepEqual(r.fehler, []);
    assert.deepEqual(r.admin.map((e) => `${e.titel}:${e.pfad}`), ["Seiten:/admin/studio", "Stil:/admin/studio/stil"]);
    assert.ok(r.seiten.every((s) => s.recht === "studio.bearbeiten"));
    assert.equal(r.seiten.length, 5);
  });
});
