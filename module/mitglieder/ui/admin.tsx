import { Button, Card, Dialog, ApiFehler, Input, Link, erstelleApi, useRouter, useWert, zeigeToast, type AdminSeiteDef, type Api, type SeitenProps } from "@mylib/web";
import { useState, type FormEvent, type ReactNode } from "react";
import { fehlerText, hat, Laden, useDaten } from "./daten";
import { datum, euro, parseEuro } from "./format";
import { BeitragTabelle, EinwilligungListe, MandatTabelle, type Mandat, type Mitglied, type Vollstaendig, type Zahlung } from "./teile";

/**
 * Admin-Seiten des Moduls mitglieder (F-mitglieder), alle unter /admin/mitglieder. CSS: module/mitglieder/css/mitglieder.css, nur Tokens.
 * Knöpfe ohne Recht werden nicht gezeigt; geschützt ist trotzdem nur das Backend. `api`, `rechte` und `start*` sind für Tests:
 * mit `start*` lädt die Seite nichts nach.
 */
const BASIS = "/api/mitglieder";
const LESEN = "mitglieder.lesen", VERWALTEN = "mitglieder.verwalten", KASSE = "mitglieder.kasse";

export interface Art { readonly id: string; readonly name: string; readonly beitrag_cent: number; readonly steuersatz: number }
export interface Zeile { readonly id: string; readonly mitglied_id: string; readonly vorname: string; readonly nachname: string; readonly jahr: number; readonly betrag_cent: number; readonly bezahlt_cent: number; readonly status: string; readonly mahnstufe: number; readonly faellig: string; readonly rechnung_id: string | null; readonly rechnung_nummer: string }
export interface ImportErgebnis { readonly neu: number; readonly dubletten: number; readonly zugeordnet: number; readonly ohneZuordnung: number; readonly fehler: readonly { zeile: number; grund: string }[] }
export interface Lauf { readonly id: string; readonly msg_id: string; readonly einzug_am: string; readonly anzahl: number; readonly summe_cent: number; readonly erstellt: string }
export interface LaufErgebnis { readonly id: string; readonly anzahl: number; readonly summeCent: number; readonly ersterLauf: boolean; readonly hinweis?: string }

