import { ApiFehler, Button, Card, Input, erstelleApi, ladeUi, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useCallback, useEffect, useState, type FormEvent } from "react";

/**
 * Seiten des Moduls matching (Handoff module/matching). CSS: module/matching/css/matching.css, nur Tokens.
 * Das Bild einer Karte kommt von `GET /api/profil/:id` (das schützt die Sichtbarkeit selbst); die Ortssuche fragt
 * `GET /api/orte/suche` ab, ohne `orte` zu importieren. `api`, `start`, `orteAktiv` sind für Tests und Vorschau.
 */

export type Stufe = "<5" | "<10" | "<25" | "<50" | ">50";
export interface Karte { readonly id: string; readonly anzeigename: string; readonly bildMedienId: string | null; readonly entfernung: Stufe | null }
export interface Deck { readonly karten: readonly Karte[]; readonly ortId: number | null }
export interface TrefferEintrag { readonly id: string; readonly mitId: string; readonly anzeigename: string; readonly bildMedienId: string | null; readonly erstellt: string }
interface ProfilBild { readonly bild: { readonly varianten: Readonly<Record<string, string>> } | null }
interface OrtTreffer { readonly id: number; readonly name: string; readonly land: string; readonly region: string | null }

export const swipen = (api: Api, zielId: string, aktion: "like" | "skip") =>
  api<{ treffer: boolean; trefferId: string | null }>("/api/matching/swipe", { methode: "POST", body: { zielId, aktion } });

export const ortSetzen = (api: Api, ortId: number | null) => api<void>("/api/matching/ort", { methode: "PUT", body: { ortId } });

const bildVon = (p: ProfilBild | null) => p?.bild ? (p.bild.varianten.klein ?? Object.values(p.bild.varianten)[0] ?? null) : null;

function Bild({ id, api, aktiv }: { id: string; api: Api; aktiv: boolean }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!aktiv) return;
    const ab = new AbortController();
    api<ProfilBild>(`/api/profil/${encodeURIComponent(id)}`, { signal: ab.signal }).then((p) => setSrc(bildVon(p)), () => {});
    return () => ab.abort();
  }, [api, id, aktiv]);
  return src ? <img className="matching-bild" src={src} alt="" width={160} height={160} decoding="async" /> : null;
}

function OrtFeld({ api, beiGesetzt }: { api: Api; beiGesetzt: () => void }) {
  const [q, setQ] = useState("");
  const [liste, setListe] = useState<readonly OrtTreffer[]>([]);
  const [fehler, setFehler] = useState("");
  async function suchen(e: FormEvent) {
    e.preventDefault();
    setFehler("");
    try { setListe(await api<OrtTreffer[]>("/api/orte/suche", { query: { q } })); } catch { setFehler("Suche fehlgeschlagen"); }
  }
  async function waehlen(id: number) {
    try { await ortSetzen(api, id); setListe([]); beiGesetzt(); } catch { setFehler("Ort konnte nicht gesetzt werden"); }
  }
  return (
    <form className="matching-ort" onSubmit={(e) => void suchen(e)}>
      <Input label="Ort suchen" value={q} minLength={2} maxLength={100} onChange={(e) => setQ(e.target.value)} />
      <Button type="submit" variante="sekundaer">Suchen</Button>
      {liste.length > 0 && (
        <ul>{liste.map((o) => <li key={o.id}><Button variante="sekundaer" onClick={() => void waehlen(o.id)}>{o.name}{o.region ? `, ${o.region}` : ""} ({o.land})</Button></li>)}</ul>
      )}
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </form>
  );
}

export function DeckSeite({ api = erstelleApi(), start, orteAktiv }: Partial<SeitenProps> & { api?: Api; start?: Deck; orteAktiv?: boolean }) {
  const [deck, setDeck] = useState<Deck | undefined>(start);
  const [orte, setOrte] = useState<boolean>(orteAktiv ?? false);
  const [hinweis, setHinweis] = useState("");
  const [fehler, setFehler] = useState("");

  const laden = useCallback(async (signal?: AbortSignal) => {
    try { setDeck(await api<Deck>("/api/matching/deck", { signal })); } catch (e) { if (!signal?.aborted) setFehler(e instanceof ApiFehler ? e.message : "Laden fehlgeschlagen"); }
  }, [api]);

  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    void laden(ab.signal);
    return () => ab.abort();
  }, [laden, start]);

  useEffect(() => {
    if (orteAktiv !== undefined) return;
    const ab = new AbortController();
    ladeUi(api, ab.signal).then((u) => setOrte(u.module.some((m) => m.name === "orte")), () => {});
    return () => ab.abort();
  }, [api, orteAktiv]);

  async function bewerten(karte: Karte, aktion: "like" | "skip") {
    setFehler(""); setHinweis("");
    try {
      const r = await swipen(api, karte.id, aktion);
      if (r.treffer) setHinweis(`Treffer mit ${karte.anzeigename}!`);
      const rest = (deck?.karten ?? []).filter((k) => k.id !== karte.id);
      if (rest.length === 0 && start === undefined) await laden();
      else setDeck(deck ? { ...deck, karten: rest } : deck);
    } catch (e) {
      setFehler(e instanceof ApiFehler ? e.message : "Fehlgeschlagen");
    }
  }

  const karte = deck?.karten[0];
  return (
    <Card className="matching-deck">
      <h1>Entdecken</h1>
      {orte && <OrtFeld api={api} beiGesetzt={() => void laden()} />}
      {deck === undefined && !fehler && <p className="matching-hinweis" aria-busy="true">Lädt …</p>}
      {deck && !karte && <p className="matching-hinweis">Keine weiteren Profile. Schau später wieder vorbei.</p>}
      {karte && (
        <article className="matching-karte" aria-label={karte.anzeigename}>
          <Bild id={karte.id} api={api} aktiv={start === undefined} />
          <h2><a href={`/profil/${karte.id}`}>{karte.anzeigename}</a></h2>
          {karte.entfernung && <p className="matching-hinweis">{karte.entfernung} km entfernt</p>}
          <div className="matching-knoepfe">
            <Button variante="sekundaer" onClick={() => void bewerten(karte, "skip")}>Weiter</Button>
            <Button onClick={() => void bewerten(karte, "like")}>Gefällt mir</Button>
          </div>
        </article>
      )}
      <p role="status" className="matching-hinweis">{hinweis}</p>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </Card>
  );
}

export function TrefferSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: readonly TrefferEintrag[] }) {
  const [liste, setListe] = useState<readonly TrefferEintrag[] | undefined>(start);
  const [fehler, setFehler] = useState("");
  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    api<TrefferEintrag[]>("/api/matching/treffer", { signal: ab.signal }).then(setListe, (e: unknown) => { if (!ab.signal.aborted) setFehler(e instanceof ApiFehler ? e.message : "Laden fehlgeschlagen"); });
    return () => ab.abort();
  }, [api, start]);
  return (
    <Card className="matching-treffer">
      <h1>Treffer</h1>
      {liste === undefined && !fehler && <p className="matching-hinweis" aria-busy="true">Lädt …</p>}
      {liste?.length === 0 && <p className="matching-hinweis">Noch keine Treffer.</p>}
      {liste && liste.length > 0 && (
        <ul>{liste.map((t) => <li key={t.id}><a href={`/profil/${t.mitId}`}>{t.anzeigename}</a></li>)}</ul>
      )}
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </Card>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/matching", angemeldet: true, ansicht: DeckSeite },
  { pfad: "/matching/treffer", angemeldet: true, ansicht: TrefferSeite },
];
