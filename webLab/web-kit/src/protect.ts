// Herkunft: alte Website (privat) pages/me/protect.ts (Selektor-Erweiterung: alte Website (privat) pages/me/protect.ts).
// Hält Bilder auf der Seite: kein Kontextmenü („Bild speichern“), kein Herausziehen,
// bei Handys per CSS (`protect.css`: `-webkit-touch-callout: none`) kein Lange-drücken-Menü.
// Nur eine Hürde: was der Browser zeigt, lässt sich speichern (Devtools, Screenshot).
const MEDIA = "img, picture, video";

/** `extra`: weitere Selektoren, z. B. ".art" für Elemente mit Hintergrundbild. */
export function protectMedia(extra?: string) {
  const sel = extra ? `${MEDIA}, ${extra}` : MEDIA;
  const hit = (e: Event) => (e.target as Element | null)?.closest?.(sel);
  document.addEventListener("contextmenu", (e) => { if (hit(e)) e.preventDefault(); });
  document.addEventListener("dragstart", (e) => { if (hit(e)) e.preventDefault(); });
}
