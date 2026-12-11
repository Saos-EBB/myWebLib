import type { ModulBedarf, ModulManifest, ModulStatus } from "./manifest";

/** A1: Eintrag im Modul-Katalog (`katalog.json`). */
export interface KatalogEintrag {
  readonly id: string;
  readonly name: string;
  readonly beschreibung: string;
  readonly abhaengigkeiten: readonly string[];
  readonly status: ModulStatus;
  readonly bedarf: ModulBedarf;
}

/** Baut den Katalog aus den Manifesten, sortiert nach id. Fehlt `status` oder `bedarf`, wirft es mit dem Modulnamen. */
export function baueKatalog(manifeste: readonly ModulManifest[]): KatalogEintrag[] {
  return manifeste.map((m) => {
    if (m.status === undefined) throw new Error(`Modul '${m.name}': status fehlt im Manifest`);
    if (m.bedarf === undefined) throw new Error(`Modul '${m.name}': bedarf fehlt im Manifest`);
    return { id: m.name, name: m.name, beschreibung: m.zweck, abhaengigkeiten: [...m.braucht], status: m.status, bedarf: m.bedarf };
  }).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
