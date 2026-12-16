import { signal } from "@preact/signals-core";
import { Link, useRouterOderNull, useWert } from "./react.js";
import type { Ort } from "./router.js";

const KEIN_ORT = signal<Ort>({ pfad: "", suche: "" });

/** Eintrag aus `GET /api/kernel/ui` (schon nach Recht gefiltert). */
export interface NavEintrag {
  readonly label: string;
  readonly pfad: string;
}

/** Index des aktiven Eintrags: genauer Pfad oder längster Präfix bis zu einem `/`. -1 = keiner. */
export function aktiverEintrag(eintraege: readonly NavEintrag[], pfad: string): number {
  let best = -1;
  let laenge = -1;
  eintraege.forEach((e, i) => {
    const passt = e.pfad === pfad || (e.pfad === "/" ? false : pfad.startsWith(e.pfad + "/"));
    if (passt && e.pfad.length > laenge) {
      best = i;
      laenge = e.pfad.length;
    }
  });
  return best;
}

/**
 * Anker-Einträge (`#karte`) sind einfache Links ohne SPA-Navigation; ohne `<RouterProvider>` (Static Export) gilt das für alle.
 * Eine Liste für beide Größen: oben ab Tablet, unten als Leiste auf dem Handy (CSS in
 * `@mylib/web/css/navigation.css`, nur Tokens). Aktiver Eintrag mit `aria-current="page"`.
 */
export function Navigation({ eintraege, label = "Hauptnavigation" }: { eintraege: readonly NavEintrag[]; label?: string }) {
  const router = useRouterOderNull();
  const { pfad } = useWert(router?.ort ?? KEIN_ORT);
  const aktiv = aktiverEintrag(eintraege, pfad);
  return (
    <nav className="mylib-nav" aria-label={label}>
      <ul>
        {eintraege.map((e, i) => (
          <li key={e.pfad}>
            {router && !e.pfad.startsWith("#")
              ? <Link href={e.pfad} aria-current={i === aktiv ? "page" : undefined}>{e.label}</Link>
              : <a href={e.pfad} aria-current={i === aktiv ? "page" : undefined}>{e.label}</a>}
          </li>
        ))}
      </ul>
    </nav>
  );
}
