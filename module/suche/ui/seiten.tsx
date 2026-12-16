import { ApiFehler, Link, erstelleApi, zeigeToast, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useEffect, useState } from "react";
import { SuchFormular } from "./formular";

/**
 * Seite `/suche` (Handoff module/suche). Liest `q` aus der Adresse, fragt `GET /api/suche` und zeigt die Treffer.
 * `api`, `q` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 * Der Auszug kommt als Klartext und wird als Text gesetzt, nie als HTML.
 */

export interface Treffer { readonly modul: string; readonly id: string; readonly titel: string; readonly pfad: string; readonly auszug?: string }

const RELATIV = /^\/[^/]/;

/** `q` aus `?q=…`; ohne Browser (Server-Rendering, Test) leer. */
export function frage(search: string | undefined = globalThis.location?.search): string {
  return (new URLSearchParams(search ?? "").get("q") ?? "").trim().slice(0, 100);
}

export function TrefferListe({ treffer }: { treffer: readonly Treffer[] }) {
  if (treffer.length === 0) return <p className="suche-hinweis">Keine Treffer.</p>;
  return (
    <ol className="suche-treffer">
      {treffer.map((t) => (
        <li key={`${t.modul}:${t.id}`}>
          {/* Nur relative Pfade werden zum Link (der Index lässt nichts anderes zu, hier zusätzlich). */}
          {RELATIV.test(t.pfad) ? <Link href={t.pfad}>{t.titel}</Link> : <span>{t.titel}</span>}
          {t.auszug && <p className="suche-auszug">{t.auszug}</p>}
          <small className="suche-quelle">{t.modul}</small>
        </li>
      ))}
    </ol>
  );
}

export function SuchSeite({ api = erstelleApi(), q: qStart, start }: Partial<SeitenProps> & { api?: Api; q?: string; start?: readonly Treffer[] }) {
  const q = qStart ?? frage();
  const [treffer, setTreffer] = useState<readonly Treffer[] | undefined>(start);
  const [fehler, setFehler] = useState(false);

  useEffect(() => {
    if (start !== undefined || q.length < 2) return;
    const ab = new AbortController();
    setFehler(false);
    api<{ treffer: Treffer[] }>(`/api/suche?q=${encodeURIComponent(q)}`, { signal: ab.signal })
      .then((r) => setTreffer(r.treffer), (e: unknown) => {
        if (ab.signal.aborted) return;
        setFehler(true);
        zeigeToast(e instanceof ApiFehler && e.status === 429 ? "Zu viele Suchanfragen, bitte kurz warten." : "Suche fehlgeschlagen.", { art: "fehler" });
      });
    return () => ab.abort();
  }, [api, q, start]);

  return (
    <main className="suche-seite">
      <h1>Suche</h1>
      <SuchFormular wert={q} />
      {q.length < 2 ? null
        : fehler ? <p className="suche-hinweis" role="alert">Die Suche ist gerade nicht erreichbar.</p>
        : treffer === undefined ? <p className="suche-hinweis" aria-busy="true">Lädt …</p>
        : <TrefferListe treffer={treffer} />}
    </main>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/suche", oeffentlich: true, ansicht: SuchSeite },
];
