import { ApiFehler, Button, Input, erstelleApi, type AdminSeiteDef, type Api } from "@mylib/web";
import { useCallback, useEffect, useState } from "react";
import { auslieferbar, groesseText, type ScanStatus } from "./seiten";

/** Verwaltung der hochgeladenen Dateien (Metadaten, nie Inhalte). Muster wie das Audit-Log in packages/web. */

export interface DateiEintrag {
  readonly id: string; readonly formular: string; readonly name: string; readonly typ: string;
  readonly groesse: number; readonly besitzer: string; readonly erstellt: string; readonly scan: ScanStatus;
}

const SCAN: Record<string, string> = { ungeprueft: "wird geprüft", sauber: "sauber", infiziert: "infiziert", fehler: "Prüfung fehlgeschlagen" };
export const scanText = (s: ScanStatus) => (s === null ? "kein Scan" : (SCAN[s] ?? s));

/** Nur gesetzte, getrimmte Filter; leere Felder schickt die Seite nicht mit (sonst 400). */
export function listeQuery(formular: string, vor?: string): Record<string, string> {
  const q: Record<string, string> = {};
  if (formular.trim()) q.formular = formular.trim();
  if (vor) q.vor = vor;
  return q;
}

export function DateienAdmin({ api = erstelleApi(), start }: { api?: Api; start?: { dateien: readonly DateiEintrag[]; weiter: string | null } }) {
  const [eingabe, setEingabe] = useState("");
  const [filter, setFilter] = useState("");
  const [dateien, setDateien] = useState<readonly DateiEintrag[] | null>(start?.dateien ?? null);
  const [weiter, setWeiter] = useState<string | null>(start?.weiter ?? null);
  const [fehler, setFehler] = useState<string | null>(null);

  const lade = useCallback(async (f: string, vor?: string, signal?: AbortSignal) => {
    try {
      const r = await api<{ dateien: DateiEintrag[]; weiter: string | null }>("/api/upload/dateien", { query: listeQuery(f, vor), signal });
      setDateien((alt) => (vor && alt ? [...alt, ...r.dateien] : r.dateien));
      setWeiter(r.weiter);
      setFehler(null);
    } catch (e) {
      if (!signal?.aborted) setFehler(e instanceof ApiFehler && e.status === 400 ? "Filter ungültig" : "Dateien konnten nicht geladen werden");
    }
  }, [api]);
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    void lade(filter, undefined, ab.signal);
    return () => ab.abort();
  }, [lade, filter, start]);

  return (
    <section className="upload-admin">
      <h1>Dateien</h1>
      <form className="mylib-admin-filter" onSubmit={(e) => { e.preventDefault(); setFilter(eingabe); if (start) void lade(eingabe); }}>
        <Input label="Formular" value={eingabe} onChange={(e) => setEingabe(e.target.value)} />
        <Button type="submit">Filtern</Button>
      </form>
      {fehler && <p role="alert">{fehler}</p>}
      {dateien === null ? <p>Lädt …</p> : dateien.length === 0 ? <p>Keine Dateien.</p> : (
        <table className="mylib-admin-tabelle">
          <thead><tr><th scope="col">Name</th><th scope="col">Formular</th><th scope="col">Typ</th><th scope="col">Größe</th><th scope="col">Erstellt</th><th scope="col">Scan</th></tr></thead>
          <tbody>
            {dateien.map((d) => (
              <tr key={d.id}>
                <td>{auslieferbar(d.scan) ? <a href={`/api/upload/dateien/${d.id}`}>{d.name}</a> : d.name}</td>
                <td>{d.formular}</td><td>{d.typ}</td><td>{groesseText(d.groesse)}</td>
                <td><time dateTime={d.erstellt}>{new Date(d.erstellt).toLocaleString("de-AT", { timeZone: "Europe/Vienna" })}</time></td>
                <td>{scanText(d.scan)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {weiter !== null && <Button variante="sekundaer" onClick={() => void lade(filter, weiter)}>Ältere laden</Button>}
    </section>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/upload", titel: "Dateien", recht: "upload.lesen", ansicht: () => <DateienAdmin /> },
];
