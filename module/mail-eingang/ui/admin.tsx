import { ApiFehler, Button, Card, Input, erstelleApi, zeigeToast, type AdminSeiteDef, type Api, type SeitenProps } from "@mylib/web";
import { useEffect, useState, type FormEvent } from "react";

/**
 * Admin-Seiten des Moduls mail-eingang (Handoff module/mail-eingang): Posteingang und Freigabe.
 * CSS: module/mail-eingang/css/mail-eingang.css, nur Tokens. `api` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 * Mailtext und Entwurf sind fremde Texte: sie stehen immer als Text da (React escaped), nie als HTML.
 */

export type MailStatus = "neu" | "eingestuft" | "fehler" | "ohne_text";
export interface MailZeile {
  readonly id: string; readonly absender: string; readonly betreff: string; readonly kategorie: string | null;
  readonly eingegangen: string; readonly status: MailStatus; readonly aktion: string | null;
  readonly entwurf: { readonly id: string; readonly status: "offen" | "gesendet" } | null;
}
export interface ListeDaten { readonly mails: readonly MailZeile[]; readonly weiter: string | null; readonly autoSend: boolean }
export interface MailDetail {
  readonly id: string; readonly absender: string; readonly betreff: string; readonly text: string | null; readonly kategorie: string | null;
  readonly eingegangen: string; readonly status: MailStatus; readonly aktion: string | null; readonly autoAntwort: boolean; readonly autoSend: boolean;
  readonly entwurf: { readonly id: string; readonly status: "offen" | "gesendet"; readonly empfaenger: string; readonly betreff: string; readonly text: string } | null;
}

const fehlerText = (e: unknown, sonst: string) => (e instanceof ApiFehler ? e.message : sonst);
const STATUS: Record<MailStatus, string> = { neu: "Neu", eingestuft: "Eingestuft", fehler: "Fehler", ohne_text: "Ohne Text" };
const KATEGORIE = /^[a-z][a-z0-9_]*$/;

/** Freigabe: der Text im Feld geht mit, der bearbeitete Text gewinnt. */
export function freigeben(api: Api, entwurfId: string, text: string) {
  return api<{ id: string; status: "gesendet" }>(`/api/mail-eingang/entwuerfe/${encodeURIComponent(entwurfId)}/freigeben`, { methode: "POST", body: { text } });
}
export function korrigiereKategorie(api: Api, mailId: string, kategorie: string) {
  return api<{ kategorie: string }>(`/api/mail-eingang/${encodeURIComponent(mailId)}/kategorie`, { methode: "POST", body: { kategorie } });
}
export const idAusSuche = (suche: string): string => new URLSearchParams(suche).get("id") ?? "";

