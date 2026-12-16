import { ApiFehler, Button, Card, Input, erstelleApi, zeigeToast, type AdminSeiteDef, type Api, type SeitenProps } from "@mylib/web";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { GRUENDE, STATUS_TEXT, geld, zeitAnzeige, type Foto } from "./seiten";

/** Verwaltung des Moduls reklamation: Fälle (Liste, Detail, Antwort, Erstattung, Abschluss). CSS: css/reklamation.css. */

export interface ListenEintrag { readonly id: string; readonly bestellungId: string; readonly status: string; readonly grund: string; readonly erstellt: string; readonly name: string | null; readonly anzahlNachrichten: number }
export interface Liste { readonly faelle: readonly ListenEintrag[]; readonly weiter: string | null }
export interface Detail {
  readonly id: string; readonly bestellungId: string; readonly status: string; readonly grund: string; readonly beschreibung: string; readonly name: string | null; readonly email: string | null;
  readonly waehrung: string; readonly fotos: readonly Foto[]; readonly erstellt: string; readonly gesperrt: boolean;
  readonly erstattungCent: number | null; readonly erstattungNotiz: string | null; readonly erstattetCent: number | null; readonly ergebnis: string | null;
  readonly nachrichten: readonly { von: "kundin" | "team"; text: string; intern: boolean; erstellt: string }[];
}

const STATI = ["offen", "erstattung_angefordert", "erstattet", "abgeschlossen"] as const;

/** Betrag in Euro (Komma oder Punkt, höchstens 2 Stellen) → Cent, sonst null. */
export function zuCent(text: string): number | null {
  const m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  const cent = m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
  return cent !== null && cent > 0 ? cent : null;
}

/** Text zu einem Fehler der Verwaltungs-Routen; der Höchstbetrag kommt aus `details.hoechstens`. */
export function adminFehler(e: unknown, waehrung = "EUR"): string {
  if (e instanceof ApiFehler) {
    const d = (e.details ?? {}) as { grund?: string; hoechstens?: number };
    if (e.status === 409 && d.grund === "schon_erstattet") return "Für diesen Fall wurde schon eine Erstattung angefordert.";
    if (e.status === 409 && d.grund === "nicht_reklamierbar") return "Zu dieser Bestellung ist keine Erstattung möglich.";
    if (e.status === 409) return "Der Fall ist schon abgeschlossen.";
    if (e.status === 400 && typeof d.hoechstens === "number") return `Der Betrag ist zu hoch. Höchstens ${geld(d.hoechstens, waehrung)}.`;
    if (e.status === 400) return "Bitte prüfe die Angaben.";
  }
  return "Speichern fehlgeschlagen.";
}

