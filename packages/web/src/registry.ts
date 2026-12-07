/** Gemeinsamer Lader für Block- und Layout-Dateien: nur aktive Module, Name `<modul>.<name>`, nichts doppelt. */
const NAME = /^([a-z][a-z0-9-]*)\.([a-z][a-z0-9-]*)$/;

export async function ladeModulRegistry<D>(opt: {
  /** z. B. "Block-Datei", "Layout-Datei" */
  readonly was: string;
  readonly feld: "bloecke" | "layouts";
  readonly module: readonly { readonly name: string; readonly bloecke?: boolean; readonly layouts?: boolean }[];
  readonly quellen: Readonly<Record<string, () => Promise<Record<string, unknown>>>>;
  readonly name: (d: D) => string;
}): Promise<{ registry: Map<string, D & { readonly modul: string }>; fehler: string[] }> {
  const fehler: string[] = [];
  const registry = new Map<string, D & { modul: string }>();
  const art = opt.was.replace(/-Datei$/, "");
  const geladen = await Promise.all(
    opt.module.filter((m) => m[opt.feld]).map(async (m) => {
      const q = opt.quellen[m.name];
      if (!q) {
        fehler.push(`Modul '${m.name}': ${opt.was} fehlt im Build`);
        return null;
      }
      try {
        return { modul: m.name, defs: (await q())[opt.feld] as readonly D[] };
      } catch (e) {
        fehler.push(`Modul '${m.name}': ${opt.was} lädt nicht (${(e as Error).message})`);
        return null;
      }
    }),
  );
  for (const g of geladen) {
    if (!g) continue;
    for (const def of g.defs ?? []) {
      const n = opt.name(def);
      const t = NAME.exec(n);
      if (!t) fehler.push(`Modul '${g.modul}': ${art}-Typ '${n}' ungültig (erwartet <modul>.<name>)`);
      else if (t[1] !== g.modul) fehler.push(`Modul '${g.modul}': ${art}-Typ '${n}' gehört nicht zum Modul`);
      else if (registry.has(n)) fehler.push(`Modul '${g.modul}': ${art}-Typ '${n}' doppelt`);
      else registry.set(n, { ...def, modul: g.modul });
    }
  }
  return { registry, fehler };
}
