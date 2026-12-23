// Herkunft: webLab/web-kit/src/scroll.ts (alte Website (privat) pages/me/scroll.ts; Lenis nur als Schnittstelle, keine Abhängigkeit).
// Zu einem Element scrollen wie die Seite sonst auch: mit Smooth-Scroll-Instanz (z. B. Lenis), sonst ein harter Sprung.
// Die feste Leiste oben (`--bar-h`) bleibt frei. Bei „weniger Bewegung“ oder Config `scroll: false` immer harter Sprung.
import type { BausteinConfig } from "./config";
import { bewegungErlaubt } from "./motion";

export interface SmoothScroll { scrollTo(y: number): void }

let smooth: SmoothScroll | null = null;

/** Smooth-Scroll-Instanz anmelden; `null` meldet sie ab. */
export function meldeSmoothScroll(s: SmoothScroll | null): void {
  smooth = s;
}

type Hoehe = { offsetTop: number; offsetParent: unknown };

/** Zielhöhe: offsetTop statt getBoundingClientRect (ein noch nicht eingeblendetes Panel ist durch sein Reveal-Translate verschoben). */
export function zielHoehe(el: HTMLElement, barH: number): number {
  let y = 0;
  for (let e = el as unknown as Hoehe | null; e; e = e.offsetParent as Hoehe | null) y += e.offsetTop;
  return y - barH - 8;
}

export interface ScrollUmgebung {
  readonly config?: Pick<BausteinConfig, "motion" | "scroll">;
  readonly matchMedia?: (q: string) => { readonly matches: boolean };
  /** Wert der CSS-Variable `--bar-h` (z. B. "64px"). */
  readonly barH?: () => string;
  readonly scrollTo?: (o: ScrollToOptions) => void;
}

export function scrolleZu(el: HTMLElement, { smooth: glatt = true }: { smooth?: boolean } = {}, u: ScrollUmgebung = {}): void {
  const roh = (u.barH ?? (() => getComputedStyle(document.documentElement).getPropertyValue("--bar-h")))();
  const top = zielHoehe(el, parseFloat(roh) || 0);
  const config = u.config ?? {};
  const weich = glatt && smooth && config.scroll !== false && bewegungErlaubt(config, u.matchMedia ?? globalThis.matchMedia?.bind(globalThis));
  if (weich && smooth) smooth.scrollTo(top);
  else (u.scrollTo ?? ((o) => window.scrollTo(o)))({ top, behavior: "auto" });
}
