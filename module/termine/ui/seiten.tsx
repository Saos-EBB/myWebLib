import { ApiFehler, Button, Card, Input, erstelleApi, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useCallback, useEffect, useState, type FormEvent } from "react";

/**
 * Seiten des Moduls termine (Handoff module/termine, Abschnitt Seite). CSS: module/termine/css/termine.css, nur Tokens.
 * Zeiten gehen als UTC-ISO über die API, angezeigt wird in Europe/Vienna.
 * `api`, `suche` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 */

export const ZEITZONE = "Europe/Vienna";
export interface Ressource { readonly id: string; readonly name: string }
export interface Slot { readonly beginn: string; readonly ende: string }
export type Zweck = "storno" | "angebot" | "bestaetigen";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** `?token=…` → Token, wenn er das Muster hat (43 Zeichen Base64url), sonst null. */
export function nehmeToken(suche: string): string | null {
  const t = new URLSearchParams(suche).get("token");
  return t !== null && TOKEN.test(t) ? t : null;
}

const aktuelleSuche = () => (typeof location === "undefined" ? "" : location.search);

const zeitFormat = new Intl.DateTimeFormat("de-AT", { weekday: "short", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: ZEITZONE });
/** UTC-ISO → Anzeige in Wiener Zeit. */
export const zeitAnzeige = (iso: string): string => zeitFormat.format(new Date(iso));

const tagFormat = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: ZEITZONE });
/** Heutiger Tag in Wien als `JJJJ-MM-TT`. */
export const heuteWien = (jetzt = new Date()): string => tagFormat.format(jetzt);

const offsetFormat = new Intl.DateTimeFormat("en-US", { timeZone: ZEITZONE, timeZoneName: "longOffset" });
function offsetMinuten(d: Date): number {
  const n = offsetFormat.formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = /([+-])(\d{2}):(\d{2})/.exec(n);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}
/** Beginn des Tages (0 Uhr Wien) als UTC-ISO. Mitternacht liegt nie in der Umstellungsstunde. */
function tagBeginn(tag: string): string {
  const [j, m, t] = tag.split("-").map(Number) as [number, number, number];
  const utc = Date.UTC(j, m - 1, t);
  return new Date(utc - offsetMinuten(new Date(utc)) * 60_000).toISOString();
}
/** `tag` plus `n` Tage, wieder `JJJJ-MM-TT`. */
export function tagPlus(tag: string, n: number): string {
  const [j, m, t] = tag.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(j, m - 1, t + n)).toISOString().slice(0, 10);
}
/** Der Wiener Kalendertag als Zeitfenster [von, bis) in UTC (am Umstellungstag 23 oder 25 Stunden). */
export const tagFenster = (tag: string, tage = 1): { von: string; bis: string } => ({ von: tagBeginn(tag), bis: tagBeginn(tagPlus(tag, tage)) });

const meldungVon = (e: unknown, ersatz: string) => (e instanceof ApiFehler && e.code !== "netz" ? e.message : ersatz);

/* ---------- Link-Seiten (storno, angebot, bestaetigen) ---------- */

export interface TokenErgebnis { readonly art: "ok" | "ungueltig" | "nicht-moeglich" | "fehler"; readonly text: string }
interface Texte { readonly titel: string; readonly knopf: string; readonly ok: string; readonly nichtMoeglich: string }
const TEXTE: Record<Zweck, Texte> = {
  storno: { titel: "Termin wirklich stornieren?", knopf: "Termin stornieren", ok: "Dein Termin ist storniert.", nichtMoeglich: "Der Termin lässt sich nicht mehr stornieren." },
  angebot: { titel: "Freien Termin annehmen?", knopf: "Termin annehmen", ok: "Der Termin gehört dir. Die Bestätigung kommt per Mail.", nichtMoeglich: "Das Angebot ist abgelaufen." },
  bestaetigen: { titel: "Kommst du zum Termin?", knopf: "Ich komme", ok: "Danke, wir haben deine Bestätigung.", nichtMoeglich: "Der Termin ist nicht mehr aktiv." },
};

/** Der Klick: erst jetzt wird der Einmal-Link verbraucht. 410 = ungültig/abgelaufen/benutzt, 409 = Termin nicht mehr passend. */
export async function tokenAktion(api: Api, zweck: Zweck, token: string): Promise<TokenErgebnis> {
  try {
    await api(`/api/termine/${zweck}`, { methode: "POST", body: { token } });
    return { art: "ok", text: TEXTE[zweck].ok };
  } catch (e) {
    if (e instanceof ApiFehler && e.status === 410) return { art: "ungueltig", text: "Der Link ist ungültig, abgelaufen oder schon benutzt." };
    if (e instanceof ApiFehler && e.status === 409) return { art: "nicht-moeglich", text: TEXTE[zweck].nichtMoeglich };
    return { art: "fehler", text: "Das hat nicht geklappt. Bitte versuche es später noch einmal." };
  }
}

