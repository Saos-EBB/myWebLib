import { ApiFehler, Button, erstelleApi, type AdminSeiteDef, type Api } from "@mylib/web";
import { useCallback, useEffect, useState } from "react";
import { BeefZeile, name, type BeefKurz } from "./seiten";

/** Admin-Seite des Moduls spiele: Beefs in der Freigabe (Recht `spiele.moderieren`). Der Chat-Auszug der Quelle fehlt (kein `chat`-Modul). */
export function FreigabeSeite({ api = erstelleApi(), start }: { api?: Api; start?: readonly BeefKurz[] }) {
  const [liste, setListe] = useState<readonly BeefKurz[] | undefined>(start);
  const [fehler, setFehler] = useState("");
  const laden = useCallback(() => {
    api<BeefKurz[]>("/api/spiele/beef/freigabe").then(setListe, (e: unknown) => setFehler(e instanceof ApiFehler ? e.message : "Laden fehlgeschlagen"));
  }, [api]);
  useEffect(() => { if (start === undefined) laden(); }, [laden, start]);
  async function los(id: string, art: "freigeben" | "ablehnen") {
    setFehler("");
    try {
      await (art === "freigeben" ? api(`/api/spiele/beef/${id}/freigeben`, { methode: "PATCH" }) : api(`/api/spiele/beef/${id}/ablehnen`, { methode: "DELETE" }));
      laden();
    } catch (e) { setFehler(e instanceof ApiFehler ? e.message : "Fehlgeschlagen"); }
  }
  return (
    <div className="spiele-freigabe">
      <h1>Beef-Freigabe</h1>
      {liste === undefined ? <p className="spiele-hinweis" aria-busy="true">Lädt …</p>
        : liste.length === 0 ? <p className="spiele-hinweis">Nichts zu prüfen.</p>
        : <ul className="spiele-liste">{liste.map((b) => (
          <BeefZeile key={b.id} b={b}>
            <span className="spiele-aktionen">
              <Button onClick={() => void los(b.id, "freigeben")}>Freigeben</Button>
              <Button variante="sekundaer" aria-label={`${name(b.initiatorName)} gegen ${name(b.zielName)} ablehnen`} onClick={() => void los(b.id, "ablehnen")}>Ablehnen</Button>
            </span>
          </BeefZeile>
        ))}</ul>}
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </div>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/spiele/freigabe", titel: "Beef-Freigabe", recht: "spiele.moderieren", ansicht: () => <FreigabeSeite /> },
];
