import type { Umgebung } from "./router.js";

/** Browser-Ersatz für Tests: merkt sich Navigationen. */
export function fakeUmgebung(start = "/") {
  const u = new URL(start, "https://mandant.test");
  const hoerer = new Set<() => void>();
  const log: string[] = [];
  const umgebung: Umgebung & { log: string[]; zurueck(pfad: string): void } = {
    location: {
      get pathname() { return u.pathname; },
      get search() { return u.search; },
      get hash() { return u.hash; },
      origin: u.origin,
      assign: (url) => { log.push(`assign ${url}`); },
    },
    history: {
      pushState: (_d, _x, url) => { log.push(`push ${url}`); setze(url); },
      replaceState: (_d, _x, url) => { log.push(`replace ${url}`); setze(url); },
    },
    addEventListener: (_t, f) => { hoerer.add(f); },
    removeEventListener: (_t, f) => { hoerer.delete(f); },
    log,
    zurueck(pfad) { setze(pfad); for (const f of hoerer) f(); },
  };
  function setze(url: string) {
    const n = new URL(url, u.href);
    u.pathname = n.pathname; u.search = n.search; u.hash = n.hash;
  }
  return umgebung;
}
