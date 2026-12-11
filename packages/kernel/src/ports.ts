import type { ModulKontext, ModulManifest } from "./manifest";

/**
 * Ports zwischen Modulen (Entscheidung 2026-12-11, docs/kernel/manifest.md): ein Modul meldet Funktionen in `ports` an,
 * der Kernel reicht sie als `ctx.ports.<anbieter>.<name>(ein)` durch. Kein Import zwischen Modulen; Ein- und Ausgabe
 * laufen durch zod, `fn` läuft mit dem Kontext des Anbieters.
 */

/** Ein Aufruf hat gegen das Schema des Anbieters verstoßen. Die Meldung nennt nur Port und Pfade, nie die Daten. */
export class PortFehler extends Error {
  override name = "PortFehler";
  constructor(readonly anbieter: string, readonly port: string, readonly seite: "eingabe" | "ausgabe", readonly pfade: readonly string[]) {
    super(`Port '${anbieter}.${port}': ${seite} ungültig${pfade.length ? ` (${pfade.join(", ")})` : ""}`);
  }
}

export type PortAufruf = (ein: unknown) => Promise<unknown>;
export type Ports = Readonly<Record<string, Readonly<Record<string, PortAufruf>>>>;

/**
 * Füllt `ziel` (das `ctx.ports` des Nutzers) mit den Anbietern aus `braucht`/`nutzt`, die aktiv sind und Ports haben.
 * Der Kontext des Anbieters wird erst beim Aufruf aufgelöst, damit die Lade-Reihenfolge keine Rolle spielt.
 */
export function fuellePorts(
  ziel: Record<string, Record<string, PortAufruf>>,
  nutzer: ModulManifest,
  aktiv: ReadonlyMap<string, ModulManifest>,
  kontextVon: (name: string) => ModulKontext,
): void {
  for (const anbieterName of new Set([...nutzer.braucht, ...(nutzer.nutzt ?? [])])) {
    const anbieter = aktiv.get(anbieterName);
    if (!anbieter?.ports) continue;
    const aufrufe: Record<string, PortAufruf> = {};
    for (const [name, p] of Object.entries(anbieter.ports)) {
      aufrufe[name] = async (roh) => {
        const ein = p.ein.safeParse(roh);
        if (!ein.success) throw new PortFehler(anbieterName, name, "eingabe", ein.error.issues.map((i) => i.path.join(".") || "(wurzel)"));
        const aus = p.aus.safeParse(await p.fn(ein.data, kontextVon(anbieterName)));
        if (!aus.success) throw new PortFehler(anbieterName, name, "ausgabe", aus.error.issues.map((i) => i.path.join(".") || "(wurzel)"));
        return aus.data;
      };
    }
    ziel[anbieterName] = Object.freeze(aufrufe);
  }
}