/** Die Seite verbraucht beim Aufruf nichts (Mail-Scanner rufen Links ab): nur ein Knopf, der POSTet. */
export function TokenSeite({ zweck, api = erstelleApi(), suche }: Partial<SeitenProps> & { zweck: Zweck; api?: Api; suche?: string }) {
  const t = TEXTE[zweck];
  const token = nehmeToken(suche ?? aktuelleSuche());
  const [ergebnis, setErgebnis] = useState<TokenErgebnis | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  if (!token) {
    return <Card className="termine-karte"><h1>{t.titel}</h1><p role="alert" className="mylib-feld-fehler">Der Link ist unvollständig oder ungültig. Bitte öffne ihn direkt aus der Mail.</p></Card>;
  }
  async function los() {
    setLaeuft(true);
    setErgebnis(await tokenAktion(api, zweck, token!));
    setLaeuft(false);
  }
  return (
    <Card className="termine-karte">
      <h1>{t.titel}</h1>
      {ergebnis?.art !== "ok" && ergebnis?.art !== "ungueltig" && ergebnis?.art !== "nicht-moeglich" && (
        <Button disabled={laeuft} onClick={() => void los()}>{t.knopf}</Button>
      )}
      {ergebnis && <p role={ergebnis.art === "ok" ? "status" : "alert"} className={ergebnis.art === "ok" ? "termine-hinweis" : "mylib-feld-fehler"}>{ergebnis.text}</p>}
    </Card>
  );
}

/* ---------- Buchung ---------- */

export interface BuchungsDaten { readonly ressourceId: string; readonly beginn: string; readonly name: string; readonly email: string }
export interface BuchungsErgebnis { readonly art: "ok" | "vergeben" | "fehler"; readonly text: string }

/** 201: Bestätigung kommt per Mail. 409: Slot ist weg, Slots neu laden. */
export async function bucheSlot(api: Api, d: BuchungsDaten, neuLaden: () => void): Promise<BuchungsErgebnis> {
  try {
    await api("/api/termine/buchung", { methode: "POST", body: d });
    return { art: "ok", text: "Danke. Die Bestätigung kommt per Mail." };
  } catch (e) {
    if (e instanceof ApiFehler && e.status === 409) {
      neuLaden();
      return { art: "vergeben", text: "Dieser Termin wurde gerade vergeben. Bitte wähle einen anderen." };
    }
    return { art: "fehler", text: meldungVon(e, "Das hat nicht geklappt. Bitte versuche es später noch einmal.") };
  }
}

export interface BuchenStart { readonly ressourcen: readonly Ressource[]; readonly slots: readonly Slot[] }

/** Wochenfenster ab heute (Wien), `woche` Wochen weiter. */
export function wochenFenster(woche: number, jetzt = new Date()): { von: string; bis: string } {
  return tagFenster(tagPlus(heuteWien(jetzt), woche * 7), 7);
}

export function BuchenSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: BuchenStart }) {
  const [ressourcen, setRessourcen] = useState<readonly Ressource[] | undefined>(start?.ressourcen);
  const [rid, setRid] = useState(start?.ressourcen[0]?.id ?? "");
  const [woche, setWoche] = useState(0);
  const [slots, setSlots] = useState<readonly Slot[] | undefined>(start?.slots);
  const [wahl, setWahl] = useState<Slot | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [meldung, setMeldung] = useState<BuchungsErgebnis | null>(null);
  const [zaehler, setZaehler] = useState(0);
  const neuLaden = useCallback(() => { setWahl(null); setZaehler((z) => z + 1); }, []);

  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    api<Ressource[]>("/api/termine/ressourcen", { signal: ab.signal })
      .then((r) => { setRessourcen(r); setRid((alt) => alt || r[0]?.id || ""); }, () => { if (!ab.signal.aborted) setRessourcen([]); });
    return () => ab.abort();
  }, [api, start]);

  useEffect(() => {
    if (start || !rid) return;
    const ab = new AbortController();
    setSlots(undefined);
    const f = wochenFenster(woche);
    api<Slot[]>("/api/termine/slots", { query: { ressource: rid, von: f.von, bis: f.bis }, signal: ab.signal })
      .then((s) => setSlots(s.filter((x) => Date.parse(x.beginn) > Date.now())), () => { if (!ab.signal.aborted) setSlots([]); });
    return () => ab.abort();
  }, [api, start, rid, woche, zaehler]);

  async function buchen(e: FormEvent) {
    e.preventDefault();
    if (!wahl) return;
    setMeldung(await bucheSlot(api, { ressourceId: rid, beginn: wahl.beginn, name, email }, neuLaden));
  }

  if (ressourcen === undefined) return <p className="termine-hinweis" aria-busy="true">Lädt …</p>;
  if (!ressourcen.length) return <p className="termine-hinweis">Zurzeit sind keine Termine buchbar.</p>;
  const gebucht = meldung?.art === "ok";
  return (
    <div className="termine-seite">
      <Card className="termine-karte">
        <h1>Termin buchen</h1>
        {ressourcen.length > 1 && (
          <div className="mylib-feld">
            <label htmlFor="termine-ressource">Wofür?</label>
            <select id="termine-ressource" value={rid} onChange={(e) => { setRid(e.target.value); setWahl(null); }}>
              {ressourcen.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </div>
        )}
        {ressourcen.length === 1 && <p className="termine-hinweis">{ressourcen[0]!.name}</p>}
        <div className="termine-woche">
          <Button variante="sekundaer" disabled={woche === 0} onClick={() => setWoche((w) => Math.max(0, w - 1))}>Woche zurück</Button>
          <Button variante="sekundaer" onClick={() => setWoche((w) => w + 1)}>Woche weiter</Button>
        </div>
        {slots === undefined ? <p className="termine-hinweis" aria-busy="true">Lädt …</p>
          : slots.length === 0 ? <p className="termine-hinweis">In dieser Woche ist nichts frei.</p>
          : (
            <ul className="termine-slots">
              {slots.map((s) => (
                <li key={s.beginn}>
                  <Button variante={wahl?.beginn === s.beginn ? "primaer" : "sekundaer"} aria-pressed={wahl?.beginn === s.beginn} onClick={() => { setWahl(s); setMeldung(null); }}>{zeitAnzeige(s.beginn)}</Button>
                </li>
              ))}
            </ul>
          )}
        {wahl && !gebucht && (
          <form onSubmit={(e) => void buchen(e)}>
            <p className="termine-hinweis">Gewählt: {zeitAnzeige(wahl.beginn)}</p>
            <Input label="Name" value={name} required maxLength={200} autoComplete="name" onChange={(e) => setName(e.target.value)} />
            <Input label="E-Mail" type="email" value={email} required maxLength={320} autoComplete="email" onChange={(e) => setEmail(e.target.value)} />
            <Button type="submit">Verbindlich buchen</Button>
          </form>
        )}
        {meldung && <p role={gebucht ? "status" : "alert"} className={gebucht ? "termine-hinweis" : "mylib-feld-fehler"}>{meldung.text}</p>}
      </Card>
      {!gebucht && <WartelisteForm api={api} ressourceId={rid} />}
    </div>
  );
}