export function ListeSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: Liste }) {
  const [status, setStatus] = useState("");
  const [nach, setNach] = useState<readonly string[]>([]);
  const [liste, setListe] = useState<Liste | undefined>(start);
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    setListe(undefined);
    api<Liste>("/api/reklamation", { query: { status: status || undefined, nach: nach.at(-1), limit: 25 }, signal: ab.signal })
      .then(setListe, () => { if (!ab.signal.aborted) { setListe({ faelle: [], weiter: null }); zeigeToast("Die Fälle konnten nicht geladen werden.", { art: "fehler" }); } });
    return () => ab.abort();
  }, [api, start, status, nach]);
  return (
    <Card className="reklamation-karte reklamation-admin">
      <h1>Reklamationen</h1>
      <div className="reklamation-filter">
        <div className="mylib-feld">
          <label htmlFor="reklamation-status">Status</label>
          <select id="reklamation-status" value={status} onChange={(e) => { setStatus(e.target.value); setNach([]); }}>
            <option value="">alle offenen</option>
            {STATI.map((s) => <option key={s} value={s}>{STATUS_TEXT[s]}</option>)}
          </select>
        </div>
      </div>
      {liste === undefined ? <p className="reklamation-hinweis" aria-busy="true">Lädt …</p>
        : liste.faelle.length === 0 ? <p className="reklamation-hinweis">Keine Fälle.</p>
        : (
          <table className="reklamation-tabelle">
            <thead><tr><th>Fall</th><th>Datum</th><th>Name</th><th>Grund</th><th>Status</th><th>Nachrichten</th></tr></thead>
            <tbody>
              {liste.faelle.map((f) => (
                <tr key={f.id}>
                  <td><a href={`/admin/reklamation/${f.id}`}>{f.id.slice(0, 8)}</a></td>
                  <td>{zeitAnzeige(f.erstellt)}</td><td>{f.name ?? "–"}</td><td>{GRUENDE[f.grund] ?? f.grund}</td><td>{STATUS_TEXT[f.status] ?? f.status}</td><td>{f.anzahlNachrichten}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      <div className="reklamation-blaettern">
        {nach.length > 0 && <Button variante="sekundaer" onClick={() => setNach((n) => n.slice(0, -1))}>Zurück</Button>}
        {liste?.weiter && <Button variante="sekundaer" onClick={() => setNach((n) => [...n, liste.weiter!])}>Weiter</Button>}
      </div>
    </Card>
  );
}

export function DetailSeite({ api = erstelleApi(), params, start }: Partial<SeitenProps> & { api?: Api; start?: Detail }) {
  const id = params?.id ?? start?.id ?? "";
  const [d, setD] = useState<Detail | null | undefined>(start);
  const [zaehler, setZaehler] = useState(0);
  const [text, setText] = useState("");
  const [intern, setIntern] = useState(false);
  const [betrag, setBetrag] = useState("");
  const [notiz, setNotiz] = useState("");
  const [ergebnis, setErgebnis] = useState("");
  const [meldung, setMeldung] = useState<string | null>(null);
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    api<Detail>(`/api/reklamation/admin/${encodeURIComponent(id)}`, { signal: ab.signal }).then(setD, () => { if (!ab.signal.aborted) setD(null); });
    return () => ab.abort();
  }, [api, start, id, zaehler]);
  const tue = useCallback(async (pfad: string, body: unknown, danach?: () => void) => {
    try { await api(`/api/reklamation/${encodeURIComponent(id)}/${pfad}`, { methode: "POST", body }); setMeldung(null); danach?.(); }
    catch (e) { setMeldung(adminFehler(e, d?.waehrung)); }
    setZaehler((z) => z + 1);
  }, [api, id, d?.waehrung]);
  if (d === undefined) return <p className="reklamation-hinweis" aria-busy="true">Lädt …</p>;
  if (d === null) return <Card className="reklamation-karte"><p role="alert" className="mylib-feld-fehler">Fall nicht gefunden.</p></Card>;
  const betragCent = zuCent(betrag);
  const antwort = (e: FormEvent) => { e.preventDefault(); void tue("nachricht", { text: text.trim(), intern }, () => setText("")); };
  const erstatten = (e: FormEvent) => { e.preventDefault(); if (betragCent !== null) void tue("erstatten", { betragCent, ...(notiz.trim() ? { notiz: notiz.trim() } : {}) }, () => { setBetrag(""); setNotiz(""); }); };
  const abschliessen = (e: FormEvent) => { e.preventDefault(); void tue("abschliessen", { ergebnis: ergebnis.trim() }, () => setErgebnis("")); };
  return (
    <Card className="reklamation-karte reklamation-admin">
      <h1>Fall {d.id.slice(0, 8)}</h1>
      <p className="reklamation-status" data-status={d.status}>{STATUS_TEXT[d.status] ?? d.status}{d.gesperrt ? " (gesperrt)" : ""}</p>
      <p className="reklamation-hinweis">{GRUENDE[d.grund] ?? d.grund} · gemeldet {zeitAnzeige(d.erstellt)} · Bestellung {d.bestellungId.slice(0, 8)}</p>
      <p>{d.name ?? "–"}<br />{d.email ?? "–"}</p>
      <p className="reklamation-text">{d.beschreibung}</p>
      {d.fotos.length > 0 && <p className="reklamation-fotos">{d.fotos.map((p) => <a key={p.id} href={p.varianten.gross ?? Object.values(p.varianten)[0]}><img src={p.varianten.klein ?? Object.values(p.varianten)[0]} alt="Foto zur Reklamation" /></a>)}</p>}
      {d.erstattungCent !== null && <p>Erstattung angefordert: <strong>{geld(d.erstattungCent, d.waehrung)}</strong>{d.erstattungNotiz ? ` (${d.erstattungNotiz})` : ""}{d.erstattetCent !== null ? ` · erstattet: ${geld(d.erstattetCent, d.waehrung)}` : ""}</p>}
      {d.ergebnis && <p>Ergebnis: {d.ergebnis}</p>}
      <h2>Verlauf</h2>
      <ul className="reklamation-verlauf">
        {d.nachrichten.map((n, i) => <li key={i} data-von={n.von} data-intern={n.intern ? "ja" : undefined}><strong>{n.von === "team" ? "Team" : "Kundin"}{n.intern ? " (intern)" : ""}</strong> <span className="reklamation-hinweis">{zeitAnzeige(n.erstellt)}</span><br />{n.text}</li>)}
      </ul>
      {d.status !== "abgeschlossen" && (
        <>
          <form onSubmit={antwort}>
            <div className="mylib-feld">
              <label htmlFor="reklamation-text">Antwort oder Notiz</label>
              <textarea id="reklamation-text" value={text} required maxLength={2000} rows={3} onChange={(e) => setText(e.target.value)} />
            </div>
            <label><input type="checkbox" checked={intern} onChange={(e) => setIntern(e.target.checked)} /> Nur intern (die Kundin sieht es nicht)</label>
            <Button type="submit">Senden</Button>
          </form>
          {d.status === "offen" && d.erstattungCent === null && (
            <form onSubmit={erstatten}>
              <h2>Erstatten</h2>
              <p className="reklamation-hinweis">Der Betrag darf den noch nicht erstatteten Rest der Bestellung nicht übersteigen. Die Erstattung läuft über die Zahlung und lässt sich nicht zurücknehmen.</p>
              <Input label={`Betrag (${d.waehrung})`} value={betrag} inputMode="decimal" required onChange={(e) => setBetrag(e.target.value)} />
              <Input label="Notiz (optional)" value={notiz} maxLength={500} onChange={(e) => setNotiz(e.target.value)} />
              <Button type="submit" disabled={betragCent === null}>Erstatten</Button>
            </form>
          )}
          <form onSubmit={abschliessen}>
            <h2>Abschließen</h2>
            <Input label="Ergebnis (mindestens 5 Zeichen)" value={ergebnis} required minLength={5} maxLength={1000} onChange={(e) => setErgebnis(e.target.value)} />
            <Button type="submit" variante="sekundaer">Abschließen</Button>
          </form>
        </>
      )}
      {meldung && <p role="alert" className="mylib-feld-fehler">{meldung}</p>}
      <p><a href="/admin/reklamation">Zur Liste</a></p>
    </Card>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/reklamation", titel: "Reklamationen", recht: "reklamation.bearbeiten", ansicht: (p) => <ListeSeite {...p} /> },
  { pfad: "/admin/reklamation/:id", titel: "Fall", recht: "reklamation.bearbeiten", ansicht: (p) => <DetailSeite {...p} /> },
];
