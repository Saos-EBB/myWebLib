import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { loadClient, validateClient, variants, formatPrice, themeCss, MODULES, contrastRatio, contrastProblems, type ShellClient } from "./index";

const halde = () => loadClient(join(__dirname, "..", "..", "..", "clients", "halde"));

test("halde client.json ist gültig", () => { assert.equal(halde().slug, "halde"); });

test("Varianten: eine pro Glasur, Preis aus Produkt", () => {
  const v = variants(halde().products[0]);
  assert.equal(v.length, 4);
  assert.equal(v[0].sku, "halde-fjord");
  assert.deepEqual(v[0].attributes, { glaze: "fjord" });
  assert.equal(v[0].priceCents, 4900);
  assert.equal(v[0].color, "#2f5d62");
});

test("Varianten: Kreuzprodukt und Aufpreis", () => {
  const v = variants({ slug: "k", name: "K", priceCents: 1000, options: [
    { key: "a", label: "A", values: [{ value: "x", label: "X" }, { value: "y", label: "Y", priceDeltaCents: 500 }] },
    { key: "b", label: "B", values: [{ value: "1", label: "1" }, { value: "2", label: "2" }] },
  ] });
  assert.deepEqual(v.map((x) => [x.sku, x.priceCents]), [["k-x-1", 1000], ["k-x-2", 1000], ["k-y-1", 1500], ["k-y-2", 1500]]);
});

test("falsche Querverweise werden gemeldet", () => {
  const c = structuredClone(halde()) as any;
  c.page.product = "gibtsnicht";
  assert.throws(() => validateClient(c), /page.product/);
});

test("Schema greift (CSS-Injection im Token)", () => {
  const c = structuredClone(halde()) as any;
  c.theme.tokens.bg = "red;}body{display:none";
  assert.throws(() => validateClient(c), /tokens/);
});

test("Token-Namen und Link-Ziele sind eingeschränkt", () => {
  const c = structuredClone(halde()) as any;
  c.theme.tokens["x:1;}body{"] = "red";
  assert.throws(() => validateClient(c), /property name/);
  const l = structuredClone(halde()) as any;
  l.nav = [{ label: "x", href: "javascript:alert(1)" }];
  assert.throws(() => validateClient(l), /href/);
});

test("SKUs eindeutig, -pfand reserviert", () => {
  const c = structuredClone(halde()) as any;
  c.products.push({ ...c.products[0], slug: "halde-fjord", options: [] });
  assert.throws(() => validateClient(c), /SKU doppelt: halde-fjord/);
  const p = structuredClone(halde()) as any;
  p.products[0].options[0].values[0].value = "pfand";
  assert.throws(() => validateClient(p), /halde-pfand: SKU darf nicht/);
});

test("Mail-Tokens müssen Hex sein", () => {
  const c = structuredClone(halde()) as any;
  c.theme.tokens.accent = "color-mix(in srgb, red 50%, blue)";
  assert.throws(() => validateClient(c), /tokens.accent muss eine Hex-Farbe/);
});

test("owner ist Pflicht", () => {
  const c = structuredClone(halde()) as any;
  delete c.owner;
  assert.throws(() => validateClient(c), /owner/);
});

test("Modulliste passt zum Schema", () => {
  const schema = JSON.parse(readFileSync(join(__dirname, "..", "client.schema.json"), "utf8"));
  assert.deepEqual(schema.properties.modules.items.enum, [...MODULES]);
});

const client = (slug: string) => loadClient(join(__dirname, "..", "..", "..", "clients", slug));

test("kern und zirbn sind gültig, Konfigurator ergibt 12 SKUs", () => {
  assert.equal(variants(client("kern").products[0]).length, 12);
  assert.equal(variants(client("kern").products[0]).at(-1)!.priceCents, 129000 + 20000 + 40000);
  assert.equal(client("zirbn").products[0].depositCents, 600);
});

test("Block products: unbekanntes Produkt wird gemeldet", () => {
  const c = structuredClone(client("kern")) as any;
  c.page.steps[8].blocks[0].items.push("gibtsnicht");
  assert.throws(() => validateClient(c), /Produkt "gibtsnicht"/);
});

test("Optionswert-Tokens müssen im Theme existieren", () => {
  const c = structuredClone(client("zirbn")) as any;
  c.products[0].options[0].values[0].tokens.erfunden = "#000000";
  assert.throws(() => validateClient(c), /Token "erfunden"/);
});

