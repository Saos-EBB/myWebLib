import { ApiFehler, Button, Card, Input, erstelleApi, ladeUi, Link, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useEffect, useState, type FormEvent } from "react";

/**
 * Seiten des Moduls board (Handoff module/board). CSS: module/board/css/board.css, nur Tokens.
 * `api`, `start` und `ui` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 */

export type Stufe = "<5" | "<10" | "<25" | "<50" | ">50";
export interface Ort { readonly id: number; readonly name: string }
interface OrtTreffer { readonly id: number; readonly name: string; readonly land: string; readonly region: string | null }
export type Sichtbarkeit = "angemeldet" | "oeffentlich";
export interface Autor { readonly id?: string; readonly anzeigename: string | null; readonly bildMedienId: string | null }
export interface Beitrag {
  readonly id: string;
  readonly kategorie: string;
  readonly titel: string;
  readonly text: string;
  readonly strasse: string | null;
  readonly ort: Ort | null;
  /** Stufe, nur mit Umkreisfilter. */
  readonly entfernung: Stufe | null;
  readonly sichtbarkeit: Sichtbarkeit;
  readonly laeuftAb: string;
  readonly erstellt: string;
  readonly autor: Autor;
  readonly antworten: number;
  readonly mein: boolean;
}
export interface Liste { readonly kategorien: readonly string[]; readonly umkreisKm?: number; readonly beitraege: readonly Beitrag[]; readonly weiter: string | null }
export interface AntwortEintrag { readonly id: string; readonly text: string; readonly erstellt: string; readonly autor: Autor; readonly mein: boolean }
export type Detail = Omit<Beitrag, "antworten"> & { readonly antworten: readonly AntwortEintrag[] };
/** Was die Seite über den Besucher wissen muss (aus `GET /api/kernel/ui`). */
export interface Besucher { readonly angemeldet: boolean; readonly moderiert: boolean; readonly meldenMoeglich: boolean }

const GAST: Besucher = { angemeldet: false, moderiert: false, meldenMoeglich: false };
const fehlerText = (e: unknown, fallback: string) => (e instanceof ApiFehler ? e.message : fallback);
const datum = (s: string) => new Date(s).toLocaleDateString("de-AT");
const name = (a: Autor) => a.anzeigename ?? "Unbekannt";

async function besucherLaden(api: Api, signal: AbortSignal): Promise<Besucher> {
  try {
    const u = await ladeUi(api, signal);
    return { angemeldet: u.angemeldet, moderiert: u.rechte.includes("board.moderieren"), meldenMoeglich: u.module.some((m) => m.name === "moderation") };
  } catch {
    return GAST;
  }
}

/** Body für `POST /api/board`. Leere Straße fällt weg, Zustimmung nur bei öffentlich. */
export function beitragBody(f: { kategorie: string; titel: string; text: string; strasse: string; sichtbarkeit: Sichtbarkeit; zustimmung: boolean; ortId?: number | null }) {
  return {
    kategorie: f.kategorie, titel: f.titel.trim(), text: f.text.trim(), sichtbarkeit: f.sichtbarkeit,
    ...(f.strasse.trim() ? { strasse: f.strasse.trim() } : {}),
    ...(f.ortId ? { ortId: f.ortId } : {}),
    ...(f.sichtbarkeit === "oeffentlich" ? { zustimmung: f.zustimmung } : {}),
  };
}

/** Ortssuche über `GET /api/orte/suche` (kein Import von orte). Auswahl per Button, per Tastatur bedienbar. Form wie in matching. */
export function OrtFeld({ api, label, beiWahl }: { api: Api; label: string; beiWahl: (o: Ort) => void }) {
  const [q, setQ] = useState("");
  const [liste, setListe] = useState<readonly OrtTreffer[]>([]);
  const [fehler, setFehler] = useState("");
  async function suchen(e: FormEvent) {
    e.preventDefault();
    setFehler("");
    try { setListe(await api<OrtTreffer[]>("/api/orte/suche", { query: { q } })); } catch { setFehler("Suche fehlgeschlagen"); }
  }
  return (
    <div className="board-ort">
      <Input label={label} value={q} minLength={2} maxLength={100} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") void suchen(e); }} />
      <Button type="button" variante="sekundaer" onClick={(e) => void suchen(e)}>Suchen</Button>
      {liste.length > 0 && (
        <ul>{liste.map((o) => <li key={o.id}><Button type="button" variante="sekundaer" onClick={() => { setListe([]); beiWahl({ id: o.id, name: o.name }); }}>{o.name}{o.region ? `, ${o.region}` : ""} ({o.land})</Button></li>)}</ul>
      )}
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </div>
  );
}

export const stufeText = (s: Stufe) => `${s.replace("<", "< ").replace(">", "> ")} km`;

