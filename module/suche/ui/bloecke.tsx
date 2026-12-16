import type { BlockDef } from "@mylib/web";
import { SuchFormular } from "./formular";

/** Block `suche.suchfeld` für die Block-Registry (f02). Daten: `{ platzhalter?: string }`. */
function Suchfeld({ daten }: { daten: { platzhalter?: string } }) {
  return <SuchFormular platzhalter={typeof daten?.platzhalter === "string" ? daten.platzhalter.slice(0, 100) : undefined} />;
}

export const bloecke: BlockDef[] = [
  { typ: "suche.suchfeld", titel: "Suchfeld", ansicht: Suchfeld },
];
