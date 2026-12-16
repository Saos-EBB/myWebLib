import { ApiFehler, erstelleApi, Link, type AdminSeiteDef, type Api, type SeitenProps } from "@mylib/web";
import { useEffect, useState } from "react";
import { STATUS_TEXT, TicketVerlauf, type Ticket } from "./seiten";

/** Verwaltung des Moduls support: alle Tickets mit Status-Filter, Antworten und Schließen (Recht support.bearbeiten). */

type Filter = "" | Ticket["status"];

export function AdminSupport({ api = erstelleApi(), start, offenId }: { api?: Api; start?: readonly Ticket[]; offenId?: string }) {
  const [liste, setListe] = useState<readonly Ticket[] | undefined>(start);
  const [filter, setFilter] = useState<Filter>("");
  const [offen, setOffen] = useState<string | undefined>(offenId);
  const [zaehler, setZaehler] = useState(0);
  const [fehler, setFehler] = useState<string | undefined>();
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    api<{ tickets: Ticket[] }>("/api/support", { query: { alle: "1", ...(filter ? { status: filter } : {}) }, signal: ab.signal })
      .then((r) => { setListe(r.tickets); setFehler(undefined); }, (e) => { if (!ab.signal.aborted) setFehler(e instanceof ApiFehler ? e.message : "Laden fehlgeschlagen"); });
    return () => ab.abort();
  }, [api, start, filter, zaehler]);
  const sichtbar = start ? start.filter((t) => !filter || t.status === filter) : liste;
  return (
    <div className="support-admin">
      <h1>Support</h1>
      <div className="mylib-feld">
        <label htmlFor="support-filter">Status</label>
        <select id="support-filter" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
          <option value="">alle</option>
          {(Object.keys(STATUS_TEXT) as Ticket["status"][]).map((s) => <option key={s} value={s}>{STATUS_TEXT[s]}</option>)}
        </select>
      </div>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {sichtbar === undefined ? <p>Lädt …</p> : sichtbar.length === 0 ? <p>Keine Anfragen.</p> : (
        <ul className="support-liste" aria-label="Tickets">
          {sichtbar.map((t) => (
            <li key={t.id}>
              <button type="button" className="support-link" onClick={() => setOffen(t.id)} aria-pressed={offen === t.id}>{t.betreff}</button>{" "}
              <span className={`support-status support-status--${t.status}`}>{STATUS_TEXT[t.status]}</span> <small>{t.email}</small>
            </li>
          ))}
        </ul>
      )}
      {offen && <TicketVerlauf key={offen} api={api} id={offen} team beiAenderung={() => setZaehler((z) => z + 1)} />}
      <p><Link href="/admin">Zurück zur Verwaltung</Link></p>
    </div>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/support", titel: "Support", recht: "support.bearbeiten", ansicht: (_p: SeitenProps) => <AdminSupport /> },
];
