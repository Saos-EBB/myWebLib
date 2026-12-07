/**
 * Vertrag eines Kernel-Moduls. Vorbild: yb-java kernel/.../module/Module.java.
 * Wird mit k02 durch das Manifest (defineModul) ersetzt, hier nur die Metadaten, die der Loader braucht.
 */
export interface ModuleMeta {
  /** ^[a-z][a-z0-9_]{1,30}$: wird Schema, Rolle und Ordnername. */
  readonly name: string;
  /** Ein Satz, was das Modul tut (für den Ablaufplan, k03). */
  readonly describe: string;
  /** Pflicht: müssen aktiv sein und starten vorher. */
  readonly requires?: readonly string[];
  /** Optional: wenn aktiv, starten sie vorher. */
  readonly uses?: readonly string[];
}

export const MODULE_NAME = /^[a-z][a-z0-9_]{1,30}$/;

/** Namen, die Kernel und Postgres selbst brauchen. Dazu alles mit "pg_" (Postgres reserviert es für Rollen und Schemas). */
export const RESERVED_NAMES: ReadonlySet<string> = new Set(["kernel", "public", "information_schema", "postgres", "mylib_migrator", "mylib_kernel"]);

export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.has(name) || name.startsWith("pg_");
}
