import { ApiFehler, Button, Card, erstelleApi, Input, zeigeToast, type AdminSeiteDef, type Api, type SeitenProps } from "@mylib/web";
import { useCallback, useEffect, useState, type FormEvent } from "react";

/**
 * Verwaltung des Moduls moderation (Recht moderation.bearbeiten): offene Meldungen abschließen,
 * aktive Sperren ansehen, setzen und aufheben. CSS: css/moderation.css, nur Tokens.
 * `start` ist für Tests: dann lädt die Seite nichts nach.
 */

export interface Meldung {
  readonly id: string; readonly melderId: string; readonly gemeldetId: string; readonly quelle: string | null; readonly inhaltId: string | null;
  readonly grund: string; readonly text: string; readonly status: "offen" | "erledigt" | "verworfen"; readonly erstellt: string; readonly offenGegenPerson?: number;
}
export interface Sperre { readonly id: string; readonly userId: string; readonly von: string; readonly grund: string; readonly bis: string | null; readonly erstellt: string }

const fehlerText = (e: unknown) => (e instanceof ApiFehler ? e.message : "Das hat nicht geklappt");
const datum = (s: string) => new Date(s).toLocaleString("de-AT");

/** Link auf den gemeldeten Inhalt, soweit die Quelle eine eigene Seite hat. */
export function inhaltsLink(m: Pick<Meldung, "quelle" | "inhaltId">): string | null {
  if (!m.inhaltId) return null;
  return m.quelle === "board" ? `/board/${encodeURIComponent(m.inhaltId)}` : null;
}

