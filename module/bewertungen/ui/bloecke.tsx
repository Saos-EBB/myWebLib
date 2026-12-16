import type { BlockDef } from "@mylib/web";
import { BewertungenBlock, type BlockDaten } from "./bewertungen";

/** Block `bewertungen.produkt` für die Block-Registry (f02): Schnitt, Liste und Formular zu einem Produkt. */
export const bloecke: BlockDef<BlockDaten>[] = [
  { typ: "bewertungen.produkt", titel: "Produktbewertungen", ansicht: ({ daten }) => <BewertungenBlock daten={daten} /> },
];
