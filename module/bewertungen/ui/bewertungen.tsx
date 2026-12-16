import { ApiFehler, Button, Card, Input, erstelleApi, ladeUi, type Api } from "@mylib/web";
import { useEffect, useState, type FormEvent } from "react";

/**
 * Bewertungs-Bausteine des Moduls bewertungen (Handoff module/bewertungen): Block `bewertungen.produkt` und Seite
 * `/bewertungen/:produktId` zeigen dasselbe. CSS: module/bewertungen/css/bewertungen.css, nur Tokens.
 * `api`, `start` und `angemeldet` sind für Tests und Vorschau: mit `start` lädt der Block nichts nach.
 */

export interface Eintrag { readonly id: string; readonly sterne: number; readonly text: string | null; readonly anzeigename: string | null; readonly erstellt: string; readonly mein: boolean }
export interface Meine { readonly id: string; readonly status: "offen" | "frei"; readonly sterne: number; readonly text: string | null; readonly anzeigename: string | null }
export interface Liste { readonly schnitt: number | null; readonly anzahl: number; readonly bewertungen: readonly Eintrag[]; readonly weiter: string | null; readonly meine: Meine | null }
export interface BlockDaten { readonly produktId: string }

const fehlerText = (e: unknown, fallback: string) => (e instanceof ApiFehler ? e.message : fallback);
const datum = (s: string) => new Date(s).toLocaleDateString("de-AT");
export const sterneText = (n: number) => "★".repeat(n) + "☆".repeat(5 - n);
const zahlText = (n: number) => String(n).replace(".", ",");

/** Body für `POST /api/bewertungen`. Leere Felder fallen weg; das Token nur ohne Sitzung. */
export function bewertungBody(f: { produktId: string; sterne: number; text: string; anzeigename: string; bestellToken: string; angemeldet: boolean }) {
  return {
    produktId: f.produktId, sterne: f.sterne,
    ...(f.text.trim() ? { text: f.text.trim() } : {}),
    ...(f.anzeigename.trim() ? { anzeigename: f.anzeigename.trim() } : {}),
    ...(!f.angemeldet && f.bestellToken.trim() ? { bestellToken: f.bestellToken.trim() } : {}),
  };
}

export function Sterne({ n }: { n: number }) {
  return <span className="bewertungen-sterne" role="img" aria-label={`${n} von 5 Sternen`}>{sterneText(n)}</span>;
}

export function Zusammenfassung({ liste }: { liste: Liste }) {
  return liste.schnitt === null
    ? <p className="bewertungen-hinweis">Noch keine Bewertungen.</p>
    : <p className="bewertungen-schnitt"><Sterne n={Math.round(liste.schnitt)} /> {zahlText(liste.schnitt)} von 5 · {liste.anzahl} {liste.anzahl === 1 ? "Bewertung" : "Bewertungen"}</p>;
}