function Auswahl({ label, wert, setze, optionen, leer }: { label: string; wert: string; setze: (v: string) => void; optionen: readonly [string, string][]; leer: string }) {
  return (
    <div className="mylib-feld">
      <label>
        {label}
        <select value={wert} onChange={(e) => setze(e.target.value)}>
          <option value="">{leer}</option>
          {optionen.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </select>
      </label>
    </div>
  );
}

const AutoSendHinweis = () => (
  <p className="mail-eingang-warnung" role="note">Automatisches Senden ist an: Antworten gehen ohne Freigabe raus.</p>
);

export function PosteingangSeite({ api = erstelleApi(), start }: { api?: Api; start?: ListeDaten }) {
  const [d, setD] = useState<ListeDaten | undefined>(start);
  const [status, setStatus] = useState("");
  const [kategorie, setKategorie] = useState("");

  const lade = async (vor?: string) => {
    try {
      const r = await api<ListeDaten>("/api/mail-eingang", { query: { status: status || undefined, kategorie: kategorie || undefined, vor } });
      setD(vor && d ? { ...r, mails: [...d.mails, ...r.mails] } : r);
    } catch (e) {
      zeigeToast(fehlerText(e, "Laden fehlgeschlagen"), { art: "fehler" });
    }
  };
  useEffect(() => {
    if (start !== undefined) return;
    void lade();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, kategorie]);

  const kategorien = [...new Set((d?.mails ?? []).map((m) => m.kategorie).filter((k): k is string => k !== null))].sort();
  return (
    <Card className="mail-eingang-seite">
      <h1>Posteingang</h1>
      {d?.autoSend && <AutoSendHinweis />}
      <div className="mail-eingang-filter">
        <Auswahl label="Status" wert={status} setze={setStatus} leer="alle" optionen={Object.entries(STATUS)} />
        <Auswahl label="Kategorie" wert={kategorie} setze={setKategorie} leer="alle" optionen={kategorien.map((k) => [k, k])} />
      </div>
      {d === undefined ? <p className="mail-eingang-hinweis" aria-busy="true">Lädt …</p> : (
        <table className="mail-eingang-tabelle">
          <thead><tr><th>Absender</th><th>Betreff</th><th>Kategorie</th><th>Eingegangen</th><th>Status</th><th>Entwurf</th></tr></thead>
          <tbody>
            {d.mails.map((m) => (
              <tr key={m.id}>
                <td>{m.absender}</td>
                <td><a href={`/admin/mail-eingang/freigabe?id=${encodeURIComponent(m.id)}`}>{m.betreff || "(ohne Betreff)"}</a></td>
                <td>{m.kategorie ?? "–"}</td>
                <td>{m.eingegangen}</td>
                <td>{STATUS[m.status]}</td>
                <td>{m.entwurf === null ? "nein" : m.entwurf.status === "offen" ? "ja, offen" : "ja, gesendet"}</td>
              </tr>
            ))}
            {d.mails.length === 0 && <tr><td colSpan={6} className="mail-eingang-hinweis">Keine Mails.</td></tr>}
          </tbody>
        </table>
      )}
      {d?.weiter && <Button variante="sekundaer" onClick={() => void lade(d.weiter!)}>Weitere laden</Button>}
    </Card>
  );
}

export function FreigabeSeite({ api = erstelleApi(), id, start, startOffen }: { api?: Api; id?: string; start?: MailDetail; startOffen?: ListeDaten }) {
  const [m, setM] = useState<MailDetail | undefined>(start);
  const [offen, setOffen] = useState<ListeDaten | undefined>(startOffen);
  const [text, setText] = useState(start?.entwurf?.text ?? "");
  const [kategorie, setKategorie] = useState("");
  const [fertig, setFertig] = useState(false);

  useEffect(() => {
    if (start !== undefined || startOffen !== undefined) return;
    const ab = new AbortController();
    const melde = (e: unknown) => { if (!ab.signal.aborted) zeigeToast(fehlerText(e, "Laden fehlgeschlagen"), { art: "fehler" }); };
    if (id) api<MailDetail>(`/api/mail-eingang/${encodeURIComponent(id)}`, { signal: ab.signal }).then((x) => { setM(x); setText(x.entwurf?.text ?? ""); }, melde);
    else api<ListeDaten>("/api/mail-eingang", { query: { status: "eingestuft" }, signal: ab.signal }).then(setOffen, melde);
    return () => ab.abort();
  }, [api, id, start, startOffen]);

  async function senden(e: FormEvent) {
    e.preventDefault();
    if (!m?.entwurf || m.entwurf.status !== "offen") return;
    try {
      await freigeben(api, m.entwurf.id, text);
      setFertig(true);
      setM({ ...m, entwurf: { ...m.entwurf, status: "gesendet", text } });
      zeigeToast("Antwort wird gesendet.", { art: "erfolg" });
    } catch (x) {
      zeigeToast(fehlerText(x, "Senden fehlgeschlagen"), { art: "fehler" });
    }
  }
  async function korrigieren(e: FormEvent) {
    e.preventDefault();
    if (!m || !KATEGORIE.test(kategorie)) return;
    try {
      await korrigiereKategorie(api, m.id, kategorie);
      setM({ ...m, kategorie });
      setKategorie("");
      zeigeToast("Kategorie gespeichert.", { art: "erfolg" });
    } catch (x) {
      zeigeToast(fehlerText(x, "Speichern fehlgeschlagen"), { art: "fehler" });
    }
  }
  async function loeschen() {
    if (!m || (typeof window !== "undefined" && !window.confirm("Mail und Entwurf endgültig löschen?"))) return;
    try {
      await api(`/api/mail-eingang/${encodeURIComponent(m.id)}`, { methode: "DELETE" });
      setM(undefined);
      setFertig(true);
      zeigeToast("Mail gelöscht.", { art: "erfolg" });
    } catch (x) {
      zeigeToast(fehlerText(x, "Löschen fehlgeschlagen"), { art: "fehler" });
    }
  }

  if (!id && start === undefined) {
    if (offen === undefined) return <p className="mail-eingang-hinweis" aria-busy="true">Lädt …</p>;
    const mitEntwurf = offen.mails.filter((x) => x.entwurf?.status === "offen");
    return (
      <Card className="mail-eingang-seite">
        <h1>Freigabe</h1>
        {offen.autoSend && <AutoSendHinweis />}
        <ul className="mail-eingang-liste">
          {mitEntwurf.map((x) => <li key={x.id}><a href={`/admin/mail-eingang/freigabe?id=${encodeURIComponent(x.id)}`}>{x.absender}: {x.betreff || "(ohne Betreff)"}</a></li>)}
          {mitEntwurf.length === 0 && <li className="mail-eingang-hinweis">Keine Entwürfe zur Freigabe.</li>}
        </ul>
      </Card>
    );
  }
  if (m === undefined) return fertig ? <p className="mail-eingang-hinweis">Erledigt.</p> : <p className="mail-eingang-hinweis" aria-busy="true">Lädt …</p>;
  const e = m.entwurf;
  return (
    <div className="mail-eingang-seite">
      <h1>Freigabe</h1>
      {m.autoSend && <AutoSendHinweis />}
      <div className="mail-eingang-spalten">
        <Card>
          <h2>Eingegangen</h2>
          <p className="mail-eingang-hinweis">{m.absender} · {m.eingegangen} · {STATUS[m.status]}{m.kategorie ? ` · ${m.kategorie}` : ""}</p>
          <h3>{m.betreff || "(ohne Betreff)"}</h3>
          <p className="mail-eingang-text">{m.text ?? "(kein Text)"}</p>
        </Card>
        <Card>
          <h2>Entwurf</h2>
          {e === null ? <p className="mail-eingang-hinweis">Zu dieser Mail gibt es keinen Entwurf.</p> : (
            <form onSubmit={(ev) => void senden(ev)}>
              <p className="mail-eingang-hinweis">An {e.empfaenger} · {e.betreff}</p>
              <div className="mylib-feld">
                <label htmlFor="mail-eingang-entwurf">Antworttext</label>
                <textarea id="mail-eingang-entwurf" value={text} maxLength={20000} rows={12} required disabled={e.status !== "offen"} onChange={(x) => setText(x.target.value)} />
              </div>
              <Button type="submit" disabled={e.status !== "offen" || text.trim() === ""}>{e.status === "offen" ? "Freigeben und senden" : "Gesendet"}</Button>
            </form>
          )}
        </Card>
      </div>
      <Card>
        <h2>Kategorie korrigieren</h2>
        <form onSubmit={(ev) => void korrigieren(ev)} className="mail-eingang-leiste">
          <Input label="Richtige Kategorie" value={kategorie} maxLength={100} pattern="[a-z][a-z0-9_]*" onChange={(x) => setKategorie(x.target.value)} />
          <Button type="submit" variante="sekundaer" disabled={!KATEGORIE.test(kategorie)}>Korrektur speichern</Button>
        </form>
        <p className="mail-eingang-hinweis">Der Name muss einer Kategorie der Automation entsprechen. Daraus lernt das Modell über Prompt und Bench.</p>
        <Button variante="sekundaer" onClick={() => void loeschen()}>Mail löschen</Button>
      </Card>
    </div>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/mail-eingang", titel: "Posteingang", recht: "mail-eingang.lesen", ansicht: () => <PosteingangSeite /> },
  {
    pfad: "/admin/mail-eingang/freigabe", titel: "Freigabe", recht: "mail-eingang.freigeben",
    ansicht: (_p: SeitenProps) => <FreigabeSeite id={idAusSuche(typeof location === "undefined" ? "" : location.search)} />,
  },
];
