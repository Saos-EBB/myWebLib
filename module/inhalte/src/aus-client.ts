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
