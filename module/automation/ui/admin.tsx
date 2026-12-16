import { ApiFehler, Button, Card, Input, erstelleApi, zeigeToast, type AdminSeiteDef, type Api } from "@mylib/web";
import { useEffect, useState, type FormEvent } from "react";

/**
 * Admin-Seiten des Moduls automation (Handoff module/automation): Regeln und Prompts, Läufe, Korrigieren.
 * CSS: module/automation/css/automation.css, nur Tokens. `api` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 * Die Seiten zeigen nie Klartext der Läufe (es gibt keinen); Text sehen nur die Labels in „Korrigieren“.
 */

export interface Kategorie { readonly name: string; readonly aktion: string | null; readonly prompt: string | null }
export interface Regel { readonly muster: string; readonly grossKlein: boolean; readonly kategorie: string; readonly aktiv: boolean }
export interface PromptVersion {
  readonly id: string; readonly kontext: string; readonly status: "kandidat" | "aktiv" | "abgeloest" | "abgelehnt";
  readonly treffer: number | null; readonly geprueft: number | null;
}
export interface RegelnDaten { readonly kategorien: readonly Kategorie[]; readonly regeln: readonly Regel[]; readonly prompts: readonly PromptVersion[] }
export interface Lauf {
  readonly id: string; readonly quelle: string; readonly ref: string; readonly kategorie: string | null;
  readonly verfahren: "regel" | "modell" | "fehler"; readonly korrigiert: boolean; readonly erstellt: string;
}
export interface LaeufeDaten { readonly laeufe: readonly Lauf[]; readonly weiter: string | null }
export interface Label { readonly id: string; readonly lauf: string | null; readonly text: string; readonly kategorie: string; readonly satz: "beispiel" | "pruefung" }
export interface Beispiel { readonly id: string; readonly text: string; readonly kategorie: string }

const fehlerText = (e: unknown, sonst: string) => (e instanceof ApiFehler ? e.message : sonst);
const STATUS: Record<PromptVersion["status"], string> = { kandidat: "Kandidat", aktiv: "Aktiv", abgeloest: "Abgelöst", abgelehnt: "Abgelehnt" };
const VERFAHREN: Record<Lauf["verfahren"], string> = { regel: "Regel", modell: "Modell", fehler: "Fehler" };

/** Bench-Ergebnis einer Version als Text, z. B. „7 von 10“; ohne Prüfung „–“. */
export const ergebnisText = (p: Pick<PromptVersion, "treffer" | "geprueft">) => (p.treffer === null || p.geprueft === null ? "–" : `${p.treffer} von ${p.geprueft}`);

/** Der Body der Korrektur: bei Anfragen aus kontakt ohne Text (der Server liest ihn dort), sonst mit Text. */
export function korrekturBody(lauf: Pick<Lauf, "id" | "quelle">, kategorie: string, text: string): { lauf: string; kategorie: string; text?: string } {
  const t = text.trim() ? text : undefined;
  return t === undefined && lauf.quelle === "kontakt" ? { lauf: lauf.id, kategorie } : { lauf: lauf.id, kategorie, text: text };
}

export function korrigieren(api: Api, lauf: Pick<Lauf, "id" | "quelle">, kategorie: string, text: string) {
  return api<{ label: string }>("/api/automation/korrektur", { methode: "POST", body: korrekturBody(lauf, kategorie, text) });
}

