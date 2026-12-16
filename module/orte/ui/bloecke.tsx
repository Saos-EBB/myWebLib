import { erstelleApi, type Api, type BlockDef } from "@mylib/web";
import { useEffect, useId, useReducer, useRef, type KeyboardEvent } from "react";
import { MIN_ZEICHEN, START, ortText, schritt, sucheOrte, type Ort, type Zustand } from "./combobox";

/**
 * Block `orte.auswahl` für die Block-Registry (f02): Ort wählen, die `ortId` landet in einem versteckten Feld mit dem
 * Namen aus den Daten. So kann jedes Formular (profil, board) einen Ort wählen, ohne `orte` zu importieren.
 * CSS: module/orte/css/orte.css, nur Tokens. `start` ist für Tests und Vorschau (vorbelegter Ort).
 */

export interface AuswahlDaten {
  readonly name: string;
  readonly beschriftung?: string;
  readonly land?: string;
}

export function OrtAuswahl({ daten, api, start }: { daten: AuswahlDaten; api?: Api; start?: Ort | null }) {
  const id = useId();
  const [z, tu] = useReducer(schritt, start ? ({ ...START, text: ortText(start), gewaehlt: start } satisfies Zustand) : START);
  const letzte = useRef<AbortController | null>(null);
  const holen = useRef<Api | null>(null);
  holen.current ??= api ?? erstelleApi();
  useEffect(() => () => letzte.current?.abort(), []);

  function tippen(text: string) {
    tu({ art: "tippen", text });
    letzte.current?.abort();
    const ab = new AbortController();
    letzte.current = ab;
    if (text.trim().length < MIN_ZEICHEN) return;
    sucheOrte(holen.current!, text, daten.land, ab.signal).then(
      (treffer) => { if (!ab.signal.aborted) tu({ art: "treffer", treffer }); },
      () => { if (!ab.signal.aborted) tu({ art: "treffer", treffer: [] }); },
    );
  }
  const taste = (e: KeyboardEvent) => {
    if (["ArrowDown", "ArrowUp", "Escape"].includes(e.key) || (e.key === "Enter" && z.offen)) e.preventDefault();
    tu({ art: "taste", taste: e.key });
  };

  const liste = `${id}-liste`;
  const option = (i: number) => `${id}-o${i}`;
  return (
    <div className="orte-auswahl">
      {daten.beschriftung && <label htmlFor={`${id}-feld`}>{daten.beschriftung}</label>}
      <input
        id={`${id}-feld`} type="text" role="combobox" autoComplete="off" value={z.text}
        aria-expanded={z.offen} aria-controls={liste} aria-autocomplete="list"
        aria-activedescendant={z.offen && z.aktiv >= 0 ? option(z.aktiv) : undefined}
        onChange={(e) => tippen(e.target.value)} onKeyDown={taste}
      />
      <input type="hidden" name={daten.name} value={z.gewaehlt ? String(z.gewaehlt.id) : ""} />
      <ul id={liste} role="listbox" hidden={!z.offen}>
        {z.treffer.map((o, i) => (
          <li key={o.id} id={option(i)} role="option" aria-selected={i === z.aktiv} onMouseDown={(e) => { e.preventDefault(); tu({ art: "waehlen", index: i }); }}>
            {ortText(o)}<span className="orte-land"> · {o.land}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const bloecke: BlockDef<AuswahlDaten>[] = [
  { typ: "orte.auswahl", titel: "Ort wählen", ansicht: ({ daten }) => <OrtAuswahl daten={daten} /> },
];
