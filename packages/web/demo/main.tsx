// Demo-App für @mylib/web: zeigt, wie eine Mandanten-App Seiten aus den aktiven Modulen lädt.
import { createRoot } from "react-dom/client";
import { Ansicht, Link, RouterProvider, SpaRouter, ladeSeiten, quellenAusGlob, type UiModul } from "@mylib/web";

const ui = (await (await fetch("/api/kernel/ui")).json()) as { module: UiModul[]; navigation: { label: string; pfad: string }[] };
const { seiten, fehler } = await ladeSeiten({
  module: ui.module,
  quellen: quellenAusGlob(import.meta.glob("./module/*/ui/seiten.tsx")),
  eigene: [{ pfad: "/", ansicht: () => <h1>Start</h1> }],
});
for (const f of fehler) console.error(f);
const router = new SpaRouter(seiten, window);
router.start();

createRoot(document.getElementById("app")!).render(
  <RouterProvider router={router}>
    <nav>
      <Link href="/">Start</Link>
      {ui.navigation.map((n) => <Link key={n.pfad} href={n.pfad}>{n.label}</Link>)}
    </nav>
    <main><Ansicht nichtGefunden={<h1>Nicht gefunden</h1>} /></main>
  </RouterProvider>,
);
