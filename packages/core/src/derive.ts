import type { Client, Product, Variant } from "./types";

// Jede Kombination der Optionen ist eine Variante. SKU = slug-wert1-wert2…
// Ohne Optionen: eine Variante mit SKU = slug.
export function variants(p: Product): Variant[] {
  let out: Variant[] = [{ sku: p.slug, product: p.slug, attributes: {}, label: p.name, priceCents: p.priceCents }];
  for (const o of p.options ?? []) {
    out = out.flatMap((v) => o.values.map((val) => ({
      sku: `${v.sku}-${val.value}`,
      product: p.slug,
      attributes: { ...v.attributes, [o.key]: val.value },
      label: `${v.label} · ${val.label}`,
      priceCents: v.priceCents + (val.priceDeltaCents ?? 0),
      color: val.color ?? v.color,
    })));
  }
  return out;
}

export function formatPrice(cents: number, lang = "de", currency = "eur"): string {
  const whole = cents % 100 === 0;
  return new Intl.NumberFormat(lang, { style: "currency", currency: currency.toUpperCase(), minimumFractionDigits: whole ? 0 : 2 }).format(cents / 100);
}

// Theme-Tokens → CSS-Variablen. Werte sind per Schema frei von ; { } < >.
export function themeCss(c: Pick<Client, "theme">): string {
  const vars = Object.entries(c.theme.tokens).map(([k, v]) => `--${k}:${v}`).join(";");
  return `:root{${vars}}`;
}
