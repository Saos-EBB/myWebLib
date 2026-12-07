/**
 * Pfade wie im Kernel-Router (packages/kernel/src/http/router.ts): feste Segmente aus a-z0-9._-
 * und `:name`, keine Regex. Feste Segmente gewinnen gegen Parameter.
 */
const SEGMENT = /^[a-z0-9][a-z0-9._-]*$/;
const PARAM = /^:[a-z][a-zA-Z0-9]*$/;

export type Teil = { readonly fest: string } | { readonly param: string };

export class PfadFehler extends Error {
  override name = "PfadFehler";
}

export function zerlegePfad(pfad: string): Teil[] {
  if (!pfad.startsWith("/")) throw new PfadFehler(`Pfad '${pfad}' beginnt nicht mit /`);
  if (pfad === "/") return [];
  if (pfad.endsWith("/")) throw new PfadFehler(`Pfad '${pfad}' endet mit /`);
  const namen = new Set<string>();
  return pfad.slice(1).split("/").map((t) => {
    if (PARAM.test(t)) {
      const name = t.slice(1);
      if (namen.has(name)) throw new PfadFehler(`Pfad '${pfad}': Parameter '${name}' doppelt`);
      namen.add(name);
      return { param: name };
    }
    if (!SEGMENT.test(t)) throw new PfadFehler(`Pfad '${pfad}': Segment '${t}' ungültig`);
    return { fest: t };
  });
}

/** Gleiche Form (Parameter-Namen egal) = gleicher Pfad. */
export function form(teile: readonly Teil[]): string {
  return "/" + teile.map((t) => ("fest" in t ? t.fest : ":")).join("/");
}

/** Treffer mit Parametern oder null. `rang` vergleicht zwei Treffer: feste Segmente zuerst. */
export function vergleiche(teile: readonly Teil[], pfadname: string): { params: Record<string, string>; rang: string } | null {
  const ist = pfadname === "/" ? [] : pfadname.replace(/\/+$/, "").slice(1).split("/");
  if (ist.length !== teile.length) return null;
  const params: Record<string, string> = {};
  let rang = "";
  for (let i = 0; i < teile.length; i++) {
    const t = teile[i]!;
    if ("fest" in t) {
      if (ist[i] !== t.fest) return null;
      rang += "0";
    } else {
      let wert: string;
      try {
        wert = decodeURIComponent(ist[i]!);
      } catch {
        return null;
      }
      if (wert === "") return null;
      params[t.param] = wert;
      rang += "1";
    }
  }
  return { params, rang };
}
