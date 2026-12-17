import { ApiFehler, Button, Card, Input, erstelleApi, ladeUi, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useCallback, useEffect, useState, type FormEvent } from "react";

/**
 * Seiten des Moduls bestellung (Handoff module/bestellung, Abschnitt UI): Warenkorb, Kasse, Bestellstatus, alle öffentlich.
 * Der Warenkorb liegt im Browser (localStorage), Preise und Summen kommen nur aus `POST /api/bestellung/vorschau`.
 * CSS: module/bestellung/css/bestellung.css, nur Tokens. `api`, `start` und `speicher` sind für Tests und Vorschau.
 */

export interface KorbPosition { readonly produktId: string; readonly variantenId: string | null; readonly menge: number }
export interface Speicher { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

const KORB = "mylib-bestellung-korb";
const KASSE = "mylib-bestellung-kasse";
const LINK = "mylib-bestellung-link";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[0-9a-f-]{36}\.\d{1,7}\.[A-Za-z0-9_-]{43}$/;
export const MAX_MENGE = 99;

const browserSpeicher = (art: "localStorage" | "sessionStorage"): Speicher | null => {
  try { return typeof window === "undefined" ? null : window[art]; } catch { return null; }
};
const aktuelleSuche = () => (typeof location === "undefined" ? "" : location.search);

/** Der gespeicherte Warenkorb; Kaputtes (von Hand geändert) wird verworfen. */
export function leseKorb(sp: Speicher | null): KorbPosition[] {
  try {
    const j: unknown = JSON.parse(sp?.getItem(KORB) ?? "[]");
    if (!Array.isArray(j)) return [];
    return j.filter((p): p is KorbPosition => !!p && typeof p === "object" && UUID.test((p as KorbPosition).produktId)
      && ((p as KorbPosition).variantenId === null || UUID.test((p as KorbPosition).variantenId as string))
      && Number.isInteger((p as KorbPosition).menge) && (p as KorbPosition).menge >= 1 && (p as KorbPosition).menge <= MAX_MENGE)
      .map((p) => ({ produktId: p.produktId, variantenId: p.variantenId, menge: p.menge }));
  } catch { return []; }
}
export const schreibeKorb = (sp: Speicher | null, korb: readonly KorbPosition[]): void => {
  try { if (korb.length) sp?.setItem(KORB, JSON.stringify(korb)); else sp?.removeItem(KORB); } catch { /* voll oder gesperrt: der Warenkorb lebt dann nur in dieser Ansicht */ }
};

/** `?hinzu=<produktId>[.<variantenId>]` → eine Position (Menge 1), sonst null. */
export function parseHinzu(suche: string): KorbPosition | null {
  const t = new URLSearchParams(suche).get("hinzu");
  if (!t) return null;
  const [p, v, rest] = t.split(".");
  if (rest !== undefined || !p || !UUID.test(p) || (v !== undefined && !UUID.test(v))) return null;
  return { produktId: p.toLowerCase(), variantenId: v ? v.toLowerCase() : null, menge: 1 };
}
export function fuegeHinzu(korb: readonly KorbPosition[], pos: KorbPosition): KorbPosition[] {
  const i = korb.findIndex((p) => p.produktId === pos.produktId && p.variantenId === pos.variantenId);
  if (i < 0) return [...korb, pos];
  return korb.map((p, j) => (j === i ? { ...p, menge: Math.min(MAX_MENGE, p.menge + pos.menge) } : p));
}
/** Menge ändern (auf 1 bis 99 begrenzt); Menge unter 1 entfernt die Position. */
export function setzeMenge(korb: readonly KorbPosition[], index: number, menge: number): KorbPosition[] {
  if (!Number.isFinite(menge) || menge < 1) return korb.filter((_, i) => i !== index);
  return korb.map((p, i) => (i === index ? { ...p, menge: Math.min(MAX_MENGE, Math.floor(menge)) } : p));
}

export const geld = (cent: number, waehrung: string): string => new Intl.NumberFormat("de-AT", { style: "currency", currency: waehrung }).format(cent / 100);
const zeit = new Intl.DateTimeFormat("de-AT", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Vienna" });
export const zeitAnzeige = (iso: string): string => zeit.format(new Date(iso));

export interface Vorschau {
  readonly waehrung: string;
  readonly positionen: readonly { produktId: string; variantenId: string | null; titel: string; variantenLabel: string | null; menge: number; einzelpreisCent: number; summeCent: number; pfandCent?: number }[];
  readonly warenwertCent: number;
  readonly rabattCent: number;
  /** Pfand gesamt (fehlt bei älteren Antworten = 0). */
  readonly pfandCent?: number;
  /** Länder, in die geliefert wird; null/fehlt = kein Feld an der Kasse. */
  readonly lieferlaender?: readonly string[] | null;
  readonly rabattFehler: string | null;
  readonly versandarten: readonly { id: string; name: string; preisCent: number | null }[];
  readonly versandCent: number;
  readonly gesamtCent: number;
}

const RABATT_TEXT: Record<string, string> = {
  unbekannt: "Diesen Rabattcode gibt es nicht.", abgelaufen: "Der Rabattcode ist abgelaufen.", aufgebraucht: "Der Rabattcode ist aufgebraucht.", mindestwert: "Für diesen Code ist der Warenwert zu niedrig.",
};

/** Fehlertext zu einer abgelehnten Vorschau oder Bestellung (ohne Interna). */
export function fehlerText(e: unknown): string {
  if (e instanceof ApiFehler) {
    const d = (e.details ?? {}) as { grund?: string; rabattFehler?: string };
    if (e.status === 409 && d.grund === "nicht_eingerichtet") return "Bestellen ist hier noch nicht freigeschaltet.";
    if (e.status === 409 && d.grund === "nicht_verfuegbar") return "Ein Artikel in deinem Warenkorb ist nicht mehr verfügbar. Bitte entferne ihn.";
    if (e.status === 409 && d.grund === "nicht_lieferbar") return "Ein Artikel ist nicht in dieser Menge lieferbar. Bitte verringere die Menge.";
    if (e.status === 409 && d.grund === "rabatt") return RABATT_TEXT[d.rabattFehler ?? ""] ?? "Der Rabattcode ist nicht gültig.";
    if (e.status === 409 && d.grund === "idempotency_key_wiederverwendet") return "Die Bestellung wurde geändert. Bitte sende sie noch einmal ab.";
    if (e.status === 401) return "Bitte melde dich an, um zu bestellen.";
    if (e.status === 429) return "Zu viele Versuche. Bitte warte kurz.";
    if (e.status === 400) return "Bitte prüfe deine Angaben.";
  }
  return "Das hat nicht geklappt. Bitte versuche es später noch einmal.";
}

export function ladeVorschau(api: Api, korb: readonly KorbPosition[], versandart?: string, rabattcode?: string): Promise<Vorschau> {
  return api<Vorschau>("/api/bestellung/vorschau", { methode: "POST", body: { positionen: korb, ...(versandart ? { versandart } : {}), ...(rabattcode ? { rabattcode } : {}) } });
}

function useVorschau(api: Api, korb: readonly KorbPosition[], versandart: string, rabattcode: string, start?: Vorschau) {
  const [v, setV] = useState<Vorschau | undefined>(start);
  const [fehler, setFehler] = useState<string | null>(null);
  const schluessel = JSON.stringify([korb, versandart, rabattcode]);
  useEffect(() => {
    if (start || !korb.length) { if (!korb.length) setV(undefined); return; }
    const ab = new AbortController();
    const t = setTimeout(() => {
      ladeVorschau(api, korb, versandart || undefined, rabattcode.trim() || undefined)
        .then((r) => { if (!ab.signal.aborted) { setV(r); setFehler(null); } }, (e) => { if (!ab.signal.aborted) setFehler(fehlerText(e)); });
    }, 250);
    return () => { ab.abort(); clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, start, schluessel]);
  return { v, fehler };
}

/* ---------- Warenkorb ---------- */

export function WarenkorbSeite({ api = erstelleApi(), start, suche, speicher }: Partial<SeitenProps> & { api?: Api; start?: { korb: readonly KorbPosition[]; vorschau?: Vorschau }; suche?: string; speicher?: Speicher | null }) {
  const sp = speicher === undefined ? browserSpeicher("localStorage") : speicher;
  const [korb, setKorb] = useState<readonly KorbPosition[]>(() => {
    if (start) return start.korb;
    const neu = parseHinzu(suche ?? aktuelleSuche());
    const k = neu ? fuegeHinzu(leseKorb(sp), neu) : leseKorb(sp);
    if (neu) schreibeKorb(sp, k);
    return k;
  });
  const { v, fehler } = useVorschau(api, korb, "", "", start?.vorschau);
  const aendere = useCallback((neu: readonly KorbPosition[]) => { setKorb(neu); schreibeKorb(sp, neu); }, [sp]);

  if (!korb.length) return <Card className="bestellung-karte"><h1>Warenkorb</h1><p className="bestellung-hinweis">Dein Warenkorb ist leer.</p></Card>;
  return (
    <Card className="bestellung-karte">
      <h1>Warenkorb</h1>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {!v ? <p className="bestellung-hinweis" aria-busy="true">Lädt …</p> : (
        <>
          <table className="bestellung-tabelle">
            <thead><tr><th>Artikel</th><th>Menge</th><th>Preis</th><th>Summe</th><th /></tr></thead>
            <tbody>
              {v.positionen.map((p, i) => (
                <tr key={`${p.produktId}-${p.variantenId ?? ""}`}>
                  <td>{p.titel}{p.variantenLabel ? ` (${p.variantenLabel})` : ""}</td>
                  <td>
                    <input className="bestellung-menge" type="number" min={1} max={MAX_MENGE} value={korb[i]?.menge ?? p.menge} aria-label={`Menge ${p.titel}`}
                      onChange={(e) => aendere(setzeMenge(korb, i, Number(e.target.value)))} />
                  </td>
                  <td>{geld(p.einzelpreisCent, v.waehrung)}</td>
                  <td>{geld(p.summeCent, v.waehrung)}</td>
                  <td><Button variante="leise" onClick={() => aendere(setzeMenge(korb, i, 0))}>Entfernen</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="bestellung-summe">Warenwert: <strong>{geld(v.warenwertCent, v.waehrung)}</strong></p>
          {(v.pfandCent ?? 0) > 0 && <p className="bestellung-summe">Pfand: <strong>{geld(v.pfandCent!, v.waehrung)}</strong></p>}
          <p className="bestellung-hinweis">Versand und Rabattcode wählst du an der Kasse.</p>
          <a className="bestellung-knopf" href="/bestellung/kasse">Zur Kasse</a>
        </>
      )}
    </Card>
  );
}

/* ---------- Kasse ---------- */

export interface KasseDaten {
  readonly versandart: string; readonly rabattcode: string; readonly name: string; readonly email: string; readonly telefon: string;
  readonly lieferadresse: string; readonly rechnungsadresse: string; readonly notiz: string; readonly land?: string;
}
export type KasseErgebnis =
  | { readonly art: "ok"; readonly zahlungUrl: string | null; readonly link: string }
  | { readonly art: "zahlung"; readonly link: string; readonly text: string }
  | { readonly art: "fehler"; readonly text: string };

const leer = (s: string) => (s.trim() === "" ? undefined : s.trim());
export function kasseBody(korb: readonly KorbPosition[], d: KasseDaten) {
  return {
    positionen: korb, versandart: d.versandart, rabattcode: leer(d.rabattcode), name: d.name.trim(), email: d.email.trim(), telefon: leer(d.telefon),
    lieferadresse: d.lieferadresse.trim(), rechnungsadresse: leer(d.rechnungsadresse), notiz: leer(d.notiz),
    ...(d.land ? { land: d.land } : {}),
  };
}

/** Ein Schlüssel je Kassenvorgang (sessionStorage): derselbe Inhalt sendet denselben Schlüssel, so entsteht nie eine zweite Bestellung. Geänderter Inhalt → neuer Schlüssel. */
export function holeSchluessel(sp: Speicher | null, inhalt: string, neu: () => string = () => crypto.randomUUID()): string {
  try {
    const alt = JSON.parse(sp?.getItem(KASSE) ?? "null") as { key?: string; inhalt?: string } | null;
    if (alt?.key && alt.inhalt === inhalt) return alt.key;
  } catch { /* kaputter Eintrag: neuer Schlüssel */ }
  const key = neu();
  try { sp?.setItem(KASSE, JSON.stringify({ key, inhalt })); } catch { /* ohne Speicher gilt der Schlüssel nur für diesen Versuch */ }
  return key;
}

/** Sendet die Bestellung. 503 (Zahlung startet nicht) behält die Bestellung und den Schlüssel: erneutes Senden startet nur die Zahlung. */
export async function bestelle(api: Api, korb: readonly KorbPosition[], d: KasseDaten, session: Speicher | null, neuerSchluessel?: () => string): Promise<KasseErgebnis> {
  const body = kasseBody(korb, d);
  const key = holeSchluessel(session, JSON.stringify(body), neuerSchluessel);
  try {
    const r = await api<{ id: string; link: string; zahlungUrl: string | null }>("/api/bestellung/checkout", { methode: "POST", body, headers: { "Idempotency-Key": key } });
    try { session?.setItem(LINK, r.link); session?.removeItem(KASSE); } catch { /* egal */ }
    return { art: "ok", zahlungUrl: r.zahlungUrl, link: r.link };
  } catch (e) {
    if (e instanceof ApiFehler && e.status === 503) {
      const link = (e.details as { link?: string } | undefined)?.link;
      if (link) { try { session?.setItem(LINK, link); } catch { /* egal */ } return { art: "zahlung", link, text: "Deine Bestellung ist angelegt, aber die Zahlung konnte nicht gestartet werden. Sende sie noch einmal ab oder bezahle später über den Link." }; }
    }
    return { art: "fehler", text: fehlerText(e) };
  }
}

/** Vorauswahl: die erste Versandart mit Preis (eine ohne Preis ist noch nicht bestellbar), sonst leer. */
export function versandStart(arten: Vorschau["versandarten"]): string {
  return arten.find((x) => x.preisCent !== null)?.id ?? "";
}

const LEER: KasseDaten = { versandart: "", rabattcode: "", name: "", email: "", telefon: "", lieferadresse: "", rechnungsadresse: "", notiz: "", land: "" };
const laenderName = (code: string) => { try { return new Intl.DisplayNames("de-AT", { type: "region" }).of(code) ?? code; } catch { return code; } };

export function KasseSeite({ api = erstelleApi(), start, speicher, session, weiter }: Partial<SeitenProps> & {
  api?: Api; start?: { korb: readonly KorbPosition[]; vorschau?: Vorschau }; speicher?: Speicher | null; session?: Speicher | null; weiter?: (url: string) => void;
}) {
  const sp = speicher === undefined ? browserSpeicher("localStorage") : speicher;
  const ss = session === undefined ? browserSpeicher("sessionStorage") : session;
  const [korb] = useState<readonly KorbPosition[]>(() => start?.korb ?? leseKorb(sp));
  const [d, setD] = useState<KasseDaten>(LEER);
  const [ergebnis, setErgebnis] = useState<KasseErgebnis | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  const { v, fehler } = useVorschau(api, korb, d.versandart, d.rabattcode, start?.vorschau);
  const feld = (k: keyof KasseDaten) => (e: { target: { value: string } }) => setD((alt) => ({ ...alt, [k]: e.target.value }));
  useEffect(() => { const x = v ? versandStart(v.versandarten) : ""; if (v && !d.versandart && x) setD((alt) => ({ ...alt, versandart: x })); }, [v, d.versandart]);
  const nichtBestellbar = !!v && !versandStart(v.versandarten);

  if (!korb.length) return <Card className="bestellung-karte"><h1>Kasse</h1><p className="bestellung-hinweis">Dein Warenkorb ist leer. <a href="/bestellung/warenkorb">Zum Warenkorb</a></p></Card>;

  async function los(e: FormEvent) {
    e.preventDefault();
    setLaeuft(true);
    const r = await bestelle(api, korb, d, ss);
    setLaeuft(false);
    setErgebnis(r);
    if (r.art === "ok") {
      schreibeKorb(sp, []);
      if (r.zahlungUrl) (weiter ?? ((u: string) => location.assign(u)))(r.zahlungUrl);
    }
  }
  const fertig = ergebnis?.art === "ok";
  return (
    <Card className="bestellung-karte">
      <h1>Kasse</h1>
      {v && (
        <table className="bestellung-tabelle">
          <tbody>
            {v.positionen.map((p) => <tr key={`${p.produktId}-${p.variantenId ?? ""}`}><td>{p.menge} × {p.titel}{p.variantenLabel ? ` (${p.variantenLabel})` : ""}</td><td>{geld(p.summeCent, v.waehrung)}</td></tr>)}
            {v.rabattCent > 0 && <tr><td>Rabatt</td><td>−{geld(v.rabattCent, v.waehrung)}</td></tr>}
            {(v.pfandCent ?? 0) > 0 && <tr><td>Pfand</td><td>{geld(v.pfandCent!, v.waehrung)}</td></tr>}
            <tr><td>Versand</td><td>{geld(v.versandCent, v.waehrung)}</td></tr>
            <tr className="bestellung-gesamt"><th>Gesamt</th><th>{geld(v.gesamtCent, v.waehrung)}</th></tr>
          </tbody>
        </table>
      )}
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {v?.rabattFehler && <p role="alert" className="mylib-feld-fehler">{RABATT_TEXT[v.rabattFehler] ?? "Der Rabattcode ist nicht gültig."}</p>}
      {nichtBestellbar && !fertig && <p role="alert" className="bestellung-hinweis">Bestellen ist hier noch nicht freigeschaltet.</p>}
      {!fertig && !nichtBestellbar && (
        <form onSubmit={(e) => void los(e)}>
          {v && (
            <div className="mylib-feld">
              <label htmlFor="bestellung-versand">Versandart</label>
              <select id="bestellung-versand" value={d.versandart} onChange={feld("versandart")} required>
                {v.versandarten.map((x) => x.preisCent === null
                  ? <option key={x.id} value={x.id} disabled>{x.name} (Preis folgt)</option>
                  : <option key={x.id} value={x.id}>{x.name} ({geld(x.preisCent, v.waehrung)})</option>)}
              </select>
            </div>
          )}
          {v?.lieferlaender && (
            <div className="mylib-feld">
              <label htmlFor="bestellung-land">Land</label>
              <select id="bestellung-land" value={d.land ?? ""} onChange={feld("land")} required>
                <option value="" disabled>Bitte wählen</option>
                {v.lieferlaender.map((c) => <option key={c} value={c}>{laenderName(c)}</option>)}
              </select>
            </div>
          )}
          <Input label="Rabattcode (optional)" value={d.rabattcode} maxLength={60} onChange={feld("rabattcode")} />
          <Input label="Name" value={d.name} required maxLength={200} autoComplete="name" onChange={feld("name")} />
          <Input label="E-Mail" type="email" value={d.email} required maxLength={254} autoComplete="email" onChange={feld("email")} />
          <Input label="Telefon (optional)" value={d.telefon} maxLength={40} autoComplete="tel" onChange={feld("telefon")} />
          <div className="mylib-feld">
            <label htmlFor="bestellung-liefer">Lieferadresse</label>
            <textarea id="bestellung-liefer" value={d.lieferadresse} required maxLength={500} rows={3} autoComplete="street-address" onChange={feld("lieferadresse")} />
          </div>
          <div className="mylib-feld">
            <label htmlFor="bestellung-rechnung">Rechnungsadresse (optional, sonst wie Lieferadresse)</label>
            <textarea id="bestellung-rechnung" value={d.rechnungsadresse} maxLength={500} rows={3} onChange={feld("rechnungsadresse")} />
          </div>
          <Input label="Anmerkung (optional)" value={d.notiz} maxLength={500} onChange={feld("notiz")} />
          <Button type="submit" disabled={laeuft || !v}>Zahlungspflichtig bestellen</Button>
        </form>
      )}
      {ergebnis?.art === "ok" && <p role="status" className="bestellung-hinweis">Danke! {ergebnis.zahlungUrl ? "Du wirst zur Zahlung weitergeleitet." : "Wir melden uns per Mail."} <a href={ergebnis.link}>Zur Bestellung</a></p>}
      {ergebnis?.art === "zahlung" && <p role="alert" className="mylib-feld-fehler">{ergebnis.text} <a href={ergebnis.link}>Zur Bestellung</a></p>}
      {ergebnis?.art === "fehler" && <p role="alert" className="mylib-feld-fehler">{ergebnis.text}</p>}
    </Card>
  );
}

/* ---------- Status ---------- */

export interface StatusAnsicht {
  readonly id: string; readonly status: string; readonly erstellt: string; readonly waehrung: string;
  readonly positionen: readonly { titel: string; variantenLabel: string | null; menge: number; einzelpreisCent: number; rabattCent: number; summeCent: number }[];
  readonly warenwertCent: number; readonly rabattCent: number; readonly versandCent: number; readonly gesamtCent: number; readonly erstattetCent: number;
  readonly versandartName: string; readonly name: string | null; readonly lieferadresse: string | null; readonly sendungsnummer: string | null;
  readonly pfandCent?: number; readonly land?: string | null;
}
export const STATUS_TEXT: Record<string, string> = { offen: "Wartet auf Zahlung", bezahlt: "Bezahlt", versendet: "Versendet", verfallen: "Abgelaufen", erstattet: "Erstattet" };

/** `?token=…` → Token, wenn die Form stimmt, sonst null. */
export function nehmeToken(suche: string): string | null {
  const t = new URLSearchParams(suche).get("token");
  return t !== null && TOKEN.test(t) ? t : null;
}

export function StatusSeite({ api = erstelleApi(), start, suche, session, weiter, mitReklamation }: Partial<SeitenProps> & { api?: Api; start?: StatusAnsicht; suche?: string; session?: Speicher | null; weiter?: (url: string) => void; mitReklamation?: boolean }) {
  const ss = session === undefined ? browserSpeicher("sessionStorage") : session;
  const [token] = useState<string | null>(() => {
    const t = nehmeToken(suche ?? aktuelleSuche());
    if (t) return t;
    // Rückkehr von der Zahlung auf die feste Erfolgs-URL: der Link vom Absenden liegt noch in dieser Sitzung
    try { return nehmeToken(`?token=${new URLSearchParams((ss?.getItem(LINK) ?? "").split("?")[1] ?? "").get("token") ?? ""}`); } catch { return null; }
  });
  const [b, setB] = useState<StatusAnsicht | null | undefined>(start);
  const [meldung, setMeldung] = useState<string | null>(null);
  // Der Link „Problem melden“ erscheint nur, wenn das Modul reklamation aktiv ist (sonst führt er ins Leere).
  const [reklamation, setReklamation] = useState<boolean>(mitReklamation ?? false);
  useEffect(() => {
    if (mitReklamation !== undefined) return;
    const ab = new AbortController();
    ladeUi(api, ab.signal).then((u) => setReklamation(u.module.some((m) => m.name === "reklamation" && m.seiten)), () => { /* ohne Auskunft kein Link */ });
    return () => ab.abort();
  }, [api, mitReklamation]);
  useEffect(() => {
    if (start || !token) return;
    const ab = new AbortController();
    api<StatusAnsicht>("/api/bestellung/ansehen", { methode: "POST", body: { token }, signal: ab.signal }).then(setB, () => { if (!ab.signal.aborted) setB(null); });
    return () => ab.abort();
  }, [api, start, token]);

  if (!token && !start) return <Card className="bestellung-karte"><h1>Bestellung</h1><p role="alert" className="mylib-feld-fehler">Der Link ist unvollständig. Bitte öffne ihn direkt aus der Mail.</p></Card>;
  if (b === undefined) return <p className="bestellung-hinweis" aria-busy="true">Lädt …</p>;
  if (b === null) return <Card className="bestellung-karte"><h1>Bestellung</h1><p role="alert" className="mylib-feld-fehler">Diese Bestellung gibt es nicht oder der Link ist abgelaufen.</p></Card>;
  async function bezahlen() {
    try {
      const r = await api<{ zahlungUrl: string }>("/api/bestellung/bezahlen", { methode: "POST", body: { token } });
      (weiter ?? ((u: string) => location.assign(u)))(r.zahlungUrl);
    } catch (e) {
      setMeldung(e instanceof ApiFehler && e.status === 409 ? "Die Bestellung ist nicht mehr offen." : "Die Zahlung konnte nicht gestartet werden. Bitte versuche es später noch einmal.");
    }
  }
  return (
    <Card className="bestellung-karte">
      <h1>Deine Bestellung {b.id.slice(0, 8)}</h1>
      <p className="bestellung-status" data-status={b.status}>{STATUS_TEXT[b.status] ?? b.status}</p>
      <p className="bestellung-hinweis">Bestellt am {zeitAnzeige(b.erstellt)}</p>
      <table className="bestellung-tabelle">
        <tbody>
          {b.positionen.map((p, i) => <tr key={i}><td>{p.menge} × {p.titel}{p.variantenLabel ? ` (${p.variantenLabel})` : ""}</td><td>{geld(p.summeCent, b.waehrung)}</td></tr>)}
          {b.rabattCent > 0 && <tr><td>Rabatt</td><td>−{geld(b.rabattCent, b.waehrung)}</td></tr>}
          {(b.pfandCent ?? 0) > 0 && <tr><td>Pfand</td><td>{geld(b.pfandCent!, b.waehrung)}</td></tr>}
          <tr><td>Versand ({b.versandartName})</td><td>{geld(b.versandCent, b.waehrung)}</td></tr>
          <tr className="bestellung-gesamt"><th>Gesamt</th><th>{geld(b.gesamtCent, b.waehrung)}</th></tr>
          {b.erstattetCent > 0 && <tr><td>Erstattet</td><td>{geld(b.erstattetCent, b.waehrung)}</td></tr>}
        </tbody>
      </table>
      {b.lieferadresse && <p className="bestellung-hinweis">Lieferung an: {b.name ? `${b.name}, ` : ""}{b.lieferadresse}{b.land ? `, ${laenderName(b.land)}` : ""}</p>}
      {b.sendungsnummer && <p>Sendungsnummer: <strong>{b.sendungsnummer}</strong></p>}
      {b.status === "offen" && <Button onClick={() => void bezahlen()}>Jetzt bezahlen</Button>}
      {reklamation && (b.status === "bezahlt" || b.status === "versendet") && token && <p><a href={`/reklamation?token=${encodeURIComponent(token)}`}>Problem melden</a></p>}
      {meldung && <p role="alert" className="mylib-feld-fehler">{meldung}</p>}
    </Card>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/bestellung/warenkorb", oeffentlich: true, ansicht: (p) => <WarenkorbSeite {...p} /> },
  { pfad: "/bestellung/kasse", oeffentlich: true, ansicht: (p) => <KasseSeite {...p} /> },
  { pfad: "/bestellung/status", oeffentlich: true, ansicht: (p) => <StatusSeite {...p} /> },
];
