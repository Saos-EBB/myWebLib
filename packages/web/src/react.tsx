import type { ReadonlySignal } from "@preact/signals-core";
import { createContext, useContext, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";
import type { SpaRouter } from "./router.js";

/** Liest ein Signal und rendert neu, wenn es sich ändert. Mit Preact später durch @preact/signals ersetzbar. */
export function useWert<T>(s: ReadonlySignal<T>): T {
  return useSyncExternalStore(
    (neu) => s.subscribe(() => neu()),
    () => s.value,
    () => s.value,
  );
}

const RouterKontext = createContext<SpaRouter | null>(null);

export function RouterProvider({ router, children }: { router: SpaRouter; children: ReactNode }) {
  return <RouterKontext.Provider value={router}>{children}</RouterKontext.Provider>;
}

export function useRouter(): SpaRouter {
  const r = useContext(RouterKontext);
  if (!r) throw new Error("useRouter ohne <RouterProvider>");
  return r;
}

/** Rendert die Seite zum aktuellen Ort, sonst `nichtGefunden`. */
export function Ansicht({ nichtGefunden }: { nichtGefunden: ReactNode }) {
  const router = useRouter();
  const t = useWert(router.treffer);
  if (!t) return <>{nichtGefunden}</>;
  const A = t.seite.ansicht;
  return <A params={t.params} />;
}

/** `<a>` mit SPA-Navigation. Neuer Tab, Modifier-Tasten und `target` bleiben beim Browser. */
export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const router = useRouter();
  const klick = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (rest.target && rest.target !== "_self") return;
    if (rest.download !== undefined) return;
    e.preventDefault();
    router.navigiere(href);
  };
  return <a href={href} onClick={klick} {...rest} />;
}
