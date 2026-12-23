// Herkunft: alte Website (privat) pages/me/scroll.ts (Lenis nur als Schnittstelle, keine Abhängigkeit).
// Zu einem Element scrollen wie die Seite sonst auch: mit Smooth-Scroll-Instanz
// (z. B. Lenis), sonst ein harter Sprung. Die feste Leiste oben (`--bar-h`) bleibt frei.
type Smooth = { scrollTo(y: number): void };

let smooth: Smooth | null = null;

/** Die Smooth-Scroll-Instanz anmelden (bei `calm` keine anmelden). */
export const useSmoothScroll = (s: Smooth) => (smooth = s);

/** Scrollt `el` knapp unter die Leiste. */
export function scrollToEl(el: HTMLElement) {
  const bar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--bar-h")) || 0;
  // offsetTop statt getBoundingClientRect(): ein noch nicht eingeblendetes Panel
  // ist durch sein Reveal-Translate verschoben und würde zu weit zielen
  let y = 0;
  for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) y += e.offsetTop;
  const top = y - bar - 8;
  if (smooth) smooth.scrollTo(top);
  else window.scrollTo({ top, behavior: "auto" });
}