function Auswahl({ label, wert, setze, optionen, leer }: { label: string; wert: string; setze: (v: string) => void; optionen: readonly [string, string][]; leer?: string }) {
  return (
    <div className="mylib-feld">
      <label>
        {label}
        <select value={wert} onChange={(e) => setze(e.target.value)}>
          {leer !== undefined && <option value="">{leer}</option>}
          {optionen.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        </select>
      </label>
    </div>
  );
}

export function RegelnSeite({ api = erstelleApi(), start }: { api?: Api; start?: RegelnDaten }) {
  const [d, setD] = useState<RegelnDaten | undefined>(start);
  const [regeln, setRegeln] = useState<readonly Regel[]>(start?.regeln ?? []);
  const [kontext, setKontext] = useState("");
  const [beispiele, setBeispiele] = useState<readonly Beispiel[]>([]);

  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    api<RegelnDaten>("/api/automation/regeln", { signal: ab.signal })
      .then((x) => { setD(x); setRegeln(x.regeln); }, (e: unknown) => { if (!ab.signal.aborted) zeigeToast(fehlerText(e, "Laden fehlgeschlagen"), { art: "fehler" }); });
    return () => ab.abort();
  }, [api, start]);

  const aendere = (i: number, teil: Partial<Regel>) => setRegeln((r) => r.map((x, j) => (j === i ? { ...x, ...teil } : x)));
  const verschiebe = (i: number, d: -1 | 1) => setRegeln((r) => {
    const j = i + d;
    if (j < 0 || j >= r.length) return r;
    const n = [...r];
    [n[i], n[j]] = [n[j]!, n[i]!];
    return n;
  });

  async function speichern(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ regeln: Regel[] }>("/api/automation/regeln", { methode: "PUT", body: { regeln } });
      setRegeln(r.regeln);
      zeigeToast("Regeln gespeichert.", { art: "erfolg" });
    } catch (x) {
      zeigeToast(fehlerText(x, "Speichern fehlgeschlagen"), { art: "fehler" });
    }
  }

  async function kandidat(e: FormEvent) {
    e.preventDefault();
    try {
      await api("/api/automation/prompts", { methode: "POST", body: { kontext } });
      setKontext("");
      setD(await api<RegelnDaten>("/api/automation/regeln"));
      zeigeToast("Kandidat angelegt. Der Bench entscheidet nachts.", { art: "erfolg" });
    } catch (x) {
      zeigeToast(fehlerText(x, "Anlegen fehlgeschlagen"), { art: "fehler" });
    }
  }

  async function beispieleLaden() {
    try {
      setBeispiele((await api<{ beispiele: Beispiel[] }>("/api/automation/beispiele")).beispiele);
    } catch (x) {
      zeigeToast(fehlerText(x, "Laden fehlgeschlagen"), { art: "fehler" });
    }
  }

  if (d === undefined) return <p className="automation-hinweis" aria-busy="true">Lädt …</p>;
  const kat: [string, string][] = d.kategorien.map((k) => [k.name, k.name]);
  return (
    <div className="automation-seite">
      <Card>
        <h1>Regeln</h1>
        <p className="automation-hinweis">Die erste passende Regel von oben entscheidet, ohne Modell. Nur wo keine passt, stuft das Modell ein.</p>
        <form onSubmit={(e) => void speichern(e)}>
          <table className="automation-tabelle">
            <thead><tr><th>Muster (Regex)</th><th>Kategorie</th><th>Groß/klein</th><th>Aktiv</th><th>Reihenfolge</th><th /></tr></thead>
            <tbody>
              {regeln.map((r, i) => (
                <tr key={i}>
                  <td><Input label="Muster" value={r.muster} maxLength={200} required onChange={(e) => aendere(i, { muster: e.target.value })} /></td>
                  <td><Auswahl label="Kategorie" wert={r.kategorie} setze={(v) => aendere(i, { kategorie: v })} optionen={kat} /></td>
                  <td><label><input type="checkbox" checked={r.grossKlein} onChange={(e) => aendere(i, { grossKlein: e.target.checked })} /> beachten</label></td>
                  <td><label><input type="checkbox" checked={r.aktiv} onChange={(e) => aendere(i, { aktiv: e.target.checked })} /> aktiv</label></td>
                  <td>
                    <Button variante="leise" aria-label="Nach oben" disabled={i === 0} onClick={() => verschiebe(i, -1)}>↑</Button>
                    <Button variante="leise" aria-label="Nach unten" disabled={i === regeln.length - 1} onClick={() => verschiebe(i, 1)}>↓</Button>
                  </td>
                  <td><Button variante="sekundaer" onClick={() => setRegeln((x) => x.filter((_, j) => j !== i))}>Entfernen</Button></td>
                </tr>
              ))}
              {regeln.length === 0 && <tr><td colSpan={6} className="automation-hinweis">Noch keine Regeln.</td></tr>}
            </tbody>
          </table>
          <div className="automation-leiste">
            <Button variante="sekundaer" disabled={regeln.length >= 200 || kat.length === 0}
              onClick={() => setRegeln((r) => [...r, { muster: "", grossKlein: false, kategorie: kat[0]![0], aktiv: true }])}>Regel hinzufügen</Button>
            <Button type="submit">Speichern</Button>
          </div>
        </form>
      </Card>

      <Card>
        <h2>Prompt-Versionen</h2>
        <table className="automation-tabelle">
          <thead><tr><th>Status</th><th>Anweisung</th><th>Bench</th></tr></thead>
          <tbody>
            {d.prompts.map((p) => <tr key={p.id}><td>{STATUS[p.status]}</td><td className="automation-text">{p.kontext}</td><td>{ergebnisText(p)}</td></tr>)}
            {d.prompts.length === 0 && <tr><td colSpan={3} className="automation-hinweis">Noch keine Version: das Modell bekommt nur den Text.</td></tr>}
          </tbody>
        </table>
        <form onSubmit={(e) => void kandidat(e)}>
          <div className="mylib-feld">
            <label htmlFor="automation-kontext">Neue Anweisung (Kandidat)</label>
            <textarea id="automation-kontext" value={kontext} maxLength={4000} rows={5} required onChange={(e) => setKontext(e.target.value)} />
          </div>
          <div className="automation-leiste">
            <Button variante="sekundaer" onClick={() => void beispieleLaden()}>Beispiele ansehen</Button>
            <Button type="submit" disabled={d.prompts.some((p) => p.status === "kandidat")}>Kandidat anlegen</Button>
          </div>
        </form>
        {beispiele.length > 0 && (
          <ul className="automation-beispiele" aria-label="Beispiele">
            {beispiele.map((b) => <li key={b.id}><strong>{b.kategorie}</strong>: {b.text}</li>)}
          </ul>
        )}
      </Card>
    </div>
  );
}

