import { ApiFehler, Button, Card, Input, altchaNutzlast, erstelleApi, ladeUi, Link, zeigeToast, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useCallback, useEffect, useState, type FormEvent } from "react";

/**
 * Seiten des Moduls support (Handoff module/support): Formular (auch für Gäste, mit Altcha), eigene Tickets, Verlauf.
 * Die Verwaltung liegt in ui/admin.tsx. CSS: module/support/css/support.css, nur Tokens.
 * `api` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 */

export interface Ticket { readonly id: string; readonly email: string; readonly kategorie: string; readonly betreff: string; readonly status: "offen" | "beantwortet" | "geschlossen"; readonly erstellt: string; readonly geaendert: string }
export interface TicketNachricht { readonly id: string; readonly vomTeam: boolean; readonly text: string; readonly erstellt: string }
export interface Verlauf { readonly ticket: Ticket; readonly nachrichten: readonly TicketNachricht[] }

export const STATUS_TEXT: Record<Ticket["status"], string> = { offen: "offen", beantwortet: "beantwortet", geschlossen: "geschlossen" };
const fehlerText = (e: unknown, fallback: string) => (e instanceof ApiFehler ? e.message : fallback);
const datum = (s: string) => new Date(s).toLocaleString("de-AT");

/** Body für `POST /api/support`. */
export const ticketBody = (f: { email: string; kategorie: string; betreff: string; text: string }) =>
  ({ email: f.email.trim(), kategorie: f.kategorie, betreff: f.betreff.trim(), text: f.text.trim() });

// ---------- Formular ----------

