// Herkunft: webLab/web-kit/src/lightbox.ts (kev-legacy pages/notHosted/index.html, kev-me pages/me/lightbox.ts).
// Als React-Baustein auf dem Dialog-Atom (@mylib/web): Escape, Klick auf den Hintergrund und Fokus-Falle macht das native <dialog>.
import { Button, Dialog } from "@mylib/web";
import { useEffect, useRef, useState, type KeyboardEvent, type TouchEvent } from "react";

export interface LightboxBild { readonly src: string; readonly alt: string; readonly beschriftung?: string }
export interface LightboxTexte { readonly titel: string; readonly schliessen: string; readonly zurueck: string; readonly weiter: string }
const TEXTE: LightboxTexte = { titel: "Bildbetrachter", schliessen: "Schließen", zurueck: "Zurück", weiter: "Weiter" };

/** Nächster Index mit Umlauf; leere Liste → 0, ein Index außerhalb wird eingefangen. */
export function blaettere(i: number, n: number, richtung: -1 | 1): number {
  if (n <= 0) return 0;
  return (((i + richtung) % n) + n) % n;
}

/** Wischen: ab 50 px und überwiegend (1,5-fach) waagerecht. Nach links (dx < 0) = weiter (1), nach rechts = zurück (-1), sonst 0. */
export function wischRichtung(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) return dx < 0 ? 1 : -1;
  return 0;
}

export function Lightbox({ bilder, index, offen, beiSchliessen, texte, aktiv = true }: {
  bilder: readonly LightboxBild[]; index: number; offen: boolean; beiSchliessen: () => void; texte?: Partial<LightboxTexte>;
  /** Config `lightbox`; aus = nichts. */
  aktiv?: boolean;
}) {
  const t = { ...TEXTE, ...texte };
  const [i, setI] = useState(index);
  const start = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { if (offen) setI(index); }, [index, offen]);
  if (!aktiv || bilder.length === 0) return null;
  const bild = bilder[Math.min(i, bilder.length - 1)]!;
  const weiter = (r: -1 | 1) => setI((v) => blaettere(v, bilder.length, r));
  const taste = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); weiter(-1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); weiter(1); }
  };
  const beginn = (e: TouchEvent) => { const p = e.touches[0]; if (p) start.current = { x: p.clientX, y: p.clientY }; };
  const ende = (e: TouchEvent) => {
    const p = e.changedTouches[0], s = start.current;
    start.current = null;
    if (!p || !s) return;
    const r = wischRichtung(p.clientX - s.x, p.clientY - s.y);
    if (r) weiter(r);
  };
  return (
    <Dialog offen={offen} beiSchliessen={beiSchliessen} titel={t.titel}>
      {offen && (
        <div className="web-kit-lightbox" onKeyDown={taste} onTouchStart={beginn} onTouchEnd={ende}>
          <figure>
            <img src={bild.src} alt={bild.alt} />
            <figcaption>{bild.beschriftung ?? bild.alt}</figcaption>
          </figure>
          <div className="web-kit-lightbox-knoepfe">
            {bilder.length > 1 && <Button variante="sekundaer" aria-label={t.zurueck} onClick={() => weiter(-1)}>‹</Button>}
            {bilder.length > 1 && <Button variante="sekundaer" aria-label={t.weiter} onClick={() => weiter(1)}>›</Button>}
            <Button variante="sekundaer" aria-label={t.schliessen} onClick={beiSchliessen}>×</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
