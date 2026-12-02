import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import Ajv from "ajv";
import type { Client, Section } from "./types";
import { variants } from "./derive";
import { contrastProblems } from "./contrast";

export class ClientError extends Error {}

export const MAIL_TOKENS = ["bg", "tint", "fg", "muted", "line", "accent", "accent-fg"] as const;
const STATIC_BLOCKS: string[] = ["text", "note", "list", "facts"];

const schema = JSON.parse(readFileSync(join(__dirname, "..", "client.schema.json"), "utf8"));
const check = new Ajv({ allErrors: true }).compile(schema);

// Anker-ID eines Abschnitts (für nav), Standard wie bei den Schritten
export const sectionId = (s: Section, i: number) => s.id ?? `section-${i}`;

// Abschnitte (s1 und s2): Preisspalten passen, Anker eindeutig
function sectionErrors(c: Client): string[] {
  const errs: string[] = [];
  // Fotos statt Szene: fester Kopf, weitere Schritte würden nicht angezeigt
  if (c.page.stage && c.page.steps.length !== 1) errs.push(`page.stage: genau ein Schritt (der Kopf), nicht ${c.page.steps.length}`);
  const ids = new Set(c.page.steps.map((s, i) => s.id ?? `step-${i}`));
  (c.page.sections ?? []).forEach((s, i) => {
    const id = sectionId(s, i);
    if (ids.has(id)) errs.push(`sections[${i}]: id "${id}" gibt es schon`);
    ids.add(id);
    if (s.type !== "menu") return;
    const codes = new Set((s.allergens ?? []).map((a) => a.code));
    if (codes.size !== (s.allergens ?? []).length) errs.push(`sections[${i}]: Allergen-Code doppelt`);
    s.categories.forEach((k, j) => k.items.forEach((it) => {
      const cols = k.columns?.length ?? 0;
      for (const a of it.allergens ?? []) if (!codes.has(a)) errs.push(`sections[${i}].categories[${j}] "${it.name}": Allergen "${a}" fehlt in allergens (Legende)`);
      if (Array.isArray(it.priceCents) && it.priceCents.length !== cols) errs.push(`sections[${i}].categories[${j}] "${it.name}": ${it.priceCents.length} Preise, aber ${cols} Spalten (columns)`);
    }));
  });
  return errs;
}

