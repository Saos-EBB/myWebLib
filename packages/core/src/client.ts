import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import Ajv from "ajv";
import type { Client } from "./types";
import { variants } from "./derive";

export class ClientError extends Error {}

const schema = JSON.parse(readFileSync(join(__dirname, "..", "client.schema.json"), "utf8"));
const check = new Ajv({ allErrors: true }).compile(schema);

// Schema + Querverweise prüfen. Wirft ClientError mit allen Funden auf einmal.
export function validateClient(data: unknown): Client {
  if (!check(data)) {
    const lines = (check.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message}`);
    throw new ClientError(`client.json ungültig:\n  ${lines.join("\n  ")}`);
  }
  const c = data as unknown as Client;
  const errs: string[] = [];
  const product = c.products.find((p) => p.slug === c.page.product);
  if (!product) errs.push(`page.product "${c.page.product}" gibt es nicht in products`);
  const slugs = new Set<string>();
  for (const p of c.products) {
    if (slugs.has(p.slug)) errs.push(`Produkt-slug doppelt: ${p.slug}`);
    slugs.add(p.slug);
    const keys = new Set<string>();
    for (const o of p.options ?? []) {
      if (keys.has(o.key)) errs.push(`${p.slug}: Option doppelt: ${o.key}`);
      keys.add(o.key);
      if (new Set(o.values.map((v) => v.value)).size !== o.values.length) errs.push(`${p.slug}.${o.key}: Wert doppelt`);
    }
    for (const v of variants(p)) if (v.priceCents < 50) errs.push(`${v.sku}: Preis unter 0,50 €`);
  }
  c.page.steps.forEach((s, i) => {
    for (const b of s.blocks ?? []) {
      if (b.type === "options" && !product?.options?.some((o) => o.key === b.option)) errs.push(`steps[${i}]: Option "${b.option}" fehlt am Produkt`);
      if (b.type === "buy" && b.jump && b.jump.step >= c.page.steps.length) errs.push(`steps[${i}]: jump.step ${b.jump.step} gibt es nicht`);
    }
  });
  if (errs.length) throw new ClientError(`client.json ungültig:\n  ${errs.join("\n  ")}`);
  return c;
}

// dir = Ordner mit client.json (clients/<slug>)
export function loadClient(dir: string): Client {
  const file = join(resolve(dir), "client.json");
  return validateClient(JSON.parse(readFileSync(file, "utf8")));
}
