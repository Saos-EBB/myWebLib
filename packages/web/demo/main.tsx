// Demo-App für @mylib/web: Seiten aus den aktiven Modulen, Wächter, fetch-Wrapper.
import { createRoot } from "react-dom/client";
import "@mylib/web/css/navigation.css";
import "@mylib/web/css/admin.css";
import "@mylib/web/css/atome.css";
import { AtomSeite } from "./atome.tsx";
import { ladeLayouts, waehleLayout, type LayoutQuelle, BlockRegistryProvider, ladeBloecke, type BlockQuelle, Toasts, AdminShell, AdminStart, Ansicht, Navigation, RouterProvider, kernelAdmin, type AdminQuelle, SpaRouter, erstelleApi, ladeSeiten, ladeUi, quellenAusGlob, sichererZurueck } from "@mylib/web";

let router: SpaRouter | undefined;
const api = erstelleApi({ beiNichtAngemeldet: () => { if (router) router.zugang.value = { angemeldet: false, rechte: [] }; } });
const ui = await ladeUi(api);
const { seiten, admin, fehler } = await ladeSeiten({
  module: ui.module,
  quellen: quellenAusGlob(import.meta.glob("./module/*/ui/seiten.tsx")),
  adminQuellen: quellenAusGlob<AdminQuelle>(import.meta.glob("./module/*/ui/admin.tsx"), "admin"),
  festeAdmin: { kernel: kernelAdmin },
  eigene: [
    { pfad: "/", oeffentlich: true, ansicht: () => <h1>Start</h1> },
    { pfad: "/atome", oeffentlich: true, ansicht: AtomSeite },
    { pfad: "/admin", angemeldet: true, ansicht: () => <AdminStart eintraege={admin} /> },
    { pfad: "/anmelden", oeffentlich: true, ansicht: () => (
      <><h1>Anmelden</h1><p data-zurueck>{sichererZurueck(new URLSearchParams(location.search).get("zurueck"))}</p></>
    ) },
  ],
});
const bl = await ladeBloecke({ module: ui.module, quellen: quellenAusGlob<BlockQuelle>(import.meta.glob("./module/*/ui/bloecke.tsx"), "bloecke") });
const ly = await ladeLayouts({ module: ui.module, quellen: quellenAusGlob<LayoutQuelle>(import.meta.glob("./module/*/ui/layouts.tsx"), "layouts") });
const layout = waehleLayout(ly.registry, ui.layout);
for (const f of [...fehler, ...bl.fehler, ...ly.fehler, ...(layout.fehler ? [layout.fehler] : [])]) console.error(f);
const Rahmen = layout.rahmen;
router = new SpaRouter(seiten, window, { anmeldePfad: "/anmelden", zugang: ui });
router.start();

createRoot(document.getElementById("app")!).render(
  <RouterProvider router={router}><BlockRegistryProvider registry={bl.registry}>
    <Rahmen navigation={<Navigation eintraege={[{ label: "Start", pfad: "/" }, ...ui.navigation]} />}>
      <Ansicht nichtGefunden={<h1>Nicht gefunden</h1>} verboten={<h1>Kein Zugriff</h1>}
        admin={(inhalt) => <AdminShell eintraege={admin}>{inhalt}</AdminShell>} />
    </Rahmen>
    <Toasts />
  </BlockRegistryProvider></RouterProvider>,
);
