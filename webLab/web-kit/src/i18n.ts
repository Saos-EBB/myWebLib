// Herkunft: alte Website (privat) pages/me/i18n/index.ts, als Fabrik, damit der Kunde nur seine Wörterbücher mitbringt.
// DE/EN ohne Reload: der deutsche Text steht schon im HTML, Umschalten tauscht nur
// textContent aller [data-i18n]-Elemente und die Attribute aus [data-i18n-attr]
// ("alt:key" oder "aria-label:key", mehrere mit ";"). Nichts wird neu gerendert,
// Scrollposition und Animationen bleiben.
type Lang = "de" | "en";

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

export function createI18n<K extends string>(de: Record<K, string>, en: Record<K, string>, storageKey = "lang") {
  const warned = new Set<string>();

  // frühere Wahl, sonst Browsersprache (en* → en), sonst de
  function initialLang(): Lang {
    try {
      const stored = localStorage.getItem(storageKey);
      if (stored === "de" || stored === "en") return stored;
    } catch { /* Speicher gesperrt */ }
    return navigator.language.toLowerCase().startsWith("en") ? "en" : "de";
  }

  let lang: Lang = initialLang();

  /** Text zu `key` in der aktuellen Sprache; leerer EN-Text fällt auf DE zurück (einmal gewarnt). */
  function t(key: K): string {
    if (lang === "de") return de[key];
    if (en[key]) return en[key];
    if (!warned.has(key)) {
      warned.add(key);
      console.warn(`[i18n] en-Text fehlt für "${key}", zeige de`);
    }
    return de[key];
  }

  /** Schreibt die aktuelle Sprache in alles unter `root` mit Schlüssel und in <html lang>. */
  function applyLang(root: ParentNode = document) {
    document.documentElement.lang = lang;
    root.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n as K); });
    root.querySelectorAll<HTMLElement>("[data-i18n-attr]").forEach((el) => {
      for (const pair of el.dataset.i18nAttr!.split(";")) {
        const [attr, key] = pair.split(":");
        el.setAttribute(attr, t(key as K));
      }
    });
    document.dispatchEvent(new Event(LANG_EVENT));
  }

  /** DE/EN-Knöpfe in `nav`, aria-pressed am aktuellen. */
  function initLangSwitch(nav: HTMLElement | null) {
    if (!nav) return;
    nav.innerHTML = (["de", "en"] as const).map((l) => `<button type="button" data-lang="${l}" lang="${l}">${l.toUpperCase()}</button>`).join("");
    const mark = () => nav.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === lang)));
    nav.addEventListener("click", (e) => {
      const next = (e.target as HTMLElement).closest("button")?.dataset.lang as Lang | undefined;
      if (!next || next === lang) return;
      lang = next;
      try { localStorage.setItem(storageKey, lang); } catch { /* nur dieser Besuch */ }
      applyLang();
      mark();
    });
    mark();
  }

  return {
    t,
    /** t(), escaped für Markup, das als String gebaut wird. */
    tHtml: (key: K) => t(key).replace(/[&<>"]/g, (c) => ESC[c]),
    currentLang: () => lang,
    applyLang,
    initLangSwitch,
  };
}

/** Wird nach jedem applyLang() auf document gefeuert, für Teile, die je Sprache formatieren. */
export const LANG_EVENT = "web-kit:lang";
