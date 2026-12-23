// Herkunft: alte Website (privat) pages/me/reveal.ts.
// Ein Scroll-Reveal für die ganze Seite: jedes Element bekommt `is-in`, sobald
// `threshold` davon sichtbar ist, danach wird es nicht mehr beobachtet.
// Der versteckte Startzustand steht im CSS der Komponente unter html.reveal-on, z. B.
//   .reveal-on .card:not(.is-in) { opacity: 0; }
// Ohne JS oder bei `calm` bleibt also nie etwas versteckt.
import { calm } from "./motion";

export function reveal(elements: Iterable<Element>, { threshold = 0.3 } = {}) {
  if (calm) return;
  document.documentElement.classList.add("reveal-on");
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add("is-in");
        io.unobserve(e.target);
      }
    },
    { threshold },
  );
  for (const el of elements) io.observe(el);
}
