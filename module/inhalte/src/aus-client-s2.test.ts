// U-s2: S2-Steckbrief halde, kern, zirbn → Seite mit Kaufen-/Zubehör-Blöcken (u01 Schritt 4).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { bloeckeSchema } from "./bloecke";
import { seiteAusClient, themeAusS2, type S2Client } from "./aus-client";

const lies = (slug: string) => JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "clients", slug, "client.json"), "utf8")) as S2Client;
const FREMD = ["bestellung.kaufen", "bestellung.zubehoer"];
type Schritt = { titel: string; bloecke?: { typ: string; daten: any }[] };
const schritte = (c: S2Client) => ((seiteAusClient(c, "start", { fremdeBloecke: FREMD }).seite.bloecke[0]!.daten) as { schritte: Schritt[] }).schritte;

describe("seiteAusClient mit fremden Blöcken", () => {
  test("ohne fremdeBloecke wie bisher (Kaufen/Optionen ausgelassen)", () => {
    const { ausgelassen } = seiteAusClient(lies("halde"));
    assert.ok(ausgelassen.includes("Schritt 1: Block 'buy'"));
  });

  test("halde: Kaufen in Schritt 1 ohne Optionsgruppen (Wahl gilt seitenweit) und mit Sprung; Schritt 4 mit Optionen; nur Layout-Teile ausgelassen", () => {
    const c = lies("halde");
    const { seite, ausgelassen } = seiteAusClient(c, "start", { fremdeBloecke: FREMD });
    assert.deepEqual(ausgelassen, ["page.footer: Fußzeile (Layout)"]);
    assert.deepEqual(bloeckeSchema(["inhalte.text", "inhalte.fakten", "inhalte.buehne3d"], FREMD).parse(seite.bloecke), seite.bloecke);
    const s = schritte(c);
    assert.deepEqual(s[0]!.bloecke, [{ typ: "bestellung.kaufen", daten: { produkt: "halde", knopf: "In den Warenkorb", sprung: { label: "Zum Rezept", schritt: 2 }, optionen: [] } }]);
    const k = s[3]!.bloecke![0]!.daten;
    assert.deepEqual(k.optionen, ["glaze"]);
    assert.equal(k.produkt, "halde");
    assert.equal(s.flatMap((x) => x.bloecke ?? []).length, 2);
  });

  test("kern: ein Kaufen-Block mit drei Optionen im Konfigurator-Schritt, Zubehör mit vier Produkten", () => {
    const s = schritte(lies("kern"));
    const konf = s[7]!.bloecke!;
    assert.equal(konf.length, 1);
    assert.deepEqual(konf[0]!.daten.optionen, ["ram", "keyboard", "ssd"]);
    assert.equal(konf[0]!.daten.knopf, "Bestellen");
    assert.deepEqual(s[8]!.bloecke, [{ typ: "bestellung.zubehoer", daten: { produkte: ["akku", "tastatur-deck", "luefter", "display"] } }]);
    assert.deepEqual(s[0]!.bloecke![0]!.daten.optionen, [], "Schritt 1: Kaufen ohne Gruppen");
  });

  test("zirbn: Text und Seitenfarben je Sorte in werte, Tokens auf Kernel-Namen abgebildet", () => {
    const s = schritte(lies("zirbn"));
    const k = s[2]!.bloecke![0]!.daten;
    assert.deepEqual(k.optionen, ["flavor"]);
    assert.match(k.werte["flavor.zirbe"].text, /Harzig/);
    assert.deepEqual(Object.keys(k.werte).sort(), ["flavor.holler", "flavor.marille", "flavor.mix", "flavor.zirbe"]);
    assert.equal(k.werte["flavor.mix"].tokens, undefined, "Mischtray setzt keine Farben");
    assert.equal(k.werte["flavor.holler"].tokens.bg, "#ece6f3");
    assert.equal(k.werte["flavor.holler"].tokens.text, "#24153a", "fg → text");
    assert.equal(k.werte["flavor.holler"].tokens["on-accent"], "#f8f3fc", "accent-fg → on-accent");
    assert.equal(k.werte["flavor.holler"].tokens.fg, undefined);
  });

  test("Bühne und Fakten bekommen Anker (story, details) für Sprung und Menü", () => {
    const { seite } = seiteAusClient(lies("kern"), "start", { fremdeBloecke: FREMD });
    assert.deepEqual(seite.bloecke.map((b) => b.anker), ["story", "details", undefined]);
  });

  test("themeAusS2: Abbildung der Namen, unbekanntes Token wirft", () => {
    assert.deepEqual(themeAusS2({ fg: "#111", soft: "#222", "accent-fg": "#fff", display: "x", body: "y", bg: "#eee" }), { text: "#111", "text-soft": "#222", "on-accent": "#fff", "font-display": "x", "font-body": "y", bg: "#eee" });
    assert.throws(() => themeAusS2({ foo: "1" }), /foo/);
  });
});