interface Basis { api?: Api; rechte: readonly string[] }
const Meldung = ({ fehler, ok }: { fehler: string; ok?: string }) => (
  <>
    {ok && <p role="status" className="mitglieder-hinweis">{ok}</p>}
    {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
  </>
);
const Abschnitt = ({ titel, children }: { titel: string; children: ReactNode }) => <section className="mitglieder-abschnitt"><h2>{titel}</h2>{children}</section>;
const leerZuNull = (s: string) => (s.trim() === "" ? null : s.trim());

// ---------------------------------------------------------------- Liste

function NeuesMitglied({ api, arten, danach }: { api: Api; arten: readonly Art[]; danach: () => void }) {
  const [f, setF] = useState({ vorname: "", nachname: "", email: "", adresse: "", art: "", eintritt: "" });
  const [fehler, setFehler] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  async function senden(e: FormEvent) {
    e.preventDefault(); setFehler("");
    try {
      await api(`${BASIS}`, { methode: "POST", body: { vorname: f.vorname, nachname: f.nachname, email: leerZuNull(f.email), adresse: f.adresse, mitgliedsartId: f.art || arten[0]?.id, eintrittAm: f.eintritt } });
      setF({ vorname: "", nachname: "", email: "", adresse: "", art: "", eintritt: "" });
      zeigeToast("Mitglied angelegt."); danach();
    } catch (x) { setFehler(fehlerText(x)); }
  }
  return (
    <form onSubmit={(e) => void senden(e)} aria-label="Neues Mitglied" className="mitglieder-formular">
      <h2>Neues Mitglied</h2>
      <Input label="Vorname" value={f.vorname} required maxLength={200} onChange={set("vorname")} />
      <Input label="Nachname" value={f.nachname} required maxLength={200} onChange={set("nachname")} />
      <Input label="E-Mail" type="email" value={f.email} onChange={set("email")} />
      <Input label="Adresse" value={f.adresse} maxLength={500} onChange={set("adresse")} />
      <div className="mylib-feld">
        <label htmlFor="mitglied-art">Mitgliedsart</label>
        <select id="mitglied-art" value={f.art || arten[0]?.id || ""} required onChange={set("art")}>
          {arten.map((a) => <option key={a.id} value={a.id}>{a.name} ({euro(a.beitrag_cent)})</option>)}
        </select>
      </div>
      <Input label="Eintritt" type="date" value={f.eintritt} required onChange={set("eintritt")} />
      <Button type="submit">Anlegen</Button>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </form>
  );
}

export function ListeAnsicht({ api = erstelleApi(), rechte, start, startArten }: Basis & { start?: readonly Mitglied[]; startArten?: readonly Art[] }) {
  const g = useDaten<readonly Mitglied[]>(api, BASIS, start);
  const arten = useDaten<readonly Art[]>(api, `${BASIS}/arten`, hat(rechte, VERWALTEN) ? startArten : []);
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  return (
    <Card className="mitglieder-seite">
      <h1>Mitglieder</h1>
      <Laden g={g}>{(liste) => {
        const sicht = liste.filter((m) => !q || `${m.vorname} ${m.nachname} ${m.email ?? ""}`.toLowerCase().includes(q));
        return (
          <>
            <Input label="Filtern (Name oder E-Mail)" value={filter} onChange={(e) => setFilter(e.target.value)} />
            {sicht.length === 0 ? <p className="mitglieder-hinweis">Keine Mitglieder.</p> : (
              <table className="mitglieder-tabelle">
                <thead><tr><th>Name</th><th>Art</th><th>Eintritt</th><th>Austritt</th></tr></thead>
                <tbody>
                  {sicht.map((m) => (
                    <tr key={m.id}>
                      <td><Link href={`/admin/mitglieder/${m.id}`}>{m.nachname}, {m.vorname}</Link></td>
                      <td>{m.mitgliedsart}</td><td>{datum(m.eintritt_am)}</td><td>{datum(m.austritt_am)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        );
      }}</Laden>
      {hat(rechte, VERWALTEN) && <NeuesMitglied api={api} arten={arten.daten ?? []} danach={g.neu} />}
    </Card>
  );
}

// ---------------------------------------------------------------- Detail

export function DetailAnsicht({ id, api = erstelleApi(), rechte, start }: Basis & { id: string; start?: Vollstaendig }) {
  const g = useDaten<Vollstaendig>(api, `${BASIS}/${encodeURIComponent(id)}`, start);
  const [fehler, setFehler] = useState("");
  const [bearb, setBearb] = useState<Record<string, string>>({});
  const [austritt, setAustritt] = useState("");
  const [typ, setTyp] = useState("");
  const [mand, setMand] = useState({ mandatsId: "", kontoinhaber: "", iban: "", bic: "", unterschriebenAm: "", einmalig: false });
  const [weg, setWeg] = useState<Mandat | null>(null);

  async function tu(fn: () => Promise<unknown>, ok: string) {
    setFehler("");
    try { await fn(); zeigeToast(ok); g.neu(); return true; } catch (x) { setFehler(fehlerText(x)); return false; }
  }
  const p = (suffix: string, methode: "POST" | "PATCH" = "POST", body?: unknown) => api(`${BASIS}/${encodeURIComponent(id)}${suffix}`, { methode, body });

  return (
    <Card className="mitglieder-seite">
      <Link href="/admin/mitglieder">← Alle Mitglieder</Link>
      <Laden g={g}>{(d) => {
        const m = d.mitglied;
        const wert = (k: "vorname" | "nachname" | "email" | "adresse") => bearb[k] ?? m[k] ?? "";
        async function speichern(e: FormEvent) {
          e.preventDefault();
          const body: Record<string, string | null> = {};
          for (const k of ["vorname", "nachname", "adresse"] as const) if (bearb[k] !== undefined && bearb[k] !== m[k]) body[k] = bearb[k]!;
          if (bearb.email !== undefined && leerZuNull(bearb.email) !== m.email) body.email = leerZuNull(bearb.email);
          if (!Object.keys(body).length) return setFehler("Nichts geändert");
          if (await tu(() => p("", "PATCH", body), "Gespeichert.")) setBearb({});
        }
        return (
          <>
            <h1>{m.vorname} {m.nachname}</h1>
            <dl>
              <div><dt>Mitgliedsart</dt><dd>{m.mitgliedsart}</dd></div>
              <div><dt>E-Mail</dt><dd>{m.email ?? ""}</dd></div>
              <div><dt>Adresse</dt><dd>{m.adresse}</dd></div>
              <div><dt>Eintritt</dt><dd>{datum(m.eintritt_am)}</dd></div>
              <div><dt>Austritt</dt><dd>{datum(m.austritt_am)}</dd></div>
            </dl>
            <p><a href={`${BASIS}/${encodeURIComponent(m.id)}/export`} download>Export (JSON)</a></p>

            {hat(rechte, VERWALTEN) && (
              <Abschnitt titel="Stammdaten bearbeiten">
                <form onSubmit={(e) => void speichern(e)} aria-label="Stammdaten bearbeiten" className="mitglieder-formular">
                  <Input label="Vorname" value={wert("vorname")} required maxLength={200} onChange={(e) => setBearb({ ...bearb, vorname: e.target.value })} />
                  <Input label="Nachname" value={wert("nachname")} required maxLength={200} onChange={(e) => setBearb({ ...bearb, nachname: e.target.value })} />
                  <Input label="E-Mail" type="email" value={wert("email")} onChange={(e) => setBearb({ ...bearb, email: e.target.value })} />
                  <Input label="Adresse" value={wert("adresse")} maxLength={500} onChange={(e) => setBearb({ ...bearb, adresse: e.target.value })} />
                  <Button type="submit">Speichern</Button>
                </form>
              </Abschnitt>
            )}
            {hat(rechte, VERWALTEN) && !m.austritt_am && (
              <Abschnitt titel="Austritt">
                <form aria-label="Austritt" className="mitglieder-formular" onSubmit={(e) => { e.preventDefault(); void tu(() => p("/austritt", "POST", { datum: austritt }), "Austritt gespeichert."); }}>
                  <Input label="Austritt am" type="date" value={austritt} required onChange={(e) => setAustritt(e.target.value)} />
                  <Button type="submit" variante="sekundaer">Austritt eintragen</Button>
                </form>
              </Abschnitt>
            )}

            <Abschnitt titel="Beiträge"><BeitragTabelle beitraege={d.beitraege} /></Abschnitt>
            <Abschnitt titel="Zahlungen"><ZahlungTabelle zahlungen={d.zahlungen ?? []} /></Abschnitt>

            <Abschnitt titel="Einwilligungen">
              <EinwilligungListe einwilligungen={d.einwilligungen} widerruf={hat(rechte, VERWALTEN) ? (e) => void tu(() => p(`/einwilligungen/${e.id}/widerruf`), "Widerrufen.") : undefined} />
              {hat(rechte, VERWALTEN) && (
                <form aria-label="Einwilligung erfassen" className="mitglieder-formular" onSubmit={(e) => { e.preventDefault(); void tu(() => p("/einwilligungen", "POST", { typ }), "Erfasst.").then((ok) => ok && setTyp("")); }}>
                  <Input label="Einwilligung erfassen (Art)" value={typ} required maxLength={100} onChange={(e) => setTyp(e.target.value)} />
                  <Button type="submit" variante="sekundaer">Erfassen</Button>
                </form>
              )}
            </Abschnitt>

            <Abschnitt titel="Lastschrift-Mandate">
              <MandatTabelle mandate={d.mandate} widerruf={hat(rechte, KASSE) ? setWeg : undefined} />
              {hat(rechte, KASSE) && (
                <form aria-label="Mandat anlegen" className="mitglieder-formular" onSubmit={(e) => {
                  e.preventDefault();
                  void tu(() => p("/mandate", "POST", { mandatsId: mand.mandatsId, kontoinhaber: mand.kontoinhaber, iban: mand.iban, bic: leerZuNull(mand.bic), unterschriebenAm: mand.unterschriebenAm, einmalig: mand.einmalig }), "Mandat angelegt.")
                    .then((ok) => ok && setMand({ mandatsId: "", kontoinhaber: "", iban: "", bic: "", unterschriebenAm: "", einmalig: false }));
                }}>
                  <Input label="Mandats-ID" value={mand.mandatsId} required maxLength={35} onChange={(e) => setMand({ ...mand, mandatsId: e.target.value })} />
                  <Input label="Kontoinhaber" value={mand.kontoinhaber} required maxLength={200} onChange={(e) => setMand({ ...mand, kontoinhaber: e.target.value })} />
                  <Input label="IBAN" value={mand.iban} required autoComplete="off" onChange={(e) => setMand({ ...mand, iban: e.target.value })} />
                  <Input label="BIC (optional)" value={mand.bic} onChange={(e) => setMand({ ...mand, bic: e.target.value })} />
                  <Input label="Unterschrieben am" type="date" value={mand.unterschriebenAm} required onChange={(e) => setMand({ ...mand, unterschriebenAm: e.target.value })} />
                  <label><input type="checkbox" checked={mand.einmalig} onChange={(e) => setMand({ ...mand, einmalig: e.target.checked })} /> Einmalig</label>
                  <Button type="submit">Mandat anlegen</Button>
                </form>
              )}
            </Abschnitt>
          </>
        );
      }}</Laden>
      <Meldung fehler={fehler} />
      {hat(rechte, KASSE) && (
        <Dialog offen={weg !== null} beiSchliessen={() => setWeg(null)} titel="Mandat widerrufen?">
          <p>Mandat {weg?.mandats_id} wird nicht mehr eingezogen. Das lässt sich nicht rückgängig machen.</p>
          <Button variante="sekundaer" onClick={() => setWeg(null)}>Abbrechen</Button>
          <Button onClick={() => { const w = weg; setWeg(null); if (w) void tu(() => api(`${BASIS}/mandate/${w.id}/widerruf`, { methode: "POST" }), "Mandat widerrufen."); }}>Widerrufen</Button>
        </Dialog>
      )}
    </Card>
  );
}

function ZahlungTabelle({ zahlungen }: { zahlungen: readonly Zahlung[] }) {
  if (!zahlungen.length) return <p className="mitglieder-hinweis">Keine Zahlungen.</p>;
  return (
    <table className="mitglieder-tabelle">
      <thead><tr><th>Datum</th><th>Betrag</th><th>Verwendungszweck</th><th>Auftraggeber</th></tr></thead>
      <tbody>{zahlungen.map((z) => <tr key={z.id}><td>{datum(z.datum)}</td><td>{euro(z.betrag_cent)}</td><td>{z.verwendungszweck}</td><td>{z.auftraggeber}</td></tr>)}</tbody>
    </table>
  );
}

// ---------------------------------------------------------------- Arten

export function ArtenAnsicht({ api = erstelleApi(), start }: Partial<Basis> & { start?: readonly Art[] }) {
  const g = useDaten<readonly Art[]>(api, `${BASIS}/arten`, start);
  const [f, setF] = useState({ name: "", beitrag: "", steuersatz: "0" });
  const [fehler, setFehler] = useState("");
  async function senden(e: FormEvent) {
    e.preventDefault(); setFehler("");
    const cent = parseEuro(f.beitrag);
    const satz = Number(f.steuersatz.replace(",", "."));
    if (cent === null) return setFehler("Beitrag ungültig, z. B. 60,00");
    if (!Number.isFinite(satz) || satz < 0 || satz > 100) return setFehler("Steuersatz zwischen 0 und 100");
    try { await api(`${BASIS}/arten`, { methode: "POST", body: { name: f.name, beitragCent: cent, steuersatz: satz } }); setF({ name: "", beitrag: "", steuersatz: "0" }); zeigeToast("Mitgliedsart angelegt."); g.neu(); } catch (x) { setFehler(fehlerText(x)); }
  }
  return (
    <Card className="mitglieder-seite">
      <h1>Mitgliedsarten</h1>
      <Laden g={g}>{(arten) => arten.length === 0 ? <p className="mitglieder-hinweis">Noch keine Mitgliedsart.</p> : (
        <table className="mitglieder-tabelle">
          <thead><tr><th>Name</th><th>Beitrag pro Jahr</th><th>Steuersatz</th></tr></thead>
          <tbody>{arten.map((a) => <tr key={a.id}><td>{a.name}</td><td>{euro(a.beitrag_cent)}</td><td>{a.steuersatz} %</td></tr>)}</tbody>
        </table>
      )}</Laden>
      <form onSubmit={(e) => void senden(e)} aria-label="Neue Mitgliedsart" className="mitglieder-formular">
        <h2>Neue Mitgliedsart</h2>
        <Input label="Name" value={f.name} required maxLength={200} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <Input label="Beitrag pro Jahr in Euro" inputMode="decimal" value={f.beitrag} required onChange={(e) => setF({ ...f, beitrag: e.target.value })} />
        <Input label="Steuersatz in Prozent" inputMode="decimal" value={f.steuersatz} required onChange={(e) => setF({ ...f, steuersatz: e.target.value })} />
        <Button type="submit">Anlegen</Button>
      </form>
      <Meldung fehler={fehler} />
    </Card>
  );
}

// ---------------------------------------------------------------- Kasse

export function KasseAnsicht({ api = erstelleApi(), jahr: jahr0 = new Date().getFullYear(), startBeitraege, startZahlungen, startImport, startImportFehler }: Partial<Basis> & {
  jahr?: number; startBeitraege?: readonly Zeile[]; startZahlungen?: readonly Zahlung[]; startImport?: ImportErgebnis; startImportFehler?: string;
}) {
  const [jahr, setJahr] = useState(String(jahr0));
  const jahrZahl = /^\d{4}$/.test(jahr) ? Number(jahr) : null;
  const offen = useDaten<readonly Zeile[]>(api, `${BASIS}/beitraege?jahr=${jahrZahl ?? jahr0}&offen=1`, startBeitraege);
  const ohne = useDaten<readonly Zahlung[]>(api, `${BASIS}/zahlungen?offen=1`, startZahlungen);
  const [angelegt, setAngelegt] = useState<{ angelegt: number; vorhanden: number } | null>(null);
  const [erg, setErg] = useState<ImportErgebnis | null>(startImport ?? null);
  const [fehler, setFehler] = useState("");
  const [importFehler, setImportFehler] = useState(startImportFehler ?? "");

  async function anlegen(e: FormEvent) {
    e.preventDefault(); setFehler("");
    if (jahrZahl === null) return setFehler("Jahr ungültig");
    try { setAngelegt(await api(`${BASIS}/beitraege`, { methode: "POST", body: { jahr: jahrZahl } })); offen.neu(); } catch (x) { setFehler(fehlerText(x)); }
  }
  async function importieren(datei: File | undefined) {
    if (!datei) return;
    setImportFehler(""); setErg(null);
    try {
      const r = await fetch(`${BASIS}/zahlungen/import`, { method: "POST", body: datei, credentials: "same-origin", headers: { "content-type": "text/csv" } });
      const j = await r.json().catch(() => null) as (ImportErgebnis & { fehler?: unknown }) | { fehler?: { nachricht?: string } } | null;
      if (!r.ok) throw new Error((j as { fehler?: { nachricht?: string } } | null)?.fehler?.nachricht ?? `Import fehlgeschlagen (${r.status})`);
      setErg(j as ImportErgebnis); offen.neu(); ohne.neu();
    } catch (x) { setImportFehler(x instanceof Error ? x.message : "Import fehlgeschlagen"); }
  }

  return (
    <Card className="mitglieder-seite">
      <h1>Beiträge und Zahlungen</h1>
      <Abschnitt titel="Beiträge anlegen">
        <form onSubmit={(e) => void anlegen(e)} aria-label="Beiträge anlegen" className="mitglieder-formular">
          <Input label="Jahr" inputMode="numeric" value={jahr} required pattern="\d{4}" onChange={(e) => setJahr(e.target.value)} />
          <Button type="submit">Beiträge anlegen</Button>
        </form>
        {angelegt && <p role="status" className="mitglieder-hinweis">{angelegt.angelegt} angelegt, {angelegt.vorhanden} schon vorhanden.</p>}
        <Meldung fehler={fehler} />
      </Abschnitt>
      <Abschnitt titel={`Offene Beiträge ${jahrZahl ?? ""}`}>
        <Laden g={offen}>{(zeilen) => zeilen.length === 0 ? <p className="mitglieder-hinweis">Keine offenen Beiträge.</p> : (
          <table className="mitglieder-tabelle">
            <thead><tr><th>Name</th><th>Fällig</th><th>Betrag</th><th>Bezahlt</th><th>Mahnstufe</th><th>Rechnung</th></tr></thead>
            <tbody>{zeilen.map((z) => (
              <tr key={z.id}>
                <td><Link href={`/admin/mitglieder/${z.mitglied_id}`}>{z.nachname}, {z.vorname}</Link></td><td>{datum(z.faellig)}</td>
                <td>{euro(z.betrag_cent)}</td><td>{euro(z.bezahlt_cent)}</td><td>{z.mahnstufe}</td>
                <td>{z.rechnung_id ? <a href={`/api/rechnungen/${encodeURIComponent(z.rechnung_id)}/pdf`} target="_blank" rel="noopener">{z.rechnung_nummer}</a> : z.rechnung_nummer}</td>
              </tr>
            ))}</tbody>
          </table>
        )}</Laden>
      </Abschnitt>
      <Abschnitt titel="Kontoauszug importieren (CSV)">
        <div className="mylib-feld">
          <label htmlFor="mitglieder-csv">CSV-Datei</label>
          <input id="mitglieder-csv" type="file" accept=".csv,text/csv" onChange={(e) => void importieren(e.target.files?.[0])} />
        </div>
        {importFehler && <p role="alert" className="mylib-feld-fehler">{importFehler}</p>}
        {erg && (
          <div role="status">
            <p>{erg.neu} neu, {erg.dubletten} schon bekannt, {erg.zugeordnet} zugeordnet, {erg.ohneZuordnung} ohne Zuordnung.</p>
            {erg.fehler.length > 0 && (
              <ul className="mitglieder-fehlerliste">{erg.fehler.map((f, i) => <li key={i}>Zeile {f.zeile}: {f.grund}</li>)}</ul>
            )}
          </div>
        )}
      </Abschnitt>
      <Abschnitt titel="Zahlungen ohne Zuordnung">
        <Laden g={ohne}>{(z) => z.length === 0 ? <p className="mitglieder-hinweis">Alle Zahlungen sind zugeordnet.</p> : <ZahlungTabelle zahlungen={z} />}</Laden>
      </Abschnitt>
    </Card>
  );
}

// ---------------------------------------------------------------- Lastschrift

export function LastschriftAnsicht({ api = erstelleApi(), start, startErgebnis }: Partial<Basis> & { start?: readonly Lauf[]; startErgebnis?: LaufErgebnis }) {
  const g = useDaten<readonly Lauf[]>(api, `${BASIS}/lastschrift`, start);
  const [am, setAm] = useState("");
  const [erg, setErg] = useState<LaufErgebnis | null>(startErgebnis ?? null);
  const [fehler, setFehler] = useState("");
  async function senden(e: FormEvent) {
    e.preventDefault(); setFehler(""); setErg(null);
    try { setErg(await api<LaufErgebnis>(`${BASIS}/lastschrift`, { methode: "POST", body: { einzugAm: am } })); g.neu(); } catch (x) { setFehler(x instanceof ApiFehler ? x.message : "Lauf fehlgeschlagen"); }
  }
  return (
    <Card className="mitglieder-seite">
      <h1>Lastschrift</h1>
      <form onSubmit={(e) => void senden(e)} aria-label="Lastschrift-Lauf" className="mitglieder-formular">
        <Input label="Einzug am" type="date" value={am} required onChange={(e) => setAm(e.target.value)} />
        <Button type="submit">Lauf erzeugen</Button>
      </form>
      <Meldung fehler={fehler} />
      {erg && (
        <div role="status" className="mitglieder-ergebnis">
          <p>Lauf erzeugt: {erg.anzahl} Posten, {euro(erg.summeCent)}.</p>
          <p><a href={`${BASIS}/lastschrift/${encodeURIComponent(erg.id)}/xml`} download>XML herunterladen</a></p>
          {erg.hinweis && <p className="mitglieder-warnung">{erg.hinweis}</p>}
        </div>
      )}
      <Abschnitt titel="Bisherige Läufe">
        <Laden g={g}>{(laeufe) => laeufe.length === 0 ? <p className="mitglieder-hinweis">Noch kein Lauf.</p> : (
          <table className="mitglieder-tabelle">
            <thead><tr><th>Nachricht</th><th>Einzug am</th><th>Posten</th><th>Summe</th><th>Datei</th></tr></thead>
            <tbody>{laeufe.map((l) => (
              <tr key={l.id}>
                <td>{l.msg_id}</td><td>{datum(l.einzug_am)}</td><td>{l.anzahl}</td><td>{euro(l.summe_cent)}</td>
                <td><a href={`${BASIS}/lastschrift/${encodeURIComponent(l.id)}/xml`} download>XML</a></td>
              </tr>
            ))}</tbody>
          </table>
        )}</Laden>
      </Abschnitt>
    </Card>
  );
}

// ---------------------------------------------------------------- Seiten

/** Rechte des angemeldeten Nutzers aus dem Router. */
const useRechte = () => useWert(useRouter().zugang).rechte;
const Liste = () => <ListeAnsicht rechte={useRechte()} />;
const Detail = ({ params }: SeitenProps) => <DetailAnsicht id={params.id ?? ""} rechte={useRechte()} />;

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/mitglieder", titel: "Mitglieder", recht: LESEN, ansicht: Liste },
  { pfad: "/admin/mitglieder/:id", titel: "Mitglied", recht: LESEN, ansicht: Detail },
  { pfad: "/admin/mitglieder/arten", titel: "Mitgliedsarten", recht: VERWALTEN, ansicht: () => <ArtenAnsicht /> },
  { pfad: "/admin/mitglieder/kasse", titel: "Beiträge und Zahlungen", recht: KASSE, ansicht: () => <KasseAnsicht /> },
  { pfad: "/admin/mitglieder/lastschrift", titel: "Lastschrift", recht: KASSE, ansicht: () => <LastschriftAnsicht /> },
];
