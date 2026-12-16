import { ApiFehler, Button, Card, erstelleApi, type AdminSeiteDef, type Api } from "@mylib/web";
import { useEffect, useState } from "react";

/**
 * Admin-Seite des Moduls orte: Anzahl der Orte und Import aus der eingestellten Datenquelle.
 * CSS: module/orte/css/orte.css, nur Tokens. `stand` und `ergebnis` sind für Tests und Vorschau.
 */

export interface Stand { readonly anzahl: number; readonly datenquelle: boolean }
export interface ImportErgebnis {
  readonly neu: number;
  readonly aktualisiert: number;
  readonly uebersprungen: number;
  readonly fehler: readonly { readonly zeile: number; readonly grund: string }[];
}

export function OrteAdmin({ api = erstelleApi(), stand: start, ergebnis: erg }: { api?: Api; stand?: Stand; ergebnis?: ImportErgebnis }) {
  const [stand, setStand] = useState<Stand | undefined>(start);
  const [ergebnis, setErgebnis] = useState<ImportErgebnis | undefined>(erg);
  const [laeuft, setLaeuft] = useState(false);
  const [fehler, setFehler] = useState("");

  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    api<Stand>("/api/orte/stand", { signal: ab.signal }).then(setStand, (e: unknown) => { if (!ab.signal.aborted) setFehler(e instanceof ApiFehler ? e.message : "Laden fehlgeschlagen"); });
    return () => ab.abort();
  }, [api, start]);

  async function importieren() {
    setLaeuft(true); setFehler("");
    try {
      setErgebnis(await api<ImportErgebnis>("/api/orte/import", { methode: "POST", body: {} }));
      setStand(await api<Stand>("/api/orte/stand"));
    } catch (e) {
      setFehler(e instanceof ApiFehler ? e.message : "Import fehlgeschlagen");
    } finally {
      setLaeuft(false);
    }
  }

  if (!stand) return fehler ? <p role="alert" className="orte-fehler">{fehler}</p> : <p className="orte-hinweis" aria-busy="true">Lädt …</p>;
  return (
    <Card className="orte-admin">
      <h1>Orte</h1>
      <p>{stand.anzahl} Orte gespeichert.</p>
      {stand.datenquelle
        ? <Button type="button" disabled={laeuft} onClick={() => void importieren()}>{laeuft ? "Import läuft …" : "Import starten"}</Button>
        : <p className="orte-hinweis">Keine Datenquelle eingestellt (Einstellung <code>datenquelle</code> des Moduls).</p>}
      {fehler && <p role="alert" className="orte-fehler">{fehler}</p>}
      {ergebnis && (
        <section aria-label="Ergebnis des Imports">
          <dl>
            <div><dt>Neu</dt><dd>{ergebnis.neu}</dd></div>
            <div><dt>Aktualisiert</dt><dd>{ergebnis.aktualisiert}</dd></div>
            <div><dt>Übersprungen</dt><dd>{ergebnis.uebersprungen}</dd></div>
          </dl>
          {ergebnis.fehler.length > 0 && (
            <>
              <h2>Fehlerhafte Zeilen</h2>
              <ul>{ergebnis.fehler.map((f) => <li key={f.zeile}>Zeile {f.zeile}: {f.grund}</li>)}</ul>
            </>
          )}
        </section>
      )}
    </Card>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/orte", titel: "Orte", recht: "orte.verwalten", ansicht: () => <OrteAdmin /> },
];