/** Warteliste: Wunschfenster in ganzen Tagen (Wiener Zeit), die Person bekommt bei einem freien Slot eine Mail. */
export async function trageEin(api: Api, d: { ressourceId: string; vonTag: string; bisTag: string; name: string; email: string }): Promise<BuchungsErgebnis> {
  if (!d.vonTag || !d.bisTag || d.bisTag < d.vonTag) return { art: "fehler", text: "Das Ende darf nicht vor dem Anfang liegen." };
  try {
    await api("/api/termine/warteliste", { methode: "POST", body: { ressourceId: d.ressourceId, von: tagBeginn(d.vonTag), bis: tagBeginn(tagPlus(d.bisTag, 1)), name: d.name, email: d.email } });
    return { art: "ok", text: "Du stehst auf der Warteliste. Wird ein Termin frei, melden wir uns per Mail." };
  } catch (e) {
    return { art: "fehler", text: meldungVon(e, "Das hat nicht geklappt. Bitte versuche es später noch einmal.") };
  }
}

function WartelisteForm({ api, ressourceId }: { api: Api; ressourceId: string }) {
  const [von, setVon] = useState("");
  const [bis, setBis] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [meldung, setMeldung] = useState<BuchungsErgebnis | null>(null);
  async function los(e: FormEvent) {
    e.preventDefault();
    setMeldung(await trageEin(api, { ressourceId, vonTag: von, bisTag: bis, name, email }));
  }
  return (
    <Card className="termine-karte">
      <h2>Warteliste</h2>
      <p className="termine-hinweis">Nichts Passendes frei? Nenne uns einen Zeitraum, wir schreiben dir, sobald ein Termin frei wird.</p>
      <form onSubmit={(e) => void los(e)}>
        <Input label="Von (Tag)" type="date" value={von} required onChange={(e) => setVon(e.target.value)} />
        <Input label="Bis (Tag)" type="date" value={bis} required onChange={(e) => setBis(e.target.value)} />
        <Input label="Name" value={name} required maxLength={200} autoComplete="name" onChange={(e) => setName(e.target.value)} />
        <Input label="E-Mail" type="email" value={email} required maxLength={320} autoComplete="email" onChange={(e) => setEmail(e.target.value)} />
        <Button type="submit">Auf die Warteliste</Button>
      </form>
      {meldung && <p role={meldung.art === "ok" ? "status" : "alert"} className={meldung.art === "ok" ? "termine-hinweis" : "mylib-feld-fehler"}>{meldung.text}</p>}
    </Card>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/termine", oeffentlich: true, ansicht: (p) => <BuchenSeite {...p} /> },
  { pfad: "/termine/storno", oeffentlich: true, ansicht: (p) => <TokenSeite {...p} zweck="storno" /> },
  { pfad: "/termine/angebot", oeffentlich: true, ansicht: (p) => <TokenSeite {...p} zweck="angebot" /> },
  { pfad: "/termine/bestaetigen", oeffentlich: true, ansicht: (p) => <TokenSeite {...p} zweck="bestaetigen" /> },
];
