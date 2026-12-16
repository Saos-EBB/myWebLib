import type { ReadonlySignal } from "@preact/signals-core";
import { createContext, useContext, useEffect, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from "react";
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

/** Wie `useRouter`, aber `null` ohne Provider (Static Export: Seiten ohne SPA-Router). */
export function useRouterOderNull(): SpaRouter | null {
  return useContext(RouterKontext);
}

export function useRouter(): SpaRouter {
  const r = useContext(RouterKontext);
  if (!r) throw new Error("useRouter ohne <RouterProvider>");
  return r;
}

/**
 * Rendert die Seite zum aktuellen Ort nach dem Wächter: `nichtGefunden`, `verboten` (angemeldet, Recht fehlt)
 * oder Weiterleitung zur Anmeldung (Gast auf geschützter Seite).
 */
export function Ansicht({ nichtGefunden, verboten, admin }: {
  nichtGefunden: ReactNode;
  verboten: ReactNode;
  /** Rahmen für Seiten unter `/admin` (z. B. `<AdminShell>`). */
  admin?: (inhalt: ReactNode) => ReactNode;
}) {
  const router = useRouter();
  const s = useWert(router.status);
  const ziel = s.art === "anmelden" ? s.ziel : null;
  useEffect(() => {
    if (ziel) router.navigiere(ziel, { ersetzen: true });
  }, [router, ziel]);
  switch (s.art) {
    case "seite": {
      const A = s.treffer.seite.ansicht;
      const inhalt = <A params={s.treffer.params} />;
      const p = s.treffer.seite.pfad;
      return admin && (p === "/admin" || p.startsWith("/admin/")) ? <>{admin(inhalt)}</> : inhalt;
    }
    case "nicht-gefunden":
      return <>{nichtGefunden}</>;
    case "verboten":
      return <>{verboten}</>;
    case "anmelden":
      return null;
  }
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
