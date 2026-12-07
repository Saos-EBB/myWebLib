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

/** Ohne gewähltes Layout: Navigation, darunter der Inhalt. */
export function StandardLayout({ navigation, children }: LayoutProps) {
  return (
    <>
      {navigation}
      <main className="mylib-layout-standard">{children}</main>
    </>
  );
}

/** Layout laut `ui.layout` (Kernel). Unbekannt → Standard und eine Meldung, damit die Seite nie leer bleibt. */
export function waehleLayout(registry: LayoutRegistry, name: string | undefined): { rahmen: ComponentType<LayoutProps>; fehler?: string } {
  if (!name) return { rahmen: StandardLayout };
  const l = registry.get(name);
  return l ? { rahmen: l.rahmen } : { rahmen: StandardLayout, fehler: `Layout '${name}' gibt es im Build nicht, Standard-Layout aktiv` };
}
