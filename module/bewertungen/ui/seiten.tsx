import type { SeiteDef, SeitenProps } from "@mylib/web";
import { BewertungenBlock } from "./bewertungen";

/** Das Bestell-Token aus dem Gast-Link (`?token=`): füllt das Formularfeld vor, gesendet wird es im Body. */
export function tokenAusUrl(suche: string): string {
  return new URLSearchParams(suche).get("token") ?? "";
}

/** Seite `/bewertungen/:produktId`: derselbe Block wie auf der Produktseite. */
export function BewertungenSeite({ params }: SeitenProps) {
  const suche = typeof window === "undefined" ? "" : window.location.search;
  return (
    <main className="bewertungen-seite">
      <BewertungenBlock daten={{ produktId: params.produktId ?? "" }} tokenStart={tokenAusUrl(suche)} />
    </main>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/bewertungen/:produktId", oeffentlich: true, ansicht: BewertungenSeite },
];
