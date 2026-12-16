import type { Api } from "@mylib/web";

/**
 * Logik des Orts-Suchfelds, getrennt von der Darstellung (testbar ohne Browser). WAI-ARIA-Combobox mit Liste:
 * Pfeiltasten bewegen die Markierung, Enter wählt, Escape schließt.
 */

export interface Ort {
  readonly id: number;
  readonly name: string;
  readonly land: string;
  readonly region: string | null;
}

export const MIN_ZEICHEN = 2;

export interface Zustand {
  readonly text: string;
  readonly offen: boolean;
  readonly treffer: readonly Ort[];
  /** Index der markierten Zeile, -1 = keine. */
  readonly aktiv: number;
  readonly gewaehlt: Ort | null;
}

export const START: Zustand = { text: "", offen: false, treffer: [], aktiv: -1, gewaehlt: null };

export type Aktion =
  | { readonly art: "tippen"; readonly text: string }
  | { readonly art: "treffer"; readonly treffer: readonly Ort[] }
  | { readonly art: "taste"; readonly taste: string }
  | { readonly art: "waehlen"; readonly index: number }
  | { readonly art: "schliessen" };

/** Anzeige in Feld und Liste: „Linz, Oberösterreich“, ohne Region nur der Name. */
export const ortText = (o: Pick<Ort, "name" | "region">) => (o.region ? `${o.name}, ${o.region}` : o.name);

const waehle = (z: Zustand, o: Ort): Zustand => ({ text: ortText(o), offen: false, treffer: [], aktiv: -1, gewaehlt: o });

export function schritt(z: Zustand, a: Aktion): Zustand {
  switch (a.art) {
    case "tippen":
      // Wer weitertippt, hat den Ort nicht mehr gewählt: der versteckte Wert wird leer.
      return a.text.trim().length < MIN_ZEICHEN ? { text: a.text, offen: false, treffer: [], aktiv: -1, gewaehlt: null } : { ...z, text: a.text, gewaehlt: null };
    case "treffer":
      return { ...z, treffer: a.treffer, offen: a.treffer.length > 0, aktiv: -1 };
    case "waehlen": {
      const o = z.treffer[a.index];
      return o ? waehle(z, o) : z;
    }
    case "schliessen":
      return { ...z, offen: false, aktiv: -1 };
    case "taste": {
      const n = z.treffer.length;
      if (a.taste === "ArrowDown" || a.taste === "ArrowUp") {
        if (n === 0) return z;
        const schon = z.offen;
        const hoch = a.taste === "ArrowUp";
        const aktiv = !schon ? (hoch ? n - 1 : 0) : z.aktiv < 0 ? (hoch ? n - 1 : 0) : (z.aktiv + (hoch ? -1 : 1) + n) % n;
        return { ...z, offen: true, aktiv };
      }
      if (a.taste === "Enter") return z.offen && z.aktiv >= 0 && z.treffer[z.aktiv] ? waehle(z, z.treffer[z.aktiv]!) : z;
      if (a.taste === "Escape") return { ...z, offen: false, aktiv: -1 };
      return z;
    }
  }
}

/** Fragt die Suche erst ab MIN_ZEICHEN Zeichen. `signal` bricht alte Anfragen ab. */
export async function sucheOrte(api: Api, q: string, land: string | undefined, signal: AbortSignal | undefined): Promise<Ort[]> {
  const t = q.trim();
  if (t.length < MIN_ZEICHEN) return [];
  return api<Ort[]>("/api/orte/suche", { query: { q: t, land }, signal });
}
