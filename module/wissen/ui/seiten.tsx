import { ApiFehler, Button, Card, Dialog, Input, erstelleApi, ladeUi, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useEffect, useState, type FormEvent } from "react";

/**
 * Seiten des Moduls wissen (F-wissen). CSS: module/wissen/css/wissen.css, nur Tokens.
 * Muster: module/profil/ui. `api` und `start*` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 * Alle Texte aus Backend und Sprachmodell werden als Text gerendert (React-Escaping), nie als HTML.
 */

export interface Quelle { readonly dokumentId: string; readonly titel: string; readonly chunkNr: number; readonly auszug: string }
export interface Antwort { readonly antwort: string; readonly quellen: readonly Quelle[] }
export interface Dokument {
  readonly id: string; readonly titel: string; readonly besitzer: string; readonly freigabe: boolean;
  readonly quelle: string; readonly status: "neu" | "fertig" | "fehler"; readonly erstellt: string;
}
export interface Einstellungen { readonly formular: string; readonly maxTextBytes: number }
export interface DokStart { readonly dokumente: readonly Dokument[]; readonly ich: string; readonly rechte: readonly string[]; readonly einstellungen: Einstellungen | null }

const STATUS: Record<Dokument["status"], string> = { neu: "wird verarbeitet", fertig: "fertig", fehler: "fehlgeschlagen" };
const meldung = (e: unknown, sonst: string) => (e instanceof ApiFehler ? e.message : sonst);