function MeldungsKarte({ m, api, beiAenderung }: { m: Meldung; api: Api; beiAenderung: () => void }) {
  const [notiz, setNotiz] = useState("");
  const [fehler, setFehler] = useState<string | undefined>();
  async function abschliessen(status: "erledigt" | "verworfen") {
    setFehler(undefined);
    try {
      await api(`/api/moderation/meldungen/${encodeURIComponent(m.id)}/abschliessen`, { methode: "POST", body: { status, ...(notiz.trim() ? { notiz: notiz.trim() } : {}) } });
      zeigeToast(status === "erledigt" ? "Meldung erledigt" : "Meldung verworfen");
      beiAenderung();
    } catch (e) { setFehler(fehlerText(e)); }
  }
  const link = inhaltsLink(m);
  return (
    <li>
      <Card>
        <p><strong>{m.grund}</strong> · {m.quelle ?? "ohne Quelle"} · {datum(m.erstellt)}{m.offenGegenPerson && m.offenGegenPerson > 1 ? ` · ${m.offenGegenPerson} offene Meldungen gegen diese Person` : ""}</p>
        {m.text && <p className="moderation-text">{m.text}</p>}
        <p><small>Gemeldet: {m.gemeldetId}</small>{link && <> · <a href={link}>Inhalt ansehen</a></>}</p>
        <Input label="Notiz" value={notiz} maxLength={2000} onChange={(e) => setNotiz(e.target.value)} />
        {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
        <div className="moderation-aktionen">
          <Button onClick={() => void abschliessen("erledigt")}>Erledigt</Button>
          <Button variante="sekundaer" onClick={() => void abschliessen("verworfen")}>Verwerfen</Button>
        </div>
      </Card>
    </li>
  );
}

export function AdminMeldungen({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: readonly Meldung[] }) {
  const [liste, setListe] = useState<readonly Meldung[] | undefined>(start);
  const [fehler, setFehler] = useState<string | undefined>();
  const laden = useCallback(async (signal?: AbortSignal) => {
    try { setListe((await api<{ meldungen: Meldung[] }>("/api/moderation/meldungen", { query: { status: "offen" }, signal })).meldungen); setFehler(undefined); }
    catch (e) { if (!signal?.aborted) setFehler(fehlerText(e)); }
  }, [api]);
  useEffect(() => { if (start) return; const ab = new AbortController(); void laden(ab.signal); return () => ab.abort(); }, [start, laden]);
  return (
    <div className="moderation-admin">
      <h1>Meldungen</h1>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {liste === undefined ? <p>Lädt …</p> : liste.length === 0 ? <p>Keine offenen Meldungen.</p> : (
        <ul className="moderation-liste" aria-label="Offene Meldungen">{liste.map((m) => <MeldungsKarte key={m.id} m={m} api={api} beiAenderung={() => void laden()} />)}</ul>
      )}
    </div>
  );
}

/** Body für `POST /api/moderation/sperre`; Stunden leer = bis zur Aufhebung. */
export function sperrBody(f: { userId: string; grund: string; stunden: string }) {
  const n = Number(f.stunden);
  return { userId: f.userId.trim(), grund: f.grund.trim(), ...(f.stunden.trim() && Number.isInteger(n) && n > 0 ? { stunden: n } : {}) };
}

export function AdminSperren({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: readonly Sperre[] }) {
  const [liste, setListe] = useState<readonly Sperre[] | undefined>(start);
  const [userId, setUserId] = useState("");
  const [grund, setGrund] = useState("");
  const [stunden, setStunden] = useState("");
  const [fehler, setFehler] = useState<string | undefined>();
  const laden = useCallback(async (signal?: AbortSignal) => {
    try { setListe((await api<{ sperren: Sperre[] }>("/api/moderation/sperren", { signal })).sperren); setFehler(undefined); }
    catch (e) { if (!signal?.aborted) setFehler(fehlerText(e)); }
  }, [api]);
  useEffect(() => { if (start) return; const ab = new AbortController(); void laden(ab.signal); return () => ab.abort(); }, [start, laden]);
  async function sperren(e: FormEvent) {
    e.preventDefault();
    try { await api("/api/moderation/sperre", { methode: "POST", body: sperrBody({ userId, grund, stunden }) }); zeigeToast("Gesperrt"); setUserId(""); setGrund(""); setStunden(""); await laden(); }
    catch (x) { setFehler(fehlerText(x)); }
  }
  async function aufheben(s: Sperre) {
    const g = window.prompt("Grund für die Aufhebung") ?? "";
    if (!g.trim()) return;
    try { await api(`/api/moderation/sperre/${encodeURIComponent(s.userId)}/aufheben`, { methode: "POST", body: { grund: g.trim() } }); zeigeToast("Sperre aufgehoben"); await laden(); }
    catch (x) { setFehler(fehlerText(x)); }
  }
  return (
    <div className="moderation-admin">
      <h1>Sperren</h1>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {liste === undefined ? <p>Lädt …</p> : liste.length === 0 ? <p>Keine aktiven Sperren.</p> : (
        <ul className="moderation-liste" aria-label="Aktive Sperren">
          {liste.map((s) => (
            <li key={s.id}><Card>
              <p><strong>{s.userId}</strong> · {s.bis ? `bis ${datum(s.bis)}` : "bis zur Aufhebung"}</p>
              <p>{s.grund} <small>(seit {datum(s.erstellt)})</small></p>
              <Button variante="sekundaer" onClick={() => void aufheben(s)}>Aufheben</Button>
            </Card></li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => void sperren(e)} aria-labelledby="moderation-sperren-titel">
        <h2 id="moderation-sperren-titel">Person sperren</h2>
        <Input label="Nutzer-ID" required value={userId} onChange={(e) => setUserId(e.target.value)} />
        <Input label="Grund" required maxLength={500} value={grund} onChange={(e) => setGrund(e.target.value)} />
        <Input label="Stunden" inputMode="numeric" hinweis="Leer = bis zur Aufhebung" value={stunden} onChange={(e) => setStunden(e.target.value)} />
        <Button type="submit">Sperren</Button>
      </form>
    </div>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/moderation", titel: "Meldungen", recht: "moderation.bearbeiten", ansicht: () => <AdminMeldungen /> },
  { pfad: "/admin/moderation/sperren", titel: "Sperren", recht: "moderation.bearbeiten", ansicht: () => <AdminSperren /> },
];
