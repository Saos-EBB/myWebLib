import type { Block } from "./bloecke";

/**
 * Schritt 4 (Handoff module/inhalte.md): S1/S2-Steckbrief (`clients/<slug>/client.json`, Typen in
 * packages/core/src/types.ts) → Seiten-Daten für `PUT /api/inhalte/seiten/:pfad`.
 * Was inhalte nicht abbildet, steht in `ausgelassen` (z. B. Kaufen-Knöpfe: gehören zu bestellung/katalog).
 */

interface Paar { label: string; value: string }
interface S2Block { type: string; text?: string; items?: unknown[] }
interface S2Schritt { eyebrow?: string; title: string; text?: string; blocks?: S2Block[] }
export interface S2Client {
  slug: string;
  meta: { title: string; description: string };
  page: {
    sceneLabel?: string;
    steps: S2Schritt[];
    specs?: { title: string; items: Paar[] };
    end?: { title: string; text?: string };
    [weitere: string]: unknown;
  };
}

export interface SeitenDaten {
  readonly pfad: string;
  readonly titel: string;
  readonly beschreibung: string;
  readonly bloecke: Block[];
  readonly veroeffentlicht: boolean;
}

const fakten = (items: readonly Paar[]) => items.map((p) => ({ label: p.label, wert: p.value }));
/** Seiten-Fragmente, die zum Layout gehören oder einem anderen Modul. */
const NICHT_INHALT: Record<string, string> = {
  product: "Produkt (katalog)",
  footer: "Fußzeile (Layout)",
  stage: "Fotobühne (noch kein Block)",
  sections: "Abschnitte (Speisekarte/Galerie: noch nicht übernommen)",
};

export function seiteAusClient(c: S2Client, pfad = "start"): { seite: SeitenDaten; ausgelassen: string[] } {
  const ausgelassen: string[] = [];
  const bloecke: Block[] = [];
  const p = c.page;

  if (p.steps.length > 0) {
    const schritte = p.steps.map((st, i) => {
      const texte = st.text ? [st.text] : [];
      let hinweis: string | undefined;
      let liste: string[] | undefined;
      let f: { label: string; wert: string }[] | undefined;
      for (const b of st.blocks ?? []) {
        if (b.type === "text" && b.text) texte.push(b.text);
        else if (b.type === "note" && b.text && !hinweis) hinweis = b.text;
        else if (b.type === "list" && !liste) liste = b.items as string[];
        else if (b.type === "facts" && !f) f = fakten(b.items as Paar[]);
        else ausgelassen.push(`Schritt ${i + 1}: Block '${b.type}'`);
      }
      return {
        ...(st.eyebrow ? { ueberzeile: st.eyebrow } : {}),
        titel: st.title,
        ...(texte.length ? { text: texte.join("\n\n") } : {}),
        ...(hinweis ? { hinweis } : {}),
        ...(liste ? { liste } : {}),
        ...(f ? { fakten: f } : {}),
      };
    });
    bloecke.push({ typ: "inhalte.buehne3d", daten: { szene: c.slug, label: p.sceneLabel ?? c.meta.title, schritte } });
  }
  if (p.specs) bloecke.push({ typ: "inhalte.fakten", daten: { titel: p.specs.title, eintraege: fakten(p.specs.items) } });
  if (p.end) bloecke.push({ typ: "inhalte.text", daten: { titel: p.end.title, text: p.end.text ?? p.end.title } });

  for (const k of Object.keys(p)) {
    if (["sceneLabel", "steps", "specs", "end"].includes(k)) continue;
    ausgelassen.push(`page.${k}: ${NICHT_INHALT[k] ?? "unbekannt"}`);
  }
  return {
    seite: { pfad, titel: c.meta.title, beschreibung: c.meta.description.slice(0, 300), bloecke, veroeffentlicht: false },
    ausgelassen,
  };
}

/* ------------------------------------------------------------------------------------------------------------------
 * U-s1: S1-Steckbrief (tier "s1") → Daten für den Kernel (einmaliges Migrationsskript bin/s1-migrieren.mjs).
 * Ergebnis: tenant.json, Seiten im Format von `PUT /api/inhalte/seiten/:pfad`, Rechtstexte im Format von
 * `POST /api/dsgvo/rechtstexte`. Was der Kernel nicht abbildet, steht in `ausgelassen`.
 * ---------------------------------------------------------------------------------------------------------------- */

