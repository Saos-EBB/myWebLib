// Herkunft: webLab/web-kit/src/motion.ts und reveal.ts (alte Website (privat) pages/me/motion.ts, reveal.ts).
// Anders als dort ohne Modul-Zustand beim Import (kein matchMedia auf dem Server): alles über `umgebung`, testbar.
// Ein Scroll-Reveal für die ganze Seite: jedes Element bekommt `is-in`, sobald `schwelle` davon sichtbar ist,
// danach wird es nicht mehr beobachtet. Der versteckte Startzustand steht im CSS (css/web-kit.css) unter `.reveal-on`;
// die Klasse setzt erst dieses Skript. Ohne JS, ohne IntersectionObserver oder bei „weniger Bewegung“ bleibt nie etwas versteckt.
import type { BausteinConfig } from "./config";

type Mm = (q: string) => { readonly matches: boolean };

/** `motion` an in der Config und der Besucher hat nicht „weniger Bewegung“ eingestellt. Ohne matchMedia (Server): nein. */
export function bewegungErlaubt(config: Pick<BausteinConfig, "motion">, matchMedia: Mm | undefined = globalThis.matchMedia?.bind(globalThis)): boolean {
  if (config.motion === false || !matchMedia) return false;
  return !matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface RevealUmgebung {
  readonly config?: Pick<BausteinConfig, "motion">;
  readonly matchMedia?: Mm;
  readonly IntersectionObserver?: typeof IntersectionObserver;
  readonly wurzel?: Element;
}

export function reveal(elemente: Iterable<Element>, { schwelle = 0.3 }: { schwelle?: number } = {}, u: RevealUmgebung = {}): void {
  if (!bewegungErlaubt(u.config ?? {}, u.matchMedia)) return;
  const IO = "IntersectionObserver" in u ? u.IntersectionObserver : globalThis.IntersectionObserver;
  const wurzel = u.wurzel ?? globalThis.document?.documentElement;
  if (!IO || !wurzel) return;
  wurzel.classList.add("reveal-on");
  const io = new IO(
    (eintraege) => {
      for (const e of eintraege) {
        if (!e.isIntersecting) continue;
        e.target.classList.add("is-in");
        io.unobserve(e.target);
      }
    },
    { threshold: schwelle },
  );
  for (const el of elemente) io.observe(el);
}
