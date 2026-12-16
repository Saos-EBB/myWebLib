import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { z } from "zod";
import { bloeckeSchema } from "./bloecke";
import { ausClient, type S1Client } from "./aus-client";
import { Geschaeft, Rahmen } from "./index";

/** Synthetischer S1-Steckbrief (nicht aus clients/): Menü mit columns und Allergenen, Galerie, Stage, nav, business, legal. */
const C: S1Client = {
  slug: "testlokal", name: "Testlokal", lang: "de",
  owner: { legalName: "Test GmbH", address: "Gasse 1\n1010 Wien", email: "hallo@testlokal.example" },
  meta: { title: "Testlokal", description: "Ein Test." },
  theme: { tokens: { bg: "#ffffff", tint: "#eee", fg: "#111111", soft: "#333333", muted: "#777", line: "#dddddd", "line-strong": "#aaa", accent: "#005500", "accent-fg": "#ffffff", radius: "8px", eyebrow: "#990000", display: "Georgia", body: "system-ui", "glow-a": "#fff" } },
  nav: [{ label: "Karte", href: "#karte" }, { label: "Werkstatt", href: "#step-1" }],
  brand: { logo: "logo.svg" },
  page: {
    stage: { images: [{ src: "buehne/1.webp", alt: "Eins" }] },
    steps: [{ eyebrow: "Lokal", title: "Willkommen.", text: "Gut essen.", blocks: [{ type: "note", text: "Nur bar." }] }],
    sections: [
      { type: "menu", id: "karte", eyebrow: "Speisekarte", title: "Karte", tone: "tint", note: "Ohne Gewähr.", allergens: [{ code: "A", label: "Gluten" }],
        categories: [{ title: "Pizza", columns: ["klein", "groß"], items: [{ name: "Margherita", priceCents: [900, 1200] as unknown as number, tags: ["vegetarisch"], allergens: ["A"] }] }] },
      { type: "gallery", id: "galerie", title: "Bei uns", images: [{ src: "galerie/1.webp", alt: "Pizza", caption: "Pizza" }] },
    ],
    specs: { title: "Kontakt", items: [{ label: "Telefon", value: "Platzhalter" }] },
    end: { title: "Bis bald.", text: "Reservierung per Telefon." },
    bars: "sticky", decor: { image: "logo.svg" }, footer: "© Testlokal",
  },
  legal: { impressum: ["Name", "Anschrift"], datenschutz: ["Keine Cookies."] },
  business: { type: "Restaurant", address: { street: "Gasse 1", postalCode: "1010", city: "Wien", country: "AT" }, servesCuisine: "Pizza" },
};

describe("ausClient (S1-Steckbrief → Kernel-Daten)", () => {
  const r = ausClient(C);
  test("Blöcke bestehen das Speicher-Schema, Reihenfolge Fotobühne, Karte, Galerie, Fakten, Text", () => {
    const bl = r.seiten.start!.bloecke;
    assert.deepEqual(bloeckeSchema().parse(bl), bl);
    assert.deepEqual(bl.map((b) => b.typ), ["inhalte.fotobuehne", "inhalte.speisekarte", "inhalte.galerie", "inhalte.fakten", "inhalte.text"]);
    assert.deepEqual(bl.map((b) => b.anker), [undefined, "karte", "galerie", "details", undefined]);
  });
  test("Bildpfade mit /, priceCents → preisCent, columns → spalten, allergens → allergene", () => {
    const [foto, karte, galerie] = r.seiten.start!.bloecke as any[];
    assert.equal(foto.daten.bilder[0].src, "/buehne/1.webp");
    assert.equal(foto.daten.hinweis, "Nur bar.");
    assert.deepEqual(foto.daten.deko, { src: "/logo.svg", alt: "" });
    assert.deepEqual(karte.daten.kategorien[0].gerichte[0], { name: "Margherita", preisCent: [900, 1200], tags: ["vegetarisch"], allergene: ["A"] });
    assert.deepEqual(karte.daten.kategorien[0].spalten, ["klein", "groß"]);
    assert.equal(karte.daten.filter, true);
    assert.equal(galerie.daten.bilder[0].beschriftung, "Pizza");
  });
  test("tenant: slug, statisch, Marke, Theme-Abbildung, Rahmen und Geschäft bestehen die Config-Schemas", () => {
    const t = r.tenant as any;
    assert.equal(t.auslieferung, "statisch");
    assert.equal(t.marke.name, "Testlokal");
    assert.equal(t.theme.tokens.text, "#111111");
    assert.equal(t.theme.tokens["on-accent"], "#ffffff");
    assert.equal(t.theme.tokens.glow, "#990000");
    assert.equal(t.module["web-kit"].consent, false);
    assert.deepEqual(Rahmen.parse(t.module.inhalte.rahmen), t.module.inhalte.rahmen);
    assert.deepEqual(Geschaeft.parse(t.module.inhalte.geschaeft), t.module.inhalte.geschaeft);
    assert.equal(t.module.inhalte.rahmen.logo, "/logo.svg");
    assert.deepEqual(t.module.inhalte.rahmen.navigation[1], { label: "Werkstatt", pfad: "#werkstatt-1" });
  });
  test("nicht abbildbare Tokens und Tönung stehen in ausgelassen", () => {
    for (const k of ["tint", "muted", "line-strong", "radius", "glow-a"]) assert.ok(r.ausgelassen.some((a) => a === `theme.tokens.${k}: kein Kernel-Token`), k);
    assert.ok(r.ausgelassen.some((a) => a.includes("tone 'tint'")));
  });
  test("ohne eyebrow-Token nimmt glow den Akzent", () => {
    const o = ausClient({ ...C, theme: { tokens: { ...C.theme.tokens, eyebrow: undefined as unknown as string } } });
    assert.equal((o.tenant as any).theme.tokens.glow, "#005500");
  });
  test("Rechtstexte im Format des Kernels", () => {
    assert.equal(r.rechtstexte.impressum.inhalt, "Name\n\nAnschrift");
    assert.equal(z.string().safeParse(r.rechtstexte.datenschutz.gueltigAb).success, true);
    assert.equal(r.rechtstexte.datenschutz.art, "datenschutz");
  });
  test("Config rahmen/geschaeft strict: Tippfehler wird abgelehnt", () => {
    assert.throws(() => Rahmen.parse({ logo: "/l.svg", fusszeil: "x" }));
    assert.throws(() => Rahmen.parse({ navigation: [{ label: "x", pfad: "karte" }] }));
    assert.throws(() => Geschaeft.parse({ typ: "Restaurant", adresse: { strasse: "a", plz: "1", ort: "o", land: "Österreich" } }));
  });
});
