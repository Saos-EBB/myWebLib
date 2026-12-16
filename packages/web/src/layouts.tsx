import type { ComponentType, ReactNode } from "react";
import { ladeModulRegistry } from "./registry.js";

/**
 * Layouts (f02 Schritt 3, Chat Nachr. 43): Module melden Layouts über `ui.layouts` an
 * (`<modul>/ui/layouts.tsx`, `export const layouts: LayoutDef[]`), `tenant.json` wählt eins mit `layout: "<modul>.<name>"`.
 * Ein Layout ordnet nur an (Navigation, Inhalt); Farben und Abstände kommen aus den Tokens.
 */
export interface LayoutProps {
  readonly navigation: ReactNode;
  readonly children: ReactNode;
  /** U-s1: Kopf mit Marke (Name, Logo); die Navigation steht dann im Kopf. Ohne: nur Navigation wie bisher. */
  readonly kopf?: KopfDaten;
  /** U-s1: Fußzeile mit Text und Links (Impressum, Datenschutz). */
  readonly fuss?: FussDaten;
}

export interface KopfDaten {
  readonly name: string;
  /** Pfad oder https-URL eines Bilds, dekorativ (der Name steht daneben). */
  readonly logo?: string;
  /** Ziel des Namens, Standard `/`. */
  readonly href?: string;
}

export interface FussDaten {
  readonly text?: string;
  readonly links: readonly { readonly label: string; readonly pfad: string }[];
}

export interface LayoutDef {
  /** `<modul>.<name>` */
  readonly name: string;
  readonly titel: string;
  readonly rahmen: ComponentType<LayoutProps>;
}

export type LayoutQuelle = () => Promise<{ readonly layouts: readonly LayoutDef[] }>;
export type LayoutRegistry = ReadonlyMap<string, LayoutDef & { readonly modul: string }>;

export function ladeLayouts(opt: {
  readonly module: readonly { readonly name: string; readonly layouts?: boolean }[];
  readonly quellen: Readonly<Record<string, LayoutQuelle>>;
}): Promise<{ registry: LayoutRegistry; fehler: string[] }> {
  return ladeModulRegistry<LayoutDef>({ was: "Layout-Datei", feld: "layouts", module: opt.module, quellen: opt.quellen, name: (d) => d.name });
}

/**
 * Ohne gewähltes Layout: Navigation, darunter der Inhalt. Mit `kopf` steht die Navigation im Kopf neben der Marke,
 * mit `fuss` folgt eine Fußzeile. CSS: `@mylib/web/css/layout.css`.
 */
export function StandardLayout({ navigation, children, kopf, fuss }: LayoutProps) {
  return (
    <>
      {kopf ? (
        <header className="mylib-kopf">
          <a className="mylib-marke" href={kopf.href ?? "/"}>
            {kopf.logo && <img src={kopf.logo} alt="" width={32} height={32} />}
            <span>{kopf.name}</span>
          </a>
          {navigation}
        </header>
      ) : navigation}
      <main className="mylib-layout-standard">{children}</main>
      {fuss && (
        <footer className="mylib-fuss">
          <div className="mylib-fuss-innen">
            {fuss.text && <span className="mylib-fuss-text">{fuss.text}</span>}
            {fuss.links.length > 0 && (
              <nav aria-label="Rechtliches">
                <ul>{fuss.links.map((l) => <li key={l.pfad}><a href={l.pfad}>{l.label}</a></li>)}</ul>
              </nav>
            )}
          </div>
        </footer>
      )}
    </>
  );
}

/** Layout laut `ui.layout` (Kernel). Unbekannt → Standard und eine Meldung, damit die Seite nie leer bleibt. */
export function waehleLayout(registry: LayoutRegistry, name: string | undefined): { rahmen: ComponentType<LayoutProps>; fehler?: string } {
  if (!name) return { rahmen: StandardLayout };
  const l = registry.get(name);
  return l ? { rahmen: l.rahmen } : { rahmen: StandardLayout, fehler: `Layout '${name}' gibt es im Build nicht, Standard-Layout aktiv` };
}
