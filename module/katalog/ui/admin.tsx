import { ApiFehler, Button, Card, Input, erstelleApi, type AdminSeiteDef, type Api, type SeitenProps } from "@mylib/web";
import { useEffect, useState, type FormEvent } from "react";

/**
 * Verwaltung des Moduls katalog (Recht katalog.bearbeiten): Produktliste, Produkt mit Varianten und Bildern, CSV-Import.
 * CSS: module/katalog/css/katalog.css, nur Tokens. `api` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 */

export interface ListenEintrag {
  readonly id: string; readonly slug: string; readonly titel: string; readonly kategorie: string; readonly preisCent: number;
  readonly waehrung: string | null; readonly aktiv: boolean; readonly bestand: number | null; readonly sku: string;
}
export interface Liste { readonly produkte: readonly ListenEintrag[]; readonly weiter: string | null }
export interface Variante { readonly id: string; readonly sku: string | null; readonly label: string; readonly aufpreisCent: number; readonly bestand: number | null; readonly aktiv: boolean; readonly merkmale?: Readonly<Record<string, string>> }
export interface OptionWert { readonly wert: string; readonly label: string; readonly farbe?: string }
export interface Option { readonly schluessel: string; readonly label: string; readonly werte: readonly OptionWert[] }
export interface Produkt extends ListenEintrag {
  readonly beschreibung: string; readonly steuersatz: number;
  readonly optionen?: readonly Option[]; readonly pfandCent?: number | null; readonly fertigungTage?: number | null;
  readonly varianten: readonly Variante[];
  readonly bilder: readonly { readonly id: string; readonly varianten: Readonly<Record<string, string>>; readonly wartet: boolean }[];
}
export interface ImportFehler { readonly zeile: number; readonly meldung: string }
export interface ImportErgebnis { readonly neu: number; readonly aktualisiert: number; readonly geschrieben: boolean }

/** „12,50“ oder „12.50“ → Cent; sonst null. */
export function zuCent(text: string): number | null {
  const s = text.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}
export const alsBetrag = (cent: number) => (cent / 100).toFixed(2).replace(".", ",");

/**
 * Optionen als Text, eine Zeile je Option: `schluessel | Label | wert=Label, wert=Label=#farbe`.
 * Die Prüfung macht der Server, hier nur Zerlegen; Fehler im Format werfen.
 */
export function optionenAusText(text: string): Option[] {
  return text.split("\n").map((z) => z.trim()).filter(Boolean).map((z, i) => {
    const [schluessel, label, werte] = z.split("|").map((x) => x.trim());
    if (!schluessel || !label || !werte) throw new Error(`Option, Zeile ${i + 1}: „schluessel | Label | wert=Label, …“ erwartet`);
    return {
      schluessel, label,
      werte: werte.split(",").map((w) => {
        const [wert, wl, farbe] = w.split("=").map((x) => x.trim());
        if (!wert || !wl) throw new Error(`Option ${schluessel}: „wert=Label“ erwartet`);
        return farbe ? { wert, label: wl, farbe } : { wert, label: wl };
      }),
    };
  });
}
export const optionenAlsText = (o: readonly Option[] = []) =>
  o.map((x) => `${x.schluessel} | ${x.label} | ${x.werte.map((w) => [w.wert, w.label, w.farbe].filter(Boolean).join("=")).join(", ")}`).join("\n");

const meldungVon = (e: unknown, standard: string) => (e instanceof ApiFehler ? e.message : standard);

