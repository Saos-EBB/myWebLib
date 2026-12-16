import { esc } from "@mylib/kernel";

/**
 * Produktliste und -seite als fertiges HTML vom Server (SEO, ohne JS lesbar). Muster:
 * packages/kernel/src/dsgvo/rechtsseite.ts. Alles wird escapt, es gibt kein rohes HTML. Beschriftungen kommen über
 * `t` aus den texten des Moduls (de/en), Layout aus css/katalog.css (nur Tokens).
 */

export type Beschriftung = (schluessel: string, werte?: Record<string, string | number>) => string;

export interface BildSsr { readonly id: string; readonly varianten: Readonly<Record<string, string>> }
export interface ListenProdukt {
  readonly slug: string; readonly titel: string; readonly kategorie: string;
  readonly preisMinCent: number; readonly preisMaxCent: number; readonly lieferbar: boolean; readonly bild: BildSsr | null;
}
export interface SeitenOptionen { readonly sprache: string; readonly waehrung: string | null; readonly t: Beschriftung }

export function preisText(cent: number, o: Pick<SeitenOptionen, "sprache" | "waehrung">): string {
  const n = cent / 100;
  if (!o.waehrung) return new Intl.NumberFormat(o.sprache, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  return new Intl.NumberFormat(o.sprache, { style: "currency", currency: o.waehrung }).format(n);
}

/** Kleine Variante für Listen, mittlere für die Seite; sonst die erste vorhandene. */
export function bildPfad(b: BildSsr | null, bevorzugt: string): string | null {
  if (!b) return null;
  return b.varianten[bevorzugt] ?? Object.values(b.varianten)[0] ?? null;
}

const kopf = (o: SeitenOptionen, titel: string, canonical: string, beschreibung: string) => `<!doctype html>
<html lang="${esc(o.sprache)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(titel)}</title>
<meta name="description" content="${esc(beschreibung.slice(0, 160))}">
<link rel="canonical" href="${esc(canonical)}">
<link rel="stylesheet" href="/api/kernel/theme.css">
<link rel="stylesheet" href="/katalog/katalog.css">
</head>
<body>
<main class="katalog">
`;
const fuss = `</main>
</body>
</html>
`;

export function listeHtml(o: SeitenOptionen, d: { produkte: readonly ListenProdukt[]; weiter: string | null; kategorie: string | null }): string {
  const { t } = o;
  const titel = d.kategorie ? `${t("listeTitel")}: ${d.kategorie}` : t("listeTitel");
  const karten = d.produkte.map((p) => {
    const bild = bildPfad(p.bild, "klein");
    const ab = p.preisMinCent === p.preisMaxCent ? preisText(p.preisMinCent, o) : t("ab", { preis: preisText(p.preisMinCent, o) });
    return `<li class="katalog-karte"><a href="/katalog/${esc(encodeURIComponent(p.slug))}">${bild ? `<img src="${esc(bild)}" alt="" loading="lazy" decoding="async">` : ""}<h2>${esc(p.titel)}</h2></a>
<p class="katalog-kategorie">${esc(p.kategorie)}</p><p class="katalog-preis">${esc(ab)}</p>${p.lieferbar ? "" : `<p class="katalog-hinweis">${esc(t("nichtLieferbar"))}</p>`}</li>`;
  });
  const weiter = d.weiter ? `<p><a class="katalog-weiter" rel="next" href="/katalog?${d.kategorie ? `kategorie=${encodeURIComponent(d.kategorie)}&amp;` : ""}nach=${esc(encodeURIComponent(d.weiter))}">${esc(t("weiter"))}</a></p>` : "";
  return `${kopf(o, titel, d.kategorie ? `/katalog?kategorie=${encodeURIComponent(d.kategorie)}` : "/katalog", titel)}<h1>${esc(titel)}</h1>
${karten.length ? `<ul class="katalog-liste">\n${karten.join("\n")}\n</ul>` : `<p class="katalog-hinweis">${esc(t("leer"))}</p>`}
${weiter}
${fuss}`;
}

export interface ProduktSeite extends ListenProdukt {
  readonly beschreibung: string;
  readonly steuersatz: number;
  readonly sku: string;
  readonly bilder: readonly BildSsr[];
  readonly varianten: readonly { readonly label: string; readonly preisCent: number; readonly lieferbar: boolean }[];
  readonly preisCent: number;
  readonly pfandCent: number | null;
}

/** Beschreibung: Absätze an Leerzeilen, Zeilenumbruch → <br>, alles escapt. */
const absaetze = (s: string) => s.replace(/\r\n?/g, "\n").split(/\n{2,}/).map((a) => a.trim()).filter(Boolean)
  .map((a) => `<p>${a.split("\n").map(esc).join("<br>")}</p>`).join("\n");

export function produktHtml(o: SeitenOptionen, p: ProduktSeite): string {
  const { t } = o;
  const bilder = p.bilder.map((b) => bildPfad(b, "mittel")).filter((x): x is string => x !== null);
  const preis = p.varianten.length && p.preisMinCent !== p.preisMaxCent ? t("ab", { preis: preisText(p.preisMinCent, o) }) : preisText(p.preisMinCent, o);
  return `${kopf(o, p.titel, `/katalog/${encodeURIComponent(p.slug)}`, p.beschreibung || p.titel)}<p><a href="/katalog">${esc(t("zurueck"))}</a></p>
<article class="katalog-produkt">
<h1>${esc(p.titel)}</h1>
<p class="katalog-kategorie">${esc(p.kategorie)}</p>
${bilder.length ? `<div class="katalog-bilder">${bilder.map((b) => `<img src="${esc(b)}" alt="${esc(p.titel)}" decoding="async">`).join("")}</div>` : ""}
<p class="katalog-preis">${esc(preis)}</p>
${p.pfandCent ? `<p class="katalog-pfand">${esc(t("pfand", { preis: preisText(p.pfandCent, o) }))}</p>\n` : ""}<p class="katalog-hinweis">${esc(t("steuer", { satz: String(p.steuersatz).replace(".", o.sprache === "de" ? "," : ".") }))}${p.lieferbar ? "" : ` · ${esc(t("nichtLieferbar"))}`}</p>
${absaetze(p.beschreibung)}
${p.varianten.length ? `<h2>${esc(t("varianten"))}</h2>
<ul class="katalog-varianten">${p.varianten.map((v) => `<li>${esc(v.label)}: ${esc(preisText(v.preisCent, o))}${v.lieferbar ? "" : ` (${esc(t("nichtLieferbar"))})`}</li>`).join("")}</ul>` : ""}
</article>
${fuss}`;
}