export function BeitragKarte({ b }: { b: Beitrag }) {
  return (
    <Card className="board-beitrag">
      <p className="board-kategorie">{b.kategorie}</p>
      <h2><Link href={`/board/${b.id}`}>{b.titel}</Link></h2>
      <p className="board-text">{b.text}</p>
      <p className="board-meta">
        {name(b.autor)}{b.strasse ? `, ${b.strasse}` : ""}{b.ort ? `, ${b.ort.name}` : ""}{b.entfernung ? ` (${stufeText(b.entfernung)})` : ""} · bis {datum(b.laeuftAb)} · {b.antworten} {b.antworten === 1 ? "Antwort" : "Antworten"}
      </p>
    </Card>
  );
}

export function NeuerBeitrag({ api, kategorien, beiNeu, anfangSichtbarkeit = "angemeldet", orteAktiv = false }: {
  api: Api; kategorien: readonly string[]; beiNeu: () => void; anfangSichtbarkeit?: Sichtbarkeit; orteAktiv?: boolean;
}) {
  const [ort, setOrt] = useState<Ort | null>(null);
  const [kategorie, setKategorie] = useState(kategorien[0] ?? "");
  const [titel, setTitel] = useState("");
  const [text, setText] = useState("");
  const [strasse, setStrasse] = useState("");
  const [sicht, setSicht] = useState<Sichtbarkeit>(anfangSichtbarkeit);
  const [zustimmung, setZustimmung] = useState(false);
  const [fehler, setFehler] = useState("");

  async function senden(e: FormEvent) {
    e.preventDefault();
    setFehler("");
    try {
      await api("/api/board", { body: beitragBody({ kategorie, titel, text, strasse, sichtbarkeit: sicht, zustimmung, ortId: ort?.id }) });
      setTitel(""); setText(""); setStrasse(""); setOrt(null);
      beiNeu();
    } catch (x) {
      setFehler(fehlerText(x, "Speichern fehlgeschlagen"));
    }
  }

  return (
    <Card className="board-neu">
      <h2>Neuer Beitrag</h2>
      <form onSubmit={(e) => void senden(e)}>
        <div className="mylib-feld">
          <label htmlFor="board-kategorie">Kategorie</label>
          <select id="board-kategorie" value={kategorie} onChange={(e) => setKategorie(e.target.value)}>
            {kategorien.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </div>
        <Input label="Titel" value={titel} required minLength={3} maxLength={80} onChange={(e) => setTitel(e.target.value)} />
        <div className="mylib-feld">
          <label htmlFor="board-text">Text</label>
          <textarea id="board-text" value={text} required maxLength={1000} rows={5} onChange={(e) => setText(e.target.value)} />
        </div>
        <Input label="Straße (optional)" value={strasse} maxLength={80} onChange={(e) => setStrasse(e.target.value)} />
        {orteAktiv && (
          <div className="board-ort-wahl">
            <OrtFeld api={api} label="Ort (optional)" beiWahl={setOrt} />
            {ort && <p>Gewählt: {ort.name} <Button type="button" variante="sekundaer" onClick={() => setOrt(null)}>Ort entfernen</Button></p>}
          </div>
        )}
        <fieldset>
          <legend>Wer sieht den Beitrag?</legend>
          <label><input type="radio" name="board-sicht" value="angemeldet" checked={sicht === "angemeldet"} onChange={() => setSicht("angemeldet")} /> Nur Angemeldete</label>
          <label><input type="radio" name="board-sicht" value="oeffentlich" checked={sicht === "oeffentlich"} onChange={() => setSicht("oeffentlich")} /> Alle, auch ohne Anmeldung</label>
        </fieldset>
        {sicht === "oeffentlich" && (
          <label className="board-zustimmung">
            <input type="checkbox" checked={zustimmung} onChange={(e) => setZustimmung(e.target.checked)} /> Ich stimme zu, dass dieser Beitrag mit meinem Anzeigenamen ohne Anmeldung lesbar ist.
          </label>
        )}
        <Button type="submit">Veröffentlichen</Button>
      </form>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </Card>
  );
}

export function ListeSeite({ api = erstelleApi(), start, besucher: startBesucher, orteAktiv }: Partial<SeitenProps> & { api?: Api; start?: Liste; besucher?: Besucher; orteAktiv?: boolean }) {
  const [orte, setOrte] = useState<boolean>(orteAktiv ?? false);
  const [filterOrt, setFilterOrt] = useState<Ort | null>(null);
  const [km, setKm] = useState("");
  const [liste, setListe] = useState<Liste | null | undefined>(start);
  const [besucher, setBesucher] = useState<Besucher>(startBesucher ?? GAST);
  const [kategorie, setKategorie] = useState("");
  const [fehler, setFehler] = useState("");
  const [zaehler, setZaehler] = useState(0);

  useEffect(() => {
    if (startBesucher && orteAktiv !== undefined) return;
    const ab = new AbortController();
    void ladeUi(api, ab.signal).then((u) => {
      if (ab.signal.aborted) return;
      if (!startBesucher) setBesucher({ angemeldet: u.angemeldet, moderiert: u.rechte.includes("board.moderieren"), meldenMoeglich: u.module.some((m) => m.name === "moderation") });
      if (orteAktiv === undefined) setOrte(u.module.some((m) => m.name === "orte"));
    }, () => {});
    return () => ab.abort();
  }, [api, startBesucher, orteAktiv]);

  // `ort` und `km` schickt der Client bei jeder Seite mit (der Cursor kennt den Filter nicht).
  const filterQuery = () => ({ kategorie: kategorie || undefined, ort: filterOrt?.id, km: filterOrt && km.trim() ? km.trim() : undefined });

  useEffect(() => {
    if (start !== undefined && zaehler === 0 && kategorie === "" && !filterOrt) return;
    const ab = new AbortController();
    api<Liste>("/api/board", { query: filterQuery(), signal: ab.signal })
      .then((l) => { setListe(l); setFehler(""); }, (e: unknown) => { if (!ab.signal.aborted) { setListe(null); setFehler(fehlerText(e, "Laden fehlgeschlagen")); } });
    return () => ab.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, start, kategorie, zaehler, filterOrt, km]);

  async function mehr() {
    if (!liste?.weiter) return;
    try {
      const l = await api<Liste>("/api/board", { query: { ...filterQuery(), vor: liste.weiter } });
      setListe({ ...l, beitraege: [...liste.beitraege, ...l.beitraege] });
    } catch (e) {
      setFehler(fehlerText(e, "Laden fehlgeschlagen"));
    }
  }

  if (liste === undefined) return <p className="board-hinweis" aria-busy="true">Lädt …</p>;
  const kategorien = liste?.kategorien ?? [];
  return (
    <div className="board-seite">
      <h1>Schwarzes Brett</h1>
      <div className="mylib-feld board-filter">
        <label htmlFor="board-filter">Kategorie</label>
        <select id="board-filter" value={kategorie} onChange={(e) => setKategorie(e.target.value)}>
          <option value="">Alle</option>
          {kategorien.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </div>
      {orte && (
        <div className="board-umkreis">
          <OrtFeld api={api} label="Ort" beiWahl={setFilterOrt} />
          <Input label="Umkreis (km)" type="number" min={1} max={20000} value={km} placeholder={String(liste?.umkreisKm ?? 20)} onChange={(e) => setKm(e.target.value)} />
          {filterOrt && <p>Filter: {filterOrt.name} <Button type="button" variante="sekundaer" onClick={() => { setFilterOrt(null); setKm(""); }}>Filter aufheben</Button></p>}
        </div>
      )}
      {besucher.angemeldet && kategorien.length > 0 && <NeuerBeitrag api={api} kategorien={kategorien} beiNeu={() => setZaehler((n) => n + 1)} orteAktiv={orte} />}
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {liste && liste.beitraege.length === 0 && <p className="board-hinweis">Noch keine Beiträge.</p>}
      {liste?.beitraege.map((b) => <BeitragKarte key={b.id} b={b} />)}
      {liste?.weiter && <Button variante="sekundaer" onClick={() => void mehr()}>Mehr laden</Button>}
    </div>
  );
}

export function BeitragSeite({ params, api = erstelleApi(), start, besucher: startBesucher }: SeitenProps & { api?: Api; start?: Detail | null; besucher?: Besucher }) {
  const [b, setB] = useState<Detail | null | undefined>(start);
  const [besucher, setBesucher] = useState<Besucher>(startBesucher ?? GAST);
  const [antwort, setAntwort] = useState("");
  const [grund, setGrund] = useState("");
  const [gruende, setGruende] = useState<readonly string[] | null>(null);
  const [meldung, setMeldung] = useState("");
  const [fehler, setFehler] = useState("");
  const [zaehler, setZaehler] = useState(0);
  const [weg, setWeg] = useState(false);

  useEffect(() => {
    if (startBesucher) return;
    const ab = new AbortController();
    void besucherLaden(api, ab.signal).then((x) => { if (!ab.signal.aborted) setBesucher(x); });
    return () => ab.abort();
  }, [api, startBesucher]);

  useEffect(() => {
    if (start !== undefined && zaehler === 0) return;
    const ab = new AbortController();
    api<Detail>(`/api/board/${encodeURIComponent(params.id ?? "")}`, { signal: ab.signal })
      .then(setB, (e: unknown) => { if (!ab.signal.aborted) setB(e instanceof ApiFehler && e.status === 404 ? null : undefined); });
    return () => ab.abort();
  }, [api, params.id, start, zaehler]);

  async function antworten(e: FormEvent) {
    e.preventDefault();
    setFehler("");
    try {
      await api(`/api/board/${encodeURIComponent(params.id ?? "")}/antwort`, { body: { text: antwort.trim() } });
      setAntwort("");
      setZaehler((n) => n + 1);
    } catch (x) {
      setFehler(fehlerText(x, "Antworten fehlgeschlagen"));
    }
  }

  async function loeschen(pfad: string) {
    setFehler("");
    // Moderation fragt den Grund; die eigene Löschung braucht keinen.
    const g = besucher.moderiert && !b?.mein ? window.prompt("Grund für das Entfernen") : undefined;
    if (g === null) return;
    try {
      await api(pfad, { methode: "DELETE", query: { grund: g || undefined } });
      if (pfad === `/api/board/${params.id}`) setWeg(true); else setZaehler((n) => n + 1);
    } catch (x) {
      setFehler(fehlerText(x, "Löschen fehlgeschlagen"));
    }
  }

  async function meldenOeffnen() {
    setFehler("");
    try {
      setGruende((await api<{ gruende: string[] }>("/api/moderation/gruende")).gruende);
    } catch (x) {
      setFehler(fehlerText(x, "Melden nicht möglich"));
    }
  }

  async function melden(e: FormEvent) {
    e.preventDefault();
    setFehler("");
    try {
      await api(`/api/board/${encodeURIComponent(params.id ?? "")}/melden`, { body: { grund } });
      setGruende(null); setMeldung("Danke, die Meldung ist angekommen.");
    } catch (x) {
      setFehler(fehlerText(x, "Melden fehlgeschlagen"));
    }
  }

  if (weg) return <p className="board-hinweis" role="status">Beitrag gelöscht. <Link href="/board">Zurück zum Brett</Link></p>;
  if (b === undefined) return <p className="board-hinweis" aria-busy="true">Lädt …</p>;
  if (b === null) return <p className="board-hinweis">Beitrag nicht gefunden. <Link href="/board">Zurück zum Brett</Link></p>;
  const darfLoeschen = b.mein || besucher.moderiert;
  return (
    <div className="board-seite">
      <Card className="board-beitrag">
        <p className="board-kategorie">{b.kategorie}</p>
        <h1>{b.titel}</h1>
        <p className="board-text">{b.text}</p>
        <p className="board-meta">{name(b.autor)}{b.strasse ? `, ${b.strasse}` : ""}{b.ort ? `, ${b.ort.name}` : ""} · bis {datum(b.laeuftAb)}</p>
        <div className="board-aktionen">
          {darfLoeschen && <Button variante="sekundaer" onClick={() => void loeschen(`/api/board/${b.id}`)}>Löschen</Button>}
          {besucher.angemeldet && besucher.meldenMoeglich && !b.mein && <Button variante="sekundaer" onClick={() => void meldenOeffnen()}>Melden</Button>}
        </div>
        {gruende && (
          <form onSubmit={(e) => void melden(e)} className="board-melden">
            <div className="mylib-feld">
              <label htmlFor="board-grund">Grund</label>
              <select id="board-grund" value={grund} required onChange={(e) => setGrund(e.target.value)}>
                <option value="" disabled>Bitte wählen</option>
                {gruende.map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
            </div>
            <Button type="submit">Meldung senden</Button>
          </form>
        )}
      </Card>
      <section aria-label="Antworten">
        <h2>Antworten</h2>
        {b.antworten.length === 0 && <p className="board-hinweis">Noch keine Antworten.</p>}
        {b.antworten.map((a) => (
          <Card key={a.id} className="board-antwort">
            <p className="board-text">{a.text}</p>
            <p className="board-meta">{name(a.autor)} · {datum(a.erstellt)}</p>
            {(a.mein || besucher.moderiert) && <Button variante="sekundaer" onClick={() => void loeschen(`/api/board/antwort/${a.id}`)}>Antwort löschen</Button>}
          </Card>
        ))}
      </section>
      {besucher.angemeldet ? (
        <form onSubmit={(e) => void antworten(e)} className="board-antwort-form">
          <div className="mylib-feld">
            <label htmlFor="board-antwort">Deine Antwort</label>
            <textarea id="board-antwort" value={antwort} required maxLength={1000} rows={3} onChange={(e) => setAntwort(e.target.value)} />
          </div>
          <Button type="submit">Antworten</Button>
        </form>
      ) : <p className="board-hinweis">Zum Antworten bitte anmelden.</p>}
      <p role="status" className="board-hinweis">{meldung}</p>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </div>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/board", oeffentlich: true, ansicht: ListeSeite },
  { pfad: "/board/:id", oeffentlich: true, ansicht: BeitragSeite },
];
