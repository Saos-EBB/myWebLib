import { ApiFehler, Button, Card, erstelleApi, Link, verbindeEchtzeit, type Api, type EchtzeitVerbindung, type SeiteDef } from "@mylib/web";
import { useCallback, useEffect, useState } from "react";

/**
 * Seite des Moduls benachrichtigungen: Liste („Neuigkeiten“), „alle gelesen“, live per Kernel-SSE, Zähler im Seitentitel.
 * CSS: module/benachrichtigungen/css/benachrichtigungen.css, nur Tokens. `start` ist für Tests: dann lädt die Seite nichts nach.
 */

export interface Benachrichtigung {
  readonly id: string;
  readonly typ: string;
  readonly bezug: string;
  readonly daten: Record<string, unknown>;
  readonly erstellt: string;
  readonly aktualisiert: string;
  readonly gelesen: string | null;
}
export interface Liste { readonly benachrichtigungen: readonly Benachrichtigung[]; readonly ungelesen: number }

const TEXTE: Record<string, string> = {
  "chat.nachricht_gesendet": "Neue Nachricht",
  "matching.treffer": "Neuer Treffer",
  "board.antwort": "Neue Antwort auf deinen Aushang",
  "support.antwort": "Antwort vom Support",
};
/** Anzeigetext je Typ; unbekannter Typ allgemein. */
export const textFuer = (typ: string) => TEXTE[typ] ?? "Neuigkeit";
/** Ziel je Typ; unbekannter Typ ohne Link. Der Bezug ist eine UUID aus der DB und wird trotzdem kodiert. */
export function zielFuer(b: Pick<Benachrichtigung, "typ" | "bezug">): string | null {
  const id = encodeURIComponent(b.bezug);
  switch (b.typ) {
    case "chat.nachricht_gesendet": return `/chat/${id}`;
    case "board.antwort": return `/board/${id}`;
    case "matching.treffer": return "/matching/treffer";
    case "support.antwort": return `/support/tickets/${id}`;
    default: return null;
  }
}
/** Seitentitel mit Zähler: „(3) Neuigkeiten“. */
export const titelMitZaehler = (n: number, basis = "Neuigkeiten") => (n > 0 ? `(${n}) ${basis}` : basis);

/** Live-Event → neuer Stand der Liste. `neu` ersetzt die Zeile mit gleichem Bezug/Typ (zusammengeführte), `gelesen` setzt nur den Zähler. */
export function nachEvent(alt: Liste, event: string, daten: unknown): Liste {
  const d = (daten ?? {}) as { benachrichtigung?: Benachrichtigung; ungelesen?: number };
  if (typeof d.ungelesen !== "number") return alt;
  if (event === "benachrichtigungen.neu" && d.benachrichtigung) {
    const n = d.benachrichtigung;
    return { benachrichtigungen: [n, ...alt.benachrichtigungen.filter((x) => x.id !== n.id)], ungelesen: d.ungelesen };
  }
  if (event === "benachrichtigungen.gelesen") {
    return { benachrichtigungen: alt.benachrichtigungen.map((x) => (x.gelesen ? x : { ...x, gelesen: new Date().toISOString() })), ungelesen: d.ungelesen };
  }
  return alt;
}

const datum = (s: string) => new Date(s).toLocaleString("de-AT");

export function NeuigkeitenSeite({ api = erstelleApi(), start, echtzeit }: { api?: Api; start?: Liste; echtzeit?: EchtzeitVerbindung | null }) {
  const [liste, setListe] = useState<Liste | undefined>(start);
  const [fehler, setFehler] = useState<string | undefined>();
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    api<Liste>("/api/benachrichtigungen", { signal: ab.signal }).then(setListe, (e) => { if (!ab.signal.aborted) setFehler(e instanceof ApiFehler ? e.message : "Laden fehlgeschlagen"); });
    return () => ab.abort();
  }, [api, start]);
  useEffect(() => {
    const e = echtzeit === undefined ? (typeof EventSource === "undefined" ? null : verbindeEchtzeit()) : echtzeit;
    if (!e) return;
    const ab = e.auf((event, daten) => setListe((alt) => (alt ? nachEvent(alt, event, daten) : alt)));
    return () => { ab(); if (echtzeit === undefined) e.schliessen(); };
  }, [echtzeit]);
  useEffect(() => {
    if (!liste || typeof document === "undefined") return;
    document.title = titelMitZaehler(liste.ungelesen);
  }, [liste]);
  const alleGelesen = useCallback(async () => {
    try {
      await api("/api/benachrichtigungen/gelesen", { methode: "POST", body: {} });
      setListe((alt) => (alt ? nachEvent(alt, "benachrichtigungen.gelesen", { ungelesen: 0 }) : alt));
    } catch (e) { setFehler(e instanceof ApiFehler ? e.message : "Das hat nicht geklappt"); }
  }, [api]);
  if (!liste) return fehler ? <p role="alert" className="mylib-feld-fehler">{fehler}</p> : <p>Lädt …</p>;
  return (
    <section className="neuigkeiten">
      <h1>{titelMitZaehler(liste.ungelesen)}</h1>
      <p aria-live="polite" className="neuigkeiten-zaehler">{liste.ungelesen === 0 ? "Alles gelesen" : `${liste.ungelesen} ungelesen`}</p>
      {liste.ungelesen > 0 && <Button variante="sekundaer" onClick={() => void alleGelesen()}>Alle gelesen</Button>}
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {liste.benachrichtigungen.length === 0 ? <p>Noch nichts Neues.</p> : (
        <ul className="neuigkeiten-liste" aria-label="Neuigkeiten">
          {liste.benachrichtigungen.map((b) => {
            const ziel = zielFuer(b);
            return (
              <li key={b.id} className={b.gelesen ? "neuigkeiten-gelesen" : "neuigkeiten-neu"}>
                <Card>
                  {ziel ? <Link href={ziel}>{textFuer(b.typ)}</Link> : <span>{textFuer(b.typ)}</span>} <small>{datum(b.aktualisiert)}</small>
                  {!b.gelesen && <strong className="neuigkeiten-punkt"> · neu</strong>}
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export const seiten: SeiteDef[] = [{ pfad: "/benachrichtigungen", angemeldet: true, ansicht: () => <NeuigkeitenSeite /> }];