interface S1Bild { src: string; alt: string; caption?: string }
interface S1Gericht { name: string; text?: string; priceCents?: number | number[]; tags?: string[]; allergens?: string[] }
interface S1Abschnitt {
  type: "menu" | "gallery"; id?: string; eyebrow?: string; title?: string; text?: string; tone?: string; note?: string;
  allergens?: { code: string; label: string }[];
  categories?: { title: string; text?: string; columns?: string[]; items: S1Gericht[] }[];
  images?: S1Bild[];
}
export interface S1Client {
  slug: string; name: string; lang: string;
  owner: { legalName: string; address: string; email: string };
  meta: { title: string; description: string };
  theme: { tokens: Record<string, string>; fonts?: string[] };
  nav?: { label: string; href: string }[];
  brand?: { logo?: string; favicon?: string };
  page: {
    sceneLabel?: string;
    stage?: { images: S1Bild[] };
    steps: S2Schritt[];
    sections?: S1Abschnitt[];
    specs?: { title: string; items: Paar[] };
    end?: { title: string; text?: string };
    bars?: string; decor?: { image: string }; footer?: string;
  };
  legal?: { impressum?: string[]; datenschutz?: string[] };
  business?: { type: string; address: { street: string; postalCode: string; city: string; country: string }; servesCuisine?: string; telephone?: string };
}

export interface AusClient {
  readonly tenant: Record<string, unknown>;
  readonly seiten: Record<string, { titel: string; beschreibung: string; bloecke: Block[]; veroeffentlicht: boolean }>;
  readonly rechtstexte: Record<"impressum" | "datenschutz", { art: string; version: string; sprache: string; titel: string; inhalt: string; gueltigAb: string }>;
  readonly ausgelassen: string[];
}

/** S1-Token → Kernel-Token (Abweichung 5 im Entwurf U-s1). Alles andere kommt in `ausgelassen`. */
const TOKEN_ABBILDUNG: Record<string, string> = {
  bg: "bg", fg: "text", soft: "text-soft", accent: "accent", "accent-fg": "on-accent", eyebrow: "glow", line: "line",
  display: "font-display", body: "font-body",
};

const bildPfad = (p: string) => (p.startsWith("/") || p.startsWith("https://") ? p : `/${p}`);
const bild = (b: S1Bild) => ({ src: bildPfad(b.src), alt: b.alt, ...(b.caption ? { beschriftung: b.caption } : {}) });

