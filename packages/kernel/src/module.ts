/**
 * Kopf eines Moduls: was der Loader für die Startreihenfolge braucht. Das volle Manifest steht in manifest.ts
 * (Handoff k02, docs/kernel/manifest.md). Vorbild für die Reihenfolge: yb-java kernel/.../module/Module.java.
 */
export interface ModulKopf {
  /** ^[a-z][a-z0-9-]{1,30}$, z. B. `mail-eingang`. Schema und DB-Rolle: `schemaName(name)`. */
  readonly name: string;
  /** Ein Satz, was das Modul tut (für den Ablaufplan, k03). */
  readonly zweck: string;
  /** Pflicht: müssen aktiv sein und starten vorher. */
  readonly braucht?: readonly string[];
  /** Optional: wenn aktiv, starten sie vorher. */
  readonly nutzt?: readonly string[];
}

/** Bindestrich statt Unterstrich, damit `web-kit` und `web_kit` nicht beide auf Schema `web_kit` fallen. */
export const MODULE_NAME = /^[a-z][a-z0-9-]{1,30}$/;

/** Namen, die Kernel und Postgres selbst brauchen. Dazu alles, was mit "kernel" oder "pg-" beginnt (Schemas kernel_*, pg_*). */
export const RESERVED_NAMES: ReadonlySet<string> = new Set(["kernel", "public", "information_schema", "postgres"]);

export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.has(name) || name.startsWith("kernel") || name.startsWith("pg-");
}

/** Schema- und Rollenname in Postgres: `mail-eingang` → `mail_eingang`. */
export function schemaName(name: string): string {
  return name.replace(/-/g, "_");
}

export function pruefeName(name: string): string | undefined {
  if (!MODULE_NAME.test(name)) return `Modulname '${name}' ungültig (erlaubt: ${MODULE_NAME.source})`;
  if (isReservedName(name)) return `Modulname '${name}' ist reserviert`;
  return undefined;
}
