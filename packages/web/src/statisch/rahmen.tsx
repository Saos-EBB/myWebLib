import { BlockRegistryProvider, Bloecke, type BlockDef, type BlockInstanz, type BlockRegistry } from "../bloecke.js";
import { StandardLayout, type FussDaten, type KopfDaten } from "../layouts.js";
import { Navigation, type NavEintrag } from "../navigation.js";

/**
 * Gemeinsamer Baum von Server (HTML beim Export) und Browser (hydrateRoot): dieselben Blöcke, derselbe Rahmen.
 * Kein Router (Static Export hat nur Dateien): Navigation sind einfache Links.
 */
export interface SeitenDaten {
  readonly pfad: string;
  readonly titel: string;
  readonly beschreibung: string;
  readonly bloecke: readonly BlockInstanz[];
}

export interface RahmenDaten {
  readonly name: string;
  readonly logo?: string;
  readonly fusszeile?: string;
  readonly navigation: readonly NavEintrag[];
  /** Links in der Fußzeile (Impressum, Datenschutz). */
  readonly rechtslinks: readonly NavEintrag[];
  /** Erlaubte Block-Typen (inhalte-Config `bloecke`). */
  readonly erlaubt?: readonly string[];
}

export interface ModulBloecke {
  readonly name: string;
  readonly bloecke: readonly BlockDef[];
}

/** Registry aus den `ui.bloecke`-Dateien der aktiven Module (Typ `<modul>.<name>`, sonst Fehler). */
export function baueRegistry(module: readonly ModulBloecke[]): BlockRegistry {
  const r = new Map<string, BlockDef & { modul: string }>();
  for (const m of module) {
    for (const d of m.bloecke) {
      if (!d.typ.startsWith(`${m.name}.`)) throw new Error(`Modul '${m.name}': Block-Typ '${d.typ}' gehört nicht zum Modul`);
      if (r.has(d.typ)) throw new Error(`Block-Typ '${d.typ}' doppelt`);
      r.set(d.typ, { ...d, modul: m.name });
    }
  }
  return r;
}

export function Seitenrahmen({ seite, rahmen, registry, beiProblem }: {
  seite: SeitenDaten; rahmen: RahmenDaten; registry: BlockRegistry; beiProblem?: (meldung: string) => void;
}) {
  const kopf: KopfDaten = { name: rahmen.name, ...(rahmen.logo ? { logo: rahmen.logo } : {}) };
  const fuss: FussDaten = { ...(rahmen.fusszeile ? { text: rahmen.fusszeile } : {}), links: rahmen.rechtslinks };
  return (
    <BlockRegistryProvider registry={registry}>
      <StandardLayout
        kopf={kopf} fuss={fuss}
        navigation={rahmen.navigation.length > 0 ? <Navigation eintraege={rahmen.navigation} label="Abschnitte" /> : null}
      >
        <Bloecke liste={seite.bloecke} registry={registry} {...(rahmen.erlaubt ? { erlaubt: rahmen.erlaubt } : {})} {...(beiProblem ? { beiProblem } : {})} />
      </StandardLayout>
    </BlockRegistryProvider>
  );
}
