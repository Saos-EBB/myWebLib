import { Link, useRouter, useWert } from "./react.js";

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
 * Eine Liste für beide Größen: oben ab Tablet, unten als Leiste auf dem Handy (CSS in
 * `@mylib/web/css/navigation.css`, nur Tokens). Aktiver Eintrag mit `aria-current="page"`.
 */
export function Navigation({ eintraege, label = "Hauptnavigation" }: { eintraege: readonly NavEintrag[]; label?: string }) {
  const router = useRouter();
  const { pfad } = useWert(router.ort);
  const aktiv = aktiverEintrag(eintraege, pfad);
  return (
    <nav className="mylib-nav" aria-label={label}>
      <ul>
        {eintraege.map((e, i) => (
          <li key={e.pfad}>
            <Link href={e.pfad} aria-current={i === aktiv ? "page" : undefined}>{e.label}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