export function ListeSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: Liste }) {
  const [liste, setListe] = useState<Liste | undefined>(start);
  const [q, setQ] = useState("");
  const [suche, setSuche] = useState("");
  const [fehler, setFehler] = useState("");
  const [nach, setNach] = useState<string[]>([]); // Cursor-Stapel: Zurück-Blättern
  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    api<Liste>("/api/katalog/admin/produkte", { query: { q: suche || undefined, nach: nach.at(-1), limit: 25 }, signal: ab.signal })
      .then(setListe, (e: unknown) => { if (!ab.signal.aborted) setFehler(meldungVon(e, "Laden fehlgeschlagen")); });
    return () => ab.abort();
  }, [api, start, suche, nach]);

  return (
    <Card className="katalog-admin">
      <h1>Produkte</h1>
      <p><a href="/admin/katalog/neu">Neues Produkt</a> · <a href="/admin/katalog/import">CSV-Import</a></p>
      <form role="search" onSubmit={(e) => { e.preventDefault(); setNach([]); setSuche(q.trim().length >= 2 ? q.trim() : ""); }}>
        <Input label="Suche (Titel oder SKU)" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit" variante="sekundaer">Suchen</Button>
      </form>
      {fehler && <p role="alert" className="katalog-fehler">{fehler}</p>}
      {liste === undefined ? <p className="katalog-hinweis" aria-busy="true">Lädt …</p> : (
        <table>
          <thead><tr><th scope="col">Titel</th><th scope="col">SKU</th><th scope="col">Kategorie</th><th scope="col">Preis</th><th scope="col">Bestand</th><th scope="col">Status</th></tr></thead>
          <tbody>
            {liste.produkte.map((p) => (
              <tr key={p.id}>
                <td><a href={`/admin/katalog/${p.id}`}>{p.titel}</a></td><td>{p.sku}</td><td>{p.kategorie}</td>
                <td>{alsBetrag(p.preisCent)} {p.waehrung ?? ""}</td><td>{p.bestand ?? "unbegrenzt"}</td><td>{p.aktiv ? "aktiv" : "inaktiv"}</td>
              </tr>
            ))}
            {liste.produkte.length === 0 && <tr><td colSpan={6}>Keine Produkte.</td></tr>}
          </tbody>
        </table>
      )}
      <p>
        {nach.length > 0 && <Button variante="sekundaer" onClick={() => { setListe(undefined); setNach(nach.slice(0, -1)); }}>Zurück</Button>}
        {liste?.weiter && <Button variante="sekundaer" onClick={() => { setListe(undefined); setNach([...nach, liste.weiter!]); }}>Weiter</Button>}
      </p>
    </Card>
  );
}

async function bildHochladen(datei: File): Promise<string> {
  const r = await fetch("/api/medien", { method: "POST", body: datei, credentials: "same-origin", headers: { "content-type": datei.type || "application/octet-stream" } });
  const j = await r.json().catch(() => null) as { id?: string; fehler?: { nachricht?: string } } | null;
  if (!r.ok || !j?.id) throw new Error(j?.fehler?.nachricht ?? `Hochladen fehlgeschlagen (${r.status})`);
  return j.id;
}

/** Steuersatz-Feld: leer = nicht senden (Kleinunternehmer, der Server setzt 0), sonst die Zahl (NaN bei Unsinn). */
export function steuersatzAusFeld(text: string): number | undefined {
  return text.trim() === "" ? undefined : Number(text.replace(",", "."));
}

const LEER = { sku: "", titel: "", beschreibung: "", kategorie: "", preis: "", steuersatz: "", bestand: "", aktiv: true, pfand: "", fertigung: "", optionen: "" };