export function ausClient(c: S1Client, opt: {
  /** Schriften mit Datei (aus den Fontsource-Paketen, das Skript liest sie); ohne: keine `schriften`. */
  schriften?: { familie: string; datei: string; gewicht?: string }[];
  /** Anker des 3D-Blocks; Navigation `#step-<n>` wird zu `#<anker>-<n>`. */
  buehneAnker?: string;
  gueltigAb?: string;
} = {}): AusClient {
  const ausgelassen: string[] = [];
  const bloecke: Block[] = [];
  const p = c.page;
  const buehneAnker = opt.buehneAnker ?? "werkstatt";
  const s0 = p.steps[0];

  if (p.stage) {
    if (!s0) throw new Error("page.stage braucht mindestens einen Schritt (Überschrift des Kopfs)");
    const notiz = (s0.blocks ?? []).find((b) => b.type === "note")?.text;
    for (const b of s0.blocks ?? []) if (b.type !== "note") ausgelassen.push(`Schritt 1: Block '${b.type}'`);
    if (p.steps.length > 1) ausgelassen.push(`page.steps: Schritte ab 2 (${p.steps.length - 1}) bei Fotobühne`);
    bloecke.push({
      typ: "inhalte.fotobuehne",
      daten: {
        bilder: p.stage.images.map(bild),
        ...(s0.eyebrow ? { ueberzeile: s0.eyebrow } : {}),
        titel: s0.title,
        ...(s0.text ? { text: s0.text } : {}),
        ...(notiz ? { hinweis: notiz } : {}),
        ...(p.decor ? { deko: { src: bildPfad(p.decor.image), alt: "" } } : {}),
      },
    });
  } else if (p.steps.length > 0) {
    const r = seiteAusClient({ slug: c.slug, meta: c.meta, page: { sceneLabel: p.sceneLabel, steps: p.steps } });
    const b = r.seite.bloecke[0]!;
    bloecke.push({ ...b, anker: buehneAnker });
    ausgelassen.push(...r.ausgelassen);
  }

  for (const s of p.sections ?? []) {
    const anker = s.id;
    if (s.tone) ausgelassen.push(`Abschnitt ${anker ?? s.type}: tone '${s.tone}' (kein Token flaeche)`);
    if (s.type === "menu") {
      bloecke.push({
        typ: "inhalte.speisekarte", ...(anker ? { anker } : {}),
        daten: {
          ...(s.eyebrow ? { ueberzeile: s.eyebrow } : {}),
          ...(s.title ? { titel: s.title } : {}),
          ...(s.text ? { text: s.text } : {}),
          ...(s.note ? { hinweis: s.note } : {}),
          filter: true,
          ...(s.allergens ? { allergene: s.allergens } : {}),
          kategorien: (s.categories ?? []).map((k) => ({
            titel: k.title,
            ...(k.text ? { text: k.text } : {}),
            ...(k.columns ? { spalten: k.columns } : {}),
            gerichte: k.items.map((g) => ({
              name: g.name,
              ...(g.text ? { text: g.text } : {}),
              ...(g.priceCents !== undefined ? { preisCent: g.priceCents } : {}),
              ...(g.tags ? { tags: g.tags } : {}),
              ...(g.allergens ? { allergene: g.allergens } : {}),
            })),
          })),
        },
      });
    } else {
      bloecke.push({
        typ: "inhalte.galerie", ...(anker ? { anker } : {}),
        daten: {
          ...(s.eyebrow ? { ueberzeile: s.eyebrow } : {}),
          ...(s.title ? { titel: s.title } : {}),
          ...(s.text ? { text: s.text } : {}),
          bilder: (s.images ?? []).map(bild),
        },
      });
    }
  }

  const kontakt = p.specs ? [...p.specs.items] : [];
  if (c.business) {
    const a = c.business.address;
    kontakt.unshift({ label: "Adresse", value: `${a.street}, ${a.postalCode} ${a.city}` });
  }
  if (kontakt.length) {
    bloecke.push({ typ: "inhalte.fakten", anker: "details", daten: { titel: p.specs?.title ?? "Kontakt", eintraege: fakten(kontakt) } });
  }
  if (p.end) bloecke.push({ typ: "inhalte.text", daten: { titel: p.end.title, text: p.end.text ?? p.end.title } });

  for (const k of Object.keys(p)) {
    if (["sceneLabel", "steps", "stage", "sections", "specs", "end", "decor", "footer"].includes(k)) continue;
    ausgelassen.push(`page.${k}: ${k === "bars" ? "klebende Leisten (Layout kopf/fuss steht immer oben bzw. unten)" : "unbekannt"}`);
  }

  const tokens: Record<string, string> = {};
  for (const [k, v] of Object.entries(c.theme.tokens)) {
    if (v === undefined) continue;
    const ziel = TOKEN_ABBILDUNG[k];
    if (ziel) tokens[ziel] = v;
    else ausgelassen.push(`theme.tokens.${k}: kein Kernel-Token`);
  }

  // S1 ohne eigene Überzeilen-Farbe nahm den Akzent; der Kernel-Standard für glow wäre sonst ein fremdes Blau.
  if (!tokens.glow && tokens.accent) tokens.glow = tokens.accent;

  const navigation = (c.nav ?? []).map((n) => ({ label: n.label, pfad: n.href.replace(/^#step-(\d+)$/, `#${buehneAnker}-$1`) }));
  const logo = c.brand?.logo ? bildPfad(c.brand.logo) : undefined;
  const a = c.business?.address;
  const tenant = {
    slug: c.slug,
    auslieferung: "statisch",
    sprachen: [c.lang],
    marke: { name: c.name, rechtlicherName: c.owner.legalName, adresse: c.owner.address.replace(/\n/g, ", "), email: c.owner.email },
    theme: { tokens, ...(opt.schriften?.length ? { schriften: opt.schriften } : {}) },
    module: {
      inhalte: {
        startseite: "start",
        rahmen: { ...(logo ? { logo } : {}), ...(p.footer ? { fusszeile: p.footer } : {}), ...(navigation.length ? { navigation } : {}) },
        ...(c.business && a ? {
          geschaeft: {
            typ: c.business.type,
            adresse: { strasse: a.street, plz: a.postalCode, ort: a.city, land: a.country },
            ...(c.business.servesCuisine ? { kueche: c.business.servesCuisine } : {}),
            ...(c.business.telephone ? { telefon: c.business.telephone } : {}),
          },
        } : {}),
      },
      // S1 lädt nichts von fremden Servern und setzt keine Cookies: kein Consent-Banner nötig.
      "web-kit": { consent: false },
    },
  };

  const gueltigAb = opt.gueltigAb ?? "2026-12-16T00:00:00Z";
  const recht = (art: "impressum" | "datenschutz", titel: string) => ({
    art, version: "1", sprache: c.lang, titel, gueltigAb,
    inhalt: (c.legal?.[art] ?? []).join("\n\n") || `Platzhalter: ${titel}.`,
  });
  return {
    tenant,
    seiten: { start: { titel: c.meta.title, beschreibung: c.meta.description.slice(0, 300), bloecke, veroeffentlicht: true } },
    rechtstexte: { impressum: recht("impressum", "Impressum"), datenschutz: recht("datenschutz", "Datenschutzerklärung") },
    ausgelassen,
  };
}