test("s1: werkraum ist gültig, ohne Kasse und Module", () => {
  const w = loadClient(join(__dirname, "..", "..", "..", "clients", "werkraum"));
  assert.equal(w.tier, "s1");
  const base = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "clients", "werkraum", "client.json"), "utf8"));
  const h = halde();
  for (const extra of [{ products: h.products }, { commerce: h.commerce }, { modules: ["contact"] }]) assert.throws(() => validateClient({ ...base, ...extra }));
  const buy = structuredClone(base);
  buy.page.steps[0].blocks = [{ type: "buy" }];
  assert.throws(() => validateClient(buy), /Block "buy" gibt es bei s1 nicht/);
});

test("Abschnitte: Speisekarte mit Preisspalten, Galerie mit Bildern aus public/", () => {
  const base = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "clients", "werkraum", "client.json"), "utf8"));
  const menu = { type: "menu", id: "karte", title: "Karte", categories: [{ title: "Pizza", columns: ["klein", "groß"], items: [{ name: "Margherita", priceCents: [900, 1200], tags: ["vegetarisch"] }, { name: "Brot", priceCents: 400 }] }] };
  const ok = structuredClone(base);
  ok.page.sections = [menu];
  assert.equal(validateClient(ok).page.sections?.length, 1);
  const cols = structuredClone(ok);
  cols.page.sections[0].categories[0].items[0].priceCents = [900];
  assert.throws(() => validateClient(cols), /1 Preise, aber 2 Spalten/);
  const dup = structuredClone(ok);
  dup.page.sections[0].id = "step-0";
  assert.throws(() => validateClient(dup), /id "step-0" gibt es schon/);
  const al = structuredClone(ok);
  al.page.sections[0].categories[0].items[0].allergens = ["A", "G"];
  assert.throws(() => validateClient(al), /Allergen "A" fehlt/);
  al.page.sections[0].allergens = [{ code: "A", label: "Gluten" }, { code: "G", label: "Milch" }];
  assert.equal(validateClient(al).slug, "werkraum");
  al.page.sections[0].allergens.push({ code: "A", label: "doppelt" });
  assert.throws(() => validateClient(al), /Allergen-Code doppelt/);
  const s1buy = structuredClone(ok);
  s1buy.page.sections.push({ type: "buy" });
  assert.throws(() => validateClient(s1buy));
  // Pfad aus dem Kunden-Ordner hinaus und fehlende Datei
  const dir = mkdtempSync(join(tmpdir(), "mylib-"));
  const gal = structuredClone(base);
  gal.page.sections = [{ type: "gallery", title: "Galerie", images: [{ src: "galerie/1.webp", alt: "Ofen" }] }];
  writeFileSync(join(dir, "client.json"), JSON.stringify(gal));
  assert.throws(() => loadClient(dir), /public\/galerie\/1.webp fehlt/);
  mkdirSync(join(dir, "public", "galerie"), { recursive: true });
  writeFileSync(join(dir, "public", "galerie", "1.webp"), "");
  assert.equal(loadClient(dir).slug, "werkraum");
  gal.page.sections[0].images[0].src = "../client.json";
  assert.throws(() => validateClient(gal), /src/);
});

test("Kontrast der Tokens nach WCAG: Formel, zu helle Farben und Sorten-Tokens fallen auf", () => {
  assert.equal(Math.round(contrastRatio("#000000", "#ffffff") * 100) / 100, 21);
  assert.equal(contrastRatio("#777", "#777777"), 1);
  // vorher in pizzeria: muted auf tint 3,74:1
  assert.match(contrastProblems({ muted: "#6f7566", tint: "#ece3d3" })[0], /muted \(#6f7566\) auf tint .* 3\.74:1/);
  assert.deepEqual(contrastProblems({ muted: "#616659", tint: "#ece3d3", accent: "var(--x)", bg: "#fff" }), []);
  const z = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "clients", "zirbn", "client.json"), "utf8"));
  validateClient(z);
  const v = z.products[0].options[0].values.find((x: { tokens?: object }) => x.tokens);
  v.tokens.muted = "#9aa59c";
  assert.throws(() => validateClient(z), new RegExp(`${z.products[0].slug}/${z.products[0].options[0].key}=${v.value}: theme.tokens: muted`));
});

test("business: Pflicht nur Adresse, Telefon mit Ländervorwahl, Zeiten hh:mm, Tage Mo–So", () => {
  const c = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "clients", "pizzeria", "client.json"), "utf8"));
  c.business = { address: { street: "Hauptplatz 1", postalCode: "4020", city: "Linz", country: "AT" } };
  assert.equal(validateClient(c).business?.address.city, "Linz");
  c.business.telephone = "0732 123456";
  assert.throws(() => validateClient(c), /telephone/);
  c.business.telephone = "+43 732 123456";
  c.business.openingHours = [{ days: ["Mo", "Di"], opens: "11:00", closes: "22:00" }];
  validateClient(c);
  c.business.openingHours[0].closes = "25:00";
  assert.throws(() => validateClient(c), /closes/);
  c.business.openingHours = [{ days: ["Montag"], opens: "11:00", closes: "22:00" }];
  assert.throws(() => validateClient(c), /days/);
  c.business.openingHours = undefined;
  c.business.type = "restaurant</script>";
  assert.throws(() => validateClient(c), /type/);
  delete c.business.type;
  delete c.business.address;
  assert.throws(() => validateClient(c), /address/);
});

