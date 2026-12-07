import type { ComponentType } from "react";
import { form, PfadFehler, zerlegePfad, type Teil } from "./pfad.js";

/** Was die Seiten-Datei eines Moduls (`ui.seiten` im Manifest) exportiert: `export const seiten: SeiteDef[]`. */
export interface SeiteDef {
  readonly pfad: string;
  readonly ansicht: ComponentType<SeitenProps>;
}

export interface SeitenProps {
  readonly params: Readonly<Record<string, string>>;
}

export interface Seite extends SeiteDef {
  /** Modul, dem die Seite gehört; `null` für Seiten der App selbst (z. B. `/`). */
  readonly modul: string | null;
  readonly teile: readonly Teil[];
}

/** Ausschnitt aus `GET /api/kernel/ui` (packages/kernel/src/ui.ts). */
export interface UiModul {
  readonly name: string;
  readonly seiten: boolean;
}

export type SeitenQuelle = () => Promise<{ readonly seiten: readonly SeiteDef[] }>;

export interface LadeSeitenOptionen {
  /** Aktive Module laut Kernel. */
  readonly module: readonly UiModul[];
  /** Modul-Name → Lader der Seiten-Datei. Inaktive Module werden nie geladen. */
  readonly quellen: Readonly<Record<string, SeitenQuelle>>;
  /** Seiten der App, die keinem Modul gehören. */
  readonly eigene?: readonly SeiteDef[];
}

/**
 * Routen aus den `ui.seiten` der aktiven Module. Regeln wie im Kernel: Seiten eines Moduls liegen unter
 * `/<modul>`, kein Pfad doppelt. Fehler werden gesammelt; fehlerhafte Seiten fehlen, der Rest läuft.
 */
export async function ladeSeiten(opt: LadeSeitenOptionen): Promise<{ seiten: Seite[]; fehler: string[] }> {
  const fehler: string[] = [];
  const seiten: Seite[] = [];
  const belegt = new Map<string, string>();
  const nimm = (modul: string | null, def: SeiteDef) => {
    const wer = modul === null ? "App" : `Modul '${modul}'`;
    let teile: Teil[];
    try {
      teile = zerlegePfad(def.pfad);
    } catch (e) {
      if (!(e instanceof PfadFehler)) throw e;
      fehler.push(`${wer}: ${e.message}`);
      return;
    }
    if (modul !== null && (teile.length === 0 || !("fest" in teile[0]!) || teile[0].fest !== modul)) {
      fehler.push(`${wer}: Seite ${def.pfad} liegt nicht unter /${modul}`);
      return;
    }
    const f = form(teile);
    const vorher = belegt.get(f);
    if (vorher) {
      fehler.push(`${wer}: Seite ${def.pfad} gibt es schon (${vorher})`);
      return;
    }
    belegt.set(f, wer);
    seiten.push({ ...def, modul, teile });
  };

  for (const def of opt.eigene ?? []) nimm(null, def);
  const geladen = await Promise.all(
    opt.module.filter((m) => m.seiten).map(async (m) => {
      const quelle = opt.quellen[m.name];
      if (!quelle) {
        fehler.push(`Modul '${m.name}': Seiten-Datei fehlt im Build`);
        return null;
      }
      try {
        return { modul: m.name, defs: (await quelle()).seiten };
      } catch (e) {
        fehler.push(`Modul '${m.name}': Seiten-Datei lädt nicht (${(e as Error).message})`);
        return null;
      }
    }),
  );
  for (const g of geladen) if (g) for (const def of g.defs) nimm(g.modul, def);
  return { seiten, fehler };
}

/**
 * `import.meta.glob('/module/* /ui/seiten.tsx')` → Modul-Name → Lader. Der Name kommt aus dem Ordner
 * vor `/ui/`. So kennt der Build alle Seiten-Dateien, geladen werden nur die der aktiven Module.
 */
export function quellenAusGlob(glob: Readonly<Record<string, () => Promise<unknown>>>): Record<string, SeitenQuelle> {
  const quellen: Record<string, SeitenQuelle> = {};
  for (const [datei, lade] of Object.entries(glob)) {
    const name = /\/([a-z][a-z0-9-]*)\/ui\/seiten\.[jt]sx?$/.exec(datei)?.[1];
    if (!name) throw new Error(`Seiten-Datei ${datei}: Modul-Name nicht erkennbar (erwartet …/<modul>/ui/seiten.tsx)`);
    quellen[name] = lade as SeitenQuelle;
  }
  return quellen;
}
