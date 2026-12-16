import { ApiFehler, Button, Card, Input, erstelleApi, verbindeEchtzeit, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useCallback, useEffect, useState, type FormEvent } from "react";

/**
 * Seiten des Moduls spiele (Handoff module/spiele). CSS: module/spiele/css/spiele.css, nur Tokens.
 * Quelle: S4 frontend/components/beef, app/(app)/beef (Arena, Detail, Spielflächen); neu auf @mylib/web, ohne Socket.IO:
 * Änderungen kommen als Event `spiele.brett` per SSE, der Client holt das (geschwärzte) Brett per GET.
 * `api` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 */

export type Seite = "initiator" | "ziel";
export interface BeefKurz {
  readonly id: string; readonly initiatorId: string; readonly zielId: string;
  readonly initiatorName: string | null; readonly zielName: string | null;
  readonly tldr: string; readonly status: string; readonly siegerId: string | null; readonly spielart: string;
  readonly endet: string | null; readonly einsatz: number; readonly pot: number;
}
export interface BeefDetail extends BeefKurz {
  readonly du: Seite | null; readonly wetten: boolean;
  readonly summen: { readonly initiator: number; readonly ziel: number; readonly anzahl: number };
  readonly eigeneStimme: { readonly seite: Seite; readonly einsatz: number } | null;
}
export interface Kommentar { readonly id: string; readonly userId: string; readonly name: string | null; readonly inhalt: string; readonly erstellt: string }
export interface SpielStand {
  readonly status: string; readonly spielart?: string; readonly du?: Seite | "zuschauer";
  readonly bereit?: { readonly initiator: boolean; readonly ziel: boolean };
  readonly fertig?: boolean; readonly siegerId?: string | null; readonly brett?: any;
}
export interface Trophaeen {
  readonly badges: readonly { readonly id: string; readonly art: string; readonly laeuftAb: string }[];
  readonly zaehne: readonly { readonly id: string; readonly vonName: string | null }[];
  readonly ketten: readonly { readonly id: string }[];
}

const STATUS: Record<string, string> = {
  wartet_einsatz: "Einsatz wird gebucht", freigabe: "Wartet auf Freigabe", wartet: "Wartet auf Antwort", aktiv: "Läuft",
  spiel_bereit: "Bereit machen", im_spiel: "Im Spiel", beendet: "Beendet", gekniffen: "Gekniffen", abgelehnt: "Abgelehnt",
};
const SPIELART: Record<string, string> = { rps: "Schere, Stein, Papier, Echse, Spock", tictactoe: "Tic-Tac-Toe", mastermind: "Mastermind", reaction: "Reaktionstest" };
const BADGE: Record<string, string> = { sieger: "Sieger", verlierer: "Verlierer", feigling: "Feigling" };
const WAHL: Record<string, string> = { rock: "Stein", paper: "Papier", scissors: "Schere", lizard: "Echse", spock: "Spock" };
const FARBEN = ["R", "G", "B", "Y", "P", "O"] as const;
const FARBNAME: Record<string, string> = { R: "Rot", G: "Grün", B: "Blau", Y: "Gelb", P: "Violett", O: "Orange" };

export const statusText = (s: string) => STATUS[s] ?? s;
export const spielartText = (s: string) => SPIELART[s] ?? s;
export const name = (n: string | null) => n ?? "Unbekannt";
const meldung = (e: unknown, sonst: string) => (e instanceof ApiFehler ? e.message : sonst);

/** Lädt einmal und bei `neu()` wieder. Mit `start` nichts. */
function useLaden<T>(api: Api, pfad: string, start: T | undefined) {
  const [wert, setWert] = useState<T | undefined>(start);
  const [fehler, setFehler] = useState("");
  const laden = useCallback(() => {
    api<T>(pfad).then((x) => { setWert(x); setFehler(""); }, (e: unknown) => setFehler(meldung(e, "Laden fehlgeschlagen")));
  }, [api, pfad]);
  useEffect(() => { if (start === undefined) laden(); }, [laden, start]);
  return { wert, fehler, neu: laden, setWert };
}

