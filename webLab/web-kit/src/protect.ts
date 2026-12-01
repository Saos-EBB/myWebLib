// Herkunft: kev.dev pages/me/protect.ts.
// Hält Bilder auf der Seite: kein Kontextmenü („Bild speichern“), kein Herausziehen,
// bei Handys per CSS (`-webkit-touch-callout: none`) kein Lange-drücken-Menü.
// Nur eine Hürde: was der Browser zeigt, lässt sich speichern (Devtools, Screenshot).
const MEDIA = "img, picture, video";

export function protectMedia() {
  const hit = (e: Event) => (e.target as Element | null)?.closest?.(MEDIA);
  document.addEventListener("contextmenu", (e) => { if (hit(e)) e.preventDefault(); });
  document.addEventListener("dragstart", (e) => { if (hit(e)) e.preventDefault(); });
}
