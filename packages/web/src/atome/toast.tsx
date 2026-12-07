import { signal } from "@preact/signals-core";
import { useWert } from "../react.js";

export type ToastArt = "info" | "erfolg" | "fehler";
export interface Toast {
  readonly id: number;
  readonly text: string;
  readonly art: ToastArt;
}

/** Warteschlange als Signal: höchstens `MAX_TOASTS` gleichzeitig, der älteste fällt raus. */
export const toasts = signal<readonly Toast[]>([]);
export const MAX_TOASTS = 3;
let naechste = 1;

export function schliesseToast(id: number): void {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

/** Zeigt eine Meldung, nach `dauerMs` weg (Fehler bleiben, bis sie geschlossen werden). */
export function zeigeToast(text: string, opt: { art?: ToastArt; dauerMs?: number } = {}): number {
  const art = opt.art ?? "info";
  const id = naechste++;
  toasts.value = [...toasts.value, { id, text, art }].slice(-MAX_TOASTS);
  const dauer = opt.dauerMs ?? (art === "fehler" ? 0 : 5000);
  if (dauer > 0) setTimeout(() => schliesseToast(id), dauer);
  return id;
}

/** Einmal pro App rendern. `aria-live`: Screenreader lesen neue Meldungen vor. */
export function Toasts({ schliessenText = "Schließen" }: { schliessenText?: string }) {
  const liste = useWert(toasts);
  return (
    <div className="mylib-toasts" aria-live="polite">
      {liste.map((t) => (
        <div key={t.id} className={`mylib-toast mylib-toast--${t.art}`} role={t.art === "fehler" ? "alert" : "status"}>
          <span>{t.text}</span>
          <button type="button" aria-label={schliessenText} onClick={() => schliesseToast(t.id)}>×</button>
        </div>
      ))}
    </div>
  );
}
