import { createRoot } from "react-dom/client";
import { AdminShell, AdminStart, kernelAdmin } from "./admin.js";
import { ladeUi, erstelleApi } from "./api.js";
import { AnmeldeSeite } from "./konto.js";
import { BlockRegistryProvider, ladeBloecke, type BlockQuelle } from "./bloecke.js";
import { StandardLayout, type FussDaten, type KopfDaten } from "./layouts.js";
import { Navigation, type NavEintrag } from "./navigation.js";
import { Ansicht, RouterProvider } from "./react.js";
import { SpaRouter } from "./router.js";
import { ladeSeiten, type AdminQuelle, type SeitenQuelle } from "./seiten.js";
import { Toasts } from "./atome/index.js";

/**
 * Mandanten-App (u01 Schritt 6): ein Einstieg für alle Kernel-Kunden mit Modul-Seiten. Die Seiten der Module (Warenkorb, Kasse,
 * Status, Verwaltung) und die Anmeldung laufen hier als SPA; die Startseite und alles Öffentliche zum Lesen liegt als Export vor.
 * Der Einstieg wird beim Export erzeugt (bin/kernel-export.mjs), `packages/web` importiert kein Modul. Aktive Module sagt der Kernel
 * (`GET /api/kernel/ui`), geladen wird nur, was aktiv ist.
 */
export interface RahmenAngaben {
  readonly name: string;
  readonly logo?: string;
  readonly fusszeile?: string;
  readonly navigation: readonly NavEintrag[];
  readonly rechtslinks: readonly NavEintrag[];
}

export interface AppOptionen {
  readonly rahmen: RahmenAngaben;
  readonly quellen: {
    readonly seiten: Readonly<Record<string, SeitenQuelle>>;
    readonly admin: Readonly<Record<string, AdminQuelle>>;
    readonly bloecke: Readonly<Record<string, BlockQuelle>>;
  };
}

/** Anker der Startseite (`#story-2`) führen von einer App-Seite aus auf die Startseite (`/#story-2`). */
export const navigationFuerApp = (nav: readonly NavEintrag[]): NavEintrag[] => nav.map((n) => (n.pfad.startsWith("#") ? { ...n, pfad: `/${n.pfad}` } : n));

export async function starteApp(opt: AppOptionen, wurzel: HTMLElement = document.getElementById("app")!): Promise<void> {
  let router: SpaRouter | undefined;
  const api = erstelleApi({ beiNichtAngemeldet: () => { if (router) router.zugang.value = { angemeldet: false, rechte: [] }; } });
  const ui = await ladeUi(api);
  const { seiten, admin, fehler } = await ladeSeiten({
    module: ui.module,
    quellen: opt.quellen.seiten,
    adminQuellen: opt.quellen.admin,
    festeAdmin: { kernel: kernelAdmin },
    eigene: [
      { pfad: "/konto/anmelden", oeffentlich: true, ansicht: (p) => <AnmeldeSeite {...p} /> },
      { pfad: "/admin", angemeldet: true, ansicht: () => <AdminStart eintraege={admin} /> },
    ],
  });
  const bl = await ladeBloecke({ module: ui.module, quellen: opt.quellen.bloecke });
  for (const f of [...fehler, ...bl.fehler]) console.error(f);
  router = new SpaRouter(seiten, window, { anmeldePfad: "/konto/anmelden", zugang: ui });
  router.start();
  const kopf: KopfDaten = { name: opt.rahmen.name, ...(opt.rahmen.logo ? { logo: opt.rahmen.logo } : {}) };
  const fuss: FussDaten = { ...(opt.rahmen.fusszeile ? { text: opt.rahmen.fusszeile } : {}), links: opt.rahmen.rechtslinks };
  const eigene = navigationFuerApp(opt.rahmen.navigation);
  // Einträge der Module, die das Menü der Mandantendaten schon hat (z. B. Warenkorb), nicht doppelt
  const nav = [...eigene, ...ui.navigation.filter((n) => !eigene.some((e) => e.pfad === n.pfad))];
  createRoot(wurzel).render(
    <RouterProvider router={router}>
      <BlockRegistryProvider registry={bl.registry}>
        <StandardLayout kopf={kopf} fuss={fuss} navigation={nav.length ? <Navigation eintraege={nav} label="Menü" /> : null}>
          <Ansicht
            nichtGefunden={<h1>Seite nicht gefunden</h1>} verboten={<h1>Kein Zugriff</h1>}
            admin={(inhalt) => <AdminShell eintraege={admin}>{inhalt}</AdminShell>}
          />
        </StandardLayout>
        <Toasts />
      </BlockRegistryProvider>
    </RouterProvider>,
  );
}