export function Formular({ produktId, api, angemeldet, tokenStart = "", beiNeu }: {
  produktId: string; api: Api; angemeldet: boolean; tokenStart?: string; beiNeu: (status: "offen" | "frei") => void;
}) {
  const [sterne, setSterne] = useState(0);
  const [text, setText] = useState("");
  const [anzeigename, setAnzeigename] = useState("");
  const [token, setToken] = useState(tokenStart);
  const [fehler, setFehler] = useState("");

  async function senden(e: FormEvent) {
    e.preventDefault();
    setFehler("");
    if (sterne < 1) { setFehler("Bitte Sterne wählen"); return; }
    try {
      const r = await api<{ id: string; status: "offen" | "frei" }>("/api/bewertungen", { body: bewertungBody({ produktId, sterne, text, anzeigename, bestellToken: token, angemeldet }) });
      setText("");
      beiNeu(r.status);
    } catch (x) {
      setFehler(fehlerText(x, "Speichern fehlgeschlagen"));
    }
  }

  return (
    <form className="bewertungen-formular" onSubmit={(e) => void senden(e)}>
      <fieldset>
        <legend>Deine Bewertung</legend>
        <div role="radiogroup" aria-label="Sterne">
          {[1, 2, 3, 4, 5].map((n) => (
            <label key={n}>
              <input type="radio" name="bewertungen-sterne" value={n} checked={sterne === n} onChange={() => setSterne(n)} /> {n}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="mylib-feld">
        <label htmlFor="bewertungen-text">Text (optional)</label>
        <textarea id="bewertungen-text" value={text} maxLength={1000} rows={4} onChange={(e) => setText(e.target.value)} />
      </div>
      <Input label="Anzeigename (optional)" value={anzeigename} maxLength={40} onChange={(e) => setAnzeigename(e.target.value)} />
      {!angemeldet && <Input label="Bestell-Token" value={token} maxLength={200} required onChange={(e) => setToken(e.target.value)} />}
      <Button type="submit">Bewertung abschicken</Button>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </form>
  );
}

export function BewertungenBlock({ daten, api = erstelleApi(), start, angemeldet: startAngemeldet, tokenStart }: {
  daten: BlockDaten; api?: Api; start?: Liste | null; angemeldet?: boolean; tokenStart?: string;
}) {
  const { produktId } = daten;
  const [liste, setListe] = useState<Liste | null | undefined>(start);
  const [angemeldet, setAngemeldet] = useState(startAngemeldet ?? false);
  const [fehler, setFehler] = useState("");
  const [meldung, setMeldung] = useState("");
  const [zaehler, setZaehler] = useState(0);

  useEffect(() => {
    if (startAngemeldet !== undefined) return;
    const ab = new AbortController();
    ladeUi(api, ab.signal).then((u) => { if (!ab.signal.aborted) setAngemeldet(u.angemeldet); }, () => {});
    return () => ab.abort();
  }, [api, startAngemeldet]);

  useEffect(() => {
    if (start !== undefined && zaehler === 0) return;
    const ab = new AbortController();
    api<Liste>(`/api/bewertungen/${encodeURIComponent(produktId)}`, { signal: ab.signal })
      .then((l) => { setListe(l); setFehler(""); }, (e: unknown) => { if (!ab.signal.aborted) { setListe(null); setFehler(fehlerText(e, "Laden fehlgeschlagen")); } });
    return () => ab.abort();
  }, [api, start, produktId, zaehler]);

  async function mehr() {
    if (!liste?.weiter) return;
    try {
      const l = await api<Liste>(`/api/bewertungen/${encodeURIComponent(produktId)}`, { query: { vor: liste.weiter } });
      setListe({ ...l, bewertungen: [...liste.bewertungen, ...l.bewertungen], meine: liste.meine });
    } catch (e) {
      setFehler(fehlerText(e, "Laden fehlgeschlagen"));
    }
  }

  async function loeschen(token?: string) {
    setFehler("");
    try {
      await api("/api/bewertungen/eigene/loeschen", { body: { produktId, ...(token ? { bestellToken: token } : {}) } });
      setMeldung("Deine Bewertung ist gelöscht.");
      setZaehler((z) => z + 1);
    } catch (e) {
      setFehler(fehlerText(e, "Löschen fehlgeschlagen"));
    }
  }

  return (
    <section className="bewertungen" aria-label="Bewertungen">
      <h2>Bewertungen</h2>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {liste === undefined && <p className="bewertungen-hinweis" aria-busy="true">Lädt …</p>}
      {liste && (
        <>
          <Zusammenfassung liste={liste} />
          <ul className="bewertungen-liste">
            {liste.bewertungen.map((b) => (
              <li key={b.id}>
                <Card className="bewertungen-eintrag">
                  <p><Sterne n={b.sterne} /> <span className="bewertungen-meta">{b.anzeigename ?? "Anonym"} · {datum(b.erstellt)}</span></p>
                  {b.text && <p className="bewertungen-text">{b.text}</p>}
                </Card>
              </li>
            ))}
          </ul>
          {liste.weiter && <Button variante="sekundaer" onClick={() => void mehr()}>Mehr laden</Button>}
          {liste.meine?.status === "offen" && <p className="bewertungen-hinweis" role="status">Deine Bewertung wartet auf Freigabe.</p>}
          {liste.meine && <Button variante="sekundaer" onClick={() => void loeschen()}>Meine Bewertung löschen</Button>}
        </>
      )}
      {meldung && <p className="bewertungen-hinweis" role="status">{meldung}</p>}
      <Formular produktId={produktId} api={api} angemeldet={angemeldet} tokenStart={tokenStart}
        beiNeu={(s) => { setMeldung(s === "offen" ? "Danke! Deine Bewertung erscheint nach der Freigabe." : "Danke für deine Bewertung."); setZaehler((z) => z + 1); }} />
    </section>
  );
}
