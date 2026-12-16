// Herkunft: skeletons/s2-product/web/src/story.ts (Wiring aus kevdev-casual/src/demos/main.ts).
// Port für den Static Export: hängt eine Kunden-Szene (clients/<slug>/scene.ts, `buildScene(canvas)`) an eine
// `inhalte.buehne3d`-Sektion (Canvas + Schritte mit `data-schritt`). Kein three-Import hier: die Szene bringt three mit.

/** Was die Szene des Kunden liefert (Schnittstelle in skeletons/s2-product/AGENTS.md). */
export interface Szene {
  readonly renderer: {
    setSize(breite: number, hoehe: number, stil?: boolean): void;
    render(szene: unknown, kamera: unknown): void;
    compileAsync?(szene: unknown, kamera: unknown): Promise<unknown>;
  };
  readonly scene: unknown;
  readonly camera: { aspect: number; updateProjectionMatrix(): void };
  update(fortschritt: number, sekunden: number, dt: number): void;
  afterRender?(): void;
  /** Option der Seite gewählt (z. B. Farbe): `key` und `value` wie im Katalog, `color` nur bei Optionen mit Farbe. */
  setOption?(key: string, value: string, color?: string): void;
}

/** Wahl einer Option, wie sie die Seite meldet (`mylib:option`, Detail am Ereignis; Ablage `window.__mylibOptionen`). */
export interface OptionsWahl { readonly schluessel: string; readonly wert: string; readonly farbe?: string }

/** Prüft ein Ereignis-Detail; alles andere wird ignoriert (die Daten kommen aus dem Browser der Seite, nicht vom Server). */
export function optionsWahl(d: unknown): OptionsWahl | null {
  if (!d || typeof d !== "object") return null;
  const { schluessel, wert, farbe } = d as Record<string, unknown>;
  if (typeof schluessel !== "string" || typeof wert !== "string" || schluessel.length > 40 || wert.length > 40) return null;
  return { schluessel, wert, ...(typeof farbe === "string" && /^#[0-9a-fA-F]{6}$/.test(farbe) ? { farbe } : {}) };
}
export type SzenenBauer = (canvas: HTMLCanvasElement) => Szene;

const klemme = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));

/**
 * Fortschritt der Scroll-Story: ganze Zahl = Beginn des Schritts, Nachkommastellen = Weg durch den Schritt.
 * Ankerlinie bei 55 % der Fensterhöhe (Handy 74 %). Der erste Schritt beginnt über der Linie: ab Seitenanfang zählen.
 * `schritte`: top relativ zum Fenster (getBoundingClientRect), height.
 */
export function schrittFortschritt(schritte: readonly { readonly top: number; readonly height: number }[], scrollY: number, fensterHoehe: number, fensterBreite: number): number {
  const anker = fensterHoehe * (fensterBreite <= 820 ? 0.74 : 0.55);
  let sp = 0;
  schritte.forEach((r, i) => {
    if (r.top > anker) return;
    sp = i ? i + klemme((anker - r.top) / r.height) : klemme(scrollY / Math.max(1, r.top + scrollY + r.height - anker));
  });
  return sp;
}

/**
 * Startet die Szene. Ohne WebGL oder wenn die Szene wirft, bleibt alles wie es ist: kein `data-bereit`, der Canvas
 * bleibt versteckt, nur der Text der Schritte steht (CSS in inhalte.css). Gibt eine Stopp-Funktion zurück.
 */
export function starteBuehne(wurzel: HTMLElement, baueSzene: SzenenBauer): () => void {
  const canvas = wurzel.querySelector<HTMLCanvasElement>("canvas");
  const schritte = [...wurzel.querySelectorAll<HTMLElement>("[data-schritt]")];
  if (!canvas || schritte.length === 0) return () => {};
  let szene: (Szene & { sichtbar: boolean; bereit: boolean }) | null = null;
  const groesse = () => {
    if (!szene) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    szene.renderer.setSize(w, h, false);
    szene.camera.aspect = w / h;
    szene.camera.updateProjectionMatrix();
  };
  try {
    const s = Object.assign(baueSzene(canvas), { sichtbar: true, bereit: false });
    // Shader asynchron kompilieren, sonst friert das erste Bild am Handy ~1 s ein
    const fertig = () => { s.bereit = true; };
    if (s.renderer.compileAsync) s.renderer.compileAsync(s.scene, s.camera).then(fertig, fertig); else fertig();
    szene = s;
    wurzel.dataset.bereit = "";
  } catch (e) {
    console.warn("3D nicht verfügbar:", e);
    return () => {};
  }
  const ro = new ResizeObserver(groesse);
  ro.observe(canvas);
  const io = new IntersectionObserver((es) => { if (szene) szene.sichtbar = es[0]?.isIntersecting ?? true; });
  io.observe(canvas);
  groesse();

  // Optionen der Seite (Kaufen-Block): schon gewählte Werte übernehmen, danach jede neue Wahl
  const wahl = (d: unknown) => { const w = optionsWahl(d); if (w) szene?.setOption?.(w.schluessel, w.wert, w.farbe); };
  for (const d of Object.values((window as { __mylibOptionen?: Record<string, unknown> }).__mylibOptionen ?? {})) wahl(d);
  const beiOption = (e: Event) => wahl((e as CustomEvent).detail);
  window.addEventListener("mylib:option", beiOption);

  let aktiv = -1;
  let letzte = performance.now();
  let lauf = 0;
  const bild = (jetzt: number) => {
    const dt = Math.min(0.05, (jetzt - letzte) / 1000);
    letzte = jetzt;
    const sp = schrittFortschritt(schritte.map((el) => el.getBoundingClientRect()), scrollY, innerHeight, innerWidth);
    const an = Math.min(schritte.length - 1, Math.floor(sp));
    if (an !== aktiv) {
      aktiv = an;
      wurzel.dataset.an = String(an);
      schritte.forEach((el, i) => el.classList.toggle("an", i === an));
    }
    if (szene && szene.sichtbar && szene.bereit) {
      szene.update(sp, jetzt / 1000, dt);
      szene.renderer.render(szene.scene, szene.camera);
      szene.afterRender?.();
    }
    lauf = requestAnimationFrame(bild);
  };
  lauf = requestAnimationFrame(bild);
  return () => { cancelAnimationFrame(lauf); ro.disconnect(); io.disconnect(); window.removeEventListener("mylib:option", beiOption); };
}
