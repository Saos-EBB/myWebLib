import { computed, signal, type ReadonlySignal } from "@preact/signals-core";
import { vergleiche } from "./pfad.js";
import type { Seite } from "./seiten.js";

/** Das Stück Browser, das der Router braucht. In Tests ersetzbar. */
export interface Umgebung {
  readonly location: { readonly pathname: string; readonly search: string; readonly hash: string; readonly origin: string; assign(url: string): void };
  readonly history: { pushState(data: unknown, unused: string, url: string): void; replaceState(data: unknown, unused: string, url: string): void };
  addEventListener(typ: "popstate", f: () => void): void;
  removeEventListener(typ: "popstate", f: () => void): void;
  scrollTo?(x: number, y: number): void;
}

export interface Ort {
  readonly pfad: string;
  readonly suche: string;
}

export interface Treffer {
  readonly seite: Seite;
  readonly params: Readonly<Record<string, string>>;
}

/** Was der Kernel über den Nutzer sagt (`GET /api/kernel/ui`). */
export interface Zugang {
  readonly angemeldet: boolean;
  readonly rechte: readonly string[];
}

export const GAST: Zugang = { angemeldet: false, rechte: [] };

/** Ergebnis des Wächters für den aktuellen Ort. */
export type Status =
  | { readonly art: "seite"; readonly treffer: Treffer }
  | { readonly art: "nicht-gefunden" }
  | { readonly art: "anmelden"; readonly ziel: string }
  | { readonly art: "verboten" };

export interface RouterOptionen {
  /** Wohin Gäste bei geschützten Seiten geschickt werden, mit `?zurueck=<pfad>`. */
  readonly anmeldePfad?: string;
  readonly zugang?: Zugang;
}

export function darf(seite: Seite, z: Zugang): boolean {
  if (seite.oeffentlich) return true;
  if (!z.angemeldet) return false;
  return seite.recht === undefined || z.rechte.includes(seite.recht);
}

export class SpaRouter {
  private readonly _ort;
  readonly ort: ReadonlySignal<Ort>;
  /** Passende Seite zum aktuellen Ort oder null (404 bzw. Seite vom Backend). */
  readonly treffer: ReadonlySignal<Treffer | null>;
  /** Treffer nach dem Wächter. */
  readonly status: ReadonlySignal<Status>;
  readonly zugang;
  readonly anmeldePfad: string;

  constructor(
    readonly seiten: readonly Seite[],
    private readonly umgebung: Umgebung,
    opt: RouterOptionen = {},
  ) {
    this.anmeldePfad = opt.anmeldePfad ?? "/konto/anmelden";
    this._ort = signal<Ort>(this.leseOrt());
    this.ort = this._ort;
    /** Nach Login/Logout neu setzen (z. B. aus `ladeUi`). */
    this.zugang = signal<Zugang>(opt.zugang ?? GAST);
    this.treffer = computed(() => this.finde(this._ort.value.pfad));
    this.status = computed<Status>(() => {
      const t = this.treffer.value;
      if (!t) return { art: "nicht-gefunden" };
      const z = this.zugang.value;
      if (darf(t.seite, z)) return { art: "seite", treffer: t };
      if (z.angemeldet) return { art: "verboten" };
      const { pfad, suche } = this._ort.value;
      return { art: "anmelden", ziel: `${this.anmeldePfad}?zurueck=${encodeURIComponent(pfad + suche)}` };
    });
  }

  finde(pfad: string): Treffer | null {
    let bester: (Treffer & { rang: string }) | null = null;
    for (const seite of this.seiten) {
      const t = vergleiche(seite.teile, pfad);
      if (t && (!bester || t.rang < bester.rang)) bester = { seite, params: t.params, rang: t.rang };
    }
    return bester && { seite: bester.seite, params: bester.params };
  }

  /**
   * Gleicher Origin und eine SPA-Seite passt: ohne Neuladen. Sonst (fremde Seite, vom Backend
   * gerenderte SEO-Seite wie /inhalte, /katalog): normale Navigation.
   */
  navigiere(ziel: string, opt: { ersetzen?: boolean } = {}): void {
    const url = new URL(ziel, this.umgebung.location.origin + this.umgebung.location.pathname);
    if (url.origin !== this.umgebung.location.origin || !this.finde(url.pathname)) {
      this.umgebung.location.assign(url.href);
      return;
    }
    const neu = url.pathname + url.search + url.hash;
    if (opt.ersetzen) this.umgebung.history.replaceState(null, "", neu);
    else this.umgebung.history.pushState(null, "", neu);
    this._ort.value = { pfad: url.pathname, suche: url.search };
    if (!url.hash) this.umgebung.scrollTo?.(0, 0);
  }

  /** Zurück/Vor des Browsers. Gibt eine Stopp-Funktion zurück. */
  start(): () => void {
    const f = () => {
      this._ort.value = this.leseOrt();
    };
    this.umgebung.addEventListener("popstate", f);
    return () => this.umgebung.removeEventListener("popstate", f);
  }

  private leseOrt(): Ort {
    return { pfad: this.umgebung.location.pathname, suche: this.umgebung.location.search };
  }
}

/**
 * `?zurueck=` nach der Anmeldung: nur Pfade dieser Seite, sonst `/`. Verhindert offene Weiterleitung
 * (`//boese.test`, `/\boese.test`, `https://…`).
 */
export function sichererZurueck(wert: string | null | undefined): string {
  if (!wert || !wert.startsWith("/") || wert.startsWith("//") || wert.includes("\\")) return "/";
  try {
    const u = new URL(wert, "https://x.invalid");
    return u.origin === "https://x.invalid" ? u.pathname + u.search + u.hash : "/";
  } catch {
    return "/";
  }
}
