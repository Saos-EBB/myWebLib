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
/** Darstellung der Seiten (Config `produktseite`, siehe index.ts). */
export interface SeitenRahmen {
  readonly warenkorbPfad?: string | undefined;
  readonly verweise?: readonly { readonly text: string; readonly pfad: string }[] | undefined;
  readonly rahmen?: { readonly name: string; readonly logo?: string | undefined; readonly navigation: readonly { readonly label: string; readonly pfad: string }[]; readonly fusszeile?: string | undefined; readonly fusslinks?: readonly { readonly label: string; readonly pfad: string }[] | undefined } | undefined;
}
export interface SeitenOptionen { readonly sprache: string; readonly waehrung: string | null; readonly t: Beschriftung; readonly seite?: SeitenRahmen | null | undefined; /** Kleinunternehmer (U-s3b): Text statt „inkl. x % USt.“. */ readonly kleinunternehmerHinweis?: string | undefined }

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
${kopfzeile(o)}<main class="katalog">
`;
const fuss = (o: SeitenOptionen) => `</main>
${fusszeile(o)}</body>
</html>
`;

/** Kopf mit Name, Logo und Menü, nur mit `produktseite.rahmen`. Alles escapt. */
function kopfzeile(o: SeitenOptionen): string {
  const r = o.seite?.rahmen;
  if (!r) return "";
  const menue = r.navigation.map((n) => `<li><a href="${esc(n.pfad)}">${esc(n.label)}</a></li>`).join("");
  return `<header class="katalog-kopf"><a class="katalog-marke" href="/">${r.logo ? `<img src="${esc(r.logo)}" alt="">` : ""}<span>${esc(r.name)}</span></a>${menue ? `<nav aria-label="${esc(o.t("menue"))}"><ul>${menue}</ul></nav>` : ""}</header>
`;
}
function fusszeile(o: SeitenOptionen): string {
  const r = o.seite?.rahmen;
  if (!r) return "";
  return `<footer class="katalog-fuss">${r.fusszeile ? `<p>${esc(r.fusszeile)}</p>` : ""}<nav><a href="/dsgvo/impressum">${esc(o.t("impressum"))}</a> <a href="/dsgvo/datenschutz">${esc(o.t("datenschutz"))}</a>${(r.fusslinks ?? []).map((l) => ` <a href="${esc(l.pfad)}">${esc(l.label)}</a>`).join("")}</nav></footer>
`;
}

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
${fuss(o)}`;
}

export interface ProduktSeite extends ListenProdukt {
  readonly id: string;
  /** Fertigungszeit in Tagen (wird auf Bestellung gefertigt), sonst null. */
  readonly fertigungTage: number | null;
  readonly beschreibung: string;
  readonly steuersatz: number;
  readonly sku: string;
  readonly bilder: readonly BildSsr[];
  readonly varianten: readonly { readonly id: string; readonly label: string; readonly preisCent: number; readonly lieferbar: boolean }[];
  readonly preisCent: number;
  readonly pfandCent: number | null;
}

/** Beschreibung: Absätze an Leerzeilen, Zeilenumbruch → <br>, alles escapt. */
const absaetze = (s: string) => s.replace(/\r\n?/g, "\n").split(/\n{2,}/).map((a) => a.trim()).filter(Boolean)
  .map((a) => `<p>${a.split("\n").map(esc).join("<br>")}</p>`).join("\n");

/** Formular „In den Warenkorb“: GET an `warenkorbPfad` mit `hinzu=<id>[.<variantenId>]`, nur lieferbare Varianten, ohne JavaScript. */
function kaufFormular(o: SeitenOptionen, p: ProduktSeite): string {
  const pfad = o.seite?.warenkorbPfad;
  if (!pfad || !p.lieferbar) return "";
  const { t } = o;
  const frei = p.varianten.filter((v) => v.lieferbar);
  if (p.varianten.length && !frei.length) return "";
  const wahl = p.varianten.length
    ? `<label for="katalog-variante">${esc(t("variante"))}</label><select id="katalog-variante" name="hinzu">${frei.map((v) => `<option value="${esc(`${p.id}.${v.id}`)}">${esc(v.label)} · ${esc(preisText(v.preisCent, o))}</option>`).join("")}</select>`
    : `<input type="hidden" name="hinzu" value="${esc(p.id)}">`;
  return `<form class="katalog-kaufen" method="get" action="${esc(pfad)}">${wahl}<button type="submit">${esc(t("kaufen"))}</button></form>\n`;
}

function verweise(o: SeitenOptionen, p: ProduktSeite): string {
  const v = o.seite?.verweise ?? [];
  if (!v.length) return "";
  return `<p class="katalog-verweise">${v.map((x) => `<a href="${esc(x.pfad.replaceAll("{id}", encodeURIComponent(p.id)).replaceAll("{slug}", encodeURIComponent(p.slug)))}">${esc(x.text)}</a>`).join(" ")}</p>\n`;
}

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
${p.fertigungTage ? `<p class="katalog-fertigung">${esc(t("fertigung", { tage: p.fertigungTage }))}</p>\n` : ""}${p.pfandCent ? `<p class="katalog-pfand">${esc(t("pfand", { preis: preisText(p.pfandCent, o) }))}</p>\n` : ""}<p class="katalog-hinweis">${esc(o.kleinunternehmerHinweis || t("steuer", { satz: String(p.steuersatz).replace(".", o.sprache === "de" ? "," : ".") }))}${p.lieferbar ? "" : ` · ${esc(t("nichtLieferbar"))}`}</p>
${absaetze(p.beschreibung)}
${p.varianten.length ? `<h2>${esc(t("varianten"))}</h2>
<ul class="katalog-varianten">${p.varianten.map((v) => `<li>${esc(v.label)}: ${esc(preisText(v.preisCent, o))}${v.lieferbar ? "" : ` (${esc(t("nichtLieferbar"))})`}</li>`).join("")}</ul>` : ""}
${kaufFormular(o, p)}${verweise(o, p)}</article>
${fuss(o)}`;
}
