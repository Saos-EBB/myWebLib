// Herkunft: alte Website (privat) src/core/viewport.ts.
// Die Höhe, gegen die ScrollTrigger scrollt und pinnt: eine `100vh`-Probe. Auf Handys ist das
// der GROSSE Viewport (Adressleiste eingefahren) und ändert sich nicht, wenn die Leiste
// ein-/ausfährt, anders als window.innerHeight. Alles, was mit gepinnten Szenen fluchten muss,
// nimmt diese Höhe, und gepinnte Szenen werden im CSS in `vh` (nicht `svh`) gemessen.
let probe: HTMLElement | null = null;

export function viewportHeight(): number {
  if (!probe) {
    probe = document.createElement("div");
    probe.style.cssText = "position:fixed;top:0;left:0;width:0;height:100vh;visibility:hidden;pointer-events:none";
    document.body.appendChild(probe);
  }
  return probe.offsetHeight || window.innerHeight;
}

/**
 * Filter für resize-Handler: true, wenn nur die Höhe sich geändert hat. Auf Touch-Geräten ist das
 * die Adressleiste beim Scrollen und darf kein Neuaufbauen (Canvas, Textanpassung) auslösen.
 */
export function makeHeightOnlyResizeFilter(): () => boolean {
  let lastWidth = window.innerWidth;
  const isTouch = window.matchMedia("(pointer: coarse)").matches;
  return () => {
    const heightOnly = isTouch && window.innerWidth === lastWidth;
    lastWidth = window.innerWidth;
    return heightOnly;
  };
}
