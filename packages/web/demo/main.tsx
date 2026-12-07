// Demo-App für @mylib/web: Seiten aus den aktiven Modulen, Wächter, fetch-Wrapper.
import { createRoot } from "react-dom/client";
import "../../../webLab/design/tokens.css";
import "@mylib/web/css/navigation.css";
import { Ansicht, Navigation, RouterProvider, SpaRouter, erstelleApi, ladeSeiten, ladeUi, quellenAusGlob, sichererZurueck } from "@mylib/web";

let router: SpaRouter | undefined;
const api = erstelleApi({ beiNichtAngemeldet: () => { if (router) router.zugang.value = { angemeldet: false, rechte: [] }; } });
const ui = await ladeUi(api);
const { seiten, fehler } = await ladeSeiten({
  module: ui.module,
  quellen: quellenAusGlob(import.meta.glob("./module/*/ui/seiten.tsx")),
  eigene: [
    { pfad: "/", oeffentlich: true, ansicht: () => <h1>Start</h1> },
    { pfad: "/anmelden", oeffentlich: true, ansicht: () => (
      <><h1>Anmelden</h1><p data-zurueck>{sichererZurueck(new URLSearchParams(location.search).get("zurueck"))}</p></>
    ) },
  ],
});
for (const f of fehler) console.error(f);
router = new SpaRouter(seiten, window, { anmeldePfad: "/anmelden", zugang: ui });
router.start();

createRoot(document.getElementById("app")!).render(
  <RouterProvider router={router}>
    <Navigation eintraege={[{ label: "Start", pfad: "/" }, ...ui.navigation]} />
    <main><Ansicht nichtGefunden={<h1>Nicht gefunden</h1>} verboten={<h1>Kein Zugriff</h1>} /></main>
  </RouterProvider>,
);