export function SupportFormular({ api = erstelleApi(), kategorien: k0, email: e0, angemeldet: a0 }: { api?: Api; kategorien?: readonly string[]; email?: string; angemeldet?: boolean }) {
  const [kategorien, setKategorien] = useState<readonly string[]>(k0 ?? []);
  const [angemeldet, setAngemeldet] = useState(a0 ?? false);
  const [email, setEmail] = useState(e0 ?? "");
  const [kategorie, setKategorie] = useState(k0?.[0] ?? "");
  const [betreff, setBetreff] = useState("");
  const [text, setText] = useState("");
  const [fehler, setFehler] = useState<string | undefined>();
  const [fertig, setFertig] = useState<{ id?: string } | undefined>();
  const [laeuft, setLaeuft] = useState(false);
  useEffect(() => {
    if (k0) return;
    const ab = new AbortController();
    api<{ kategorien: string[] }>("/api/support/kategorien", { signal: ab.signal }).then((r) => { setKategorien(r.kategorien); setKategorie((alt) => alt || r.kategorien[0] || ""); }, () => {});
    void (async () => {
      try {
        const u = await ladeUi(api, ab.signal);
        setAngemeldet(u.angemeldet);
        if (u.angemeldet) setEmail((await api<{ nutzer: { email: string } }>("/api/konto/ich", { signal: ab.signal })).nutzer.email);
      } catch { /* abgebrochen oder nicht erreichbar: das Formular geht auch ohne vorbelegte Mail */ }
    })();
    return () => ab.abort();
  }, [api, k0]);
  async function senden(e: FormEvent) {
    e.preventDefault();
    setFehler(undefined);
    setLaeuft(true);
    try {
      const altcha = await altchaNutzlast(api);
      setFertig((await api<{ id?: string }>("/api/support", { methode: "POST", body: ticketBody({ email, kategorie, betreff, text }), headers: { "X-Altcha": altcha } })) ?? {});
    } catch (x) {
      setFehler(fehlerText(x, "Das Formular konnte nicht gesendet werden"));
    } finally {
      setLaeuft(false);
    }
  }
  if (fertig) {
    return (
      <section className="support-seite">
        <h1>Danke, wir melden uns</h1>
        <p role="status">{angemeldet ? <>Deine Nachricht ist angekommen. Die Antwort steht unter <Link href="/support/tickets">Meine Anfragen</Link> und kommt per Mail.</> : "Deine Nachricht ist angekommen. Die Antwort kommt per Mail an die angegebene Adresse."}</p>
      </section>
    );
  }
  return (
    <form className="support-seite support-form" onSubmit={(e) => void senden(e)} aria-labelledby="support-titel">
      <h1 id="support-titel">Support</h1>
      <Input label="Deine E-Mail (für die Antwort)" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      <div className="mylib-feld">
        <label htmlFor="support-kategorie">Worum geht es?</label>
        <select id="support-kategorie" value={kategorie} onChange={(e) => setKategorie(e.target.value)} required>
          {kategorien.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </div>
      <Input label="Betreff" required maxLength={200} value={betreff} onChange={(e) => setBetreff(e.target.value)} />
      <div className="mylib-feld">
        <label htmlFor="support-text">Nachricht</label>
        <textarea id="support-text" required rows={6} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      <Button type="submit" disabled={laeuft}>{laeuft ? "Wird gesendet …" : "Absenden"}</Button>
      {angemeldet && <p><Link href="/support/tickets">Meine Anfragen</Link></p>}
    </form>
  );
}

// ---------- Liste ----------

export function TicketListe({ api = erstelleApi(), start }: { api?: Api; start?: readonly Ticket[] }) {
  const [liste, setListe] = useState<readonly Ticket[] | undefined>(start);
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    api<{ tickets: Ticket[] }>("/api/support", { signal: ab.signal }).then((r) => setListe(r.tickets), () => { if (!ab.signal.aborted) setListe([]); });
    return () => ab.abort();
  }, [api, start]);
  return (
    <section className="support-seite">
      <h1>Meine Anfragen</h1>
      {liste === undefined ? <p>Lädt …</p> : liste.length === 0 ? <p>Noch keine Anfragen. <Link href="/support">Neue Anfrage</Link></p> : (
        <ul className="support-liste" aria-label="Anfragen">
          {liste.map((t) => (
            <li key={t.id}><Link href={`/support/tickets/${t.id}`}>{t.betreff}</Link> <span className={`support-status support-status--${t.status}`}>{STATUS_TEXT[t.status]}</span> <small>{datum(t.geaendert)}</small></li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------- Verlauf (Nutzer und Team) ----------

/** Verlauf mit Antwortfeld. `team`: Antwort geht als Team raus (die API entscheidet selbst, wer Team ist). */
export function TicketVerlauf({ api = erstelleApi(), id, start, team = false, beiAenderung }: { api?: Api; id: string; start?: Verlauf; team?: boolean; beiAenderung?: () => void }) {
  const [v, setV] = useState<Verlauf | undefined>(start);
  const [text, setText] = useState("");
  const [fehler, setFehler] = useState<string | undefined>();
  const laden = useCallback(async (signal?: AbortSignal) => {
    try { setV(await api<Verlauf>(`/api/support/${encodeURIComponent(id)}`, { signal })); setFehler(undefined); }
    catch (x) { if (!(signal?.aborted)) setFehler(fehlerText(x, "Anfrage nicht gefunden")); }
  }, [api, id]);
  useEffect(() => { if (start) return; const ab = new AbortController(); void laden(ab.signal); return () => ab.abort(); }, [start, laden]);
  async function antworten(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/api/support/${encodeURIComponent(id)}/antwort`, { methode: "POST", body: { text: text.trim() } });
      setText(""); zeigeToast(team ? "Antwort gesendet, die Person bekommt eine Mail" : "Nachricht gesendet");
      await laden(); beiAenderung?.();
    } catch (x) { setFehler(fehlerText(x, "Senden fehlgeschlagen")); }
  }
  async function schliessen() {
    try { await api(`/api/support/${encodeURIComponent(id)}/schliessen`, { methode: "POST" }); zeigeToast("Anfrage geschlossen"); await laden(); beiAenderung?.(); }
    catch (x) { setFehler(fehlerText(x, "Schließen fehlgeschlagen")); }
  }
  if (!v) return fehler ? <p role="alert" className="mylib-feld-fehler">{fehler}</p> : <p>Lädt …</p>;
  const zu = v.ticket.status === "geschlossen";
  return (
    <section className="support-seite">
      <h1>{v.ticket.betreff}</h1>
      <p><span className={`support-status support-status--${v.ticket.status}`}>{STATUS_TEXT[v.ticket.status]}</span> · {v.ticket.kategorie} · {v.ticket.email}</p>
      <ol className="support-verlauf" aria-label="Verlauf">
        {v.nachrichten.map((n) => (
          <li key={n.id}><Card><strong>{n.vomTeam ? "Team" : "Anfrage"}</strong> <small>{datum(n.erstellt)}</small><p className="support-text">{n.text}</p></Card></li>
        ))}
      </ol>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {zu ? <p>Diese Anfrage ist geschlossen.</p> : (
        <form onSubmit={(e) => void antworten(e)} aria-label="Antworten">
          <div className="mylib-feld">
            <label htmlFor="support-antwort">{team ? "Antwort ans Mitglied" : "Antwort"}</label>
            <textarea id="support-antwort" required rows={4} maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <div className="support-aktionen">
            <Button type="submit">Senden</Button>
            <Button variante="sekundaer" onClick={() => void schliessen()}>Schließen</Button>
          </div>
        </form>
      )}
    </section>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/support", oeffentlich: true, ansicht: () => <SupportFormular /> },
  { pfad: "/support/tickets", angemeldet: true, ansicht: () => <TicketListe /> },
  { pfad: "/support/tickets/:id", angemeldet: true, ansicht: ({ params }: SeitenProps) => <TicketVerlauf id={params.id!} /> },
];