export function BeefZeile({ b, children }: { b: BeefKurz; children?: React.ReactNode }) {
  return (
    <li className="spiele-zeile">
      <a href={`/spiele/beef/${b.id}`}><strong>{name(b.initiatorName)}</strong> gegen <strong>{name(b.zielName)}</strong></a>
      <span className="spiele-tldr">{b.tldr}</span>
      <span className="spiele-meta">{statusText(b.status)} · {spielartText(b.spielart)}{b.pot > 0 ? ` · Topf ${b.pot}` : ""}</span>
      {children}
    </li>
  );
}

function Liste({ titel, items, leer, aktion }: { titel: string; items: readonly BeefKurz[] | undefined; leer: string; aktion?: (b: BeefKurz) => React.ReactNode }) {
  return (
    <section className="spiele-block" aria-label={titel}>
      <h2>{titel}</h2>
      {items === undefined ? <p className="spiele-hinweis" aria-busy="true">Lädt …</p>
        : items.length === 0 ? <p className="spiele-hinweis">{leer}</p>
        : <ul className="spiele-liste">{items.map((b) => <BeefZeile key={b.id} b={b}>{aktion?.(b)}</BeefZeile>)}</ul>}
    </section>
  );
}

export interface ArenaDaten { readonly meine?: readonly BeefKurz[]; readonly eingang?: readonly BeefKurz[]; readonly oeffentlich?: readonly BeefKurz[] }

