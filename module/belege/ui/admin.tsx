import { ApiFehler, Button, Input, Link, erstelleApi, useRouter, zeigeToast, type AdminSeiteDef, type Api, type SeitenProps } from "@mylib/web";
import { useEffect, useState, type FormEvent } from "react";

/**
 * Admin-Seiten des Moduls belege (Spec docs/kernel/module/belege.md): Prüfliste, Beleg prüfen und bestätigen, CSV-Export.
 * Nur Anzeige und Formular, geprüft wird im Modul (Plausi, Rechte). Eigenes CSS gibt es nicht, nur Klassen der Admin-Shell.
 * Die Original-Datei kommt über die Route des Moduls upload (`upload.lesen`); belege hat keine eigene Datei-Route.
 * `api` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 */

export interface Beleg {
  readonly id: string;
  readonly upload_id: string;
  readonly status: string;
  readonly quelle: string | null;
  readonly grund: string | null;
  readonly lieferant: string | null;
  readonly rechnungsnummer: string | null;
  readonly datum: string | null;
  readonly netto_cent: number | null;
  readonly ust_cent: number | null;
  readonly brutto_cent: number | null;
  readonly waehrung: string | null;
  readonly uid: string | null;
  readonly erstellt: string;
  readonly aktualisiert: string;
}

/** Grenze der Liste im Modul (`LIMIT 500`). */
const LISTEN_GRENZE = 500;
const STATUS = ["neu", "erkannt", "pruefen", "braucht_bild", "bestaetigt"] as const;
const STATUS_TEXT: Record<string, string> = {
  neu: "Neu", erkannt: "Erkannt", pruefen: "Prüfen", braucht_bild: "Wartet auf Bildmodell", bestaetigt: "Bestätigt",
};
const GRUND_TEXT: Record<string, string> = {
  scan_pdf: "Scan ohne Text, bitte von Hand erfassen",
  llm_timeout: "Modell hat zu lange gebraucht",
  llm_antwort_ungueltig: "Modell-Antwort unbrauchbar",
  llm_fehler: "Modell nicht erreichbar",
  dateityp: "Dateityp nicht unterstützt",
  pdf_unlesbar: "PDF nicht lesbar",
  xml_unlesbar: "E-Rechnung nicht lesbar",
  datei_fehlt: "Datei nicht gefunden",
  summe_stimmt_nicht: "Summe stimmt nicht (Netto + USt ist nicht Brutto)",
  datum_in_zukunft: "Datum liegt in der Zukunft",
  uid_format: "UID hat kein gültiges Format",
};
const FELD_TEXT: Record<string, string> = {
  lieferant: "Lieferant", rechnungsnummer: "Rechnungsnummer", datum: "Datum", netto_cent: "Netto", ust_cent: "USt", brutto_cent: "Brutto", waehrung: "Währung",
};

/** Ein Grund-Code (oder mehrere, Komma) in Worten. Unbekannte Codes bleiben als Code sichtbar. */
export function grundText(grund: string | null): string {
  if (!grund) return "";
  return grund.split(",").map((c) => {
    if (GRUND_TEXT[c]) return GRUND_TEXT[c];
    const fehlt = /^fehlt_(.+)$/.exec(c);
    if (fehlt) return `${FELD_TEXT[fehlt[1]!] ?? fehlt[1]} fehlt`;
    return c;
  }).join("; ");
}

const MAX_CENT = 2_147_483_647;

/**
 * Eingabe "120,50" oder "120.5" → ganze Cent, per String-Zerlegung (nie Fließkomma). Tausenderpunkte, mehr als zwei
 * Nachkommastellen und alles Nichtnumerische → `null`. Gleiche Regel wie `dezimalZuCent` im Modul (src/geld.ts); die
 * UI-Datei ist eigenständig, weil nur `ui/` zur Seite ausgeliefert wird.
 */
export function betragZuCent(roh: string): number | null {
  const m = /^([+-]?)(\d{1,10})(?:\.(\d{1,2}))?$/.exec(roh.trim().replace(",", "."));
  if (!m) return null;
  const cent = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(cent) || cent > MAX_CENT) return null;
  return m[1] === "-" ? -cent : cent;
}

/** 12050 → "120,50" (nur Anzeige). */
export function centZuText(cent: number): string {
  const a = Math.abs(cent);
  return `${cent < 0 ? "-" : ""}${Math.trunc(a / 100)},${String(a % 100).padStart(2, "0")}`;
}

const betragAnzeige = (cent: number | null, waehrung: string | null) => (cent === null ? "" : `${centZuText(cent)}${waehrung ? ` ${waehrung}` : ""}`);

