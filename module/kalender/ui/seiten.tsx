import { ApiFehler, Button, Card, Dialog, Input, erstelleApi, zeigeToast, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { isoZuWanduhr, tagSchluessel, wanduhrZuIso } from "./zeit";

/**
 * Seiten des Moduls kalender (Handoff module/kalender). CSS: module/kalender/css/kalender.css, nur Tokens.
 * Zeiten laufen in der Zeitzone des Mandanten (kommt von der API), nie in der des Browsers.
 * `api` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 * Links sind einfache `<a>`: Seitenwechsel lädt neu, dafür braucht die Seite keinen Router (und ist ohne ihn testbar).
 */

export interface Termin {
  readonly id: string;
  readonly titel: string;
  readonly ort: string;
  readonly beschreibung: string;
  readonly teilnehmer: readonly string[];
  readonly erinnerungen: readonly { readonly tage?: number; readonly minuten?: number }[];
  readonly beginn: string;
  readonly ende: string;
}
export interface Abo { readonly aktiv: boolean; readonly erstellt: string | null }
export interface MonatsDaten { readonly termine: readonly Termin[]; readonly zeitzone: string; readonly abo: Abo }

// ---------- Liste ----------

/** Termine nach Tag (in der Zeitzone), Reihenfolge wie geliefert. Ein mehrtägiger Termin steht am Starttag. */
export function gruppiereNachTag(termine: readonly Termin[], zone: string): { tag: string; termine: Termin[] }[] {
  const gruppen = new Map<string, Termin[]>();
  for (const t of termine) {
    const tag = tagSchluessel(t.beginn, zone);
    gruppen.set(tag, [...(gruppen.get(tag) ?? []), t]);
  }
  return [...gruppen].sort(([a], [b]) => a.localeCompare(b)).map(([tag, ts]) => ({ tag, termine: ts }));
}

const uhr = (iso: string, zone: string) => new Intl.DateTimeFormat("de-AT", { timeZone: zone, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
const tagTitel = (tag: string) => new Intl.DateTimeFormat("de-AT", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${tag}T00:00:00Z`));
const monatTitel = (m: Monat) => new Intl.DateTimeFormat("de-AT", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(Date.UTC(m.jahr, m.monat - 1, 1)));

export interface Monat { readonly jahr: number; readonly monat: number }
export const monatVon = (tag: string): Monat => ({ jahr: Number(tag.slice(0, 4)), monat: Number(tag.slice(5, 7)) });
export const naechster = (m: Monat, d: -1 | 1): Monat => {
  const x = new Date(Date.UTC(m.jahr, m.monat - 1 + d, 1));
  return { jahr: x.getUTCFullYear(), monat: x.getUTCMonth() + 1 };
};

/** Anfang des Monats als ISO mit Offset (falls 00:00 in der Zone nicht existiert, 01:00). */
function monatsBeginn(m: Monat, zone: string): string {
  const tag = `${m.jahr}-${String(m.monat).padStart(2, "0")}-01`;
  const r = wanduhrZuIso(`${tag}T00:00`, zone);
  return "iso" in r ? r.iso : (wanduhrZuIso(`${tag}T01:00`, zone) as { iso: string }).iso;
}

export function Agenda({ termine, zeitzone }: { termine: readonly Termin[]; zeitzone: string }) {
  const gruppen = gruppiereNachTag(termine, zeitzone);
  if (!gruppen.length) return <p className="kalender-hinweis">Keine Termine in diesem Monat.</p>;
  return (
    <div className="kalender-agenda">
      {gruppen.map((g) => (
        <section key={g.tag} aria-label={tagTitel(g.tag)}>
          <h3>{tagTitel(g.tag)}</h3>
          <ul>
            {g.termine.map((t) => (
              <li key={t.id}>
                <span className="kalender-zeit">{uhr(t.beginn, zeitzone)}–{uhr(t.ende, zeitzone)}</span>
                <a href={`/kalender/termin/${t.id}`}>{t.titel}</a>
                {t.ort && <span className="kalender-ort"> · {t.ort}</span>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ---------- Abo ----------

/** Der Link steht nur direkt nach dem Erzeugen da (`link`); später gibt es ihn nirgends mehr. */
export function AboBereich({ abo, link, onErzeugen, onWiderrufen }: { abo: Abo; link: string | null; onErzeugen: () => void; onWiderrufen: () => void }) {
  return (
    <section className="kalender-abo" aria-label="Kalender abonnieren">
      <h2>Kalender abonnieren</h2>
      <p className="kalender-hinweis">Mit dem Link zeigt eine Kalender-App (Handy, Thunderbird, …) deine Termine an. Wer den Link kennt, sieht sie.</p>
      {link && (
        <div className="mylib-feld">
          <label htmlFor="kalender-link">Dein Link (wird nur jetzt angezeigt, jetzt kopieren)</label>
          <input id="kalender-link" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
        </div>
      )}
      {abo.aktiv && !link && <p>Ein Link ist aktiv{abo.erstellt ? ` (erstellt am ${new Date(abo.erstellt).toLocaleDateString("de-AT")})` : ""}. Er wird nicht noch einmal angezeigt.</p>}
      <div className="kalender-knoepfe">
        <Button variante={abo.aktiv ? "sekundaer" : "primaer"} onClick={onErzeugen}>{abo.aktiv ? "Neuen Link erzeugen (alter wird ungültig)" : "Link erzeugen"}</Button>
        {abo.aktiv && <Button variante="leise" onClick={onWiderrufen}>Link widerrufen</Button>}
      </div>
    </section>
  );
}

// ---------- Formular ----------

export type ErinnerungsArt = "standard" | "keine" | "eigene";
export interface FormWerte {
  titel: string; beginn: string; ende: string; ort: string; beschreibung: string;
  /** Eine Person je Zeile. */
  teilnehmer: string;
  erinnerung: ErinnerungsArt;
  /** Minuten vor Beginn, durch Komma getrennt (nur bei `eigene`). */
  eigene: string;
}
export type FeldFehler = Readonly<Partial<Record<keyof FormWerte, string>>>;

export const LEER: FormWerte = { titel: "", beginn: "", ende: "", ort: "", beschreibung: "", teilnehmer: "", erinnerung: "standard", eigene: "" };

export function terminZuForm(t: Termin, zone: string, standard: readonly { tage?: number; minuten?: number }[] = []): FormWerte {
  const eigen = t.erinnerungen.length > 0 && JSON.stringify(t.erinnerungen) !== JSON.stringify(standard);
  return {
    titel: t.titel, beginn: isoZuWanduhr(t.beginn, zone), ende: isoZuWanduhr(t.ende, zone), ort: t.ort, beschreibung: t.beschreibung,
    teilnehmer: t.teilnehmer.join("\n"),
    erinnerung: t.erinnerungen.length === 0 ? "keine" : eigen ? "eigene" : "standard",
    eigene: t.erinnerungen.map((e) => (e.tage ?? 0) * 1440 + (e.minuten ?? 0)).join(", "),
  };
}

/** Formular → Body für POST/PUT: Zeiten als ISO mit Offset der Mandanten-Zeitzone. Fehler je Feld, nichts wird gesendet. */
export function formularZuBody(w: FormWerte, zone: string): { body: Record<string, unknown> } | { fehler: FeldFehler } {
  const fehler: Partial<Record<keyof FormWerte, string>> = {};
  if (!w.titel.trim()) fehler.titel = "Titel fehlt";
  const b = wanduhrZuIso(w.beginn, zone);
  const e = wanduhrZuIso(w.ende, zone);
  if ("fehler" in b) fehler.beginn = b.fehler;
  if ("fehler" in e) fehler.ende = e.fehler;
  if ("iso" in b && "iso" in e && Date.parse(e.iso) < Date.parse(b.iso)) fehler.ende = "Das Ende liegt vor dem Beginn";
  let erinnerungen: { minuten: number }[] | undefined;
  if (w.erinnerung === "keine") erinnerungen = [];
  if (w.erinnerung === "eigene") {
    const zahlen = w.eigene.split(",").map((x) => x.trim()).filter(Boolean);
    const minuten = zahlen.map((x) => (/^\d+$/.test(x) ? Number(x) : NaN));
    if (!minuten.length || minuten.length > 5 || minuten.some((m) => !(m >= 0 && m <= 1440))) fehler.eigene = "Bis zu 5 Zahlen von 0 bis 1440 (Minuten vor Beginn), durch Komma getrennt";
    else erinnerungen = minuten.map((m) => ({ minuten: m }));
  }
  if (Object.keys(fehler).length || !("iso" in b) || !("iso" in e)) return { fehler };
  return {
    body: {
      titel: w.titel.trim(), beginn: b.iso, ende: e.iso, ort: w.ort, beschreibung: w.beschreibung,
      teilnehmer: w.teilnehmer.split("\n").map((x) => x.trim()).filter(Boolean),
      ...(erinnerungen ? { erinnerungen } : {}),
    },
  };
}

/** 400 der API (`details: [{ pfad, nachricht }]`) → Fehler am Feld. Pfade ohne Feld (oder ein anderer Fehler) kommen als allgemeine Meldung. */
export function feldFehler(e: unknown): { felder: FeldFehler; allgemein: string } {
  if (!(e instanceof ApiFehler)) return { felder: {}, allgemein: "Speichern fehlgeschlagen" };
  const felder: Partial<Record<keyof FormWerte, string>> = {};
  const bekannt = new Set(["titel", "beginn", "ende", "ort", "beschreibung", "teilnehmer"]);
  let rest = false;
  if (Array.isArray(e.details)) {
    for (const d of e.details as { pfad?: unknown; nachricht?: unknown }[]) {
      const kopf = String(d.pfad ?? "").split(".")[0] ?? "";
      const feld = kopf === "erinnerungen" ? "eigene" : bekannt.has(kopf) ? (kopf as keyof FormWerte) : null;
      if (feld) felder[feld] ??= String(d.nachricht ?? "ungültig"); else rest = true;
    }
  }
  return { felder, allgemein: Object.keys(felder).length && !rest ? "" : e.message };
}

export function TerminFormular({ werte, fehler, allgemein, neu, onAendern, onSpeichern, onLoeschen }: {
  werte: FormWerte; fehler: FeldFehler; allgemein: string; neu: boolean;
  onAendern: (w: FormWerte) => void; onSpeichern: () => void; onLoeschen: () => void;
}) {
  const set = <K extends keyof FormWerte>(k: K, v: FormWerte[K]) => onAendern({ ...werte, [k]: v });
  const [frage, setFrage] = useState(false);
  return (
    <Card className="kalender-termin">
      <h1>{neu ? "Neuer Termin" : "Termin"}</h1>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); onSpeichern(); }}>
        <Input label="Titel" value={werte.titel} maxLength={200} required fehler={fehler.titel} onChange={(e) => set("titel", e.target.value)} />
        <Input label="Beginn" type="datetime-local" value={werte.beginn} required fehler={fehler.beginn} onChange={(e) => set("beginn", e.target.value)} />
        <Input label="Ende" type="datetime-local" value={werte.ende} required fehler={fehler.ende} onChange={(e) => set("ende", e.target.value)} />
        <Input label="Ort" value={werte.ort} maxLength={500} fehler={fehler.ort} onChange={(e) => set("ort", e.target.value)} />
        <div className="mylib-feld">
          <label htmlFor="kalender-beschreibung">Beschreibung</label>
          <textarea id="kalender-beschreibung" rows={4} maxLength={5000} value={werte.beschreibung} onChange={(e) => set("beschreibung", e.target.value)} />
          {fehler.beschreibung && <p className="mylib-feld-fehler" role="alert">{fehler.beschreibung}</p>}
        </div>
        <div className="mylib-feld">
          <label htmlFor="kalender-teilnehmer">Teilnehmer (eine Person je Zeile)</label>
          <textarea id="kalender-teilnehmer" rows={3} value={werte.teilnehmer} onChange={(e) => set("teilnehmer", e.target.value)} />
          {fehler.teilnehmer && <p className="mylib-feld-fehler" role="alert">{fehler.teilnehmer}</p>}
        </div>
        <fieldset>
          <legend>Erinnerung</legend>
          {([["standard", "Standard des Kalenders"], ["keine", "Keine"], ["eigene", "Eigene"]] as const).map(([w, text]) => (
            <label key={w}><input type="radio" name="erinnerung" value={w} checked={werte.erinnerung === w} onChange={() => set("erinnerung", w)} /> {text}</label>
          ))}
          {werte.erinnerung === "eigene" && (
            <Input label="Minuten vor Beginn" hinweis="Zum Beispiel 30, 1440 (ein Tag vorher)" value={werte.eigene} fehler={fehler.eigene} onChange={(e) => set("eigene", e.target.value)} />
          )}
        </fieldset>
        {allgemein && <p role="alert" className="mylib-feld-fehler">{allgemein}</p>}
        <div className="kalender-knoepfe">
          <Button type="submit">Speichern</Button>
          <a href="/kalender">Abbrechen</a>
          {!neu && <Button variante="leise" onClick={() => setFrage(true)}>Löschen</Button>}
        </div>
      </form>
      {!neu && (
        <Dialog offen={frage} beiSchliessen={() => setFrage(false)} titel="Termin löschen?">
          <p>„{werte.titel}“ wird gelöscht. Das lässt sich nicht rückgängig machen.</p>
          <div className="kalender-knoepfe">
            <Button variante="sekundaer" onClick={() => setFrage(false)}>Abbrechen</Button>
            <Button onClick={() => { setFrage(false); onLoeschen(); }}>Löschen</Button>
          </div>
        </Dialog>
      )}
    </Card>
  );
}

// ---------- Seiten ----------

const zurListe = () => globalThis.location?.assign("/kalender");

export function KalenderSeite({ api = erstelleApi(), start, monat: startMonat }: Partial<SeitenProps> & { api?: Api; start?: MonatsDaten; monat?: Monat }) {
  const [monat, setMonat] = useState<Monat>(startMonat ?? monatVon(new Date().toISOString()));
  const [daten, setDaten] = useState<MonatsDaten | null | undefined>(start);
  const [link, setLink] = useState<string | null>(null);
  const [fehler, setFehler] = useState("");

  const ersterLauf = useRef(true);
  useEffect(() => {
    const erster = ersterLauf.current;
    ersterLauf.current = false;
    if (erster && start !== undefined) return;
    const ab = new AbortController();
    (async () => {
      // Die Zeitzone des Mandanten kennt erst die API: einmal eine leere Spanne abfragen, danach ist sie bekannt.
      const jetzt = new Date().toISOString();
      const zone = daten?.zeitzone ?? (await api<{ zeitzone: string }>("/api/kalender/termine", { query: { von: jetzt, bis: jetzt }, signal: ab.signal })).zeitzone;
      const [liste, abo] = await Promise.all([
        api<{ termine: Termin[]; zeitzone: string }>("/api/kalender/termine", { query: { von: monatsBeginn(monat, zone), bis: monatsBeginn(naechster(monat, 1), zone) }, signal: ab.signal }),
        api<Abo>("/api/kalender/abo", { signal: ab.signal }),
      ]);
      setDaten({ termine: liste.termine, zeitzone: liste.zeitzone, abo });
    })().catch(() => { if (!ab.signal.aborted) setDaten(null); });
    return () => ab.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, monat]);

  async function erzeugen() {
    setFehler("");
    try {
      const r = await api<{ pfad: string }>("/api/kalender/abo", { methode: "POST", body: {} });
      setLink(`${globalThis.location?.origin ?? ""}${r.pfad}`);
      setDaten((d) => d && { ...d, abo: { aktiv: true, erstellt: new Date().toISOString() } });
    } catch (e) { setFehler(e instanceof ApiFehler ? e.message : "Link erzeugen fehlgeschlagen"); }
  }
  async function widerrufen() {
    setFehler("");
    try {
      await api("/api/kalender/abo", { methode: "DELETE" });
      setLink(null);
      setDaten((d) => d && { ...d, abo: { aktiv: false, erstellt: null } });
      zeigeToast("Link widerrufen", { art: "erfolg" });
    } catch (e) { setFehler(e instanceof ApiFehler ? e.message : "Widerrufen fehlgeschlagen"); }
  }

  if (daten === undefined) return <p className="kalender-hinweis" aria-busy="true">Lädt …</p>;
  if (daten === null) return <p className="kalender-hinweis" role="alert">Der Kalender konnte nicht geladen werden.</p>;
  return (
    <div className="kalender-seite">
      <div className="kalender-kopf">
        <h1>Kalender</h1>
        <a className="mylib-btn mylib-btn--primaer" href="/kalender/neu">Neuer Termin</a>
      </div>
      <nav className="kalender-monat" aria-label="Monat">
        <Button variante="sekundaer" aria-label="Vorheriger Monat" onClick={() => setMonat((m) => naechster(m, -1))}>‹</Button>
        <strong>{monatTitel(monat)}</strong>
        <Button variante="sekundaer" aria-label="Nächster Monat" onClick={() => setMonat((m) => naechster(m, 1))}>›</Button>
      </nav>
      <Agenda termine={daten.termine} zeitzone={daten.zeitzone} />
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      <AboBereich abo={daten.abo} link={link} onErzeugen={() => void erzeugen()} onWiderrufen={() => void widerrufen()} />
    </div>
  );
}

/** `neu` = leeres Formular, sonst der Termin aus `params.id`. `start` (Termin + Zeitzone) für Tests. */
export function TerminSeite({ params, api = erstelleApi(), start, neu }: Partial<SeitenProps> & { api?: Api; start?: { zeitzone: string; termin: Termin | null }; neu?: boolean }) {
  const istNeu = neu ?? !params?.id;
  const [zone, setZone] = useState<string | undefined>(start?.zeitzone);
  const [werte, setWerte] = useState<FormWerte | undefined>(start ? (start.termin ? terminZuForm(start.termin, start.zeitzone) : LEER) : undefined);
  const [fehler, setFehler] = useState<FeldFehler>({});
  const [allgemein, setAllgemein] = useState("");
  const [fehltTermin, setFehltTermin] = useState(false);

  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    (async () => {
      const liste = await api<{ zeitzone: string }>("/api/kalender/termine", { query: { von: new Date().toISOString(), bis: new Date().toISOString() }, signal: ab.signal });
      setZone(liste.zeitzone);
      if (istNeu) { setWerte(LEER); return; }
      const t = await api<Termin>(`/api/kalender/termine/${encodeURIComponent(params?.id ?? "")}`, { signal: ab.signal });
      setWerte(terminZuForm(t, liste.zeitzone));
    })().catch(() => { if (!ab.signal.aborted) setFehltTermin(true); });
    return () => ab.abort();
  }, [api, istNeu, params?.id, start]);

  async function speichern() {
    if (!werte || !zone) return;
    setAllgemein("");
    const r = formularZuBody(werte, zone);
    if ("fehler" in r) { setFehler(r.fehler); return; }
    setFehler({});
    try {
      if (istNeu) await api("/api/kalender/termine", { methode: "POST", body: r.body });
      else await api(`/api/kalender/termine/${encodeURIComponent(params?.id ?? "")}`, { methode: "PUT", body: r.body });
      zeigeToast("Gespeichert", { art: "erfolg" });
      zurListe();
    } catch (e) {
      const f = feldFehler(e);
      setFehler(f.felder); setAllgemein(f.allgemein);
    }
  }
  async function loeschen() {
    try {
      await api(`/api/kalender/termine/${encodeURIComponent(params?.id ?? "")}`, { methode: "DELETE" });
      zeigeToast("Termin gelöscht", { art: "erfolg" });
      zurListe();
    } catch (e) { setAllgemein(e instanceof ApiFehler ? e.message : "Löschen fehlgeschlagen"); }
  }

  if (fehltTermin) return <p className="kalender-hinweis" role="alert">Termin nicht gefunden. <a href="/kalender">Zum Kalender</a></p>;
  if (!werte) return <p className="kalender-hinweis" aria-busy="true">Lädt …</p>;
  return <TerminFormular werte={werte} fehler={fehler} allgemein={allgemein} neu={istNeu} onAendern={setWerte} onSpeichern={() => void speichern()} onLoeschen={() => void loeschen()} />;
}

export const seiten: SeiteDef[] = [
  { pfad: "/kalender", recht: "kalender.verwalten", ansicht: KalenderSeite },
  { pfad: "/kalender/neu", recht: "kalender.verwalten", ansicht: (p: SeitenProps) => <TerminSeite {...p} neu /> },
  { pfad: "/kalender/termin/:id", recht: "kalender.verwalten", ansicht: TerminSeite },
];
