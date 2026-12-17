import { createRoot } from "react-dom/client";
import type { ComponentType, ReactNode } from "react";
import { AdminShell, AdminStart, kernelAdmin } from "./admin.js";
import { ladeUi, erstelleApi } from "./api.js";
import { BlockRegistryProvider, ladeBloecke, type BlockQuelle } from "./bloecke.js";
import { AnmeldenSeite, kontoAdmin, kontoSeiten } from "./konto-seiten.js";
import { StandardLayout, ladeLayouts, waehleLayout, type FussDaten, type KopfDaten, type LayoutProps, type LayoutQuelle } from "./layouts.js";
import { Navigation, type NavEintrag } from "./navigation.js";
import { Ansicht, RouterProvider } from "./react.js";
import { SpaRouter } from "./router.js";
import { ladeSeiten, type AdminQuelle, type SeiteDef, type SeitenQuelle } from "./seiten.js";
import { Toasts } from "./atome/index.js";
import { ZustimmungsHinweis } from "./zustimmung.js";

/**
 * Mandanten-App: der eine Einstieg für alle Kunden mit Modul-Seiten (u01 Schritt 6, U-s2; mit U-s4 und U-app zusammengeführt).
 * Die Seiten der Module (Warenkorb, Kasse, Status, Board, Profil …), die Konto-Seiten und die Verwaltung laufen hier als SPA.
 *  - `startseite: true` (auslieferung "kernel", Standard): `/` ist der Export, die App liegt auf den Modul-Pfaden.
 *  - `startseite: false` (auslieferung "app", ohne inhalte): `/` ist die App und leitet auf den ersten sichtbaren Eintrag.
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
    readonly layouts?: Readonly<Record<string, LayoutQuelle>>;
  };
  /** `true` (Standard): `/` ist eine exportierte Startseite. `false`: `/` gehört der App und leitet weiter. */
  readonly startseite?: boolean;
}

/** Anker der Startseite (`#story-2`) führen von einer App-Seite aus auf die Startseite (`/#story-2`). */
export const navigationFuerApp = (nav: readonly NavEintrag[]): NavEintrag[] => nav.map((n) => (n.pfad.startsWith("#") ? { ...n, pfad: `/${n.pfad}` } : n));

export interface NavigationOptionen {
  /** Menü aus den Mandantendaten (`rahmen.navigation`). */
  readonly rahmen: readonly NavEintrag[];
  /** Einträge der Module, schon nach Recht gefiltert (`ui.navigation`). */
  readonly modul: readonly NavEintrag[];
  readonly angemeldet: boolean;
  readonly registrierung: boolean;
  /** Mindestens eine Admin-Seite ist für die Besucherin sichtbar. */
  readonly verwaltung: boolean;
  readonly startseite: boolean;
}

/**
 * Menü der App. Mit Startseite führen Anker auf `/#anker`; Einträge der Module, die das Menü der Mandantendaten schon hat, fallen weg.
 * Konto-Einträge: Angemeldete sehen Konto, Verwaltung (nur mit Recht) und Abmelden; Gäste sehen Anmelden (und Registrieren bei offener
 * Registrierung) nur in einer App ohne Startseite, ein Shop zeigt Besuchern keine Anmeldung im Menü.
 */
export function appNavigation(o: NavigationOptionen): NavEintrag[] {
  const eigene = o.startseite ? navigationFuerApp(o.rahmen) : [...o.rahmen];
  const nav = [...eigene, ...o.modul.filter((n) => !eigene.some((e) => e.pfad === n.pfad))];
  if (o.angemeldet) nav.push({ label: "Konto", pfad: "/konto/daten" }, ...(o.verwaltung ? [{ label: "Verwaltung", pfad: "/admin" }] : []), { label: "Abmelden", pfad: "/konto/abmelden" });
  else if (!o.startseite) nav.push({ label: "Anmelden", pfad: "/konto/anmelden" }, ...(o.registrierung ? [{ label: "Registrieren", pfad: "/konto/registrieren" }] : []));
  return nav;
}

/** Ziel von `/` ohne Startseite: erster Eintrag der Navigation, den die Besucherin sehen darf (Gäste: nur öffentliche Seiten). */
export function startZiel(navigation: readonly NavEintrag[], seiten: readonly { readonly pfad: string; readonly oeffentlich?: boolean }[], angemeldet: boolean): string {
  return navigation.find((n) => { const s = seiten.find((x) => x.pfad === n.pfad); return s && (s.oeffentlich || angemeldet); })?.pfad ?? "/konto/anmelden";
}

