// Neutrale Steckbriefe (erfundene Testwerte) für die Tests von aus-client.ts. Die echten client.json der Kunden gibt es seit U-loeschen nicht mehr.
// Herkunft: eigener Code, Formen wie früher clients/<slug>/client.json (S1: Bühne, Fakten; S2: Kaufen, Optionen, Konfigurator, Sorten mit Tokens).
import type { S2Client } from "./aus-client";

const META = { title: "Testseite · Testprodukt", description: "Erfundene Testseite." };
const SORTEN_TOKENS = (bg: string, fg: string, accentFg: string) => ({ bg, tint: "#d7e0cd", fg, soft: "#2c4636", muted: "#4d6656", line: "#c4cebc", "line-strong": "#869484", accent: "#1e5638", "accent-fg": accentFg });

/** S1: drei Schritte (Hinweis, Liste, Fakten), Kontakt-Angaben, Schluss; Szene `testbude`. */
export const S1_TESTBUDE = {
  slug: "testbude", meta: META,
  page: {
    sceneLabel: "3D-Ansicht eines Testhockers",
    steps: [
      { eyebrow: "Test", title: "Erster Schritt.", text: "Erfundener Text.", blocks: [{ type: "note", text: "Termine nach Vereinbarung" }] },
      { title: "Zweiter Schritt", blocks: [{ type: "list", items: ["Eins", "Zwei", "Drei"] }] },
      { title: "Dritter Schritt", text: "Erfundener Text.", blocks: [{ type: "facts", items: [{ value: "100 km", label: "Weg" }, { value: "Öl", label: "Stoff" }] }] },
    ],
    specs: { title: "Kontakt", items: [{ label: "E-Mail", value: "hallo@testbude.example" }, { label: "Zeiten", value: "Mo–Fr" }] },
    end: { title: "Schreib uns.", text: "Eine Skizze reicht." },
    footer: "Testseite.",
  },
} as unknown as S2Client;

/** S2 einfach: ein Produkt mit einer Optionsgruppe, Kaufen in Schritt 1 (mit Sprung) und Schritt 4 (mit Optionen). */
export const S2_TESTTOPF = {
  slug: "testladen", meta: META,
  products: [{ slug: "testtopf", name: "Testtopf", priceCents: 4900, options: [{ key: "glaze", label: "Glasur", values: [{ value: "rot", label: "Rot", color: "#aa3322" }, { value: "blau", label: "Blau", color: "#2233aa" }] }] }],
  commerce: { buyLabel: "In den Warenkorb" },
  page: {
    product: "testtopf",
    steps: [
      { eyebrow: "Test", title: "Erster Schritt.", text: "Erfundener Text.", blocks: [{ type: "buy", jump: { label: "Zum Rezept", step: 2 } }, { type: "note", text: "Testhinweis" }] },
      { title: "Zweiter Schritt", blocks: [{ type: "list", items: ["Eins", "Zwei", "Drei"] }, { type: "text", text: "Innen laufen zwölf Rippen spiralförmig nach unten (erfundener Text)." }] },
      { title: "Dritter Schritt", blocks: [{ type: "facts", items: [{ value: "15 g", label: "Menge" }] }] },
      { title: "Vierter Schritt", blocks: [{ type: "options", option: "glaze" }, { type: "buy" }] },
    ],
    specs: { title: "Details", items: [{ label: "Material", value: "Test" }] },
    end: { title: "Ende", text: "Erfundener Text." },
    footer: "Testseite.",
  },
} as unknown as S2Client;

/** S2 Konfigurator: ein Produkt mit drei Optionsgruppen (Kaufen in Schritt 8), Zubehör mit vier Produkten (Schritt 9). */
export const S2_TESTRAD = {
  slug: "testrad", meta: META,
  products: [
    { slug: "rad", name: "Testrad", priceCents: 129000, options: [
      { key: "ram", label: "Speicher", values: [{ value: "16gb", label: "16" }, { value: "32gb", label: "32", priceDeltaCents: 20000 }] },
      { key: "keyboard", label: "Tastatur", values: [{ value: "de", label: "DE" }, { value: "us", label: "US" }] },
      { key: "ssd", label: "SSD", values: [{ value: "1tb", label: "1" }, { value: "2tb", label: "2", priceDeltaCents: 15000 }, { value: "4tb", label: "4", priceDeltaCents: 40000 }] },
    ] },
    ...["akku", "deck", "luefter", "display"].map((slug, i) => ({ slug, name: `Teil ${slug}`, priceCents: 1000 * (i + 1) })),
  ],
  commerce: { buyLabel: "Bestellen" },
  page: {
    product: "rad",
    steps: [
      { title: "Erster Schritt.", blocks: [{ type: "buy", jump: { label: "Konfigurieren", step: 7 } }, { type: "note", text: "Testhinweis" }] },
      ...[1, 2, 3, 4, 5, 6].map((n) => ({ title: `Schritt ${n}` })),
      { title: "Konfigurator", blocks: [{ type: "options", option: "ram" }, { type: "options", option: "keyboard" }, { type: "options", option: "ssd" }, { type: "buy" }] },
      { title: "Ersatzteile", text: "Erfundener Text.", blocks: [{ type: "products", items: ["akku", "deck", "luefter", "display"] }] },
    ],
    specs: { title: "Details", items: [{ label: "Material", value: "Test" }] },
    end: { title: "Ende", text: "Erfundener Text." },
  },
} as unknown as S2Client;

/** S2 mit Sorten: Text und Seitenfarben je Sorte, die Mischung setzt keine Farben. */
export const S2_TESTSORTEN = {
  slug: "testsorten", meta: META,
  products: [{ slug: "tray", name: "Testtray", priceCents: 3600, depositCents: 600, options: [{ key: "flavor", label: "Sorte", values: [
    { value: "zirbe", label: "Zirbe", color: "#1f5a3a", text: "Harzig, frisch, erfundener Text.", tokens: SORTEN_TOKENS("#e6eedb", "#10261a", "#f4f7ee") },
    { value: "holler", label: "Holler", color: "#5b3b7a", text: "Blumig, erfundener Text.", tokens: SORTEN_TOKENS("#ece6f3", "#24153a", "#f8f3fc") },
    { value: "marille", label: "Marille", color: "#e0662c", text: "Fruchtig, erfundener Text.", tokens: SORTEN_TOKENS("#fbeada", "#3a1808", "#fff6ea") },
    { value: "mix", label: "Mischtray", text: "Von jeder Sorte etwas." },
  ] }] }],
  commerce: { buyLabel: "In den Warenkorb" },
  page: {
    product: "tray",
    steps: [
      { title: "Erster Schritt.", blocks: [{ type: "buy" }, { type: "note", text: "Testhinweis" }] },
      { title: "Zweiter Schritt" },
      { title: "Sorten", blocks: [{ type: "options", option: "flavor" }, { type: "buy" }] },
      { title: "Vierter Schritt" },
    ],
  },
} as unknown as S2Client;
