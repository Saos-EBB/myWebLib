// App für Kernel-Kunden: Seiten, Admin, Blöcke und Layouts aus den aktiven Modulen (Kernel: GET /api/kernel/ui).
// Welche Module aktiv sind, sagt nur der Kernel; hier ist kein Kundencode. Marke, Logo, Favicon: app/vite.config.ts.
import { createRoot } from "react-dom/client";
import "@mylib/web/css/navigation.css";
import "@mylib/web/css/admin.css";
import "@mylib/web/css/atome.css";
import "@mylib/web/css/konto.css";
import {
  Ansicht, AdminShell, AdminStart, BlockRegistryProvider, Navigation, RouterProvider, SpaRouter, StandardLayout, Toasts, ZustimmungsHinweis,
  erstelleApi, kernelAdmin, kontoAdmin, kontoSeiten, ladeBloecke, ladeLayouts, ladeSeiten, ladeUi, quellenAusGlob, waehleLayout,
  type AdminQuelle, type BlockQuelle, type LayoutQuelle, type NavEintrag, type SeiteDef,
} from "@mylib/web";
import "./app.css";

declare const __MARKE_NAME__: string;

let router: SpaRouter | undefined;
const api = erstelleApi({ beiNichtAngemeldet: () => { if (router) router.zugang.value = { angemeldet: false, rechte: [] }; } });
const ui = await ladeUi(api);

// CSS nur der aktiven Module.
const css = import.meta.glob("../../../module/*/css/*.css");
await Promise.all(Object.entries(css).filter(([pfad]) => ui.module.some((m) => pfad.includes(`/module/${m.name}/css/`))).map(([, lade]) => lade()));

/** `/` leitet auf den ersten Eintrag der Navigation, den die Besucherin sehen darf (Gäste: nur öffentliche Seiten). */
const Start = () => {
  const ziel = ui.navigation.find((n) => { const s = seiten.find((x) => x.pfad === n.pfad); return s && (s.oeffentlich || ui.angemeldet); })?.pfad ?? "/konto/anmelden";
  if (typeof window !== "undefined" && window.location.pathname === "/") window.location.replace(ziel);
  return <p>Lädt …</p>;
};

const { seiten, admin, fehler } = await ladeSeiten({
  module: ui.module,
  quellen: quellenAusGlob(import.meta.glob("../../../module/*/ui/seiten.tsx")),
  adminQuellen: quellenAusGlob<AdminQuelle>(import.meta.glob("../../../module/*/ui/admin.tsx"), "admin"),
  festeAdmin: { kernel: kernelAdmin, konto: kontoAdmin },
  eigene: [
    { pfad: "/", oeffentlich: true, ansicht: Start },
    ...(kontoSeiten.filter((s) => ui.registrierung || s.pfad !== "/konto/registrieren") as SeiteDef[]),
    { pfad: "/admin", angemeldet: true, ansicht: () => <AdminStart eintraege={admin} /> },
  ],
});
const bl = await ladeBloecke({ module: ui.module, quellen: quellenAusGlob<BlockQuelle>(import.meta.glob("../../../module/*/ui/bloecke.tsx"), "bloecke") });
const ly = await ladeLayouts({ module: ui.module, quellen: quellenAusGlob<LayoutQuelle>(import.meta.glob("../../../module/*/ui/layouts.tsx"), "layouts") });
const layout = waehleLayout(ly.registry, ui.layout);
for (const f of [...fehler, ...bl.fehler, ...ly.fehler, ...(layout.fehler ? [layout.fehler] : [])]) console.error(f);
const Rahmen = layout.rahmen ?? StandardLayout;

router = new SpaRouter(seiten, window, { anmeldePfad: "/konto/anmelden", zugang: ui });
router.start();

const verwaltung = admin.some((a) => ui.rechte.includes(a.recht));
const nav: NavEintrag[] = [
  ...ui.navigation,
  ...(ui.angemeldet
    ? [{ label: "Konto", pfad: "/konto/daten" }, ...(verwaltung ? [{ label: "Verwaltung", pfad: "/admin" }] : []), { label: "Abmelden", pfad: "/konto/abmelden" }]
    : [{ label: "Anmelden", pfad: "/konto/anmelden" }, ...(ui.registrierung ? [{ label: "Registrieren", pfad: "/konto/registrieren" }] : [])]),
];
document.title = __MARKE_NAME__;

createRoot(document.getElementById("app")!).render(
  <RouterProvider router={router}><BlockRegistryProvider registry={bl.registry}>
    <Rahmen navigation={<><a href="/" className="app-marke"><img src="/logo.svg" alt="" width="28" height="28" /><span>{__MARKE_NAME__}</span></a><Navigation eintraege={nav} /></>}>
      {ui.angemeldet && <ZustimmungsHinweis api={api} />}
      <Ansicht nichtGefunden={<h1>Nicht gefunden</h1>} verboten={<h1>Kein Zugriff</h1>}
        admin={(inhalt) => <AdminShell eintraege={admin}>{inhalt}</AdminShell>} />
      <footer className="app-fuss"><a href="/dsgvo/impressum">Impressum</a> · <a href="/dsgvo/datenschutz">Datenschutz</a> · <a href="/dsgvo/agb">AGB</a></footer>
    </Rahmen>
    <Toasts />
  </BlockRegistryProvider></RouterProvider>,
);
