import { ApiFehler, Button, Card, Input, erstelleApi, type AdminSeiteDef, type Api, type SeitenProps } from "@mylib/web";
import { useEffect, useState } from "react";
import { Sterne } from "./bewertungen";

/**
 * Verwaltung des Moduls bewertungen (Recht bewertungen.freigeben): offene Bewertungen freigeben oder ablehnen, freie entfernen.
 * CSS: module/bewertungen/css/bewertungen.css, nur Tokens. `api` und `start` sind für Tests und Vorschau.
 */

export type Status = "offen" | "frei";
export interface AdminEintrag { readonly id: string; readonly produktId: string; readonly sterne: number; readonly text: string | null; readonly anzeigename: string | null; readonly erstellt: string; readonly status: Status }
export interface AdminListe { readonly bewertungen: readonly AdminEintrag[]; readonly weiter: string | null }

const fehlerText = (e: unknown, fallback: string) => (e instanceof ApiFehler ? e.message : fallback);

function Zeile({ b, api, danach }: { b: AdminEintrag; api: Api; danach: () => void }) {
  const [grund, setGrund] = useState("");
  const [fehler, setFehler] = useState("");
  const tun = async (f: () => Promise<unknown>) => { setFehler(""); try { await f(); danach(); } catch (e) { setFehler(fehlerText(e, "Aktion fehlgeschlagen")); } };
  return (
    <li className="bewertungen-admin-zeile">
      <Card>
        <p><Sterne n={b.sterne} /> <span className="bewertungen-meta">{b.anzeigename ?? "Anonym"} · Produkt {b.produktId} · {new Date(b.erstellt).toLocaleDateString("de-AT")}</span></p>
        {b.text && <p className="bewertungen-text">{b.text}</p>}
        <div className="bewertungen-aktionen">
          {b.status === "offen" && <Button onClick={() => void tun(() => api(`/api/bewertungen/${b.id}/freigeben`, { methode: "POST" }))}>Freigeben</Button>}
          <Input label="Grund" value={grund} maxLength={200} onChange={(e) => setGrund(e.target.value)} />
          <Button variante="sekundaer" disabled={grund.trim() === ""}
            onClick={() => void tun(() => api(`/api/bewertungen/${b.id}`, { methode: "DELETE", query: { grund: grund.trim() } }))}>
            {b.status === "offen" ? "Ablehnen" : "Entfernen"}
          </Button>
        </div>
        {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      </Card>
    </li>
  );
}

export function FreigabeSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: AdminListe }) {
  const [status, setStatus] = useState<Status>("offen");
  const [liste, setListe] = useState<AdminListe | undefined>(start);
  const [fehler, setFehler] = useState("");
  const [zaehler, setZaehler] = useState(0);

  useEffect(() => {
    if (start !== undefined && zaehler === 0 && status === "offen") return;
    const ab = new AbortController();
    api<AdminListe>("/api/bewertungen/admin", { query: { status }, signal: ab.signal })
      .then((l) => { setListe(l); setFehler(""); }, (e: unknown) => { if (!ab.signal.aborted) setFehler(fehlerText(e, "Laden fehlgeschlagen")); });
    return () => ab.abort();
  }, [api, start, status, zaehler]);

  async function mehr() {
    if (!liste?.weiter) return;
    try {
      const l = await api<AdminListe>("/api/bewertungen/admin", { query: { status, vor: liste.weiter } });
      setListe({ ...l, bewertungen: [...liste.bewertungen, ...l.bewertungen] });
    } catch (e) {
      setFehler(fehlerText(e, "Laden fehlgeschlagen"));
    }
  }

  return (
    <Card className="bewertungen-admin">
      <h1>Bewertungen</h1>
      <div className="mylib-feld">
        <label htmlFor="bewertungen-status">Anzeigen</label>
        <select id="bewertungen-status" value={status} onChange={(e) => { setListe(undefined); setStatus(e.target.value as Status); }}>
          <option value="offen">Wartet auf Freigabe</option>
          <option value="frei">Freigegeben</option>
        </select>
      </div>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {liste === undefined ? <p className="bewertungen-hinweis" aria-busy="true">Lädt …</p> : (
        <>
          <ul className="bewertungen-liste">
            {liste.bewertungen.map((b) => <Zeile key={b.id} b={b} api={api} danach={() => { setListe(undefined); setZaehler((z) => z + 1); }} />)}
          </ul>
          {liste.bewertungen.length === 0 && <p className="bewertungen-hinweis">Keine Bewertungen.</p>}
          {liste.weiter && <Button variante="sekundaer" onClick={() => void mehr()}>Mehr laden</Button>}
        </>
      )}
    </Card>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/bewertungen", titel: "Bewertungen", recht: "bewertungen.freigeben", ansicht: (p) => <FreigabeSeite {...p} /> },
];
