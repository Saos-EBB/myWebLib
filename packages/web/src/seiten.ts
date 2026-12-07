import type { ComponentType } from "react";
import { form, PfadFehler, zerlegePfad, type Teil } from "./pfad.js";

/** Was die Seiten-Datei eines Moduls (`ui.seiten` im Manifest) exportiert: `export const seiten: SeiteDef[]`. */
export type SeiteDef = {
  readonly pfad: string;
  readonly ansicht: ComponentType<SeitenProps>;
} & Zugriff;

/**
 * Wer die Seite sehen darf, wie bei den API-Routen genau eine Angabe: ein Recht des Moduls
 * (`<modul>.<aktion>`), nur angemeldet oder öffentlich. Nur Anzeige: geschützt sind die Daten im Backend.
 */
export type Zugriff =
  | { readonly recht: string; readonly angemeldet?: never; readonly oeffentlich?: never }
  | { readonly angemeldet: true; readonly recht?: never; readonly oeffentlich?: never }
  | { readonly oeffentlich: true; readonly recht?: never; readonly angemeldet?: never };

export interface SeitenProps {
  readonly params: Readonly<Record<string, string>>;
}

/** Admin-Seite eines Moduls (`ui.admin` im Manifest): `export const admin: AdminSeiteDef[]`. Immer mit Recht. */
export interface AdminSeiteDef {
  readonly pfad: string;
  /** Eintrag im Admin-Menü (nur bei Pfaden ohne Parameter). */
  readonly titel: string;
  readonly recht: string;
  readonly ansicht: ComponentType<SeitenProps>;
}

/** Eintrag im Admin-Menü. */
export interface AdminEintrag {
  readonly modul: string;
  readonly titel: string;
  readonly pfad: string;
  readonly recht: string;
}

export type Seite = SeiteDef & {
  /** Modul, dem die Seite gehört; `null` für Seiten der App selbst (z. B. `/`). */
  readonly modul: string | null;
  readonly teile: readonly Teil[];
};

/** Ausschnitt aus `GET /api/kernel/ui` (packages/kernel/src/ui.ts). */
export interface UiModul {
  readonly name: string;
  readonly seiten: boolean;
  readonly admin?: boolean;
}

export type SeitenQuelle = () => Promise<{ readonly seiten: readonly SeiteDef[] }>;
export type AdminQuelle = () => Promise<{ readonly admin: readonly AdminSeiteDef[] }>;

export interface LadeSeitenOptionen {
  /** Aktive Module laut Kernel. */
  readonly module: readonly UiModul[];
  /** Modul-Name → Lader der Seiten-Datei. Inaktive Module werden nie geladen. */
  readonly quellen: Readonly<Record<string, SeitenQuelle>>;
  /** Seiten der App, die keinem Modul gehören. */
  readonly eigene?: readonly SeiteDef[];
  /** Modul-Name → Lader der Admin-Datei (`ui.admin`). Nur für aktive Module mit `admin`. */
  readonly adminQuellen?: Readonly<Record<string, AdminQuelle>>;
  /** Admin-Seiten, die immer da sind, z. B. `kernelAdmin` (Modul-Name → Seiten). */
  readonly festeAdmin?: Readonly<Record<string, readonly AdminSeiteDef[]>>;
}

/**
 * Routen aus den `ui.seiten` der aktiven Module. Regeln wie im Kernel: Seiten eines Moduls liegen unter
 * `/<modul>`, kein Pfad doppelt. Fehler werden gesammelt; fehlerhafte Seiten fehlen, der Rest läuft.
 */
