import { useCallback, useEffect, useState } from "react";
import { ApiFehler, erstelleApi, type Api } from "./api.js";
import { Button, Input, zeigeToast } from "./atome/index.js";

/**
 * Admin-Seiten des Kernels für k09 (Systemeinstellungen) und k07 (Audit-Log). Nur Anzeige und Formular:
 * geprüft wird im Kernel (Whitelist, config-Schema, Recht kernel.admin).
 */

// ---------- Systemeinstellungen (k09 Schritt 2) ----------

export interface EinstellungsFeld {
  readonly feld: string;
  readonly wert: unknown;
  readonly ueberschrieben: boolean;
  /** JSON-Schema des Felds aus dem config-Schema des Moduls. */
  readonly schema: { type?: string | string[]; enum?: unknown[]; minimum?: number; maximum?: number; description?: string };
}
export interface EinstellungsModul { readonly modul: string; readonly felder: readonly EinstellungsFeld[] }

export type FeldArt = "text" | "zahl" | "ganzzahl" | "schalter" | "auswahl" | "json";

/** Welches Eingabefeld passt zum Schema? Alles Unbekannte (Objekte, Listen, Unionen) als JSON-Text. */
export function feldArt(s: EinstellungsFeld["schema"]): FeldArt {
  if (Array.isArray(s.enum) && s.enum.every((x) => typeof x === "string")) return "auswahl";
  if (s.type === "string") return "text";
  if (s.type === "integer") return "ganzzahl";
  if (s.type === "number") return "zahl";
  if (s.type === "boolean") return "schalter";
  return "json";
}

/** Eingabe (immer Text, außer Schalter) → Wert für die API. Fehler als Text, sonst `{ wert }`. */
export function wertAusEingabe(art: FeldArt, roh: string | boolean): { wert: unknown } | { fehler: string } {
  if (art === "schalter") return { wert: roh === true };
  const t = String(roh);
  if (art === "text" || art === "auswahl") return { wert: t };
  if (art === "zahl" || art === "ganzzahl") {
    const n = Number(t.replace(",", "."));
    if (t.trim() === "" || !Number.isFinite(n)) return { fehler: "Zahl eingeben" };
    if (art === "ganzzahl" && !Number.isInteger(n)) return { fehler: "Ganze Zahl eingeben" };
    return { wert: n };
  }
  try {
    return { wert: JSON.parse(t) };
  } catch {
    return { fehler: "Kein gültiges JSON" };
  }
}

const alsText = (art: FeldArt, w: unknown) => (art === "json" ? JSON.stringify(w ?? null, null, 2) : w === null || w === undefined ? "" : String(w));

