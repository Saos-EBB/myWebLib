import { Card, erstelleApi, type Api, type SeiteDef } from "@mylib/web";
import { useState } from "react";
import { fehlerText, Laden, useDaten } from "./daten";
import { datum } from "./format";
import { BeitragTabelle, EinwilligungListe, MandatTabelle, type Vollstaendig } from "./teile";

/**
 * Seiten des Moduls mitglieder (F-mitglieder): die eigene Mitgliedschaft. CSS: module/mitglieder/css/mitglieder.css, nur Tokens.
 * `api` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach (`null` = keine Mitgliedschaft).
 */
export function IchSeite({ api = erstelleApi(), start }: { api?: Api; start?: Vollstaendig | null }) {
  const g = useDaten<Vollstaendig | null>(api, "/api/mitglieder/ich", start);
  const [fehler, setFehler] = useState("");
  // 404 = keine Mitgliedschaft; der Hook zeigt sonst die Kernel-Meldung, hier die klare Aussage.
  if (start === null || g.fehler === "Kein Mitglied zu diesem Konto") return <p className="mitglieder-hinweis">Zu diesem Konto gibt es keine Mitgliedschaft.</p>;
  return (
    <Laden g={g}>{(d) => d && (
      <Card className="mitglieder-seite">
        <h1>{d.mitglied.vorname} {d.mitglied.nachname}</h1>
        <dl>
          <div><dt>Mitgliedsart</dt><dd>{d.mitglied.mitgliedsart}</dd></div>
          <div><dt>Eintritt</dt><dd>{datum(d.mitglied.eintritt_am)}</dd></div>
          {d.mitglied.austritt_am && <div><dt>Austritt</dt><dd>{datum(d.mitglied.austritt_am)}</dd></div>}
          {d.mitglied.email && <div><dt>E-Mail</dt><dd>{d.mitglied.email}</dd></div>}
        </dl>
        <h2>Beiträge</h2>
        <BeitragTabelle beitraege={d.beitraege} />
        <h2>Lastschrift-Mandate</h2>
        <MandatTabelle mandate={d.mandate} />
        <h2>Einwilligungen</h2>
        <EinwilligungListe einwilligungen={d.einwilligungen} widerruf={(e) => {
          setFehler("");
          api(`/api/mitglieder/${d.mitglied.id}/einwilligungen/${e.id}/widerruf`, { methode: "POST" }).then(g.neu, (x: unknown) => setFehler(fehlerText(x)));
        }} />
        {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      </Card>
    )}</Laden>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/mitglieder/ich", angemeldet: true, ansicht: () => <IchSeite /> },
];