export async function ladeSeiten(opt: LadeSeitenOptionen): Promise<{ seiten: Seite[]; admin: AdminEintrag[]; fehler: string[] }> {
  const fehler: string[] = [];
  const seiten: Seite[] = [];
  const admin: AdminEintrag[] = [];
  const belegt = new Map<string, string>();
  const nimm = (modul: string | null, def: SeiteDef, bereich: "seite" | "admin" = "seite"): boolean => {
    const wer = modul === null ? "App" : `Modul '${modul}'`;
    let teile: Teil[];
    try {
      teile = zerlegePfad(def.pfad);
    } catch (e) {
      if (!(e instanceof PfadFehler)) throw e;
      fehler.push(`${wer}: ${e.message}`);
      return false;
    }
    const praefix = bereich === "admin" ? ["admin", modul] : [modul];
    if (modul !== null && (teile.length < praefix.length || praefix.some((p, i) => !("fest" in teile[i]!) || (teile[i] as { fest: string }).fest !== p))) {
      fehler.push(`${wer}: Seite ${def.pfad} liegt nicht unter /${praefix.join("/")}`);
      return false;
    }
    const angaben = [def.recht !== undefined, def.angemeldet === true, def.oeffentlich === true].filter(Boolean).length;
    if (angaben !== 1) {
      fehler.push(`${wer}: Seite ${def.pfad} braucht genau eins von recht, angemeldet, oeffentlich`);
      return false;
    }
    if (modul !== null && def.recht !== undefined && !def.recht.startsWith(`${modul}.`)) {
      fehler.push(`${wer}: Seite ${def.pfad} nutzt fremdes Recht '${def.recht}'`);
      return false;
    }
    const f = form(teile);
    const vorher = belegt.get(f);
    if (vorher) {
      fehler.push(`${wer}: Seite ${def.pfad} gibt es schon (${vorher})`);
      return false;
    }
    belegt.set(f, wer);
    seiten.push({ ...def, modul, teile });
    return true;
  };
  const nimmAdmin = (modul: string, def: AdminSeiteDef) => {
    if (typeof def.recht !== "string") {
      fehler.push(`Modul '${modul}': Admin-Seite ${def.pfad} braucht ein Recht`);
      return;
    }
    const { titel, ...rest } = def;
    if (nimm(modul, rest, "admin") && !def.pfad.includes("/:")) admin.push({ modul, titel, pfad: def.pfad, recht: def.recht });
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

  for (const [modul, defs] of Object.entries(opt.festeAdmin ?? {})) for (const def of defs) nimmAdmin(modul, def);
  const adminGeladen = await Promise.all(
    opt.module.filter((m) => m.admin).map(async (m) => {
      const quelle = opt.adminQuellen?.[m.name];
      if (!quelle) {
        fehler.push(`Modul '${m.name}': Admin-Datei fehlt im Build`);
        return null;
      }
      try {
        return { modul: m.name, defs: (await quelle()).admin };
      } catch (e) {
        fehler.push(`Modul '${m.name}': Admin-Datei lädt nicht (${(e as Error).message})`);
        return null;
      }
    }),
  );
  for (const g of adminGeladen) if (g) for (const def of g.defs) nimmAdmin(g.modul, def);
  return { seiten, admin, fehler };
}

/**
 * `import.meta.glob('/module/* /ui/seiten.tsx')` → Modul-Name → Lader. Der Name kommt aus dem Ordner
 * vor `/ui/`. So kennt der Build alle Seiten-Dateien, geladen werden nur die der aktiven Module.
 */
export function quellenAusGlob<Q = SeitenQuelle>(glob: Readonly<Record<string, () => Promise<unknown>>>, datei: "seiten" | "admin" | "bloecke" | "layouts" = "seiten"): Record<string, Q> {
  const quellen: Record<string, Q> = {};
  const muster = new RegExp(`/([a-z][a-z0-9-]*)/ui/${datei}\\.[jt]sx?$`);
  for (const [pfad, lade] of Object.entries(glob)) {
    const name = muster.exec(pfad)?.[1];
    if (!name) throw new Error(`Datei ${pfad}: Modul-Name nicht erkennbar (erwartet …/<modul>/ui/${datei}.tsx)`);
    quellen[name] = lade as Q;
  }
  return quellen;
}