export function ArenaSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: ArenaDaten }) {
  const [d, setD] = useState<ArenaDaten>(start ?? {});
  const [ziel, setZiel] = useState("");
  const [tldr, setTldr] = useState("");
  const [spielart, setSpielart] = useState("");
  const [fehler, setFehler] = useState("");
  const [ok, setOk] = useState("");
  const laden = useCallback(() => {
    const hol = <K extends keyof ArenaDaten>(k: K, pfad: string) => api<BeefKurz[]>(pfad).then((x) => setD((v) => ({ ...v, [k]: x })), () => undefined);
    void hol("meine", "/api/spiele/beef/meine"); void hol("eingang", "/api/spiele/beef/eingang"); void hol("oeffentlich", "/api/spiele/beef/oeffentlich");
  }, [api]);
  useEffect(() => { if (start === undefined) laden(); }, [laden, start]);

  async function anlegen(e: FormEvent) {
    e.preventDefault(); setFehler(""); setOk("");
    try {
      await api("/api/spiele/beef", { methode: "POST", body: { zielId: ziel.trim(), tldr: tldr.trim(), ...(spielart ? { spielart } : {}) } });
      setOk("Beef angelegt. Er wartet auf die Freigabe."); setTldr(""); laden();
    } catch (x) { setFehler(meldung(x, "Anlegen fehlgeschlagen")); }
  }
  async function antwort(id: string, a: "kaempfen" | "kneifen") {
    setFehler("");
    try { await api(`/api/spiele/beef/${id}/antwort`, { methode: "POST", body: { antwort: a } }); laden(); } catch (x) { setFehler(meldung(x, "Antwort fehlgeschlagen")); }
  }
  return (
    <div className="spiele-arena">
      <h1>Beef-Arena</h1>
      <Liste titel="Anfragen an dich" items={d.eingang} leer="Niemand fordert dich heraus." aktion={(b) => (
        <span className="spiele-aktionen">
          <Button onClick={() => void antwort(b.id, "kaempfen")}>Kämpfen</Button>
          <Button variante="sekundaer" onClick={() => void antwort(b.id, "kneifen")}>Kneifen</Button>
        </span>
      )} />
      <Liste titel="Meine Beefs" items={d.meine} leer="Du hast keinen laufenden Beef." />
      <Liste titel="Läuft gerade" items={d.oeffentlich} leer="Gerade läuft kein Beef." />
      <Card className="spiele-neu">
        <h2>Beef starten</h2>
        <form onSubmit={(e) => void anlegen(e)}>
          <Input label="Person (ID)" value={ziel} required onChange={(e) => setZiel(e.target.value)} hinweis="Die ID findest du im Profil der Person." />
          <Input label="Worum geht es? (höchstens 50 Zeichen)" value={tldr} required maxLength={50} onChange={(e) => setTldr(e.target.value)} />
          <div className="mylib-feld">
            <label htmlFor="spiele-spielart">Spiel</label>
            <select id="spiele-spielart" value={spielart} onChange={(e) => setSpielart(e.target.value)}>
              <option value="">Standard</option>
              {Object.entries(SPIELART).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <Button type="submit">Herausfordern</Button>
        </form>
        <p role="status" className="spiele-hinweis">{ok}</p>
        {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ Spielfläche

type Zug = (zug: Record<string, unknown>) => void;

export function RpsFlaeche({ brett, zieh, aktiv }: { brett: any; zieh: Zug; aktiv: boolean }) {
  return (
    <div className="spiele-rps">
      <p>{brett?.eigene ? `Du hast ${WAHL[brett.eigene] ?? brett.eigene} gewählt.` : "Wähle dein Zeichen."}</p>
      <div className="spiele-knoepfe">
        {Object.entries(WAHL).map(([k, v]) => (
          <Button key={k} variante="sekundaer" disabled={!aktiv || !!brett?.eigene} onClick={() => zieh({ wahl: k })}>{v}</Button>
        ))}
      </div>
      {brett?.initiator && brett?.ziel && <p>Initiator: {WAHL[brett.initiator]} · Ziel: {WAHL[brett.ziel]}</p>}
    </div>
  );
}

export function TttFlaeche({ brett, zieh, aktiv, du }: { brett: any; zieh: Zug; aktiv: boolean; du: string }) {
  const dran = brett?.dran === du;
  return (
    <div className="spiele-ttt">
      <p>Runde {brett?.runde ?? 1} · Stand {brett?.siege?.initiator ?? 0}:{brett?.siege?.ziel ?? 0} · {aktiv ? (dran ? "Du bist dran" : "Der Gegner ist dran") : ""}</p>
      <div className="spiele-brett" role="grid" aria-label="Spielfeld">
        {(brett?.brett ?? Array(9).fill(null)).map((f: string | null, i: number) => (
          <button key={i} type="button" className="spiele-feld" disabled={!aktiv || !dran || f !== null} aria-label={`Feld ${i + 1}${f ? `, ${f}` : ""}`} onClick={() => zieh({ position: i })}>{f ?? ""}</button>
        ))}
      </div>
      {brett?.letzteRunde && <p className="spiele-hinweis">Letzte Runde: {brett.letzteRunde.gewinner === "unentschieden" ? "unentschieden" : `${brett.letzteRunde.gewinner} gewinnt`}</p>}
    </div>
  );
}

export function MastermindFlaeche({ brett, zieh, aktiv, du }: { brett: any; zieh: Zug; aktiv: boolean; du: string }) {
  const [tipp, setTipp] = useState<string[]>([]);
  const meine = brett?.[du] ?? { tipps: [], geloest: false, versuche: 0 };
  return (
    <div className="spiele-mm">
      <p>Runde {brett?.runde ?? 1} · deine Versuche {meine.versuche}{meine.geloest ? " · gelöst" : ""}</p>
      <ol className="spiele-tipps">
        {meine.tipps.map((t: { tipp: string[]; exakt: number; teilweise: number }, i: number) => (
          <li key={i}>{t.tipp.map((c) => FARBNAME[c] ?? c).join(" ")} · {t.exakt} richtig, {t.teilweise} am falschen Platz</li>
        ))}
      </ol>
      <div className="spiele-knoepfe" aria-label="Farben">
        {FARBEN.map((c) => <Button key={c} variante="sekundaer" disabled={!aktiv || tipp.length >= 4 || meine.geloest} onClick={() => setTipp([...tipp, c])}>{FARBNAME[c]}</Button>)}
      </div>
      <p>Dein Tipp: {tipp.map((c) => FARBNAME[c]).join(" ") || "–"}</p>
      <Button disabled={!aktiv || tipp.length !== 4} onClick={() => { zieh({ tipp }); setTipp([]); }}>Abgeben</Button>
      <Button variante="leise" disabled={tipp.length === 0} onClick={() => setTipp([])}>Zurücksetzen</Button>
    </div>
  );
}

export function ReaktionsFlaeche({ brett, zieh, aktiv }: { brett: any; zieh: Zug; aktiv: boolean }) {
  // GO zeigt der Client erst, wenn die vom Server genannte Zeit um ist. Zu früh klicken verliert, das prüft der Server.
  const [go, setGo] = useState(!!brett?.go);
  useEffect(() => {
    if (brett?.go) { setGo(true); return; }
    if (typeof brett?.goInMs !== "number") return;
    const t = setTimeout(() => setGo(true), brett.goInMs);
    return () => clearTimeout(t);
  }, [brett?.go, brett?.goInMs]);
  return (
    <div className="spiele-reaktion">
      <p aria-live="assertive">{brett?.fehlstart ? "Fehlstart!" : go ? "JETZT!" : "Warte auf GO …"}</p>
      <Button disabled={!aktiv} onClick={() => zieh({})}>Klick</Button>
      {brett?.initiatorMs !== null && brett?.initiatorMs !== undefined && <p>Initiator: {brett.initiatorMs} ms · Ziel: {brett.zielMs} ms</p>}
    </div>
  );
}

export function SpielFlaeche({ stand, beef, zieh, bereit, userId }: { stand: SpielStand; beef: BeefKurz; zieh: Zug; bereit: () => void; userId?: string }) {
  const du = stand.du ?? "zuschauer";
  if (stand.status === "spiel_bereit") {
    const ich = du === "zuschauer" ? null : stand.bereit?.[du];
    return (
      <Card className="spiele-spiel">
        <h2>Bereit?</h2>
        <p>{spielartText(beef.spielart)}. Der Kampf beginnt, sobald beide bereit sind.</p>
        {du === "zuschauer" ? <p className="spiele-hinweis">Du schaust zu.</p> : <Button disabled={ich === true} onClick={bereit}>{ich ? "Warte auf den Gegner …" : "Bereit"}</Button>}
      </Card>
    );
  }
  if (stand.status !== "im_spiel" && stand.status !== "beendet") return null;
  const aktiv = stand.status === "im_spiel" && du !== "zuschauer" && !stand.fertig;
  const art = stand.spielart ?? beef.spielart;
  return (
    <Card className="spiele-spiel">
      <h2>{spielartText(art)}</h2>
      {art === "rps" && <RpsFlaeche brett={stand.brett} zieh={zieh} aktiv={aktiv} />}
      {art === "tictactoe" && <TttFlaeche brett={stand.brett} zieh={zieh} aktiv={aktiv} du={du} />}
      {art === "mastermind" && <MastermindFlaeche brett={stand.brett} zieh={zieh} aktiv={aktiv} du={du === "zuschauer" ? "initiator" : du} />}
      {art === "reaction" && <ReaktionsFlaeche brett={stand.brett} zieh={zieh} aktiv={aktiv} />}
      {stand.fertig && <p role="status">{stand.siegerId ? (stand.siegerId === userId ? "Du hast gewonnen." : "Beendet, Sieger steht fest.") : "Unentschieden."}</p>}
    </Card>
  );
}

// ------------------------------------------------------------------ Detail

export interface DetailStart { readonly beef?: BeefDetail; readonly kommentare?: readonly Kommentar[]; readonly stand?: SpielStand; readonly userId?: string }

export function BeefSeite({ params, api = erstelleApi(), start }: SeitenProps & { api?: Api; start?: DetailStart }) {
  const id = encodeURIComponent(params.id ?? "");
  const basis = `/api/spiele/beef/${id}`;
  const b = useLaden<BeefDetail>(api, basis, start?.beef);
  const k = useLaden<Kommentar[]>(api, `${basis}/kommentare`, start?.kommentare as Kommentar[] | undefined);
  const s = useLaden<SpielStand>(api, `${basis}/spiel`, start?.stand);
  const [userId, setUserId] = useState(start?.userId);
  const [text, setText] = useState("");
  const [seite, setSeite] = useState<Seite>("initiator");
  const [einsatz, setEinsatz] = useState("10");
  const [fehler, setFehler] = useState("");
  const alles = () => { b.neu(); k.neu(); s.neu(); };

  useEffect(() => {
    if (start !== undefined) return;
    api<{ nutzer: { id: string } }>("/api/konto/ich").then((x) => setUserId(x.nutzer.id), () => undefined);
  }, [api, start]);
  // Änderungen am Brett kommen per SSE; Zuschauer ohne Event holen alle paar Sekunden nach.
  useEffect(() => {
    if (start !== undefined || typeof EventSource === "undefined") return;
    const e = verbindeEchtzeit();
    const weg = e.auf((ev, d) => { if (ev === "spiele.brett" && (d as { beefId?: string } | null)?.beefId === params.id) { b.neu(); s.neu(); } });
    const t = setInterval(() => { b.neu(); s.neu(); }, 5000);
    return () => { weg(); e.schliessen(); clearInterval(t); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.id, start]);

  const tu = async (f: () => Promise<unknown>, nachher: () => void = alles) => {
    setFehler("");
    try { await f(); nachher(); } catch (x) { setFehler(meldung(x, "Fehlgeschlagen")); }
  };
  if (b.fehler && !b.wert) return <p role="alert" className="spiele-hinweis">{b.fehler}</p>;
  if (!b.wert) return <p className="spiele-hinweis" aria-busy="true">Lädt …</p>;
  const beef = b.wert;
  const kannWetten = beef.wetten && beef.status === "aktiv" && beef.du === null && !beef.eigeneStimme;
  return (
    <div className="spiele-detail">
      <Card>
        <h1>{name(beef.initiatorName)} gegen {name(beef.zielName)}</h1>
        <p className="spiele-tldr">{beef.tldr}</p>
        <p className="spiele-meta">{statusText(beef.status)} · {spielartText(beef.spielart)}{beef.pot > 0 ? ` · Topf ${beef.pot}` : ""}</p>
        {beef.endet && beef.status === "aktiv" && <p className="spiele-hinweis">Endet {new Date(beef.endet).toLocaleString("de-AT")}</p>}
        {beef.wetten && <p className="spiele-meta">Wetten: {name(beef.initiatorName)} {beef.summen.initiator} · {name(beef.zielName)} {beef.summen.ziel} ({beef.summen.anzahl})</p>}
        {beef.eigeneStimme && <p className="spiele-hinweis">Deine Wette: {beef.eigeneStimme.einsatz} auf {beef.eigeneStimme.seite === "initiator" ? name(beef.initiatorName) : name(beef.zielName)}.</p>}
      </Card>
      {s.wert && <SpielFlaeche stand={s.wert} beef={beef} userId={userId}
        bereit={() => void tu(() => api(`${basis}/spiel/bereit`, { methode: "POST" }))}
        zieh={(zug) => void tu(() => api(`${basis}/spiel/zug`, { methode: "POST", body: { zug } }))} />}
      {kannWetten && (
        <Card className="spiele-wette">
          <h2>Wetten</h2>
          <form onSubmit={(e) => { e.preventDefault(); void tu(() => api(`${basis}/stimme`, { methode: "POST", body: { seite, einsatz: Number(einsatz) } })); }}>
            <fieldset>
              <legend>Auf wen?</legend>
              <label><input type="radio" name="seite" checked={seite === "initiator"} onChange={() => setSeite("initiator")} /> {name(beef.initiatorName)}</label>
              <label><input type="radio" name="seite" checked={seite === "ziel"} onChange={() => setSeite("ziel")} /> {name(beef.zielName)}</label>
            </fieldset>
            <Input label="Einsatz" type="number" min={1} value={einsatz} onChange={(e) => setEinsatz(e.target.value)} />
            <Button type="submit">Wetten</Button>
          </form>
        </Card>
      )}
      <section className="spiele-block" aria-label="Kommentare">
        <h2>Kommentare</h2>
        {k.wert && k.wert.length === 0 && <p className="spiele-hinweis">Noch keine Kommentare.</p>}
        <ul className="spiele-liste">
          {(k.wert ?? []).map((c) => <li key={c.id}><strong>{name(c.name)}</strong>: {c.inhalt}</li>)}
        </ul>
        <form onSubmit={(e) => { e.preventDefault(); void tu(() => api(`${basis}/kommentar`, { methode: "POST", body: { inhalt: text } }), () => { setText(""); k.neu(); }); }}>
          <Input label="Kommentar" value={text} maxLength={500} required onChange={(e) => setText(e.target.value)} />
          <Button type="submit">Senden</Button>
        </form>
      </section>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </div>
  );
}

// ------------------------------------------------------------------ Trophäen

export function TrophaeenSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: Trophaeen }) {
  const [t, setT] = useState<Trophaeen | undefined>(start);
  const [fehler, setFehler] = useState("");
  const laden = useCallback(() => {
    Promise.all([api<Trophaeen["badges"]>("/api/spiele/badges"), api<Trophaeen["zaehne"]>("/api/spiele/teeth"), api<Trophaeen["ketten"]>("/api/spiele/teeth/ketten")])
      .then(([badges, zaehne, ketten]) => setT({ badges, zaehne, ketten }), (e: unknown) => setFehler(meldung(e, "Laden fehlgeschlagen")));
  }, [api]);
  useEffect(() => { if (start === undefined) laden(); }, [laden, start]);
  async function umwandeln() {
    setFehler("");
    try { await api("/api/spiele/teeth/umwandeln", { methode: "POST" }); laden(); } catch (e) { setFehler(meldung(e, "Umwandeln fehlgeschlagen")); }
  }
  if (!t) return <p className="spiele-hinweis" aria-busy="true">{fehler || "Lädt …"}</p>;
  return (
    <div className="spiele-trophaeen">
      <h1>Trophäen</h1>
      <section className="spiele-block" aria-label="Badges">
        <h2>Badges</h2>
        {t.badges.length === 0 ? <p className="spiele-hinweis">Keine aktiven Badges.</p>
          : <ul className="spiele-liste">{t.badges.map((b) => <li key={b.id}>{BADGE[b.art] ?? b.art} · bis {new Date(b.laeuftAb).toLocaleDateString("de-AT")}</li>)}</ul>}
      </section>
      <section className="spiele-block" aria-label="Zähne und Ketten">
        <h2>Zähne und Ketten</h2>
        <p>{t.zaehne.length} Zähne · {t.ketten.length} Ketten</p>
        {t.zaehne.length > 0 && <ul className="spiele-liste">{t.zaehne.map((z) => <li key={z.id}>Zahn von {name(z.vonName)}</li>)}</ul>}
        <Button onClick={() => void umwandeln()}>Zu einer Kette umwandeln</Button>
        {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      </section>
    </div>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/spiele/beef", angemeldet: true, ansicht: ArenaSeite },
  { pfad: "/spiele/beef/:id", angemeldet: true, ansicht: BeefSeite },
  { pfad: "/spiele/trophaeen", angemeldet: true, ansicht: TrophaeenSeite },
];
