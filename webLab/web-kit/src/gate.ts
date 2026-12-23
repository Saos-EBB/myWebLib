// Herkunft: alte Website (privat) pages/saos/dev-gate.ts.
// Passwort-Schranke vor einer Seite. Nur der SHA-256-Hash steht im Code (und ist damit öffentlich):
// das hält Neugierige draußen, nicht Entschlossene. Darum ein LANGES Passwort nehmen.
// Es zählen nur Buchstaben und Ziffern, Groß-/Kleinschreibung nicht (Tastaturlayout und Autofill
// stören nicht). Öffnet, sobald die Eingabe passt. Danach bleibt dieser Browser freigeschaltet
// (localStorage, nur der Hash). Hash erzeugen: `printf %s "meinpasswort" | sha256sum` (kleingeschrieben, ohne Sonderzeichen).

export interface GateOptions {
  /** SHA-256 (hex) des normalisierten Passworts. */
  hash: string;
  /** Speicherschlüssel für „freigeschaltet“. */
  storageKey: string;
  /** Beschriftungen. */
  labels?: { placeholder: string; button: string; wrong: string };
  /** Ohne crypto.subtle (nur https/localhost): in der Entwicklung durchlassen. Standard false. */
  allowInsecureDev?: boolean;
}

async function sha256(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function passwordGate(o: GateOptions): Promise<void> {
  const labels = o.labels ?? { placeholder: "Passwort", button: "Rein", wrong: "Falsch." };
  try { if (localStorage.getItem(o.storageKey) === o.hash) return Promise.resolve(); } catch { /* weiter zur Abfrage */ }
  // Ohne crypto.subtle kann nichts geprüft werden: geschlossen bleiben (fail-closed)
  if (!globalThis.crypto?.subtle) return o.allowInsecureDev ? Promise.resolve() : new Promise(() => {});

  return new Promise((resolve) => {
    const root = document.createElement("form");
    root.className = "gate";
    root.style.cssText = "position:fixed;inset:0;display:grid;place-items:center;padding:16px;background:var(--bg,#fff)";
    const box = document.createElement("div");
    const input = document.createElement("input");
    input.type = "password";
    input.name = "pw";
    input.placeholder = labels.placeholder;
    input.autocomplete = "off";
    input.setAttribute("aria-label", labels.placeholder);
    const button = document.createElement("button");
    button.type = "submit";
    button.textContent = labels.button;
    const msg = document.createElement("p");
    msg.setAttribute("role", "alert");
    box.append(input, button, msg);
    root.append(box);
    document.body.append(root);
    input.focus();

    const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
    let open = false;
    const check = async (final: boolean) => {
      if (open) return;
      if ((await sha256(norm(input.value))) !== o.hash) {
        if (final) { msg.textContent = labels.wrong; input.select(); }
        return;
      }
      open = true;
      try { localStorage.setItem(o.storageKey, o.hash); } catch { /* privater Modus: nächstes Mal wieder fragen */ }
      root.remove();
      resolve();
    };
    input.addEventListener("input", () => { msg.textContent = ""; void check(false); });
    root.addEventListener("submit", (e) => { e.preventDefault(); void check(true); });
  });
}
