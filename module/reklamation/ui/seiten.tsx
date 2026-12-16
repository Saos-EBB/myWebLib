import { ApiFehler, Button, Card, erstelleApi, ladeUi, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useCallback, useEffect, useState, type FormEvent } from "react";

/**
 * Seite des Moduls reklamation (docs/kernel/module/reklamation.md, Abschnitt UI): `/reklamation?token=…`, öffentlich.
 * Das Token kommt aus dem Bestell-Link (Statusseite von `bestellung`) und geht nur im Body an die API.
 * Fotos nur mit Anmeldung (Upload über `POST /api/medien`). CSS: css/reklamation.css, nur Tokens. `api`, `start` und `suche` sind für Tests und Vorschau.
 */

export const GRUENDE: Readonly<Record<string, string>> = {
  nicht_erhalten: "Nicht erhalten", falscher_artikel: "Falscher Artikel", beschaedigt: "Beschädigt", falsche_groesse: "Falsche Größe", sonstiges: "Sonstiges",
};
export const STATUS_TEXT: Readonly<Record<string, string>> = { offen: "Offen", erstattung_angefordert: "Erstattung angefordert", erstattet: "Erstattet", abgeschlossen: "Abgeschlossen" };
export const MAX_FOTOS = 5;
const TOKEN = /^[0-9a-f-]{36}\.\d{1,7}\.[A-Za-z0-9_-]{43}$/;