// Schema + Querverweise prüfen. Wirft ClientError mit allen Funden auf einmal.
export function validateClient(data: unknown): Client {
  if (!check(data)) {
    const lines = (check.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message}`);
    throw new ClientError(`client.json ungültig:\n  ${lines.join("\n  ")}`);
  }
  const c = data as Client;
  const tier = (c as { tier: string }).tier;
  // s1: ohne API gibt es nichts zu kaufen, also nur Inhalts-Blöcke
  if (tier === "s1") {
    const bad = c.page.steps.flatMap((s, i) => (s.blocks ?? []).filter((b) => !STATIC_BLOCKS.includes(b.type)).map((b) => `steps[${i}]: Block "${b.type}" gibt es bei s1 nicht (nur ${STATIC_BLOCKS.join(", ")})`));
    bad.push(...sectionErrors(c), ...contrastProblems(c.theme.tokens));
    if (bad.length) throw new ClientError(`client.json ungültig:\n  ${bad.join("\n  ")}`);
    return c;
  }
  // s3 (Shop) / s4 (Community): Inhalte stehen in site.json bzw. tenant.json (prüft das Skelett beim Start), hier nichts weiter
  if (tier !== "s2") return c;
  const errs: string[] = [...sectionErrors(c), ...contrastProblems(c.theme.tokens)];
  // Optionswerte mit eigenen Tokens (z. B. Seitenfarbe je Sorte) gelten über den Grund-Tokens, solange gewählt
  for (const p of c.products) for (const o of p.options ?? []) for (const v of o.values) {
    if (v.tokens) errs.push(...contrastProblems({ ...c.theme.tokens, ...v.tokens }).map((e) => `${p.slug}/${o.key}=${v.value}: ${e}`));
  }
  // s2 zeigt Varianten in der 3D-Szene, Fotos statt Szene nur bei s1
  if (c.page.stage) errs.push("page.stage (Fotos statt Szene) gibt es nur bei s1");
  // diese Tokens landen auch in Mails, und Mail-Programme können nur einfache Farben
  for (const k of MAIL_TOKENS) if (!/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(c.theme.tokens[k])) errs.push(`theme.tokens.${k} muss eine Hex-Farbe sein (wird in Mails benutzt)`);
  const product = c.products.find((p) => p.slug === c.page.product);
  if (!product) errs.push(`page.product "${c.page.product}" gibt es nicht in products`);
  const slugs = new Set<string>();
  // SKUs über alle Produkte eindeutig (Produkt "a-b" und "a" mit Wert "b" ergäben beide "a-b"); "-pfand" vergibt der Shop für Pfand-Zeilen
  const skus = new Set<string>();
  for (const p of c.products) {
    if (slugs.has(p.slug)) errs.push(`Produkt-slug doppelt: ${p.slug}`);
    slugs.add(p.slug);
    const keys = new Set<string>();
    for (const o of p.options ?? []) {
      if (keys.has(o.key)) errs.push(`${p.slug}: Option doppelt: ${o.key}`);
      keys.add(o.key);
      if (new Set(o.values.map((v) => v.value)).size !== o.values.length) errs.push(`${p.slug}.${o.key}: Wert doppelt`);
      for (const v of o.values) for (const k of Object.keys(v.tokens ?? {})) if (!(k in c.theme.tokens)) errs.push(`${p.slug}.${o.key}.${v.value}: Token "${k}" gibt es nicht in theme.tokens`);
    }
    for (const v of variants(p)) {
      if (v.priceCents < 50) errs.push(`${v.sku}: Preis unter 0,50 €`);
      if (skus.has(v.sku)) errs.push(`SKU doppelt: ${v.sku}`);
      if (v.sku.endsWith("-pfand")) errs.push(`${v.sku}: SKU darf nicht auf "-pfand" enden (reserviert für Pfand-Zeilen)`);
      skus.add(v.sku);
    }
  }
  c.page.steps.forEach((s, i) => {
    for (const b of s.blocks ?? []) {
      if (b.type === "options" && !product?.options?.some((o) => o.key === b.option)) errs.push(`steps[${i}]: Option "${b.option}" fehlt am Produkt`);
      if (b.type === "products") for (const slug of b.items) if (!slugs.has(slug)) errs.push(`steps[${i}]: Produkt "${slug}" gibt es nicht`);
      if (b.type === "buy" && b.jump && b.jump.step >= c.page.steps.length) errs.push(`steps[${i}]: jump.step ${b.jump.step} gibt es nicht`);
    }
  });
  if (errs.length) throw new ClientError(`client.json ungültig:\n  ${errs.join("\n  ")}`);
  return c;
}

// dir = Ordner mit client.json (clients/<slug>)
export function loadClient(dir: string): Client {
  const file = join(resolve(dir), "client.json");
  const c = validateClient(JSON.parse(readFileSync(file, "utf8")));
  // Logo, Favicon, Bühnen- und Galerie-Bilder liegen in clients/<slug>/public/ (Vite kopiert den Ordner beim Build)
  const pics = [
    ...Object.entries(c.brand ?? {}).map(([k, src]) => [`brand.${k}`, src]),
    ...(c.page?.stage?.images ?? []).map((im) => ["stage", im.src]),
    ...(c.page?.decor ? [["page.decor", c.page.decor.image]] : []),
    ...(c.meta?.image ? [["meta.image", c.meta.image]] : []),
    ...(c.page?.sections ?? []).flatMap((s, i) => s.type === "gallery" ? s.images.map((im) => [`sections[${i}]`, im.src]) : []),
  ];
  const missing = pics.filter(([, src]) => !existsSync(join(resolve(dir), "public", src))).map(([where, src]) => `${where}: Bild public/${src} fehlt`);
  if (missing.length) throw new ClientError(`client.json ungültig:\n  ${missing.join("\n  ")}`);
  return c;
}
