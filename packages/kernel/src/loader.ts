import { MODULE_NAME, RESERVED_NAMES, type ModuleMeta } from "./module";

export class ModuleError extends Error {
  override name = "ModuleError";
}

/** Grund, warum ein Modul an seiner Stelle startet (für den Ablaufplan). */
export interface Resolved<M extends ModuleMeta> {
  readonly module: M;
  /** Aktive Module, auf die es wartet: requires plus aktive uses. */
  readonly after: readonly string[];
}

/**
 * Wählt aus allen gefundenen Modulen die aktiven aus und sortiert sie so, dass jedes nach seinen
 * requires und aktiven uses startet. Gleichstand alphabetisch, damit die Reihenfolge nie zufällig ist.
 * Vorbild: yb-java ModuleLoader.java (Kahn mit TreeSet).
 *
 * Fehler: ungültiger oder reservierter Name, doppelter Name, aktives Modul nicht gefunden,
 * unbekannter Name in requires/uses, requires nicht aktiv, Selbstbezug, Zyklus.
 */
export function resolve<M extends ModuleMeta>(active: readonly string[], found: readonly M[]): Resolved<M>[] {
  const byName = new Map<string, M>();
  for (const m of found) {
    if (!MODULE_NAME.test(m.name)) throw new ModuleError(`Modulname '${m.name}' ungültig (erlaubt: ${MODULE_NAME.source})`);
    if (RESERVED_NAMES.has(m.name)) throw new ModuleError(`Modulname '${m.name}' ist reserviert`);
    if (byName.has(m.name)) throw new ModuleError(`Modul '${m.name}' doppelt gefunden`);
    if (!m.describe || !m.describe.trim()) throw new ModuleError(`Modul '${m.name}': describe fehlt`);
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
    for (const r of [...(m.requires ?? [])].sort()) {
      if (r === name) throw new ModuleError(`Modul '${name}' verlangt sich selbst`);
      if (!byName.has(r)) throw new ModuleError(`Modul '${name}' verlangt unbekanntes Modul '${r}'`);
      if (!activeSet.has(r)) throw new ModuleError(`Modul '${name}' verlangt '${r}', das ist nicht aktiv`);
      after.add(r);
    }
    for (const u of [...(m.uses ?? [])].sort()) {
      if (u === name) throw new ModuleError(`Modul '${name}' nutzt sich selbst`);
      if (!byName.has(u)) throw new ModuleError(`Modul '${name}' nutzt unbekanntes Modul '${u}'`);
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
