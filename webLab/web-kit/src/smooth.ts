// Herkunft: alte Website (privat) pages/lessAdhd/main.ts (Lenis im gsap.ticker, Startup-Gate),
// kev-active pages/adhdActivated/aggressive-intro.ts (Variante ohne GSAP mit Idle-Stop).
// Lenis und GSAP kommen als übergebene Instanzen, es gibt keine Imports und keine Abhängigkeit.

/** Das, was von Lenis gebraucht wird. */
export interface LenisLike {
  raf(timeMs: number): void;
  start(): void;
  stop(): void;
  on(event: string, cb: (...args: never[]) => void): void;
  isScrolling?: boolean | string;
}
/** Das, was von gsap gebraucht wird. */
export interface GsapLike {
  ticker: { add(cb: (time: number) => void): void; lagSmoothing(threshold: number | boolean): void };
}
export interface ScrollTriggerLike {
  update(): void;
  refresh(): void;
}

export interface SmoothOptions {
  lenis: LenisLike;
  gsap: GsapLike;
  scrollTrigger: ScrollTriggerLike;
  /** Zweite Bedingung fürs Starten, z. B. das Ende der Intro-Animation. Ohne: nur window.load. */
  ready?: Promise<unknown>;
}

/**
 * Eine gemeinsame Schleife: Lenis läuft im gsap.ticker, damit Lenis und ScrollTrigger nicht
 * zwei konkurrierende requestAnimationFrame-Schleifen fahren. Startup-Gate: lenis.start() läuft
 * genau einmal, erst nach window.load UND `ready`. Das behebt das Mobil-Rennen, bei dem
 * ScrollTrigger gepinnte Bereiche misst, bevor das Layout steht. Der Aufrufer ruft vorher lenis.stop().
 */
export function useLenisTicker({ lenis, gsap, scrollTrigger, ready }: SmoothOptions): Promise<void> {
  lenis.on("scroll", () => scrollTrigger.update());
  gsap.ticker.add((time) => lenis.raf(time * 1000));
  gsap.ticker.lagSmoothing(0);
  lenis.stop();

  const loaded = document.readyState === "complete"
    ? Promise.resolve()
    : new Promise<void>((r) => window.addEventListener("load", () => r(), { once: true }));
  return Promise.all([loaded, ready]).then(() => {
    scrollTrigger.refresh();
    // ein Frame Zeit, damit ScrollTrigger fertig misst, bevor Lenis Scroll-Ereignisse verarbeitet
    return new Promise<void>((r) => requestAnimationFrame(() => { lenis.start(); r(); }));
  });
}

/**
 * Variante ohne GSAP: eine eigene requestAnimationFrame-Schleife, die nur läuft, solange gescrollt wird
 * und danach `idleFrames` Bilder lang nachläuft. `wake()` bei jeder Eingabe aufrufen
 * (z. B. lenis.on("virtual-scroll", wake)); die Schleife startet dann wieder.
 */
export function createIdleLoop(lenis: LenisLike, idleFrames = 6): { wake(): void } {
  let loop = 0;
  let idle = 0;
  const tick = (time: number) => {
    lenis.raf(time);
    idle = lenis.isScrolling === "smooth" ? 0 : idle + 1;
    loop = idle < idleFrames ? requestAnimationFrame(tick) : 0;
  };
  return {
    wake() {
      idle = 0;
      if (loop) return;
      // Lenis misst die Zeit zwischen seinen Bildern: nach einer Pause erst die Zeit melden,
      // sonst nähme der nächste Scroll die ganze Pause als einen Schritt
      lenis.raf(performance.now());
      loop = requestAnimationFrame(tick);
    },
  };
}
