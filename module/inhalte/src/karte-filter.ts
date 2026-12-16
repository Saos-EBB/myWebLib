/**
 * Filter der Speisekarte (Block `inhalte.speisekarte`, `filter: true`). Reine Funktion, damit sie ohne Browser testbar ist.
 * Herkunft: skeletons/s2-product/web/src/menu.ts (S1-Pizzeria): Kategorie (eine), Merkmale (alle gewählten müssen passen),
 * „ohne Allergen“ (keines der gewählten darf vorkommen).
 * Gerichte ohne Allergen-Angabe gelten als unbekannt und fallen beim Allergen-Filter weg (der sichere Fall).
 */
export interface KartenGericht { readonly tags?: readonly string[]; readonly allergene?: readonly string[] }
export interface KartenKategorie { readonly gerichte: readonly KartenGericht[] }

export interface KartenAuswahl {
  /** Index der Kategorie, `null`/fehlt = alle. */
  readonly kategorie?: number | null;
  readonly merkmale: readonly string[];
  readonly ohneAllergene: readonly string[];
}

export interface KartenTreffer {
  /** Nur Kategorien mit mindestens einem Treffer, `gerichte` = Indizes in der Kategorie. */
  readonly kategorien: readonly { readonly kategorie: number; readonly gerichte: readonly number[] }[];
  readonly anzahl: number;
  readonly gesamt: number;
}

export function filtereKarte(kategorien: readonly KartenKategorie[], auswahl: KartenAuswahl): KartenTreffer {
  const raus: { kategorie: number; gerichte: number[] }[] = [];
  let anzahl = 0;
  let gesamt = 0;
  kategorien.forEach((k, i) => {
    const gerichte: number[] = [];
    k.gerichte.forEach((g, j) => {
      gesamt++;
      const ok = (auswahl.kategorie == null || auswahl.kategorie === i)
        && auswahl.merkmale.every((m) => g.tags?.includes(m))
        && (auswahl.ohneAllergene.length === 0 || (g.allergene !== undefined && !g.allergene.some((a) => auswahl.ohneAllergene.includes(a))));
      if (ok) gerichte.push(j);
    });
    anzahl += gerichte.length;
    if (gerichte.length) raus.push({ kategorie: i, gerichte });
  });
  return { kategorien: raus, anzahl, gesamt };
}
