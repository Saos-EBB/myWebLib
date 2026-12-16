import { ladeModulRegistry } from "./registry.js";
import { Component, createContext, useContext, type ComponentType, type ReactNode } from "react";

/**
 * Block-Registry (f02 Schritt 2): Module melden Bausteine über `ui.bloecke` an (`<modul>/ui/bloecke.tsx`,
 * `export const bloecke: BlockDef[]`). inhalte/studio speichern Seiten als Liste `{ typ, daten }`; geprüft
 * werden die Daten im Backend (zod je Block-Typ), das Frontend rendert nur.
 */
export interface BlockDef<D = any> {
  /** `<modul>.<name>`, z. B. `inhalte.text`. */
  readonly typ: string;
  /** Name im Editor (studio). */
  readonly titel: string;
  /** `anker` = Anker der Block-Hülle (wird `id`), siehe inhalte. */
  readonly ansicht: ComponentType<{ daten: D; anker?: string }>;
}

export interface BlockInstanz {
  readonly typ: string;
  readonly daten: unknown;
  /** Sprungziel `#anker`, wird dem Renderer übergeben. */
  readonly anker?: string;
}

export type BlockQuelle = () => Promise<{ readonly bloecke: readonly BlockDef[] }>;
export type BlockRegistry = ReadonlyMap<string, BlockDef & { readonly modul: string }>;

/** Lädt die Block-Dateien der aktiven Module mit `bloecke`. Fehler gesammelt, der Rest läuft. */
export function ladeBloecke(opt: {
  readonly module: readonly { readonly name: string; readonly bloecke?: boolean }[];
  readonly quellen: Readonly<Record<string, BlockQuelle>>;
}): Promise<{ registry: BlockRegistry; fehler: string[] }> {
  return ladeModulRegistry<BlockDef>({ was: "Block-Datei", feld: "bloecke", module: opt.module, quellen: opt.quellen, name: (d) => d.typ });
}

class BlockGrenze extends Component<{ typ: string; beiFehler: (typ: string, e: unknown) => void; children: ReactNode }, { kaputt: boolean }> {
  override state = { kaputt: false };
  static getDerivedStateFromError() {
    return { kaputt: true };
  }
  override componentDidCatch(e: unknown) {
    this.props.beiFehler(this.props.typ, e);
  }
  override render() {
    return this.state.kaputt ? null : this.props.children;
  }
}

/**
 * Rendert eine Block-Liste. Unbekannte oder nicht erlaubte Typen und Blöcke, die beim Rendern werfen,
 * fallen weg (mit Meldung); der Rest der Seite bleibt stehen.
 */
export function Bloecke({ liste, registry: eigene, erlaubt, beiProblem = (m) => console.warn(m) }: {
  liste: readonly BlockInstanz[];
  /** Ohne Angabe: aus `<BlockRegistryProvider>`. */
  registry?: BlockRegistry;
  /** Block-Typen, die der Mandant nutzen darf (inhalte-Config). Ohne Angabe: alle registrierten. */
  erlaubt?: readonly string[];
  beiProblem?: (meldung: string) => void;
}) {
  const ausKontext = useContext(RegistryKontext);
  const registry = eigene ?? ausKontext;
  return (
    <>
      {liste.map((b, i) => {
        const def = registry.get(b.typ);
        if (!def || (erlaubt && !erlaubt.includes(b.typ))) {
          beiProblem(`Block ${i}: Typ '${b.typ}' ${def ? "nicht erlaubt" : "unbekannt"}`);
          return null;
        }
        const A = def.ansicht;
        return (
          <BlockGrenze key={i} typ={b.typ} beiFehler={(t, e) => beiProblem(`Block ${i}: '${t}' wirft (${(e as Error)?.message ?? e})`)}>
            <A daten={b.daten} anker={b.anker} />
          </BlockGrenze>
        );
      })}
    </>
  );
}

const RegistryKontext = createContext<BlockRegistry>(new Map());

/** Die App stellt die Registry bereit; Module (z. B. inhalte) lesen sie, ohne andere Module zu importieren. */
export function BlockRegistryProvider({ registry, children }: { registry: BlockRegistry; children: ReactNode }) {
  return <RegistryKontext.Provider value={registry}>{children}</RegistryKontext.Provider>;
}

export const useBlockRegistry = (): BlockRegistry => useContext(RegistryKontext);
