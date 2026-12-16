import { ApiFehler, Button, Card, erstelleApi, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useState } from "react";

/**
 * Testkasse (Anbieter `fake`): die Seite, auf die `zahlung.starten` zeigt (`/zahlung/fake/:id`). Nur für Entwicklung und Tests;
 * die API-Routen dahinter gibt es nur mit NODE_ENV development/test, im Betrieb (stripe) bleibt die Seite wirkungslos (404 der API).
 * Danach geht es auf `/bestellung/status` (der Link der Bestellung liegt in der Sitzung). CSS: css/zahlung.css, nur Tokens.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Ausgang = "bezahlen" | "ablehnen";
export async function schliesse(api: Api, id: string, was: Ausgang): Promise<{ ok: true } | { ok: false; text: string }> {
  if (!UUID.test(id)) return { ok: false, text: "Diese Zahlung gibt es nicht." };
  try {
    await api(`/api/zahlung/fake/${id}/${was}`, { methode: "POST" });
    return { ok: true };
  } catch (e) {
    return { ok: false, text: e instanceof ApiFehler && e.status === 404 ? "Diese Zahlung gibt es nicht oder die Testkasse ist aus." : "Das hat nicht geklappt. Bitte versuche es noch einmal." };
  }
}

export function TestkassenSeite({ params, api, weiter }: Partial<SeitenProps> & { api?: Api; weiter?: (ziel: string) => void }) {
  const client = api ?? erstelleApi();
  const [fehler, setFehler] = useState("");
  const [laeuft, setLaeuft] = useState(false);
  const id = params?.id ?? "";
  async function los(was: Ausgang) {
    setLaeuft(true); setFehler("");
    const r = await schliesse(client, id, was);
    setLaeuft(false);
    if (r.ok) (weiter ?? ((z: string) => location.assign(z)))("/bestellung/status");
    else setFehler(r.text);
  }
  return (
    <Card className="zahlung-testkasse">
      <h1>Testkasse</h1>
      <p className="zahlung-hinweis">Hier wird nicht wirklich bezahlt. Diese Seite gibt es nur zum Ausprobieren.</p>
      <p>
        <Button disabled={laeuft} onClick={() => void los("bezahlen")}>Bezahlen</Button>
        <Button variante="sekundaer" disabled={laeuft} onClick={() => void los("ablehnen")}>Ablehnen</Button>
      </p>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </Card>
  );
}

export const seiten: SeiteDef[] = [{ pfad: "/zahlung/fake/:id", oeffentlich: true, ansicht: (p) => <TestkassenSeite {...p} /> }];
