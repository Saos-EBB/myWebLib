import { ApiFehler, Button, Card, erstelleApi, zeigeToast, type AdminSeiteDef, type Api, type SeitenProps } from "@mylib/web";
import { useCallback, useEffect, useState } from "react";
import { heuteWien, tagFenster, zeitAnzeige, type Ressource } from "./seiten";

/** Verwaltung des Moduls termine: Tagesliste mit Anwesenheit (Handoff module/termine). CSS: css/termine.css. */

export interface Eintrag {
  readonly id: string;
  readonly ressourceId: string;
  readonly beginn: string;
  readonly ende: string;
  readonly status: string;
  readonly name: string;
  readonly email: string;
  readonly teilnahmeBestaetigt: boolean;
  readonly noShow: number;
}

const STATUS: Record<string, string> = {
  bestaetigt: "bestätigt", gehalten: "gehalten", storniert: "storniert", abgelaufen: "abgelaufen", erschienen: "erschienen", nicht_erschienen: "nicht erschienen",
};

/** `POST /api/termine/:id/anwesenheit`. 409 (nicht mehr bestätigt) kommt als Text zurück. */
export async function markiere(api: Api, id: string, erschienen: boolean): Promise<{ ok: true } | { ok: false; text: string }> {
  try {
    await api(`/api/termine/${encodeURIComponent(id)}/anwesenheit`, { methode: "POST", body: { erschienen } });
    return { ok: true };
  } catch (e) {
    return { ok: false, text: e instanceof ApiFehler && e.status === 409 ? "Der Termin ist nicht mehr bestätigt." : "Speichern fehlgeschlagen." };
  }
}

export function AdminTermine({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: { ressourcen: readonly Ressource[]; liste: readonly Eintrag[] } }) {
  const [ressourcen, setRessourcen] = useState<readonly Ressource[] | undefined>(start?.ressourcen);
  const [rid, setRid] = useState(start?.ressourcen[0]?.id ?? "");
  const [tag, setTag] = useState(() => heuteWien());
  const [liste, setListe] = useState<readonly Eintrag[] | undefined>(start?.liste);
  const [zaehler, setZaehler] = useState(0);

  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    api<Ressource[]>("/api/termine/ressourcen", { signal: ab.signal })
      .then((r) => { setRessourcen(r); setRid((alt) => alt || r[0]?.id || ""); }, () => { if (!ab.signal.aborted) setRessourcen([]); });
    return () => ab.abort();
  }, [api, start]);

  useEffect(() => {
    if (start || !rid || !tag) return;
    const ab = new AbortController();
    const f = tagFenster(tag);
    api<Eintrag[]>("/api/termine/verwaltung", { query: { ressource: rid, von: f.von, bis: f.bis }, signal: ab.signal })
      .then(setListe, () => { if (!ab.signal.aborted) { setListe([]); zeigeToast("Die Termine konnten nicht geladen werden.", { art: "fehler" }); } });
    return () => ab.abort();
  }, [api, start, rid, tag, zaehler]);

  const setze = useCallback(async (id: string, erschienen: boolean) => {
    const r = await markiere(api, id, erschienen);
    if (!r.ok) zeigeToast(r.text, { art: "fehler" });
    setZaehler((z) => z + 1);
  }, [api]);

  if (ressourcen === undefined) return <p className="termine-hinweis" aria-busy="true">Lädt …</p>;
  return (
    <Card className="termine-karte termine-admin">
      <h1>Termine</h1>
      <div className="termine-filter">
        <div className="mylib-feld">
          <label htmlFor="termine-admin-ressource">Ressource</label>
          <select id="termine-admin-ressource" value={rid} onChange={(e) => setRid(e.target.value)}>
            {ressourcen.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>
        <div className="mylib-feld">
          <label htmlFor="termine-admin-tag">Tag</label>
          <input id="termine-admin-tag" type="date" value={tag} onChange={(e) => setTag(e.target.value)} />
        </div>
      </div>
      {liste === undefined ? <p className="termine-hinweis" aria-busy="true">Lädt …</p>
        : liste.length === 0 ? <p className="termine-hinweis">An diesem Tag gibt es keine Termine.</p>
        : (
          <table className="termine-tabelle">
            <thead><tr><th>Zeit</th><th>Name</th><th>E-Mail</th><th>Status</th><th>Zähler</th><th>Anwesenheit</th></tr></thead>
            <tbody>
              {liste.map((t) => (
                <tr key={t.id}>
                  <td>{zeitAnzeige(t.beginn)}</td>
                  <td>{t.name}</td>
                  <td>{t.email}</td>
                  <td>{STATUS[t.status] ?? t.status}{t.teilnahmeBestaetigt && <span title="Teilnahme bestätigt"> ✓</span>}</td>
                  <td>{t.noShow > 0 ? `${t.noShow}× nicht erschienen` : ""}</td>
                  <td>
                    {t.status === "bestaetigt" && (
                      <>
                        <Button variante="sekundaer" onClick={() => void setze(t.id, true)}>erschienen</Button>
                        <Button variante="leise" onClick={() => void setze(t.id, false)}>nicht erschienen</Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </Card>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/termine", titel: "Termine", recht: "termine.verwalten", ansicht: (p) => <AdminTermine {...p} /> },
];
