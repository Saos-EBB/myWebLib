import { useEffect, useState, type ComponentType } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { starteBuehne, type SzenenBauer } from "../buehne/buehne.js";
import { baueRegistry, Seitenrahmen, type ModulBloecke, type RahmenDaten, type SeitenDaten } from "./rahmen.js";

/**
 * Browser-Teil des Static Exports (U-s1): hydriert den Baum aus `seite.tsx` und hängt an, was nur im Browser läuft:
 * 3D-Szene des Kunden, Lightbox an der Galerie, Reveal beim Scrollen. Module liefert die generierte Eintrittsdatei
 * (diese Datei importiert kein Modul).
 */
export interface LightboxBaustein {
  bilder: readonly { src: string; alt: string; beschriftung?: string }[];
  index: number; offen: boolean; beiSchliessen: () => void;
}

export interface InselOptionen {
  readonly module: readonly ModulBloecke[];
  /** Szene des Kunden (`clients/<slug>/scene.ts`), per dynamischem Import; fehlt bei Foto-Kunden. */
  readonly szene?: () => Promise<{ buildScene: SzenenBauer }>;
  /** `Lightbox` aus web-kit (nur wenn aktiv). */
  readonly lightbox?: ComponentType<LightboxBaustein>;
  /** `reveal` aus web-kit (nur wenn aktiv). */
  readonly reveal?: (elemente: Iterable<Element>) => void;
}

/** Bilder der Galerie, in der `bild` liegt (für die Lightbox), und der Index des Bilds. */
export function galerieBilder(bild: Element): { bilder: { src: string; alt: string; beschriftung?: string }[]; index: number } | null {
  const galerie = bild.closest(".inhalte-galerie");
  if (!galerie) return null;
  const imgs = [...galerie.querySelectorAll("img")];
  const index = imgs.indexOf(bild as HTMLImageElement);
  if (index < 0) return null;
  return {
    bilder: imgs.map((i) => {
      const beschriftung = i.closest("figure")?.querySelector("figcaption")?.textContent ?? undefined;
      return { src: i.getAttribute("src") ?? "", alt: i.alt, ...(beschriftung ? { beschriftung } : {}) };
    }),
    index,
  };
}

function Lichtkasten({ Lightbox }: { Lightbox: ComponentType<LightboxBaustein> }) {
  const [zeige, setZeige] = useState<ReturnType<typeof galerieBilder>>(null);
  const [offen, setOffen] = useState(false);
  useEffect(() => {
    const klick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || !(e.target instanceof Element)) return;
      const img = e.target.closest(".inhalte-galerie img");
      const g = img ? galerieBilder(img) : null;
      if (g) { setZeige(g); setOffen(true); }
    };
    document.addEventListener("click", klick);
    return () => document.removeEventListener("click", klick);
  }, []);
  if (!zeige) return null;
  return <Lightbox bilder={zeige.bilder} index={zeige.index} offen={offen} beiSchliessen={() => setOffen(false)} />;
}

/** Läuft erst, wenn die Hydrierung durch ist (Effekt), damit Attribute das Hydrieren nicht stören. */
function Nachher({ aktion }: { aktion: () => void }) {
  useEffect(aktion, [aktion]);
  return null;
}

export function starteInsel(opt: InselOptionen): void {
  const daten = JSON.parse(document.getElementById("seiten-daten")!.textContent!) as { seite: SeitenDaten; rahmen: RahmenDaten };
  const registry = baueRegistry(opt.module);
  hydrateRoot(document.getElementById("app")!, <><Seitenrahmen seite={daten.seite} rahmen={daten.rahmen} registry={registry} /><Nachher aktion={() => nachDemHydrieren(opt)} /></>);
}

function nachDemHydrieren(opt: InselOptionen): void {
  if (opt.lightbox) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    createRoot(host).render(<Lichtkasten Lightbox={opt.lightbox} />);
  }
  if (opt.reveal) {
    const ziele = [...document.querySelectorAll(".inhalte-text, .inhalte-fakten, .inhalte-galerie")];
    ziele.forEach((el) => el.setAttribute("data-reveal", ""));
    opt.reveal(ziele);
  }
  const szene = opt.szene;
  if (szene) {
    const buehne = document.querySelector<HTMLElement>(".inhalte-buehne");
    if (buehne) szene().then((m) => starteBuehne(buehne, m.buildScene), (e) => console.warn("Szene nicht ladbar:", e));
  }
}
