import type { Route } from "./http/router";
import type { Nutzer } from "./http/host";
import type { ModulManifest } from "./manifest";

/**
 * f01: was das Frontend über die aktiven Module wissen muss. Welche Seiten-Dateien es gibt, weiß der
 * Build (Vite); welche davon aktiv sind und was der Nutzer sehen darf, sagt diese Route.
 */
export interface UiModul {
  readonly name: string;
  readonly seiten: boolean;
  readonly admin: boolean;
  readonly bloecke: boolean;
  readonly layouts: boolean;
}

export interface UiNavigation {
  readonly modul: string;
  readonly label: string;
  readonly pfad: string;
  readonly recht?: string;
}

export interface UiAntwort {
  /** Aktive Module in Startreihenfolge. */
  readonly module: readonly UiModul[];
  /** Nur Einträge, für die der Nutzer das Recht hat (ohne Recht: für alle). */
  readonly navigation: readonly UiNavigation[];
  readonly angemeldet: boolean;
  /** Rechte des Nutzers, für Wächter und Admin-Shell. Nur Anzeige: geprüft wird im Backend. */
  readonly rechte: readonly string[];
}

export function erstelleUi(manifeste: readonly ModulManifest<any>[], nutzer: Nutzer | null): UiAntwort {
  const darf = (recht?: string) => recht === undefined || (nutzer?.rechte.has(recht) ?? false);
  return {
    module: manifeste.map((m) => ({
      name: m.name,
      seiten: m.ui.seiten !== undefined,
      admin: m.ui.admin !== undefined,
      bloecke: m.ui.bloecke !== undefined,
      layouts: m.ui.layouts !== undefined,
    })),
    navigation: manifeste.flatMap((m) =>
      (m.ui.navigation ?? []).filter((n) => darf(n.recht)).map((n) => ({ modul: m.name, ...n })),
    ),
    angemeldet: nutzer !== null,
    rechte: nutzer ? [...nutzer.rechte].sort() : [],
  };
}

export function uiRoute(manifeste: readonly ModulManifest<any>[]): Route {
  return { methode: "GET", pfad: "/api/kernel/ui", oeffentlich: true, handler: (a) => erstelleUi(manifeste, a.nutzer) };
}