/** Formularwerte, alles Text. */
export interface FormWerte {
  readonly lieferant: string;
  readonly rechnungsnummer: string;
  readonly datum: string;
  readonly netto: string;
  readonly ust: string;
  readonly brutto: string;
  readonly waehrung: string;
  readonly uid: string;
}
export interface PutBody {
  lieferant: string; rechnungsnummer: string; datum: string;
  netto_cent: number; ust_cent: number; brutto_cent: number; waehrung: string; uid: string | null;
}

/** Prüft nur das Format der Beträge; Plausi (Summe, Datum, UID) macht der Server. */
export function baueBody(w: FormWerte): { body: PutBody } | { fehler: Record<string, string> } {
  const fehler: Record<string, string> = {};
  const betrag = (feld: "netto" | "ust" | "brutto"): number => {
    const c = betragZuCent(w[feld]);
    if (c === null) { fehler[feld] = "Betrag wie 120,50"; return 0; }
    return c;
  };
  const netto_cent = betrag("netto");
  const ust_cent = betrag("ust");
  const brutto_cent = betrag("brutto");
  if (Object.keys(fehler).length) return { fehler };
  const uid = w.uid.trim();
  return { body: {
    lieferant: w.lieferant.trim(), rechnungsnummer: w.rechnungsnummer.trim(), datum: w.datum,
    netto_cent, ust_cent, brutto_cent, waehrung: w.waehrung.trim().toUpperCase(), uid: uid === "" ? null : uid,
  } };
}

export type SpeicherErgebnis = { ok: true } | { ok: false; meldung: string; fehler?: Record<string, string> };

export async function speichereBeleg(api: Api, id: string, w: FormWerte): Promise<SpeicherErgebnis> {
  const b = baueBody(w);
  if ("fehler" in b) return { ok: false, meldung: "Bitte die Beträge prüfen.", fehler: b.fehler };
  try {
    await api(`/api/belege/${encodeURIComponent(id)}`, { methode: "PUT", body: b.body });
    return { ok: true };
  } catch (e) {
    return { ok: false, meldung: e instanceof ApiFehler ? e.message : "Speichern fehlgeschlagen" };
  }
}

export function exportUrl(von: string, bis: string): string {
  const q = new URLSearchParams();
  if (von) q.set("von", von);
  if (bis) q.set("bis", bis);
  const s = q.toString();
  return `/api/belege/export.csv${s ? `?${s}` : ""}`;
}

// ---------- Liste ----------

