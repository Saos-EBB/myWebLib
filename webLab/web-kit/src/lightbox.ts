// Herkunft: alte Website (privat) pages/notHosted/index.html (Script ab Z. 385), alte Website (privat) pages/me/lightbox.ts.
// Bildbetrachter mit <dialog>: Klick aufs Dunkle und Escape schließen (eingebaut), Pfeiltasten und
// Wischen (ab 50 px, überwiegend waagerecht) blättern. Beschriftungen kommen von der Seite.

export interface LightboxItem { src: string; alt: string; caption?: string }

export interface Lightbox {
  /** Öffnet den Betrachter bei Bild `i`. */
  open(items: LightboxItem[], i?: number): void;
  close(): void;
}

export function createLightbox(labels = { close: "Schließen", prev: "Zurück", next: "Weiter" }): Lightbox {
  const dlg = document.createElement("dialog");
  dlg.className = "lightbox";
  dlg.innerHTML = `<figure><img alt=""><figcaption></figcaption></figure>
    <button type="button" class="lb-prev"></button><button type="button" class="lb-next"></button><button type="button" class="lb-close"></button>`;
  document.body.append(dlg);
  const img = dlg.querySelector("img")!;
  const cap = dlg.querySelector("figcaption")!;
  const prev = dlg.querySelector<HTMLButtonElement>(".lb-prev")!;
  const next = dlg.querySelector<HTMLButtonElement>(".lb-next")!;
  const close = dlg.querySelector<HTMLButtonElement>(".lb-close")!;
  prev.setAttribute("aria-label", labels.prev);
  next.setAttribute("aria-label", labels.next);
  close.setAttribute("aria-label", labels.close);

  let items: LightboxItem[] = [];
  let at = 0;
  let origin: HTMLElement | null = null;

  const show = (i: number) => {
    if (!items.length) return;
    at = (i + items.length) % items.length;
    const it = items[at];
    img.src = it.src;
    img.alt = it.alt;
    cap.textContent = it.caption ?? it.alt;
  };

  prev.addEventListener("click", () => show(at - 1));
  next.addEventListener("click", () => show(at + 1));
  close.addEventListener("click", () => dlg.close());
  // Klick auf die dunkle Fläche (das Dialog-Element selbst, nicht Bild oder Knöpfe) schließt
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); show(at - 1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); show(at + 1); }
  });
  // Wischen auf dem Handy: eine überwiegend waagerechte Bewegung von mehr als 50 px
  let x0 = 0, y0 = 0;
  dlg.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  dlg.addEventListener("touchend", (e) => {
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) show(at + (dx < 0 ? 1 : -1));
  }, { passive: true });
  dlg.addEventListener("close", () => origin?.focus({ preventScroll: true }));

  return {
    open(list, i = 0) {
      items = list;
      origin = document.activeElement as HTMLElement | null;
      show(i);
      dlg.showModal();
    },
    close: () => dlg.close(),
  };
}
