import { useCallback, useEffect, useState } from "react";
import { erstelleApi, type Api } from "./api.js";
import { Button, Card } from "./atome/index.js";

/**
 * Hinweis auf offene Zustimmungen (k11): neue AGB-Fassung → Nutzer sieht den Hinweis, bis er zustimmt.
 * Fragt `GET /api/dsgvo/zustimmung` (nur angemeldet einbinden), Zustimmung per `POST`. Den Text zeigt die
 * Server-Seite `/dsgvo/<art>`. Nur Anzeige: was ohne Zustimmung gesperrt ist, entscheidet das Modul im Backend.
 */
export interface OffeneZustimmung { readonly art: "impressum" | "datenschutz" | "agb"; readonly version: string }

const NAMEN: Record<OffeneZustimmung["art"], string> = { agb: "Allgemeinen Geschäftsbedingungen", datenschutz: "Datenschutzerklärung", impressum: "Impressum" };

export function ZustimmungsHinweis({ api = erstelleApi(), start, sprache }: { api?: Api; start?: readonly OffeneZustimmung[]; sprache?: string }) {
  const [offen, setOffen] = useState<readonly OffeneZustimmung[] | null>(start ?? null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    api<{ offen: OffeneZustimmung[] }>("/api/dsgvo/zustimmung", { signal: ab.signal })
      .then((r) => setOffen(r.offen))
      .catch(() => { /* ohne Antwort kein Hinweis; das Backend prüft selbst */ });
    return () => ab.abort();
  }, [api, start]);

  const zustimmen = useCallback(async () => {
    if (!offen) return;
    setLaeuft(true);
    try {
      let rest: readonly OffeneZustimmung[] = offen;
      for (const z of offen) rest = (await api<{ offen: OffeneZustimmung[] }>("/api/dsgvo/zustimmung", { methode: "POST", body: z })).offen;
      setOffen(rest);
      setFehler(null);
    } catch (e) {
      setFehler(e instanceof Error ? e.message : "Fehler");
    } finally {
      setLaeuft(false);
    }
  }, [api, offen]);

  if (!offen || offen.length === 0) return null;
  const q = sprache ? `?sprache=${encodeURIComponent(sprache)}` : "";
  return (
    <Card className="mylib-zustimmung" role="region" aria-labelledby="mylib-zustimmung-titel">
      <h2 id="mylib-zustimmung-titel">Bitte zustimmen</h2>
      <ul>
        {offen.map((z) => (
          <li key={z.art}>Neue Fassung der <a href={`/dsgvo/${z.art}${q}`} target="_blank" rel="noopener">{NAMEN[z.art]}</a> (Version {z.version})</li>
        ))}
      </ul>
      {fehler && <p role="alert">{fehler}</p>}
      <Button disabled={laeuft} onClick={() => void zustimmen()}>Gelesen, ich stimme zu</Button>
    </Card>
  );
}