test("meta.image: Datei muss da sein, kein Pfad aus public/ heraus", () => {
  const c = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "clients", "werkraum", "client.json"), "utf8"));
  const dir = mkdtempSync(join(tmpdir(), "mylib-meta-"));
  c.meta.image = "teilen.png";
  writeFileSync(join(dir, "client.json"), JSON.stringify(c));
  assert.throws(() => loadClient(dir), /meta\.image: Bild public\/teilen.png fehlt/);
  mkdirSync(join(dir, "public"), { recursive: true });
  writeFileSync(join(dir, "public", "teilen.png"), "");
  assert.equal(loadClient(dir).meta.image, "teilen.png");
  c.meta.image = "../client.json";
  assert.throws(() => validateClient(c), /image/);
});

test("Bühne mit Fotos statt Szene: nur s1, Bilder müssen da sein", () => {
  const base = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "clients", "werkraum", "client.json"), "utf8"));
  base.page.stage = { images: [{ src: "hero.webp", alt: "Pizza" }] };
  base.page.steps = base.page.steps.slice(0, 1);
  const dir = mkdtempSync(join(tmpdir(), "mylib-"));
  writeFileSync(join(dir, "client.json"), JSON.stringify(base));
  assert.throws(() => loadClient(dir), /stage: Bild public\/hero.webp fehlt/);
  mkdirSync(join(dir, "public"));
  writeFileSync(join(dir, "public", "hero.webp"), "");
  assert.equal(loadClient(dir).page.stage?.images.length, 1);
  base.page.steps.push({ title: "zweiter" });
  assert.throws(() => validateClient(base), /genau ein Schritt/);
  base.page.steps = base.page.steps.slice(0, 1);
  base.brand = { logo: "logo.svg", favicon: "logo.svg" };
  base.page.bars = "sticky";
  writeFileSync(join(dir, "client.json"), JSON.stringify(base));
  assert.throws(() => loadClient(dir), /brand.logo: Bild public\/logo.svg fehlt/);
  writeFileSync(join(dir, "public", "logo.svg"), "<svg/>");
  assert.equal(loadClient(dir).page.bars, "sticky");
  assert.throws(() => validateClient({ ...base, page: { ...base.page, bars: "fixed" } }), /bars/);
  const s2 = structuredClone(halde()) as any;
  s2.page.stage = base.page.stage;
  assert.throws(() => validateClient(s2), /page.stage .* nur bei s1/);
});

test("s2 braucht weiter page.product", () => {
  const c = structuredClone(halde()) as unknown as { page: { product?: string } };
  delete c.page.product;
  assert.throws(() => validateClient(c), /product/);
});

test("s3-Kunde braucht nur slug, tier, name", () => {
  assert.equal(validateClient({ slug: "laden", tier: "s3", name: "Laden" }).slug, "laden");
  assert.throws(() => validateClient({ slug: "laden", tier: "s3" }), /name/);
  assert.throws(() => validateClient({ slug: "laden", tier: "s2", name: "Laden" }), /owner/);
});

test("s4-Kunde braucht nur slug, tier, name; Beispiele passen zu ihrer tenant.json (Kernel-Format, marke.name)", () => {
  assert.equal(validateClient({ slug: "verein", tier: "s4", name: "Verein" }).slug, "verein");
  assert.throws(() => validateClient({ slug: "verein", tier: "s4" }), /name/);
  assert.throws(() => validateClient({ slug: "verein", tier: "s5", name: "Verein" }), /tier/);
  for (const slug of ["kiez", "campus-match"]) {
    const dir = join(__dirname, "..", "..", "..", "clients", slug);
    const tenant = JSON.parse(readFileSync(join(dir, "tenant.json"), "utf8"));
    const c = loadClient(dir) as unknown as ShellClient;
    // smoke vergleicht den Namen aus GET /tenant mit client.json → beide müssen gleich sein
    assert.equal(c.tier, "s4");
    assert.equal(c.name, tenant.marke.name);
    assert.equal(tenant.slug, slug);
  }
});

test("Preis und Tokens", () => {
  assert.equal(formatPrice(4900).replace(/\s/g, " "), "49 €");
  assert.equal(formatPrice(490).replace(/\s/g, " "), "4,90 €");
  assert.match(themeCss(halde()), /^:root\{--bg:#efede8;/);
});