/** Rahmen der App: das Layout des Moduls (tenant.json `layout`) oder das Standard-Layout mit Kopf (Marke) und Fuß (Rechtslinks). */
export function AppRahmen({ rahmen, navigation, layout = StandardLayout, children }: { rahmen: RahmenAngaben; navigation: ReactNode; layout?: ComponentType<LayoutProps>; children: ReactNode }) {
  const kopf: KopfDaten = { name: rahmen.name, ...(rahmen.logo ? { logo: rahmen.logo } : {}) };
  const fuss: FussDaten = { ...(rahmen.fusszeile ? { text: rahmen.fusszeile } : {}), links: rahmen.rechtslinks };
  const Rahmen = layout;
  return <Rahmen kopf={kopf} fuss={fuss} navigation={navigation}>{children}</Rahmen>;
}

export async function starteApp(opt: AppOptionen, wurzel: HTMLElement = document.getElementById("app")!): Promise<void> {
  const startseite = opt.startseite ?? true;
  let router: SpaRouter | undefined;
  const api = erstelleApi({ beiNichtAngemeldet: () => { if (router) router.zugang.value = { angemeldet: false, rechte: [] }; } });
  const ui = await ladeUi(api);
  const Start = () => {
    const ziel = startZiel(ui.navigation, seitenListe, ui.angemeldet);
    if (typeof window !== "undefined" && window.location.pathname === "/") window.location.replace(ziel);
    return <p>Lädt …</p>;
  };
  const konto = kontoSeiten
    .filter((s) => ui.registrierung || s.pfad !== "/konto/registrieren")
    .map((s): SeiteDef => (s.pfad === "/konto/anmelden" ? { pfad: s.pfad, oeffentlich: true, ansicht: () => <AnmeldenSeite registrierung={ui.registrierung === true} standardZiel={startseite ? "/admin" : "/"} /> } : s));
  const { seiten, admin, fehler } = await ladeSeiten({
    module: ui.module,
    quellen: opt.quellen.seiten,
    adminQuellen: opt.quellen.admin,
    festeAdmin: { kernel: kernelAdmin, konto: kontoAdmin },
    eigene: [
      ...(startseite ? [] : [{ pfad: "/", oeffentlich: true, ansicht: Start } as SeiteDef]),
      ...konto,
      { pfad: "/admin", angemeldet: true, ansicht: () => <AdminStart eintraege={admin} /> },
    ],
  });
  const seitenListe = seiten;
  const bl = await ladeBloecke({ module: ui.module, quellen: opt.quellen.bloecke });
  const ly = await ladeLayouts({ module: ui.module, quellen: opt.quellen.layouts ?? {} });
  const layout = waehleLayout(ly.registry, ui.layout);
  for (const f of [...fehler, ...bl.fehler, ...ly.fehler, ...(layout.fehler ? [layout.fehler] : [])]) console.error(f);
  router = new SpaRouter(seiten, window, { anmeldePfad: "/konto/anmelden", zugang: ui });
  router.start();
  document.title = opt.rahmen.name;
  const nav = appNavigation({
    rahmen: opt.rahmen.navigation, modul: ui.navigation, angemeldet: ui.angemeldet, registrierung: ui.registrierung === true,
    verwaltung: admin.some((a) => ui.rechte.includes(a.recht)), startseite,
  });
  createRoot(wurzel).render(
    <RouterProvider router={router}>
      <BlockRegistryProvider registry={bl.registry}>
        <AppRahmen rahmen={opt.rahmen} layout={layout.rahmen} navigation={nav.length ? <Navigation eintraege={nav} label="Menü" /> : null}>
          {ui.angemeldet && <ZustimmungsHinweis api={api} />}
          <Ansicht
            nichtGefunden={<h1>Seite nicht gefunden</h1>} verboten={<h1>Kein Zugriff</h1>}
            admin={(inhalt) => <AdminShell eintraege={admin}>{inhalt}</AdminShell>}
          />
        </AppRahmen>
        <Toasts />
      </BlockRegistryProvider>
    </RouterProvider>,
  );
}
