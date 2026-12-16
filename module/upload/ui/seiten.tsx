import { Button, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useState, type FormEvent } from "react";

/**
 * Seite des Moduls upload: Dateien zu einem Formular hochladen (POST /api/upload/:formular). CSS: module/upload/css/upload.css,
 * nur Tokens. `start` ist für Tests und Vorschau (Ergebnisliste vorbelegt). Geprüft wird im Backend, nicht hier.
 */

export type ScanStatus = "ungeprueft" | "sauber" | "infiziert" | "fehler" | null;
export interface Hochgeladen { readonly id: string; readonly name: string; readonly typ: string; readonly groesse: number; readonly scan: ScanStatus }

/** Ohne Scan oder `sauber`: der Download liefert (sonst 404). */
export const auslieferbar = (scan: ScanStatus | undefined) => scan === null || scan === undefined || scan === "sauber";

const ZAHL = new Intl.NumberFormat("de-AT", { maximumFractionDigits: 1 });
export function groesseText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${ZAHL.format(bytes / 1024)} KB`;
  return `${ZAHL.format(bytes / (1024 * 1024))} MB`;
}

/** Fester Text je Status, nie etwas vom Server. */
export function fehlerText(status: number): string {
  switch (status) {
    case 401: return "Bitte melde dich an, um Dateien hochzuladen.";
    case 404: return "Dieses Formular gibt es nicht.";
    case 413: return "Die Dateien sind zu groß oder es sind zu viele.";
    case 415: return "Dieser Dateityp ist nicht erlaubt.";
    default: return "Hochladen fehlgeschlagen. Bitte versuche es später noch einmal.";
  }
}

export function Ergebnis({ dateien }: { dateien: readonly Hochgeladen[] }) {
  return (
    <ul className="upload-liste">
      {dateien.map((d) => (
        <li key={d.id}>
          {auslieferbar(d.scan) ? <a href={`/api/upload/dateien/${d.id}`}>{d.name}</a> : <span>{d.name}</span>}
          {" "}<span className="upload-hinweis">({groesseText(d.groesse)}{auslieferbar(d.scan) ? "" : ", wird auf Viren geprüft"})</span>
        </li>
      ))}
    </ul>
  );
}

export function UploadSeite({ params, start }: SeitenProps & { start?: readonly Hochgeladen[] }) {
  const formular = params.formular ?? "";
  const [ergebnis, setErgebnis] = useState<readonly Hochgeladen[]>(start ?? []);
  const [fehler, setFehler] = useState("");
  const [laeuft, setLaeuft] = useState(false);

  async function senden(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const daten = new FormData(form);
    setFehler(""); setLaeuft(true);
    try {
      const r = await fetch(`/api/upload/${encodeURIComponent(formular)}`, { method: "POST", body: daten, credentials: "same-origin" });
      if (!r.ok) { setFehler(fehlerText(r.status)); return; }
      const j = await r.json().catch(() => null) as { dateien?: Hochgeladen[] } | null;
      setErgebnis(j?.dateien ?? []);
      form.reset();
    } catch {
      setFehler(fehlerText(0));
    } finally {
      setLaeuft(false);
    }
  }

  return (
    <section className="upload-seite">
      <h1>Dateien hochladen</h1>
      <form onSubmit={(e) => void senden(e)}>
        <div className="mylib-feld">
          <label htmlFor="upload-datei">Dateien (PDF, JPG, PNG)</label>
          <input id="upload-datei" type="file" name="datei" multiple required accept=".pdf,.jpg,.jpeg,.png" />
        </div>
        <Button type="submit" disabled={laeuft}>Hochladen</Button>
      </form>
      <p role="status" className="upload-hinweis">{ergebnis.length > 0 ? `${ergebnis.length} Datei(en) hochgeladen.` : ""}</p>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {ergebnis.length > 0 && <Ergebnis dateien={ergebnis} />}
    </section>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/upload/:formular", recht: "upload.hochladen", ansicht: UploadSeite },
];