export function BelegListe({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: readonly Beleg[] }) {
  const [status, setStatus] = useState("pruefen");
  const [liste, setListe] = useState<readonly Beleg[] | undefined>(start);
  const [fehler, setFehler] = useState("");
  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    setListe(undefined);
    api<Beleg[]>("/api/belege", { query: { status }, signal: ab.signal })
      .then((l) => { setFehler(""); setListe(l); }, (e: unknown) => { if (!ab.signal.aborted) { setListe([]); setFehler(e instanceof ApiFehler ? e.message : "Laden fehlgeschlagen"); } });
    return () => ab.abort();
  }, [api, status, start]);

  return (
    <section>
      <h1>Belege prüfen</h1>
      <div className="mylib-admin-filter">
        <div className="mylib-feld">
          <label htmlFor="belege-status">Status</label>
          <select id="belege-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATUS.map((s) => <option key={s} value={s}>{STATUS_TEXT[s]}</option>)}
          </select>
        </div>
      </div>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {liste === undefined ? <p aria-busy="true">Lädt …</p> : liste.length === 0 ? <p>Keine Belege</p> : (
        <>
          <table className="mylib-admin-tabelle">
            <thead><tr><th>Datum</th><th>Lieferant</th><th>Rechnungsnummer</th><th>Brutto</th><th>Quelle</th><th>Status</th><th>Grund</th></tr></thead>
            <tbody>
              {liste.map((b) => (
                <tr key={b.id}>
                  <td>{b.datum ?? ""}</td>
                  <td><Link href={`/admin/belege/${b.id}`}>{b.lieferant || "(ohne Lieferant)"}</Link></td>
                  <td>{b.rechnungsnummer ?? ""}</td>
                  <td>{betragAnzeige(b.brutto_cent, b.waehrung)}</td>
                  <td>{b.quelle ?? ""}</td>
                  <td>{STATUS_TEXT[b.status] ?? b.status}</td>
                  <td>{grundText(b.grund)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {liste.length >= LISTEN_GRENZE && <p className="mylib-feld-hinweis">Es werden höchstens {LISTEN_GRENZE} Belege gezeigt. Bitte nach Status eingrenzen.</p>}
        </>
      )}
    </section>
  );
}

// ---------- Detail ----------

const startWerte = (b: Beleg | null): FormWerte => ({
  lieferant: b?.lieferant ?? "", rechnungsnummer: b?.rechnungsnummer ?? "", datum: b?.datum ?? "",
  netto: b?.netto_cent == null ? "" : centZuText(b.netto_cent), ust: b?.ust_cent == null ? "" : centZuText(b.ust_cent),
  brutto: b?.brutto_cent == null ? "" : centZuText(b.brutto_cent), waehrung: b?.waehrung ?? "", uid: b?.uid ?? "",
});

export function BelegDetail({ params, api = erstelleApi(), start }: SeitenProps & { api?: Api; start?: Beleg | null }) {
  const router = useRouter();
  const id = params.id ?? "";
  const [b, setB] = useState<Beleg | null | undefined>(start);
  const [w, setW] = useState<FormWerte>(startWerte(start ?? null));
  const [feldFehler, setFeldFehler] = useState<Record<string, string>>({});
  const [meldung, setMeldung] = useState("");
  const [laeuft, setLaeuft] = useState(false);

  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    api<Beleg>(`/api/belege/${encodeURIComponent(id)}`, { signal: ab.signal })
      .then((x) => { setB(x); setW(startWerte(x)); }, () => { if (!ab.signal.aborted) setB(null); });
    return () => ab.abort();
  }, [api, id, start]);

  const setze = (k: keyof FormWerte) => (e: { target: { value: string } }) => setW((alt) => ({ ...alt, [k]: e.target.value }));

  async function bestaetigen(e: FormEvent) {
    e.preventDefault();
    setMeldung(""); setFeldFehler({}); setLaeuft(true);
    const r = await speichereBeleg(api, id, w);
    setLaeuft(false);
    if (r.ok) {
      zeigeToast("Beleg bestätigt", { art: "erfolg" });
      router.navigiere("/admin/belege");
      return;
    }
    setMeldung(r.meldung);
    setFeldFehler(r.fehler ?? {});
  }

  if (b === undefined) return <p aria-busy="true">Lädt …</p>;
  if (b === null) return <p>Beleg nicht gefunden.</p>;
  return (
    <section>
      <h1>Beleg prüfen</h1>
      <p>Quelle: {b.quelle ?? "unbekannt"} · Status: {STATUS_TEXT[b.status] ?? b.status}</p>
      {b.grund && <p>Grund: {grundText(b.grund)}</p>}
      <p><a href={`/api/upload/dateien/${encodeURIComponent(b.upload_id)}`} target="_blank" rel="noopener">Datei öffnen</a></p>
      <form onSubmit={(e) => void bestaetigen(e)}>
        <Input label="Lieferant" value={w.lieferant} maxLength={300} onChange={setze("lieferant")} />
        <Input label="Rechnungsnummer" value={w.rechnungsnummer} maxLength={100} onChange={setze("rechnungsnummer")} />
        <Input label="Datum" type="date" value={w.datum} onChange={setze("datum")} />
        <Input label="Netto" inputMode="decimal" value={w.netto} fehler={feldFehler.netto} onChange={setze("netto")} />
        <Input label="USt" inputMode="decimal" value={w.ust} fehler={feldFehler.ust} onChange={setze("ust")} />
        <Input label="Brutto" inputMode="decimal" value={w.brutto} fehler={feldFehler.brutto} onChange={setze("brutto")} />
        <Input label="Währung" value={w.waehrung} maxLength={3} onChange={setze("waehrung")} />
        <Input label="UID" value={w.uid} maxLength={20} hinweis="Leer lassen, wenn der Beleg keine hat." onChange={setze("uid")} />
        {meldung && <p role="alert" className="mylib-feld-fehler">{meldung}</p>}
        <div className="mylib-admin-knoepfe">
          <Button type="submit" disabled={laeuft}>Bestätigen</Button>
          <Link href="/admin/belege">Zurück zur Liste</Link>
        </div>
      </form>
    </section>
  );
}

// ---------- Export ----------

export function ExportSeite(_: Partial<SeitenProps>) {
  const [von, setVon] = useState("");
  const [bis, setBis] = useState("");
  return (
    <section>
      <h1>Belege exportieren</h1>
      <p className="mylib-feld-hinweis">Spalten sind ein Platzhalter, bis das Format mit dem Steuerberater geklärt ist.</p>
      <p>Enthalten sind bestätigte Belege und erkannte E-Rechnungen.</p>
      <div className="mylib-admin-filter">
        <Input label="Von" type="date" value={von} onChange={(e) => setVon(e.target.value)} />
        <Input label="Bis" type="date" value={bis} onChange={(e) => setBis(e.target.value)} />
        <a href={exportUrl(von, bis)} download>CSV herunterladen</a>
      </div>
    </section>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/belege", titel: "Belege prüfen", recht: "belege.pruefen", ansicht: (p) => <BelegListe {...p} /> },
  { pfad: "/admin/belege/export", titel: "Belege exportieren", recht: "belege.exportieren", ansicht: (p) => <ExportSeite {...p} /> },
  { pfad: "/admin/belege/:id", titel: "Beleg prüfen", recht: "belege.pruefen", ansicht: (p) => <BelegDetail {...p} /> },
];
