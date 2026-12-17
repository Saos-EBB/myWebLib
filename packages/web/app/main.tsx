// Entwicklungs- und Vorschau-Hülle für Kernel-Kunden (U-s4, mit U-app auf den einen Einstieg `starteApp` reduziert).
// Gebaut für den Betrieb wird nicht hier, sondern über bin/kernel-export.mjs (auslieferung "app" bzw. "kernel").
// Welche Module aktiv sind, sagt nur der Kernel (GET /api/kernel/ui); Marke, Logo, Favicon: app/vite.config.ts.
import "@mylib/web/css/navigation.css";
import "@mylib/web/css/layout.css";
import "@mylib/web/css/admin.css";
import "@mylib/web/css/atome.css";
import "@mylib/web/css/konto.css";
import { ladeUi, erstelleApi, quellenAusGlob, starteApp, type AdminQuelle, type BlockQuelle, type LayoutQuelle } from "@mylib/web";

declare const __MARKE_NAME__: string;

// CSS nur der aktiven Module.
const ui = await ladeUi(erstelleApi());
const css = import.meta.glob("../../../module/*/css/*.css");
await Promise.all(Object.entries(css).filter(([pfad]) => ui.module.some((m) => pfad.includes(`/module/${m.name}/css/`))).map(([, lade]) => lade()));

await starteApp({
  rahmen: { name: __MARKE_NAME__, logo: "/logo.svg", navigation: [], rechtslinks: [{ label: "Impressum", pfad: "/dsgvo/impressum" }, { label: "Datenschutz", pfad: "/dsgvo/datenschutz" }, { label: "AGB", pfad: "/dsgvo/agb" }] },
  quellen: {
    seiten: quellenAusGlob(import.meta.glob("../../../module/*/ui/seiten.tsx")),
    admin: quellenAusGlob<AdminQuelle>(import.meta.glob("../../../module/*/ui/admin.tsx"), "admin"),
    bloecke: quellenAusGlob<BlockQuelle>(import.meta.glob("../../../module/*/ui/bloecke.tsx"), "bloecke"),
    layouts: quellenAusGlob<LayoutQuelle>(import.meta.glob("../../../module/*/ui/layouts.tsx"), "layouts"),
  },
  startseite: false,
});