export function LaeufeSeite({ api = erstelleApi(), start, kategorien = [] }: { api?: Api; start?: LaeufeDaten; kategorien?: readonly string[] }) {
  const [d, setD] = useState<LaeufeDaten | undefined>(start);
  const [verfahren, setVerfahren] = useState("");
  const [kategorie, setKategorie] = useState("");
  const [korrigiert, setKorrigiert] = useState("");
  const [kat, setKat] = useState<readonly string[]>(kategorien);

  useEffect(() => {
    if (kategorien.length > 0) return;
    api<{ kategorien: Kategorie[] }>("/api/automation/regeln").then((r) => setKat(r.kategorien.map((k) => k.name)), () => {});
  }, [api, kategorien.length]);

  const lade = async (vor?: string) => {
    try {
      const r = await api<LaeufeDaten>("/api/automation/laeufe", { query: { verfahren: verfahren || undefined, kategorie: kategorie || undefined, korrigiert: korrigiert || undefined, vor } });
      setD(vor && d ? { laeufe: [...d.laeufe, ...r.laeufe], weiter: r.weiter } : r);
    } catch (e) {
      zeigeToast(fehlerText(e, "Laden fehlgeschlagen"), { art: "fehler" });
    }
  };
  useEffect(() => {
    if (start !== undefined) return;
    void lade();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verfahren, kategorie, korrigiert]);

  return (
    <Card className="automation-seite">
      <h1>Läufe</h1>
      <div className="automation-filter">
        <Auswahl label="Verfahren" wert={verfahren} setze={setVerfahren} leer="alle" optionen={Object.entries(VERFAHREN)} />
        <Auswahl label="Kategorie" wert={kategorie} setze={setKategorie} leer="alle" optionen={kat.map((k) => [k, k])} />
        <Auswahl label="Korrigiert" wert={korrigiert} setze={setKorrigiert} leer="alle" optionen={[["true", "ja"], ["false", "nein"]]} />
      </div>
      {d === undefined ? <p className="automation-hinweis" aria-busy="true">Lädt …</p> : (
        <table className="automation-tabelle">
          <thead><tr><th>Zeit</th><th>Quelle</th><th>Referenz</th><th>Kategorie</th><th>Verfahren</th><th>Korrigiert</th></tr></thead>
          <tbody>
            {d.laeufe.map((l) => (
              <tr key={l.id}>
                <td>{l.erstellt}</td><td>{l.quelle}</td><td>{l.ref}</td><td>{l.kategorie ?? "–"}</td><td>{VERFAHREN[l.verfahren]}</td><td>{l.korrigiert ? "ja" : "nein"}</td>
              </tr>
            ))}
            {d.laeufe.length === 0 && <tr><td colSpan={6} className="automation-hinweis">Keine Läufe.</td></tr>}
          </tbody>
        </table>
      )}
      {d?.weiter && <Button variante="sekundaer" onClick={() => void lade(d.weiter!)}>Weitere laden</Button>}
    </Card>
  );
}

