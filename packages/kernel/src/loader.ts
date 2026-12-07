import { pruefeName, type ModulKopf } from "./module";

export class ModuleError extends Error {
  override name = "ModuleError";
}

/** Grund, warum ein Modul an seiner Stelle startet (für den Ablaufplan). */
export interface Resolved<M extends ModulKopf> {
  readonly module: M;
  /** Aktive Module, auf die es wartet: braucht plus aktive nutzt. */
  readonly after: readonly string[];
}

/**
 * Wählt aus allen gefundenen Modulen die aktiven aus und sortiert sie so, dass jedes nach seinen
 * braucht und aktiven nutzt startet. Gleichstand alphabetisch, damit die Reihenfolge nie zufällig ist.
 * Vorbild: yb-java ModuleLoader.java (Kahn mit TreeSet).
 *
 * Fehler: ungültiger oder reservierter Name, doppelter Name, aktives Modul nicht gefunden,
 * unbekannter Name in braucht, ungültiger Name in nutzt, braucht nicht aktiv, Selbstbezug, Zyklus.
 * Unbekannte Module in nutzt zählen als nicht aktiv.
 */
export function resolve<M extends ModulKopf>(active: readonly string[], found: readonly M[]): Resolved<M>[] {
  const byName = new Map<string, M>();
  for (const m of found) {
    const fehler = pruefeName(m.name);
    if (fehler) throw new ModuleError(fehler);
    if (byName.has(m.name)) throw new ModuleError(`Modul '${m.name}' doppelt gefunden`);
    if (!m.zweck || !m.zweck.trim()) throw new ModuleError(`Modul '${m.name}': zweck fehlt`);
    byName.set(m.name, m);
  }

  const activeSet = new Set<string>();
  for (const name of active) {
    if (activeSet.has(name)) throw new ModuleError(`Modul '${name}' steht doppelt in der Modulliste`);
    if (!byName.has(name)) throw new ModuleError(`Modul '${name}' ist aktiviert, aber nicht vorhanden`);
    activeSet.add(name);
  }

  const deps = new Map<string, Set<string>>();
  for (const name of [...activeSet].sort()) {
    const m = byName.get(name)!;
    const after = new Set<string>();
    for (const r of [...(m.braucht ?? [])].sort()) {
      if (r === name) throw new ModuleError(`Modul '${name}' braucht sich selbst`);
      if (!byName.has(r)) throw new ModuleError(`Modul '${name}' braucht unbekanntes Modul '${r}'`);
      if (!activeSet.has(r)) throw new ModuleError(`Modul '${name}' braucht '${r}', das ist nicht aktiv`);
      after.add(r);
    }
    for (const u of [...(m.nutzt ?? [])].sort()) {
      if (u === name) throw new ModuleError(`Modul '${name}' nutzt sich selbst`);
      // Unbekannt = nicht aktiv: nutzt ist optional, ein Modul kann den Partner nicht mitliefern (kein Import).
      // Der Ablaufplan listet fehlende nutzt-Partner. Nur der Name muss gültig sein (Tippfehler wie 'Medien').
      const fehler = pruefeName(u);
      if (fehler) throw new ModuleError(`Modul '${name}' nutzt ungültigen Namen: ${fehler}`);
      if (activeSet.has(u)) after.add(u);
    }
    deps.set(name, after);
  }

  const order: Resolved<M>[] = [];
  const waiting = new Map([...deps].map(([k, v]) => [k, new Set(v)]));
  while (waiting.size > 0) {
    const ready = [...waiting].filter(([, d]) => d.size === 0).map(([k]) => k).sort();
    if (ready.length === 0) throw new ModuleError(`Zyklus zwischen Modulen: ${cycleMembers(waiting).join(", ")}`);
    const next = ready[0];
    waiting.delete(next);
    for (const d of waiting.values()) d.delete(next);
    order.push({ module: byName.get(next)!, after: [...deps.get(next)!].sort() });
  }
  return order;
}

/** Nur die Module, die wirklich im Kreis liegen, nicht die, die bloß dahinter warten. */
function cycleMembers(waiting: Map<string, Set<string>>): string[] {
  const inCycle: string[] = [];
  for (const start of waiting.keys()) {
    const seen = new Set<string>();
    const stack = [...waiting.get(start)!];
    while (stack.length > 0) {
      const n = stack.pop()!;
      if (n === start) { inCycle.push(start); break; }
      if (seen.has(n) || !waiting.has(n)) continue;
      seen.add(n);
      stack.push(...waiting.get(n)!);
    }
  }
  return inCycle.sort();
}
