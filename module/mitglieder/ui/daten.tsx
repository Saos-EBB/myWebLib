import { ApiFehler, type Api } from "@mylib/web";
import { useEffect, useState, type ReactNode } from "react";

/** Gemeinsame Bausteine der Mitglieder-Seiten. `start` (Testdaten) verhindert das Nachladen. */

export interface Geladen<T> { readonly daten: T | undefined; readonly fehler: string; readonly neu: () => void }

/** Lädt `pfad` (GET), mit `start` nur nach `neu()`. Fehler als Text, ohne Interna (die Meldung kommt aus dem Kernel). */
export function useDaten<T>(api: Api, pfad: string, start?: T): Geladen<T> {
  const [daten, setDaten] = useState<T | undefined>(start);
  const [fehler, setFehler] = useState("");
  const [zaehler, setZaehler] = useState(0);
  useEffect(() => {
    if (start !== undefined && zaehler === 0) return;
    const ab = new AbortController();
    api<T>(pfad, { signal: ab.signal }).then(
      (d) => { setDaten(d); setFehler(""); },
      (e: unknown) => { if (!ab.signal.aborted) setFehler(e instanceof ApiFehler ? e.message : "Laden fehlgeschlagen"); });
    return () => ab.abort();
  }, [api, pfad, start, zaehler]);
  return { daten, fehler, neu: () => setZaehler((z) => z + 1) };
}

export const fehlerText = (e: unknown, fallback = "Fehlgeschlagen") => (e instanceof ApiFehler ? e.message : fallback);

export function Laden<T>({ g, children }: { g: Geladen<T>; children: (d: T) => ReactNode }) {
  if (g.fehler && g.daten === undefined) return <p role="alert" className="mylib-feld-fehler">{g.fehler}</p>;
  if (g.daten === undefined) return <p className="mitglieder-hinweis" aria-busy="true">Lädt …</p>;
  return <>{children(g.daten)}</>;
}

export const KEINE_RECHTE: readonly string[] = [];
export const hat = (rechte: readonly string[], r: string) => rechte.includes(r);
