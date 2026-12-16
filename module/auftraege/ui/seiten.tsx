import { ApiFehler, Button, Card, Dialog, erstelleApi, zeigeToast, type Api, type SeiteDef } from "@mylib/web";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

/**
 * Seite des Moduls auftraege für Mitarbeitende (Handoff module/auftraege): meine Aufträge mit dem Grund der Zuweisung,
 * Zurückgeben (mit Pflicht-Grund) und Abschließen. CSS: module/auftraege/css/auftraege.css, nur Tokens.
 * Keine Zahlen, keine Vergleiche, keine Sortierung je Person. `api` und `start` sind für Tests und Vorschau.
 */
export interface MeinAuftrag {
  readonly id: string; readonly titel: string; readonly beschreibung: string; readonly kategorie: string | null;
  readonly von: string | null; readonly bis: string | null; readonly regel: string; readonly grund: string;
}

export const REGEL_TEXT: Record<string, string> = {
  qualifikation: "Qualifikation", verfuegbar: "Verfügbarkeit", wenigste_offene: "Wenigste offene Aufträge", reihum: "Reihum", manuell: "Von Hand zugewiesen",
};

const fehlerText = (e: unknown, sonst: string) => (e instanceof ApiFehler ? e.message : sonst);

/** Der Grund geht immer mit; ohne Grund (nur Leerraum) schickt die Seite nichts. */
export function zurueckgeben(api: Api, id: string, grund: string) {
  const g = grund.trim();
  if (!g) return Promise.reject(new Error("Grund fehlt"));
  return api(`/api/auftraege/${encodeURIComponent(id)}/zurueckgeben`, { methode: "POST", body: { grund: g } });
}
export const abschliessen = (api: Api, id: string) => api(`/api/auftraege/${encodeURIComponent(id)}/abschliessen`, { methode: "POST" });

export function GrundDialog({ offen, titel, beiSchliessen, beiSenden, davor, gesperrt = false }: {
  offen: boolean; titel: string; beiSchliessen: () => void; beiSenden: (grund: string) => void; davor?: ReactNode; gesperrt?: boolean;
}) {
  const [grund, setGrund] = useState("");
  return (
    <Dialog offen={offen} beiSchliessen={beiSchliessen} titel={titel}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); if (grund.trim() && !gesperrt) { beiSenden(grund); setGrund(""); } }}>
        {davor}
        <div className="mylib-feld">
          <label htmlFor="auftraege-grund">Grund (Pflicht)</label>
          <textarea id="auftraege-grund" rows={3} maxLength={500} required value={grund} onChange={(e) => setGrund(e.target.value)} />
        </div>
        <div className="auftraege-knoepfe">
          <Button variante="sekundaer" onClick={beiSchliessen}>Abbrechen</Button>
          <Button type="submit" disabled={!grund.trim() || gesperrt}>Senden</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function MeineSeite({ api = erstelleApi(), start }: { api?: Api; start?: readonly MeinAuftrag[] }) {
  const [liste, setListe] = useState<readonly MeinAuftrag[] | undefined>(start);
  const [frage, setFrage] = useState<string | null>(null);

  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    api<{ auftraege: MeinAuftrag[] }>("/api/auftraege/meine", { signal: ab.signal })
      .then((x) => setListe(x.auftraege), (e: unknown) => { if (!ab.signal.aborted) zeigeToast(fehlerText(e, "Laden fehlgeschlagen"), { art: "fehler" }); });
    return () => ab.abort();
  }, [api, start]);

  const weg = (id: string) => setListe((l) => l?.filter((x) => x.id !== id));
  async function zurueck(grund: string) {
    const id = frage;
    setFrage(null);
    if (!id) return;
    try { await zurueckgeben(api, id, grund); weg(id); zeigeToast("Zurückgegeben", { art: "erfolg" }); } catch (e) { zeigeToast(fehlerText(e, "Zurückgeben fehlgeschlagen"), { art: "fehler" }); }
  }
  async function fertig(id: string) {
    try { await abschliessen(api, id); weg(id); zeigeToast("Abgeschlossen", { art: "erfolg" }); } catch (e) { zeigeToast(fehlerText(e, "Abschließen fehlgeschlagen"), { art: "fehler" }); }
  }

  if (liste === undefined) return <p className="auftraege-hinweis" aria-busy="true">Lädt …</p>;
  return (
    <div className="auftraege-seite">
      <h1>Meine Aufträge</h1>
      {liste.length === 0 && <p className="auftraege-hinweis">Keine offenen Aufträge.</p>}
      <ul className="auftraege-liste">
        {liste.map((a) => (
          <li key={a.id}>
            <Card>
              <h2>{a.titel}</h2>
              {a.kategorie && <p className="auftraege-hinweis">Kategorie {a.kategorie}</p>}
              {a.beschreibung && <p className="auftraege-text">{a.beschreibung}</p>}
              <p className="auftraege-grund"><strong>{REGEL_TEXT[a.regel] ?? a.regel}:</strong> {a.grund}</p>
              <div className="auftraege-knoepfe">
                <Button variante="sekundaer" onClick={() => setFrage(a.id)}>Zurückgeben</Button>
                <Button onClick={() => void fertig(a.id)}>Abschließen</Button>
              </div>
            </Card>
          </li>
        ))}
      </ul>
      <GrundDialog offen={frage !== null} titel="Auftrag zurückgeben" beiSchliessen={() => setFrage(null)} beiSenden={(g) => void zurueck(g)} />
    </div>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/auftraege", recht: "auftraege.bearbeiten", ansicht: () => <MeineSeite /> },
];
