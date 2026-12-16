import { ApiFehler, Card, erstelleApi, type AdminSeiteDef, type Api } from "@mylib/web";
import { useEffect, useState } from "react";

/** Verwaltung des Moduls kontakt (Recht kontakt.lesen): Anfragen mit Status-Filter, nur Lesen. CSS: css/kontakt.css. */

export type Status = "neu" | "beantwortet" | "abgeschlossen";
export interface Anfrage {
  readonly id: string; readonly name: string; readonly email: string; readonly telefon: string | null; readonly nachricht: string;
  readonly status: Status; readonly erstellt: string; readonly angebote: readonly { id: string; status: string; betragCent: number | null }[];
}
const STATUS_TEXT: Record<Status, string> = { neu: "Neu", beantwortet: "Beantwortet", abgeschlossen: "Abgeschlossen" };
const zeit = new Intl.DateTimeFormat("de-AT", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Vienna" });

export function AnfragenSeite({ api = erstelleApi(), start, filter: startFilter }: { api?: Api; start?: readonly Anfrage[]; filter?: Status | "" }) {
  const [filter, setFilter] = useState<Status | "">(startFilter ?? "");
  const [liste, setListe] = useState<readonly Anfrage[] | undefined>(start);
  const [fehler, setFehler] = useState("");
  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    setListe(undefined);
    api<{ anfragen: Anfrage[] }>("/api/kontakt/anfragen", { query: { status: filter || undefined }, signal: ab.signal })
      .then((r) => setListe(r.anfragen), (e: unknown) => { if (!ab.signal.aborted) setFehler(e instanceof ApiFehler && e.status === 403 ? "Dafür fehlt das Recht." : "Laden fehlgeschlagen."); });
    return () => ab.abort();
  }, [api, start, filter]);
  return (
    <Card className="kontakt-admin">
      <h1>Anfragen</h1>
      <div className="mylib-feld">
        <label htmlFor="kontakt-status">Status</label>
        <select id="kontakt-status" value={filter} onChange={(e) => setFilter(e.target.value as Status | "")}>
          <option value="">Alle</option>
          {(Object.keys(STATUS_TEXT) as Status[]).map((s) => <option key={s} value={s}>{STATUS_TEXT[s]}</option>)}
        </select>
      </div>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {liste === undefined && !fehler ? <p className="kontakt-hinweis" aria-busy="true">Lädt …</p> : (
        <table className="kontakt-tabelle">
          <thead><tr><th scope="col">Eingang</th><th scope="col">Name</th><th scope="col">Kontakt</th><th scope="col">Nachricht</th><th scope="col">Status</th><th scope="col">Angebote</th></tr></thead>
          <tbody>
            {(liste ?? []).map((a) => (
              <tr key={a.id}>
                <td>{zeit.format(new Date(a.erstellt))}</td><td>{a.name}</td>
                <td><a href={`mailto:${a.email}`}>{a.email}</a>{a.telefon ? <><br />{a.telefon}</> : null}</td>
                <td className="kontakt-nachricht">{a.nachricht}</td><td>{STATUS_TEXT[a.status]}</td><td>{a.angebote.length}</td>
              </tr>
            ))}
            {(liste ?? []).length === 0 && <tr><td colSpan={6}>Keine Anfragen.</td></tr>}
          </tbody>
        </table>
      )}
    </Card>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/kontakt", titel: "Anfragen", recht: "kontakt.lesen", ansicht: () => <AnfragenSeite /> },
];
