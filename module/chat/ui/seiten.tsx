import { ApiFehler, Button, Card, Dialog, erstelleApi, verbindeEchtzeit, type Api, type EchtzeitVerbindung, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import {
  aelterVoran, alsGeloescht, bestaetigt, bildUrl, fehlgeschlagen, optimistisch, titelVon, vorschau, warUnten, wendeEchtzeitAn, zeitText, verwerfen,
  type Eintrag, type Nachricht, type Unterhaltung,
} from "./zustand";

/**
 * Seiten des Moduls chat (Handoff module/chat). CSS: module/chat/css/chat.css, nur Tokens.
 * `api`, `start` und `echtzeit` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 * Neue Nachrichten kommen per Kernel-SSE (`chat.nachricht`), gesendet wird per POST.
 */

interface Ich { readonly nutzer: { readonly id: string } }
interface Seite { readonly nachrichten: Nachricht[]; readonly naechster: string | null }

const fehlerText = (e: unknown, standard: string) => (e instanceof ApiFehler ? e.message : standard);

export function ChatListe({ unterhaltungen, ich }: { unterhaltungen: readonly Unterhaltung[]; ich: string | null }) {
  if (unterhaltungen.length === 0) return <p className="chat-hinweis">Noch keine Unterhaltungen. Eine startest du auf dem Profil einer Person.</p>;
  return (
    <ul className="chat-liste">
      {unterhaltungen.map((u) => {
        const bild = bildUrl(u.teilnehmer.find((t) => t.id !== ich)?.bild ?? null);
        return (
          <li key={u.id}>
            <a className="chat-eintrag" href={`/chat/${u.id}`}>
              {bild ? <img className="chat-bild" src={bild} alt="" width={48} height={48} loading="lazy" decoding="async" /> : <span className="chat-bild chat-bild--leer" aria-hidden="true" />}
              <span className="chat-text">
                <strong>{titelVon(u, ich)}</strong>
                <span className="chat-vorschau">{vorschau(u.letzteNachricht)}</span>
              </span>
              {u.letzteNachrichtAm && <time className="chat-zeit" dateTime={u.letzteNachrichtAm}>{zeitText(u.letzteNachrichtAm)}</time>}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

export function ChatListeSeite({ api = erstelleApi(), start, ich: startIch }: Partial<SeitenProps> & { api?: Api; start?: Unterhaltung[] | null; ich?: string | null }) {
  const [liste, setListe] = useState<Unterhaltung[] | null | undefined>(start);
  const [ich, setIch] = useState<string | null>(startIch ?? null);
  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    Promise.all([
      api<{ unterhaltungen: Unterhaltung[] }>("/api/chat/unterhaltungen", { signal: ab.signal }),
      api<Ich>("/api/konto/ich", { signal: ab.signal }),
    ]).then(([l, i]) => { setListe(l.unterhaltungen); setIch(i.nutzer.id); }, () => { if (!ab.signal.aborted) setListe(null); });
    return () => ab.abort();
  }, [api, start]);
  if (liste === undefined) return <p className="chat-hinweis" aria-busy="true">Lädt …</p>;
  if (liste === null) return <p className="chat-hinweis" role="alert">Die Unterhaltungen konnten nicht geladen werden.</p>;
  return (
    <Card className="chat-seite">
      <h1>Nachrichten</h1>
      <ChatListe unterhaltungen={liste} ich={ich} />
    </Card>
  );
}

export function NachrichtenZeile({ n, ich, beiLoeschen, beiMelden, beiNochmal, beiVerwerfen }: {
  n: Eintrag; ich: string | null;
  beiLoeschen?: (n: Eintrag) => void; beiMelden?: (n: Eintrag) => void; beiNochmal?: (n: Eintrag) => void; beiVerwerfen?: (n: Eintrag) => void;
}) {
  const eigene = n.absenderId === ich;
  const bild = bildUrl(n.bild);
  return (
    <li className={`chat-nachricht${eigene ? " chat-nachricht--eigene" : ""}${n.zustand ? ` chat-nachricht--${n.zustand}` : ""}`}>
      {n.geloescht
        ? <p className="chat-geloescht"><em>Nachricht gelöscht</em></p>
        : <>
            {bild && <img className="chat-anhang" src={bild} alt="Bild in der Nachricht" loading="lazy" decoding="async" />}
            {n.inhalt && <p className="chat-inhalt">{n.inhalt}</p>}
          </>}
      <span className="chat-meta">
        <time dateTime={n.gesendet}>{zeitText(n.gesendet)}</time>
        {n.zustand === "sendet" && <span> · sendet …</span>}
        {n.zustand === "fehler" && (
          <span role="alert"> · nicht gesendet <button type="button" onClick={() => beiNochmal?.(n)}>Erneut</button> <button type="button" onClick={() => beiVerwerfen?.(n)}>Verwerfen</button></span>
        )}
        {!n.zustand && !n.geloescht && eigene && <button type="button" className="chat-aktion" onClick={() => beiLoeschen?.(n)}>Löschen</button>}
        {!n.zustand && !n.geloescht && !eigene && beiMelden && <button type="button" className="chat-aktion" onClick={() => beiMelden(n)}>Melden</button>}
      </span>
    </li>
  );
}

export function UnterhaltungSeite({ params, api = erstelleApi(), start, ich: startIch, echtzeit }: SeitenProps & {
  api?: Api; start?: { nachrichten: Eintrag[]; naechster: string | null }; ich?: string | null; echtzeit?: () => EchtzeitVerbindung;
}) {
  const id = params.id ?? "";
  const [liste, setListe] = useState<Eintrag[]>(start?.nachrichten ?? []);
  const [naechster, setNaechster] = useState<string | null>(start?.naechster ?? null);
  const [ich, setIch] = useState<string | null>(startIch ?? null);
  const [laedt, setLaedt] = useState(start === undefined);
  const [text, setText] = useState("");
  const [fehler, setFehler] = useState("");
  const [melden, setMelden] = useState<Eintrag | null>(null);
  const [gruende, setGruende] = useState<string[]>([]);
  const [grund, setGrund] = useState("");
  const [notiz, setNotiz] = useState("");
  const kasten = useRef<HTMLOListElement>(null);
  const unten = useRef(true);
  const zaehler = useRef(0);

  // Scroll unten halten, aber nur, wenn man vorher unten war.
  useLayoutEffect(() => {
    const k = kasten.current;
    if (k && unten.current) k.scrollTop = k.scrollHeight;
  }, [liste]);
  const merkeScroll = () => {
    const k = kasten.current;
    if (k) unten.current = warUnten(k.scrollHeight, k.scrollTop, k.clientHeight);
  };

  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    Promise.all([
      api<Seite>(`/api/chat/${encodeURIComponent(id)}/nachrichten`, { signal: ab.signal }),
      api<Ich>("/api/konto/ich", { signal: ab.signal }),
    ]).then(([s, i]) => { setListe(s.nachrichten); setNaechster(s.naechster); setIch(i.nutzer.id); setLaedt(false); },
      (e: unknown) => { if (!ab.signal.aborted) { setFehler(e instanceof ApiFehler && e.status === 404 ? "Unterhaltung nicht gefunden." : "Nicht geladen."); setLaedt(false); } });
    return () => ab.abort();
  }, [api, id, start]);

  // Melden geht nur, wenn moderation aktiv ist (die Route gibt es sonst nicht).
  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    api<{ gruende: string[] }>("/api/moderation/gruende", { signal: ab.signal }).then((g) => { setGruende(g.gruende); setGrund(g.gruende[0] ?? ""); }, () => {});
    return () => ab.abort();
  }, [api, start]);

  useEffect(() => {
    const verbindung = echtzeit ? echtzeit() : (typeof EventSource === "undefined" ? null : verbindeEchtzeit());
    if (!verbindung) return;
    const ab = verbindung.auf((event, daten) => {
      merkeScroll();
      setListe((l) => wendeEchtzeitAn(l, id, event, daten) as Eintrag[]);
    });
    return () => { ab(); verbindung.schliessen(); };
  }, [id, echtzeit]);

  const senden = useCallback(async (lokalId: string, inhalt: string) => {
    try {
      const echt = await api<Nachricht>(`/api/chat/${encodeURIComponent(id)}/nachrichten`, { methode: "POST", body: { inhalt } });
      merkeScroll();
      setListe((l) => bestaetigt(l, lokalId, echt));
    } catch (e) {
      setListe((l) => fehlgeschlagen(l, lokalId));
      setFehler(fehlerText(e, "Senden fehlgeschlagen"));
    }
  }, [api, id]);

  function abschicken(e: FormEvent) {
    e.preventDefault();
    const t = text.trim();
    if (!t || !ich) return;
    setFehler(""); setText("");
    const lokalId = String(++zaehler.current);
    unten.current = true;
    setListe((l) => optimistisch(l, lokalId, t, ich, id));
    void senden(lokalId, t);
  }

  async function aelter() {
    if (!naechster) return;
    try {
      const s = await api<Seite>(`/api/chat/${encodeURIComponent(id)}/nachrichten`, { query: { vor: naechster } });
      unten.current = false;
      setListe((l) => aelterVoran(l, s.nachrichten));
      setNaechster(s.naechster);
    } catch (e) { setFehler(fehlerText(e, "Ältere Nachrichten nicht geladen")); }
  }

  async function loeschen(n: Eintrag) {
    try {
      await api(`/api/chat/nachrichten/${n.id}`, { methode: "DELETE" });
      setListe((l) => alsGeloescht(l, n.id));
    } catch (e) { setFehler(fehlerText(e, "Löschen fehlgeschlagen")); }
  }

  async function meldungSenden(e: FormEvent) {
    e.preventDefault();
    if (!melden) return;
    try {
      await api(`/api/chat/nachrichten/${melden.id}/melden`, { methode: "POST", body: { grund, text: notiz } });
      setMelden(null); setNotiz("");
      setFehler("");
    } catch (er) { setFehler(fehlerText(er, "Melden fehlgeschlagen")); }
  }

  if (laedt) return <p className="chat-hinweis" aria-busy="true">Lädt …</p>;
  return (
    <Card className="chat-seite chat-unterhaltung">
      <p><a href="/chat">← Alle Unterhaltungen</a></p>
      {naechster && <Button variante="sekundaer" onClick={() => void aelter()}>Ältere laden</Button>}
      <ol className="chat-verlauf" ref={kasten} onScroll={merkeScroll} aria-live="polite" aria-label="Nachrichten">
        {liste.map((n) => (
          <NachrichtenZeile key={n.id} n={n} ich={ich} beiLoeschen={(x) => void loeschen(x)} beiMelden={gruende.length ? setMelden : undefined}
            beiNochmal={(x) => { const l = x.id.slice("lokal-".length); setListe((a) => a.map((y) => (y.id === x.id ? { ...y, zustand: "sendet" as const } : y))); void senden(l, x.inhalt ?? ""); }}
            beiVerwerfen={(x) => setListe((l) => verwerfen(l, x.id.slice("lokal-".length)))} />
        ))}
      </ol>
      <form className="chat-eingabe" onSubmit={abschicken}>
        <label htmlFor="chat-text" className="chat-nur-screenreader">Nachricht</label>
        <textarea id="chat-text" value={text} rows={2} maxLength={10000} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" disabled={!text.trim() || !ich}>Senden</Button>
      </form>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      <Dialog offen={melden !== null} beiSchliessen={() => setMelden(null)} titel="Nachricht melden">
        <form onSubmit={(e) => void meldungSenden(e)} className="chat-melden">
          <label htmlFor="chat-grund">Grund</label>
          <select id="chat-grund" value={grund} onChange={(e) => setGrund(e.target.value)}>
            {gruende.map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
          <label htmlFor="chat-notiz">Notiz (optional)</label>
          <textarea id="chat-notiz" value={notiz} rows={3} maxLength={2000} onChange={(e) => setNotiz(e.target.value)} />
          <Button type="submit">Melden</Button>
        </form>
      </Dialog>
    </Card>
  );
}

/** `/chat/neu?mit=<id>`: Unterhaltung anlegen (oder die bestehende holen) und dorthin wechseln. Start vom Profil aus. */
export function NeuSeite({ api = erstelleApi(), mit, gehe = (p: string) => globalThis.location.replace(p) }: Partial<SeitenProps> & { api?: Api; mit?: string; gehe?: (pfad: string) => void }) {
  const ziel = mit ?? (typeof location === "undefined" ? "" : new URLSearchParams(location.search).get("mit") ?? "");
  const [fehler, setFehler] = useState("");
  useEffect(() => {
    if (!ziel) { setFehler("Mit wem?"); return; }
    let aktiv = true;
    api<{ id: string }>("/api/chat/unterhaltungen", { methode: "POST", body: { mit: [ziel] } })
      .then((u) => { if (aktiv) gehe(`/chat/${u.id}`); },
        (e: unknown) => { if (aktiv) setFehler(e instanceof ApiFehler && e.status === 404 ? "Diese Person ist nicht erreichbar." : fehlerText(e, "Unterhaltung nicht angelegt")); });
    return () => { aktiv = false; };
  }, [api, ziel, gehe]);
  if (fehler) return <p className="chat-hinweis" role="alert">{fehler}</p>;
  return <p className="chat-hinweis" aria-busy="true">Unterhaltung wird geöffnet …</p>;
}

export const seiten: SeiteDef[] = [
  { pfad: "/chat", angemeldet: true, ansicht: ChatListeSeite },
  { pfad: "/chat/neu", angemeldet: true, ansicht: NeuSeite },
  { pfad: "/chat/:id", angemeldet: true, ansicht: UnterhaltungSeite },
];
