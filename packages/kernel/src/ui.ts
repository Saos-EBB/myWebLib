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
  /** f02: Layout aus tenant.json (`<modul>.<name>`), sonst fehlt das Feld und das Frontend nimmt sein Standard-Layout. */
  readonly layout?: string;
  /** Offene Registrierung an (Config `konto.registrierung`): das Frontend zeigt dann die Seite „Registrieren“. */
  readonly registrierung?: boolean;
}

const LAYOUT = /^([a-z][a-z0-9-]*)\.([a-z][a-z0-9-]*)$/;

/** tenant.json `layout`: optional, `<modul>.<name>`, Modul aktiv und mit `ui.layouts`. Den Namen selbst prüft das Frontend. */
export function pruefeLayout(layout: unknown, manifeste: readonly ModulManifest<any>[]): string[] {
  if (layout === undefined) return [];
  const t = typeof layout === "string" ? LAYOUT.exec(layout) : null;
  if (!t) return [`tenant.json layout: '${String(layout)}' ist kein <modul>.<name>`];
  const m = manifeste.find((x) => x.name === t[1]);
  if (!m) return [`tenant.json layout: Modul '${t[1]}' ist nicht aktiv`];
  if (m.ui.layouts === undefined) return [`tenant.json layout: Modul '${t[1]}' meldet keine Layouts an (ui.layouts)`];
  return [];
}

export function erstelleUi(manifeste: readonly ModulManifest<any>[], nutzer: Nutzer | null, layout?: string, registrierung?: boolean): UiAntwort {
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
    ...(layout ? { layout } : {}),
    ...(registrierung ? { registrierung } : {}),
  };
}

export function uiRoute(manifeste: readonly ModulManifest<any>[], layout?: string, registrierung?: boolean): Route {
  return { methode: "GET", pfad: "/api/kernel/ui", oeffentlich: true, handler: (a) => erstelleUi(manifeste, a.nutzer, layout, registrierung) };
}