export function ProduktSeite({ params, api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: Produkt | null }) {
  const id = params?.id && params.id !== "neu" ? params.id : null;
  const [p, setP] = useState<Produkt | null | undefined>(id === null ? null : start);
  const [f, setF] = useState(() => start ? { sku: start.sku, titel: start.titel, beschreibung: start.beschreibung, kategorie: start.kategorie, preis: alsBetrag(start.preisCent), steuersatz: String(start.steuersatz), bestand: start.bestand === null ? "" : String(start.bestand), aktiv: start.aktiv, pfand: start.pfandCent ? alsBetrag(start.pfandCent) : "", fertigung: start.fertigungTage ? String(start.fertigungTage) : "", optionen: optionenAlsText(start.optionen) } : LEER);
  const [v, setV] = useState<{ label: string; aufpreis: string; bestand: string; merkmale: Record<string, string> }>({ label: "", aufpreis: "0", bestand: "", merkmale: {} });
  const [meldung, setMeldung] = useState("");
  const [fehler, setFehler] = useState("");

  const uebernehmen = (x: Produkt) => {
    setP(x);
    setF({ sku: x.sku, titel: x.titel, beschreibung: x.beschreibung, kategorie: x.kategorie, preis: alsBetrag(x.preisCent), steuersatz: String(x.steuersatz), bestand: x.bestand === null ? "" : String(x.bestand), aktiv: x.aktiv, pfand: x.pfandCent ? alsBetrag(x.pfandCent) : "", fertigung: x.fertigungTage ? String(x.fertigungTage) : "", optionen: optionenAlsText(x.optionen) });
  };
  useEffect(() => {
    if (id === null || start !== undefined) return;
    const ab = new AbortController();
    api<Produkt>(`/api/katalog/admin/produkte/${encodeURIComponent(id)}`, { signal: ab.signal })
      .then(uebernehmen, (e: unknown) => { if (!ab.signal.aborted) { setP(null); setFehler(meldungVon(e, "Laden fehlgeschlagen")); } });
    return () => ab.abort();
  }, [api, id, start]);

  async function ablauf(was: () => Promise<void>, ok: string) {
    setFehler(""); setMeldung("");
    try { await was(); setMeldung(ok); } catch (e) { setFehler(e instanceof Error ? meldungVon(e, e.message) : "Fehlgeschlagen"); }
  }
  const neuLaden = async (pid: string) => uebernehmen(await api<Produkt>(`/api/katalog/admin/produkte/${pid}`));

  function speichern(e: FormEvent) {
    e.preventDefault();
    return ablauf(async () => {
      const cent = zuCent(f.preis);
      const satz = steuersatzAusFeld(f.steuersatz);
      if (cent === null) throw new Error("Preis: Zahl wie 12,50 erwartet");
      if (satz !== undefined && !Number.isFinite(satz)) throw new Error("Steuersatz: Zahl erwartet");
      const bestand = f.bestand.trim() === "" ? null : Number(f.bestand);
      const pfandCent = f.pfand.trim() === "" ? null : zuCent(f.pfand);
      if (f.pfand.trim() !== "" && pfandCent === null) throw new Error("Pfand: Zahl wie 6,00 erwartet");
      const fertigungTage = f.fertigung.trim() === "" ? null : Number(f.fertigung);
      if (fertigungTage !== null && !Number.isInteger(fertigungTage)) throw new Error("Fertigungszeit: ganze Tage erwartet");
      const basis = { titel: f.titel, beschreibung: f.beschreibung, kategorie: f.kategorie, preisCent: cent, ...(satz === undefined ? {} : { steuersatz: satz }), bestand, aktiv: f.aktiv, optionen: optionenAusText(f.optionen), pfandCent, fertigungTage };
      uebernehmen(id === null
        ? await api<Produkt>("/api/katalog/produkte", { body: { ...basis, sku: f.sku } })
        : await api<Produkt>(`/api/katalog/produkte/${id}`, { methode: "PUT", body: basis }));
    }, "Gespeichert.");
  }

  function variante(e: FormEvent) {
    e.preventDefault();
    return ablauf(async () => {
      const cent = zuCent(v.aufpreis);
      if (cent === null || !p) throw new Error("Aufpreis: Zahl wie 2,50 erwartet");
      await api(`/api/katalog/produkte/${p.id}/varianten`, { body: { label: v.label, aufpreisCent: cent, merkmale: v.merkmale, bestand: v.bestand.trim() === "" ? null : Number(v.bestand) } });
      setV({ label: "", aufpreis: "0", bestand: "", merkmale: {} });
      await neuLaden(p.id);
    }, "Variante angelegt.");
  }
  const variantWeg = (vid: string) => ablauf(async () => { await api(`/api/katalog/produkte/${p!.id}/varianten/${vid}`, { methode: "DELETE" }); await neuLaden(p!.id); }, "Variante gelöscht.");

  const bilderSetzen = (ids: string[]) => ablauf(async () => { await api(`/api/katalog/produkte/${p!.id}/bilder`, { methode: "PUT", body: { medienIds: ids } }); await neuLaden(p!.id); }, "Bilder gespeichert.");
  const bildNeu = (datei: File | undefined) => datei && p && ablauf(async () => {
    await bilderSetzen([...p.bilder.map((b) => b.id), await bildHochladen(datei)]);
  }, "Bild hinzugefügt, Varianten werden erzeugt.");

  if (p === undefined) return <p className="katalog-hinweis" aria-busy="true">Lädt …</p>;
  const opt = p?.optionen ?? [];
  const feld = (k: keyof typeof LEER) => ({ value: String(f[k]), onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  return (
    <Card className="katalog-admin">
      <h1>{p ? p.titel : "Neues Produkt"}</h1>
      <form onSubmit={(e) => void speichern(e)}>
        {id === null && <Input label="SKU" required maxLength={40} {...feld("sku")} />}
        <Input label="Titel" required minLength={2} maxLength={120} {...feld("titel")} />
        <div className="mylib-feld">
          <label htmlFor="katalog-beschreibung">Beschreibung</label>
          <textarea id="katalog-beschreibung" rows={6} maxLength={20000} {...feld("beschreibung")} />
        </div>
        <Input label="Kategorie" required maxLength={40} {...feld("kategorie")} />
        <Input label="Preis (brutto)" required inputMode="decimal" {...feld("preis")} />
        <Input label="Steuersatz in %" hinweis="leer lassen bei Kleinunternehmer" inputMode="decimal" {...feld("steuersatz")} />
        <Input label="Bestand" hinweis="leer = unbegrenzt" inputMode="numeric" {...feld("bestand")} />
        <Input label="Pfand je Stück" hinweis="leer = kein Pfand" inputMode="decimal" {...feld("pfand")} />
        <Input label="Fertigungszeit in Tagen" hinweis="leer = sofort lieferbar; nur bei unbegrenztem Bestand" inputMode="numeric" {...feld("fertigung")} />
        <div className="mylib-feld">
          <label htmlFor="katalog-optionen">Optionen</label>
          <textarea id="katalog-optionen" rows={3} placeholder="sorte | Sorte | a=Erste, b=Zweite" {...feld("optionen")} />
          <small className="katalog-hinweis">Eine Zeile je Option: Schlüssel | Label | wert=Label (optional =#Farbe), … Höchstens 5 Optionen mit je 12 Werten. Ändern geht nur, solange alle bestehenden Einträge noch passen.</small>
        </div>
        <label><input type="checkbox" checked={f.aktiv} onChange={(e) => setF({ ...f, aktiv: e.target.checked })} /> Sichtbar im Shop</label>
        <Button type="submit">Speichern</Button>
      </form>
      {p && (
        <>
          <fieldset>
            <legend>Varianten</legend>
            <table>
              <thead><tr><th scope="col">Label</th>{opt.map((o) => <th key={o.schluessel} scope="col">{o.label}</th>)}<th scope="col">Aufpreis</th><th scope="col">Bestand</th><th scope="col">Status</th><th scope="col"><span className="katalog-hinweis">Aktion</span></th></tr></thead>
              <tbody>
                {p.varianten.map((x) => (
                  <tr key={x.id}><td>{x.label}</td>{opt.map((o) => <td key={o.schluessel}>{o.werte.find((w) => w.wert === x.merkmale?.[o.schluessel])?.label ?? ""}</td>)}<td>{alsBetrag(x.aufpreisCent)}</td><td>{x.bestand ?? "unbegrenzt"}</td><td>{x.aktiv ? "aktiv" : "inaktiv"}</td>
                    <td><Button variante="leise" onClick={() => void variantWeg(x.id)}>Löschen</Button></td></tr>
                ))}
                {p.varianten.length === 0 && <tr><td colSpan={5 + opt.length}>Keine Varianten.</td></tr>}
              </tbody>
            </table>
            <form onSubmit={(e) => void variante(e)}>
              <Input label="Neue Variante" required maxLength={60} value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} />
              {opt.map((o) => (
                <div className="mylib-feld" key={o.schluessel}>
                  <label htmlFor={`katalog-m-${o.schluessel}`}>{o.label}</label>
                  <select id={`katalog-m-${o.schluessel}`} required value={v.merkmale[o.schluessel] ?? ""} onChange={(e) => setV({ ...v, merkmale: { ...v.merkmale, [o.schluessel]: e.target.value } })}>
                    <option value="">Bitte wählen</option>
                    {o.werte.map((w) => <option key={w.wert} value={w.wert}>{w.label}</option>)}
                  </select>
                </div>
              ))}
              <Input label="Aufpreis" inputMode="decimal" value={v.aufpreis} onChange={(e) => setV({ ...v, aufpreis: e.target.value })} />
              <Input label="Bestand" hinweis="leer = unbegrenzt" inputMode="numeric" value={v.bestand} onChange={(e) => setV({ ...v, bestand: e.target.value })} />
              <Button type="submit" variante="sekundaer">Variante anlegen</Button>
            </form>
          </fieldset>
          <fieldset>
            <legend>Bilder (höchstens 8)</legend>
            <ul>
              {p.bilder.map((b, i) => (
                <li key={b.id}>
                  {b.wartet ? "Wird verarbeitet …" : <img src={b.varianten.klein ?? Object.values(b.varianten)[0]} alt="" width={96} height={96} />}
                  {" "}<Button variante="leise" onClick={() => void bilderSetzen(p.bilder.filter((x) => x.id !== b.id).map((x) => x.id))}>Entfernen</Button>
                  {i > 0 && <Button variante="leise" onClick={() => { const ids = p.bilder.map((x) => x.id); [ids[i - 1], ids[i]] = [ids[i]!, ids[i - 1]!]; void bilderSetzen(ids); }}>Nach vorn</Button>}
                </li>
              ))}
            </ul>
            <div className="mylib-feld">
              <label htmlFor="katalog-bild">Bild hinzufügen</label>
              <input id="katalog-bild" type="file" accept="image/jpeg,image/png,image/webp" disabled={p.bilder.length >= 8} onChange={(e) => void bildNeu(e.target.files?.[0])} />
            </div>
          </fieldset>
        </>
      )}
      <p role="status" className="katalog-hinweis">{meldung}</p>
      {fehler && <p role="alert" className="katalog-fehler">{fehler}</p>}
    </Card>
  );
}

/** Fehlerliste des Imports (400 `details = [{ zeile, meldung }]`). */
export function ImportFehlerListe({ fehler }: { fehler: readonly ImportFehler[] }) {
  return (
    <div role="alert" className="katalog-fehler">
      <p>{fehler.length} {fehler.length === 1 ? "Fehler" : "Fehler"}, nichts importiert:</p>
      <ul>{fehler.map((x, i) => <li key={i}>Zeile {x.zeile}: {x.meldung}</li>)}</ul>
    </div>
  );
}

async function importSenden(datei: File, modus: "pruefen" | "uebernehmen"): Promise<{ ergebnis?: ImportErgebnis; fehler?: ImportFehler[]; meldung?: string }> {
  const r = await fetch(`/api/katalog/import?modus=${modus}`, { method: "POST", body: datei, credentials: "same-origin", headers: { "content-type": "text/csv" } });
  const j = await r.json().catch(() => null) as (ImportErgebnis & { fehler?: { nachricht?: string; details?: unknown } }) | null;
  if (r.ok && j) return { ergebnis: j };
  const d = j?.fehler?.details;
  if (Array.isArray(d)) return { fehler: d as ImportFehler[] };
  return { meldung: j?.fehler?.nachricht ?? `Import fehlgeschlagen (${r.status})` };
}

export function ImportSeite({ start }: Partial<SeitenProps> & { start?: { ergebnis?: ImportErgebnis; fehler?: readonly ImportFehler[] } }) {
  const [datei, setDatei] = useState<File | null>(null);
  const [ergebnis, setErgebnis] = useState(start?.ergebnis);
  const [fehler, setFehler] = useState(start?.fehler);
  const [meldung, setMeldung] = useState("");
  const [laeuft, setLaeuft] = useState(false);

  async function los(modus: "pruefen" | "uebernehmen") {
    if (!datei) return;
    setLaeuft(true); setMeldung(""); setErgebnis(undefined); setFehler(undefined);
    try {
      const r = await importSenden(datei, modus);
      setErgebnis(r.ergebnis); setFehler(r.fehler); setMeldung(r.meldung ?? "");
    } catch {
      setMeldung("Keine Verbindung zum Server");
    } finally { setLaeuft(false); }
  }
  return (
    <Card className="katalog-admin">
      <h1>CSV-Import</h1>
      <p className="katalog-hinweis">Spalten: sku, titel, kategorie, preis, steuersatz (Pflicht, außer bei Kleinunternehmer); optional slug, beschreibung, bestand, aktiv. Trenner ; oder , aus der Kopfzeile, höchstens 2000 Zeilen. Vorhandene SKUs werden aktualisiert, nur die Spalten der Kopfzeile.</p>
      <div className="mylib-feld">
        <label htmlFor="katalog-csv">CSV-Datei</label>
        <input id="katalog-csv" type="file" accept=".csv,text/csv,text/plain" onChange={(e) => { setDatei(e.target.files?.[0] ?? null); setErgebnis(undefined); setFehler(undefined); }} />
      </div>
      <p>
        <Button variante="sekundaer" disabled={!datei || laeuft} onClick={() => void los("pruefen")}>Prüfen</Button>
        {ergebnis && !ergebnis.geschrieben && <Button disabled={laeuft} onClick={() => void los("uebernehmen")}>Übernehmen</Button>}
      </p>
      {ergebnis && <p role="status">{ergebnis.geschrieben ? "Importiert" : "Geprüft"}: {ergebnis.neu} neu, {ergebnis.aktualisiert} aktualisiert.</p>}
      {fehler && <ImportFehlerListe fehler={fehler} />}
      {meldung && <p role="alert" className="katalog-fehler">{meldung}</p>}
    </Card>
  );
}

// Feste Pfade vor dem Parameter: /admin/katalog/neu und /import gehören nicht zu :id.
export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/katalog", titel: "Produkte", recht: "katalog.bearbeiten", ansicht: (p) => <ListeSeite {...p} /> },
  { pfad: "/admin/katalog/neu", titel: "Neues Produkt", recht: "katalog.bearbeiten", ansicht: (p) => <ProduktSeite {...p} /> },
  { pfad: "/admin/katalog/import", titel: "CSV-Import", recht: "katalog.bearbeiten", ansicht: (p) => <ImportSeite {...p} /> },
  { pfad: "/admin/katalog/:id", titel: "Produkt", recht: "katalog.bearbeiten", ansicht: (p) => <ProduktSeite {...p} /> },
];