export function KorrigierenSeite({ api = erstelleApi(), startLaeufe, startLabels, startKategorien }: {
  api?: Api; startLaeufe?: readonly Lauf[]; startLabels?: readonly Label[]; startKategorien?: readonly string[];
}) {
  const [laeufe, setLaeufe] = useState<readonly Lauf[] | undefined>(startLaeufe);
  const [labels, setLabels] = useState<readonly Label[] | undefined>(startLabels);
  const [kat, setKat] = useState<readonly string[]>(startKategorien ?? []);
  const [laufId, setLaufId] = useState("");
  const [kategorie, setKategorie] = useState("");
  const [text, setText] = useState("");

  useEffect(() => {
    if (startLaeufe !== undefined) return;
    const ab = new AbortController();
    Promise.all([
      api<LaeufeDaten>("/api/automation/laeufe", { query: { korrigiert: "false" }, signal: ab.signal }),
      api<{ labels: Label[] }>("/api/automation/labels", { signal: ab.signal }),
      api<{ kategorien: Kategorie[] }>("/api/automation/regeln", { signal: ab.signal }).catch(() => ({ kategorien: [] as Kategorie[] })),
    ]).then(([l, b, k]) => { setLaeufe(l.laeufe); setLabels(b.labels); setKat(k.kategorien.map((x) => x.name)); },
      (e: unknown) => { if (!ab.signal.aborted) zeigeToast(fehlerText(e, "Laden fehlgeschlagen"), { art: "fehler" }); });
    return () => ab.abort();
  }, [api, startLaeufe]);

  const lauf = laeufe?.find((l) => l.id === laufId);
  async function senden(e: FormEvent) {
    e.preventDefault();
    if (!lauf || !kategorie) return;
    try {
      await korrigieren(api, lauf, kategorie, text);
      setText("");
      setLaeufe((l) => l?.filter((x) => x.id !== lauf.id));
      setLaufId("");
      setLabels((await api<{ labels: Label[] }>("/api/automation/labels")).labels);
      zeigeToast("Gespeichert. Daraus lernt das Modell erst über Prompt und Bench.", { art: "erfolg" });
    } catch (x) {
      zeigeToast(fehlerText(x, "Speichern fehlgeschlagen"), { art: "fehler" });
    }
  }

  async function loeschen(id: string) {
    try {
      await api(`/api/automation/labels/${encodeURIComponent(id)}`, { methode: "DELETE" });
      setLabels((l) => l?.filter((x) => x.id !== id));
    } catch (x) {
      zeigeToast(fehlerText(x, "Löschen fehlgeschlagen"), { art: "fehler" });
    }
  }

  if (laeufe === undefined || labels === undefined) return <p className="automation-hinweis" aria-busy="true">Lädt …</p>;
  const ausKontakt = lauf?.quelle === "kontakt";
  return (
    <div className="automation-seite">
      <Card>
        <h1>Korrigieren</h1>
        <form onSubmit={(e) => void senden(e)}>
          <Auswahl label="Lauf" wert={laufId} setze={setLaufId} leer="Lauf wählen" optionen={laeufe.map((l) => [l.id, `${l.quelle} ${l.ref} (${l.kategorie ?? "Fehler"})`])} />
          <Auswahl label="Richtige Kategorie" wert={kategorie} setze={setKategorie} leer="Kategorie wählen" optionen={kat.map((k) => [k, k])} />
          <div className="mylib-feld">
            <label htmlFor="automation-text">Text des Falls</label>
            <textarea id="automation-text" value={text} maxLength={20000} rows={8} required={!ausKontakt} disabled={ausKontakt} onChange={(e) => setText(e.target.value)} />
            <p className="automation-hinweis">{ausKontakt ? "Bei Anfragen aus dem Kontaktformular liest das Modul den Text selbst." : "Der Text muss genau der sein, der eingestuft wurde."}</p>
          </div>
          <Button type="submit" disabled={!lauf || !kategorie}>Korrektur speichern</Button>
        </form>
      </Card>
      <Card>
        <h2>Labels</h2>
        <p className="automation-hinweis">Enthalten den Text des Falls. Mit Personenbezug gezielt hier löschen.</p>
        <ul className="automation-labels">
          {labels.map((l) => (
            <li key={l.id}>
              <span className="automation-satz">{l.satz === "pruefung" ? "Prüfset" : "Beispiel"}</span> <strong>{l.kategorie}</strong>
              <span className="automation-text">{l.text}</span>
              <Button variante="sekundaer" onClick={() => void loeschen(l.id)}>Löschen</Button>
            </li>
          ))}
          {labels.length === 0 && <li className="automation-hinweis">Noch keine Labels.</li>}
        </ul>
      </Card>
    </div>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/automation/regeln", titel: "Regeln", recht: "automation.regeln", ansicht: () => <RegelnSeite /> },
  { pfad: "/admin/automation/laeufe", titel: "Läufe", recht: "automation.korrigieren", ansicht: () => <LaeufeSeite /> },
  { pfad: "/admin/automation/korrigieren", titel: "Korrigieren", recht: "automation.korrigieren", ansicht: () => <KorrigierenSeite /> },
];
