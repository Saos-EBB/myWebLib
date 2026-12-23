// Herkunft: alte Website (privat) src/core/consent.ts, src/music/youtube.ts (Muster der Einwilligungs-Box).
// Einwilligung je Fremddienst: wird erst nach Zustimmung geladen, im Browser gemerkt (localStorage),
// auf der Datenschutzseite widerrufbar (`revokeConsent`). Schlüssel-Präfix und Dienst-IDs
// gibt die Seite vor, z. B. hasConsent("meineseite-", "video"). Leeren der Website-Daten widerruft ebenfalls.

/** Voller Speicherschlüssel: Präfix + Dienst-ID. */
const keyOf = (prefix: string, id: string) => `${prefix}${id}-consent`;

export function hasConsent(prefix: string, id: string): boolean {
  try {
    return localStorage.getItem(keyOf(prefix, id)) === "1";
  } catch {
    return false; // Speicher gesperrt: die Abfrage erscheint beim nächsten Mal wieder
  }
}

export function grantConsent(prefix: string, id: string): void {
  try {
    localStorage.setItem(keyOf(prefix, id), "1");
  } catch {
    // Speicher gesperrt: es wurde auch nichts gemerkt
  }
}

export function revokeConsent(prefix: string, id: string): void {
  try {
    localStorage.removeItem(keyOf(prefix, id));
  } catch {
    // Speicher gesperrt: es war auch nichts gemerkt
  }
}

export interface AskOptions {
  /** Schlüssel-Präfix und Dienst-ID wie bei hasConsent. */
  prefix: string;
  id: string;
  /** Hinweistext: was lädt, von wem. */
  text: string;
  /** Beschriftung der Zustimmung („Abspielen“) und des Abbruchs. */
  accept: string;
  cancel: string;
  /** Link zur Datenschutzseite (optional). */
  privacyHref?: string;
  privacyLabel?: string;
  /** Element, unter dem der Hinweis erscheint (z. B. der Abspiel-Knopf); sonst unten mittig. */
  anchor?: HTMLElement;
}

/**
 * Hinweis-Dialog vor dem Laden eines externen Skripts: „Abspielen“ merkt die Einwilligung
 * und löst mit true auf, „Abbrechen“, Escape oder ein Klick daneben mit false.
 * Mit gemerkter Einwilligung kommt sofort true, ohne Dialog.
 */
export function askBeforeLoad(o: AskOptions): Promise<boolean> {
  if (hasConsent(o.prefix, o.id)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const box = document.createElement("div");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", o.id);
    box.style.cssText = "position:fixed;z-index:1000;padding:12px;background:var(--bg,#fff);color:var(--text,#111);border:1px solid var(--line,#888);border-radius:8px";
    const p = document.createElement("p");
    p.textContent = o.text;
    if (o.privacyHref) {
      const a = document.createElement("a");
      a.href = o.privacyHref;
      a.textContent = ` ${o.privacyLabel ?? o.privacyHref}`;
      p.append(a);
    }
    const ok = document.createElement("button");
    ok.type = "button";
    ok.textContent = o.accept;
    const no = document.createElement("button");
    no.type = "button";
    no.textContent = o.cancel;
    box.append(p, ok, no);
    document.body.append(box);

    // unter dem Anker, auf den Bildschirm begrenzt (nie über den Rand eines Handys hinaus)
    const margin = 12;
    const width = Math.min(300, window.innerWidth - margin * 2);
    box.style.width = `${width}px`;
    const r = o.anchor?.getBoundingClientRect();
    box.style.top = r ? `${r.bottom + 10}px` : "auto";
    if (!r) box.style.bottom = `${margin}px`;
    const left = r ? r.left + r.width / 2 - width / 2 : (window.innerWidth - width) / 2;
    box.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - width - margin))}px`;

    const done = (yes: boolean) => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onOutside, true);
      box.remove();
      if (yes) grantConsent(o.prefix, o.id);
      else o.anchor?.focus();
      resolve(yes);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") done(false); };
    // Klick daneben schließt nur den Hinweis (Capture, verschluckt), öffnet nie, was darunter liegt
    const onOutside = (e: Event) => {
      const t = e.target as Node;
      if (box.contains(t) || o.anchor?.contains(t)) return;
      e.preventDefault();
      e.stopPropagation();
      done(false);
    };
    ok.addEventListener("click", () => done(true));
    no.addEventListener("click", () => done(false));
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onOutside, true);
    ok.focus();
  });
}