export function AntwortAnzeige({ a }: { a: Antwort }) {
  return (
    <Card className="wissen-antwort-karte">
      <p className="wissen-antwort">{a.antwort}</p>
      {a.quellen.length > 0 && (
        <section aria-label="Quellen">
          <h2>Quellen</h2>
          <ul className="wissen-quellen">
            {a.quellen.map((q, i) => (
              <li key={`${q.dokumentId}-${q.chunkNr}-${i}`}>
                <strong>{q.titel}</strong> <small>Abschnitt {q.chunkNr + 1}</small>
                <div>{q.auszug}</div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Card>
  );
}

export function FrageSeite({ api = erstelleApi(), start, startFehler = "", startBusy = false }: Partial<SeitenProps> & { api?: Api; start?: Antwort | null; startFehler?: string; startBusy?: boolean }) {
  const [frage, setFrage] = useState("");
  const [antwort, setAntwort] = useState<Antwort | null>(start ?? null);
  const [fehler, setFehler] = useState(startFehler);
  const [busy, setBusy] = useState(startBusy);

  async function senden(e: FormEvent) {
    e.preventDefault();
    if (!frage.trim() || busy) return;
    setBusy(true); setFehler(""); setAntwort(null);
    try {
      setAntwort(await api<Antwort>("/api/wissen/frage", { body: { frage: frage.trim() } }));
    } catch (x) {
      setFehler(x instanceof ApiFehler && x.status === 429 ? "Zu viele Fragen, bitte kurz warten"
        : x instanceof ApiFehler && x.code === "ueberlastet" ? "Gerade nicht verfügbar"
        : meldung(x, "Die Frage ging nicht durch"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wissen-seite">
      <h1>Wissen</h1>
      <form onSubmit={(e) => void senden(e)} aria-busy={busy ? "true" : undefined}>
        <div className="mylib-feld">
          <label htmlFor="wissen-frage">Frage zu deinen Dokumenten</label>
          <textarea id="wissen-frage" rows={3} maxLength={1000} required value={frage} onChange={(e) => setFrage(e.target.value)} />
        </div>
        <Button type="submit" disabled={busy}>{busy ? "Suche …" : "Fragen"}</Button>
      </form>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {antwort && <AntwortAnzeige a={antwort} />}
      <p className="wissen-hinweis"><a href="/wissen/dokumente">Meine Dokumente</a></p>
    </div>
  );
}

/** Rohkörper-Upload (text/plain oder text/markdown); der Kernel lehnt Fremdursprung ab, Cookie geht mit. */
async function post(url: string, body: BodyInit, typ?: string): Promise<void> {
  const r = await fetch(url, { method: "POST", body, credentials: "same-origin", headers: typ ? { "content-type": typ } : {} });
  if (!r.ok) {
    const j = await r.json().catch(() => null) as { fehler?: { nachricht?: string } } | null;
    throw new Error(j?.fehler?.nachricht ?? `Hochladen fehlgeschlagen (${r.status})`);
  }
}

function TextFormular({ ein, danach }: { ein: Einstellungen; danach: (m: string) => void }) {
  const [titel, setTitel] = useState("");
  const [text, setText] = useState("");
  const [typ, setTyp] = useState("text/plain");
  const [frei, setFrei] = useState(false);
  const [fehler, setFehler] = useState("");

  async function datei(f: File | undefined) {
    if (!f) return;
    setText(await f.text());
    setTyp(f.name.toLowerCase().endsWith(".md") ? "text/markdown" : "text/plain");
    if (!titel) setTitel(f.name.replace(/\.(txt|md)$/i, ""));
  }
  async function senden(e: FormEvent) {
    e.preventDefault();
    setFehler("");
    if (new TextEncoder().encode(text).length > ein.maxTextBytes) { setFehler(`Der Text ist zu groß (höchstens ${ein.maxTextBytes} Bytes)`); return; }
    try {
      await post(`/api/wissen/dokumente?titel=${encodeURIComponent(titel.trim())}${frei ? "&freigabe=true" : ""}`, text, `${typ}; charset=utf-8`);
      setTitel(""); setText(""); setFrei(false);
      danach("Text hinzugefügt, er wird verarbeitet.");
    } catch (x) { setFehler(x instanceof Error ? x.message : "Hochladen fehlgeschlagen"); }
  }
  return (
    <Card className="wissen-formular">
      <h2>Text hinzufügen</h2>
      <form onSubmit={(e) => void senden(e)}>
        <Input label="Titel" value={titel} required maxLength={200} onChange={(e) => setTitel(e.target.value)} />
        <div className="mylib-feld">
          <label htmlFor="wissen-text">Text</label>
          <textarea id="wissen-text" rows={6} required value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="mylib-feld">
          <label htmlFor="wissen-txt">oder Datei (.txt, .md)</label>
          <input id="wissen-txt" type="file" accept=".txt,.md,text/plain,text/markdown" onChange={(e) => void datei(e.target.files?.[0])} />
        </div>
        <label><input type="checkbox" checked={frei} onChange={(e) => setFrei(e.target.checked)} /> für alle freigeben</label>
        <Button type="submit">Hinzufügen</Button>
      </form>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </Card>
  );
}

function PdfFormular({ formular, danach }: { formular: string; danach: (m: string) => void }) {
  const [fehler, setFehler] = useState("");
  async function senden(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFehler("");
    const f = e.currentTarget.elements.namedItem("datei") as HTMLInputElement;
    const datei = f.files?.[0];
    if (!datei) return;
    const form = new FormData();
    form.append("datei", datei);
    try {
      await post(`/api/upload/${encodeURIComponent(formular)}`, form);
      f.value = "";
      danach("PDF wird verarbeitet, privat.");
    } catch (x) { setFehler(x instanceof Error ? x.message : "Hochladen fehlgeschlagen"); }
  }
  return (
    <Card className="wissen-formular">
      <h2>PDF hinzufügen</h2>
      <form onSubmit={(e) => void senden(e)}>
        <div className="mylib-feld">
          <label htmlFor="wissen-pdf">PDF mit Textebene</label>
          <input id="wissen-pdf" name="datei" type="file" accept="application/pdf,.pdf" required />
        </div>
        <p className="wissen-hinweis">Das PDF wird verarbeitet und bleibt privat.</p>
        <Button type="submit">Hochladen</Button>
      </form>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </Card>
  );
}

export function DokumenteSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: DokStart }) {
  const [daten, setDaten] = useState<DokStart | undefined>(start);
  const [weg, setWeg] = useState<Dokument | null>(null);
  const [hinweis, setHinweis] = useState("");
  const [fehler, setFehler] = useState("");

  async function laden(signal?: AbortSignal) {
    try {
      const [ich, ui, dokumente] = await Promise.all([
        api<{ nutzer: { id: string } }>("/api/konto/ich", { signal }),
        ladeUi(api, signal),
        api<Dokument[]>("/api/wissen/dokumente", { signal }),
      ]);
      const einstellungen = ui.rechte.includes("wissen.hochladen") ? await api<Einstellungen>("/api/wissen/einstellungen", { signal }) : null;
      setDaten({ dokumente, ich: ich.nutzer.id, rechte: ui.rechte, einstellungen });
    } catch (e) {
      if (!signal?.aborted) setFehler(meldung(e, "Dokumente konnten nicht geladen werden"));
    }
  }
  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    void laden(ab.signal);
    return () => ab.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, start]);

  async function loesche() {
    if (!weg) return;
    const d = weg;
    setWeg(null); setFehler(""); setHinweis("");
    try {
      await api(`/api/wissen/dokumente/${encodeURIComponent(d.id)}`, { methode: "DELETE" });
      setHinweis("Dokument gelöscht.");
      await laden();
    } catch (e) { setFehler(meldung(e, "Löschen fehlgeschlagen")); }
  }

  if (daten === undefined) {
    return fehler ? <p role="alert" className="mylib-feld-fehler">{fehler}</p> : <p className="wissen-hinweis" aria-busy="true">Lädt …</p>;
  }
  const darfAlle = daten.rechte.includes("wissen.alle");
  const hochladen = daten.rechte.includes("wissen.hochladen") && daten.einstellungen !== null;
  const pdf = hochladen && daten.rechte.includes("upload.hochladen");
  const nachUpload = (m: string) => { setHinweis(m); void laden(); };
  return (
    <div className="wissen-seite">
      <h1>Meine Dokumente</h1>
      <p><Button variante="sekundaer" onClick={() => void laden()}>Aktualisieren</Button> <a href="/wissen">Zurück zu den Fragen</a></p>
      {daten.dokumente.length === 0 ? <p className="wissen-hinweis">Noch keine Dokumente.</p> : (
        <ul className="wissen-liste">
          {daten.dokumente.map((d) => (
            <li key={d.id}>
              <span><strong>{d.titel}</strong> <small className="wissen-hinweis">{STATUS[d.status]}{d.freigabe ? ", für alle freigegeben" : ""}, {d.erstellt.slice(0, 10)}</small></span>
              {(d.besitzer === daten.ich || darfAlle) && <Button variante="leise" onClick={() => setWeg(d)}>Löschen</Button>}
            </li>
          ))}
        </ul>
      )}
      {hochladen && daten.einstellungen && <TextFormular ein={daten.einstellungen} danach={nachUpload} />}
      {pdf && daten.einstellungen && <PdfFormular formular={daten.einstellungen.formular} danach={nachUpload} />}
      <p role="status" className="wissen-hinweis">{hinweis}</p>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      <Dialog offen={weg !== null} beiSchliessen={() => setWeg(null)} titel="Dokument löschen?">
        <p>„{weg?.titel}“ wird mit allen Textabschnitten gelöscht.</p>
        <Button onClick={() => void loesche()}>Endgültig löschen</Button>{" "}
        <Button variante="sekundaer" onClick={() => setWeg(null)}>Abbrechen</Button>
      </Dialog>
    </div>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/wissen", recht: "wissen.fragen", ansicht: FrageSeite },
  { pfad: "/wissen/dokumente", recht: "wissen.fragen", ansicht: DokumenteSeite },
];