export const geld = (cent: number, waehrung: string): string => new Intl.NumberFormat("de-AT", { style: "currency", currency: waehrung }).format(cent / 100);
const zeit = new Intl.DateTimeFormat("de-AT", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Vienna" });
export const zeitAnzeige = (iso: string): string => zeit.format(new Date(iso));

export interface Foto { readonly id: string; readonly varianten: Readonly<Record<string, string>> }
export interface Nachricht { readonly von: "kundin" | "team"; readonly text: string; readonly erstellt: string }
export interface FallAnsicht {
  readonly id: string; readonly grund: string; readonly status: string; readonly beschreibung: string; readonly fotos: readonly Foto[]; readonly erstellt: string;
  readonly ergebnis: string | null; readonly erstattetCent: number | null; readonly nachrichten: readonly Nachricht[];
}
export interface Ansicht {
  readonly bestellung: { readonly id: string; readonly status: string; readonly gesamtCent: number; readonly erstattetCent: number; readonly waehrung: string };
  readonly fristBis: string | null;
  readonly faelle: readonly FallAnsicht[];
}

/** `?token=…` → Token, wenn die Form stimmt, sonst null. */
export function nehmeToken(suche: string): string | null {
  const t = new URLSearchParams(suche).get("token");
  return t !== null && TOKEN.test(t) ? t : null;
}
const aktuelleSuche = () => (typeof location === "undefined" ? "" : location.search);

/** Hinweistext je Fehler der API (nie die Rohmeldung des Servers). */
export function fehlerText(e: unknown): string {
  if (e instanceof ApiFehler) {
    const grund = ((e.details ?? {}) as { grund?: string }).grund;
    if (e.status === 404) return "Diese Bestellung gibt es nicht oder der Link ist abgelaufen.";
    if (e.status === 409 && grund === "nicht_eingerichtet") return "Reklamationen sind hier noch nicht freigeschaltet.";
    if (e.status === 409 && grund === "frist_abgelaufen") return "Die Frist für Reklamationen zu dieser Bestellung ist abgelaufen.";
    if (e.status === 409 && grund === "nicht_reklamierbar") return "Zu dieser Bestellung kann keine Reklamation angelegt werden.";
    if (e.status === 409 && grund === "schon_offen") return "Zu dieser Bestellung gibt es schon eine offene Reklamation.";
    if (e.status === 409 && grund === "abgeschlossen") return "Dieser Fall ist abgeschlossen.";
    if (e.status === 429) return "Zu viele Versuche. Bitte warte kurz.";
    if (e.status === 400) return "Bitte prüfe deine Angaben.";
  }
  return "Das hat nicht geklappt. Bitte versuche es später noch einmal.";
}

export interface MeldeDaten { readonly grund: string; readonly beschreibung: string; readonly fotos: readonly string[] }
/** Body für `POST /api/reklamation`; die Beschreibung wird gekürzt, mehr als 5 Fotos werden nicht mitgeschickt. */
export const meldeBody = (token: string, d: MeldeDaten) => ({ token, grund: d.grund, beschreibung: d.beschreibung.trim(), fotos: d.fotos.slice(0, MAX_FOTOS) });

/** Foto zu `medien` hochladen (Rohdaten als Body, nur angemeldet), liefert die Medien-ID. */
export async function ladeFotoHoch(datei: File): Promise<string> {
  const r = await fetch("/api/medien", { method: "POST", body: datei, credentials: "same-origin", headers: { "content-type": datei.type || "application/octet-stream" } });
  const j = await r.json().catch(() => null) as { id?: string } | null;
  if (!r.ok || !j?.id) throw new Error(`Hochladen fehlgeschlagen (${r.status})`);
  return j.id;
}

function Verlauf({ f }: { f: FallAnsicht }) {
  return (
    <ul className="reklamation-verlauf">
      {f.nachrichten.map((n, i) => <li key={i} data-von={n.von}><strong>{n.von === "team" ? "Team" : "Du"}</strong> <span className="reklamation-hinweis">{zeitAnzeige(n.erstellt)}</span><br />{n.text}</li>)}
    </ul>
  );
}

function FallKarte({ f, waehrung, api, token, neuLaden }: { f: FallAnsicht; waehrung: string; api: Api; token: string; neuLaden: () => void }) {
  const [text, setText] = useState("");
  const [meldung, setMeldung] = useState<string | null>(null);
  async function antworten(e: FormEvent) {
    e.preventDefault();
    try {
      await api("/api/reklamation/antworten", { methode: "POST", body: { token, fallId: f.id, text: text.trim() } });
      setText(""); setMeldung(null); neuLaden();
    } catch (x) { setMeldung(fehlerText(x)); }
  }
  return (
    <Card className="reklamation-karte">
      <h2>{GRUENDE[f.grund] ?? f.grund}</h2>
      <p className="reklamation-status" data-status={f.status}>{STATUS_TEXT[f.status] ?? f.status}</p>
      <p className="reklamation-hinweis">Gemeldet am {zeitAnzeige(f.erstellt)}</p>
      <p className="reklamation-text">{f.beschreibung}</p>
      {f.fotos.length > 0 && (
        <p className="reklamation-fotos">{f.fotos.map((p) => <a key={p.id} href={p.varianten.gross ?? Object.values(p.varianten)[0]}><img src={p.varianten.klein ?? Object.values(p.varianten)[0]} alt="Foto zur Reklamation" /></a>)}</p>
      )}
      {f.erstattetCent !== null && <p>Erstattet: <strong>{geld(f.erstattetCent, waehrung)}</strong></p>}
      {f.ergebnis && <p>Ergebnis: {f.ergebnis}</p>}
      <Verlauf f={f} />
      {f.status !== "abgeschlossen" && (
        <form onSubmit={(e) => void antworten(e)}>
          <div className="mylib-feld">
            <label htmlFor={`reklamation-antwort-${f.id}`}>Deine Nachricht</label>
            <textarea id={`reklamation-antwort-${f.id}`} value={text} required maxLength={2000} rows={3} onChange={(e) => setText(e.target.value)} />
          </div>
          <Button type="submit">Senden</Button>
        </form>
      )}
      {meldung && <p role="alert" className="mylib-feld-fehler">{meldung}</p>}
    </Card>
  );
}

function Formular({ api, token, angemeldet, beiErfolg }: { api: Api; token: string; angemeldet: boolean; beiErfolg: () => void }) {
  const [grund, setGrund] = useState("beschaedigt");
  const [beschreibung, setBeschreibung] = useState("");
  const [fotos, setFotos] = useState<readonly string[]>([]);
  const [meldung, setMeldung] = useState<string | null>(null);
  const [sendet, setSendet] = useState(false);
  async function foto(datei: File | undefined) {
    if (!datei) return;
    try { const id = await ladeFotoHoch(datei); setFotos((f) => [...f, id].slice(0, MAX_FOTOS)); setMeldung(null); } catch { setMeldung("Das Foto konnte nicht hochgeladen werden."); }
  }
  async function senden(e: FormEvent) {
    e.preventDefault();
    setSendet(true);
    try {
      await api("/api/reklamation", { methode: "POST", body: meldeBody(token, { grund, beschreibung, fotos }) });
      setMeldung(null); setBeschreibung(""); setFotos([]); beiErfolg();
    } catch (x) { setMeldung(fehlerText(x)); } finally { setSendet(false); }
  }
  return (
    <Card className="reklamation-karte">
      <h2>Problem melden</h2>
      <form onSubmit={(e) => void senden(e)}>
        <div className="mylib-feld">
          <label htmlFor="reklamation-grund">Was ist das Problem?</label>
          <select id="reklamation-grund" value={grund} onChange={(e) => setGrund(e.target.value)}>
            {Object.entries(GRUENDE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <div className="mylib-feld">
          <label htmlFor="reklamation-beschreibung">Beschreibung (mindestens 10 Zeichen)</label>
          <textarea id="reklamation-beschreibung" value={beschreibung} required minLength={10} maxLength={2000} rows={5} onChange={(e) => setBeschreibung(e.target.value)} />
        </div>
        {angemeldet
          ? (
            <div className="mylib-feld">
              <label htmlFor="reklamation-foto">Foto anhängen (höchstens {MAX_FOTOS})</label>
              <input id="reklamation-foto" type="file" accept="image/*" disabled={fotos.length >= MAX_FOTOS} onChange={(e) => { void foto(e.target.files?.[0]); e.target.value = ""; }} />
              {fotos.length > 0 && <p className="reklamation-hinweis">{fotos.length} Foto(s) angehängt</p>}
            </div>
          )
          : <p className="reklamation-hinweis">Fotos kannst du nur mit Anmeldung anhängen.</p>}
        <Button type="submit" disabled={sendet}>Absenden</Button>
      </form>
      {meldung && <p role="alert" className="mylib-feld-fehler">{meldung}</p>}
    </Card>
  );
}

export function ReklamationSeite({ api = erstelleApi(), start, suche, angemeldet }: Partial<SeitenProps> & { api?: Api; start?: Ansicht; suche?: string; angemeldet?: boolean }) {
  const [token] = useState<string | null>(() => nehmeToken(suche ?? aktuelleSuche()));
  const [a, setA] = useState<Ansicht | null | undefined>(start);
  const [fehler, setFehler] = useState<string | null>(null);
  const [zaehler, setZaehler] = useState(0);
  const [anm, setAnm] = useState<boolean>(angemeldet ?? false);
  useEffect(() => {
    if (angemeldet !== undefined) return;
    const ab = new AbortController();
    ladeUi(api, ab.signal).then((u) => setAnm(u.angemeldet), () => { /* ohne Auskunft keine Fotos */ });
    return () => ab.abort();
  }, [api, angemeldet]);
  useEffect(() => {
    if (start || !token) return;
    const ab = new AbortController();
    api<Ansicht>("/api/reklamation/ansehen", { methode: "POST", body: { token }, signal: ab.signal }).then(
      (r) => { setA(r); setFehler(null); },
      (e) => { if (!ab.signal.aborted) { setA(null); setFehler(fehlerText(e)); } });
    return () => ab.abort();
  }, [api, start, token, zaehler]);
  const neuLaden = useCallback(() => setZaehler((z) => z + 1), []);

  if (!token) return <Card className="reklamation-karte"><h1>Reklamation</h1><p role="alert" className="mylib-feld-fehler">Der Link ist unvollständig. Bitte öffne ihn über die Statusseite deiner Bestellung.</p></Card>;
  if (a === undefined) return <p className="reklamation-hinweis" aria-busy="true">Lädt …</p>;
  if (a === null) return <Card className="reklamation-karte"><h1>Reklamation</h1><p role="alert" className="mylib-feld-fehler">{fehler ?? "Diese Bestellung gibt es nicht oder der Link ist abgelaufen."}</p></Card>;
  const offen = a.faelle.some((f) => f.status !== "abgeschlossen" && f.status !== "erstattet");
  const darfMelden = !offen && (a.bestellung.status === "bezahlt" || a.bestellung.status === "versendet");
  return (
    <div className="reklamation-seite">
      <Card className="reklamation-karte">
        <h1>Reklamation zu Bestellung {a.bestellung.id.slice(0, 8)}</h1>
        <p className="reklamation-hinweis">Gesamt {geld(a.bestellung.gesamtCent, a.bestellung.waehrung)}{a.bestellung.erstattetCent > 0 ? `, davon erstattet ${geld(a.bestellung.erstattetCent, a.bestellung.waehrung)}` : ""}</p>
        {a.fristBis && <p className="reklamation-hinweis">Reklamationen sind möglich bis {zeitAnzeige(a.fristBis)}. Deine gesetzlichen Rechte bleiben davon unberührt.</p>}
      </Card>
      {a.faelle.map((f) => <FallKarte key={f.id} f={f} waehrung={a.bestellung.waehrung} api={api} token={token} neuLaden={neuLaden} />)}
      {darfMelden && <Formular api={api} token={token} angemeldet={anm} beiErfolg={neuLaden} />}
    </div>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/reklamation", oeffentlich: true, ansicht: (p) => <ReklamationSeite {...p} /> },
];