function FeldFormular({ modul, f, api, neuLaden }: { modul: string; f: EinstellungsFeld; api: Api; neuLaden: () => void }) {
  const art = feldArt(f.schema);
  const [roh, setRoh] = useState<string | boolean>(art === "schalter" ? f.wert === true : alsText(art, f.wert));
  const [grund, setGrund] = useState("");
  const [fehler, setFehler] = useState<string | undefined>();
  const [laeuft, setLaeuft] = useState(false);
  const id = `einst-${modul}-${f.feld}`;

  const speichern = async () => {
    const w = wertAusEingabe(art, roh);
    if ("fehler" in w) return setFehler(w.fehler);
    setFehler(undefined);
    setLaeuft(true);
    try {
      await api(`/api/kernel/einstellungen/${modul}`, { methode: "PUT", body: { werte: { [f.feld]: w.wert }, ...(grund.trim() ? { grund: grund.trim() } : {}) } });
      zeigeToast(`${modul}.${f.feld} gespeichert`, { art: "erfolg" });
      setGrund("");
      neuLaden();
    } catch (e) {
      const d = e instanceof ApiFehler && Array.isArray(e.details) ? (e.details as { nachricht?: string }[])[0]?.nachricht : undefined;
      setFehler(d ?? (e instanceof Error ? e.message : "Fehler"));
    } finally {
      setLaeuft(false);
    }
  };
  const zuruecksetzen = async () => {
    setLaeuft(true);
    try {
      await api(`/api/kernel/einstellungen/${modul}/${f.feld}`, { methode: "DELETE" });
      zeigeToast(`${modul}.${f.feld} wieder aus tenant.json`, { art: "info" });
      neuLaden();
    } catch (e) {
      setFehler(e instanceof Error ? e.message : "Fehler");
    } finally {
      setLaeuft(false);
    }
  };

  const hinweis = [f.schema.description, f.ueberschrieben ? "geändert (nicht aus tenant.json)" : "aus tenant.json"].filter(Boolean).join(" · ");
  return (
    <form className="mylib-admin-einstellung" onSubmit={(e) => { e.preventDefault(); void speichern(); }}>
      {art === "schalter" ? (
        <div className="mylib-feld">
          <label htmlFor={id}><input id={id} type="checkbox" checked={roh === true} onChange={(e) => setRoh(e.target.checked)} /> {f.feld}</label>
          <p className="mylib-feld-hinweis">{hinweis}</p>
          {fehler && <p className="mylib-feld-fehler" role="alert">{fehler}</p>}
        </div>
      ) : art === "auswahl" ? (
        <div className="mylib-feld">
          <label htmlFor={id}>{f.feld}</label>
          <select id={id} value={String(roh)} onChange={(e) => setRoh(e.target.value)}>
            {(f.schema.enum as string[]).map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
          <p className="mylib-feld-hinweis">{hinweis}</p>
          {fehler && <p className="mylib-feld-fehler" role="alert">{fehler}</p>}
        </div>
      ) : art === "json" ? (
        <div className="mylib-feld">
          <label htmlFor={id}>{f.feld} (JSON)</label>
          <textarea id={id} rows={4} value={String(roh)} onChange={(e) => setRoh(e.target.value)} aria-invalid={fehler ? true : undefined} />
          <p className="mylib-feld-hinweis">{hinweis}</p>
          {fehler && <p className="mylib-feld-fehler" role="alert">{fehler}</p>}
        </div>
      ) : (
        <Input id={id} label={f.feld} hinweis={hinweis} fehler={fehler} value={String(roh)} onChange={(e) => setRoh(e.target.value)}
          inputMode={art === "text" ? undefined : art === "ganzzahl" ? "numeric" : "decimal"} />
      )}
      <Input label="Grund (fürs Audit, optional)" value={grund} maxLength={500} onChange={(e) => setGrund(e.target.value)} />
      <div className="mylib-admin-knoepfe">
        <Button type="submit" disabled={laeuft}>Speichern</Button>
        {f.ueberschrieben && <Button variante="sekundaer" disabled={laeuft} onClick={() => void zuruecksetzen()}>Auf tenant.json zurück</Button>}
      </div>
    </form>
  );
}

export function EinstellungenSeite({ api = erstelleApi(), start }: { api?: Api; start?: readonly EinstellungsModul[] }) {
  const [module, setModule] = useState<readonly EinstellungsModul[] | null>(start ?? null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [runde, setRunde] = useState(0);
  const neuLaden = useCallback(() => setRunde((r) => r + 1), []);
  useEffect(() => {
    if (start && runde === 0) return;
    const ab = new AbortController();
    api<{ module: EinstellungsModul[] }>("/api/kernel/einstellungen", { signal: ab.signal })
      .then((r) => setModule(r.module))
      .catch((e: unknown) => { if (!ab.signal.aborted) setFehler(e instanceof Error ? e.message : "Fehler"); });
    return () => ab.abort();
  }, [api, runde, start]);
  if (fehler) return <p role="alert">{fehler}</p>;
  if (module === null) return <p>Lädt …</p>;
  return (
    <>
      <h1>Einstellungen</h1>
      {module.length === 0 && <p>Kein aktives Modul hat Einstellungen, die sich zur Laufzeit ändern lassen.</p>}
      {module.map((m) => (
        <section key={m.modul} aria-labelledby={`einst-${m.modul}`}>
          <h2 id={`einst-${m.modul}`}>{m.modul}</h2>
          {m.felder.map((f) => <FeldFormular key={`${f.feld}-${runde}`} modul={m.modul} f={f} api={api} neuLaden={neuLaden} />)}
        </section>
      ))}
    </>
  );
}

// ---------- Audit-Log (k07) ----------

export interface AuditEintrag {
  readonly id: number; readonly zeit: string; readonly modul: string; readonly akteur: string | null;
  readonly aktion: string; readonly ziel: string | null; readonly grund: string | null; readonly details: Record<string, unknown>;
}
export interface AuditFilter { readonly modul?: string; readonly aktion?: string; readonly ziel?: string; readonly akteur?: string }

/** Nur gesetzte, getrimmte Filter (leere Felder schickt die Seite nicht mit, sonst 400 vom Kernel). */
export function auditQuery(f: AuditFilter, vor?: number): Record<string, string> {
  const q: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) if (typeof v === "string" && v.trim()) q[k] = v.trim();
  if (vor) q.vor = String(vor);
  return q;
}

export function AuditSeite({ api = erstelleApi(), start }: { api?: Api; start?: readonly AuditEintrag[] }) {
  const [eingabe, setEingabe] = useState<AuditFilter>({});
  const [filter, setFilter] = useState<AuditFilter>({});
  const [eintraege, setEintraege] = useState<readonly AuditEintrag[] | null>(start ?? null);
  const [weiter, setWeiter] = useState<number | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);

  const lade = useCallback(async (f: AuditFilter, vor?: number, signal?: AbortSignal) => {
    try {
      const r = await api<{ eintraege: AuditEintrag[]; weiter: number | null }>("/api/kernel/audit", { query: auditQuery(f, vor), signal });
      setEintraege((alt) => (vor && alt ? [...alt, ...r.eintraege] : r.eintraege));
      setWeiter(r.weiter);
      setFehler(null);
    } catch (e) {
      if (!signal?.aborted) setFehler(e instanceof ApiFehler && e.status === 400 ? "Filter ungültig" : e instanceof Error ? e.message : "Fehler");
    }
  }, [api]);
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    void lade(filter, undefined, ab.signal);
    return () => ab.abort();
  }, [lade, filter, start]);

  const feld = (k: keyof AuditFilter, label: string) => (
    <Input label={label} value={eingabe[k] ?? ""} onChange={(e) => setEingabe({ ...eingabe, [k]: e.target.value })} />
  );
  return (
    <>
      <h1>Audit-Log</h1>
      <form className="mylib-admin-filter" onSubmit={(e) => { e.preventDefault(); setFilter(eingabe); if (start) void lade(eingabe); }}>
        {feld("modul", "Modul")}{feld("aktion", "Aktion")}{feld("ziel", "Ziel")}{feld("akteur", "Akteur (ID)")}
        <Button type="submit">Filtern</Button>
      </form>
      {fehler && <p role="alert">{fehler}</p>}
      {eintraege === null ? <p>Lädt …</p> : eintraege.length === 0 ? <p>Keine Einträge.</p> : (
        <table className="mylib-admin-tabelle">
          <thead><tr><th scope="col">Zeit</th><th scope="col">Modul</th><th scope="col">Aktion</th><th scope="col">Ziel</th><th scope="col">Akteur</th><th scope="col">Grund</th><th scope="col">Details</th></tr></thead>
          <tbody>
            {eintraege.map((e) => (
              <tr key={e.id}>
                <td><time dateTime={e.zeit}>{new Date(e.zeit).toLocaleString("de-AT")}</time></td>
                <td>{e.modul}</td><td>{e.aktion}</td><td>{e.ziel ?? "–"}</td><td>{e.akteur ?? "System"}</td><td>{e.grund ?? "–"}</td>
                <td><code>{Object.keys(e.details).length ? JSON.stringify(e.details) : "–"}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {weiter !== null && <Button variante="sekundaer" onClick={() => void lade(filter, weiter)}>Ältere laden</Button>}
    </>
  );
}
