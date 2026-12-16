import { ApiFehler, Button, Card, Dialog, Input, erstelleApi, useRouter, useWert, zeigeToast, type AdminSeiteDef, type Api } from "@mylib/web";
import { useEffect, useState, type FormEvent } from "react";

/**
 * Verwaltung des Moduls rechnungen (U-s3): Liste (neueste zuerst, Blättern), PDF und Lieferschein öffnen, Storno mit Grund
 * und ausdrücklicher Bestätigung. Rechnungen bleiben unveränderlich; Storno legt eine Gegenrechnung an (POST /api/rechnungen/:id/storno).
 * Herkunft: eigener Code nach dem Muster der Admin-Seiten (reklamation). CSS: css/rechnungen.css, nur Tokens.
 */

export interface Eintrag {
  readonly id: string; readonly nummer: string; readonly art: "rechnung" | "storno"; readonly name: string | null; readonly bruttoCent: number;
  readonly waehrung: string; readonly datum: string; readonly faellig: string; readonly gesperrt: boolean;
}
export interface Liste { readonly rechnungen: readonly Eintrag[]; readonly weiter: string | null }

export const geld = (cent: number, waehrung: string): string => new Intl.NumberFormat("de-AT", { style: "currency", currency: waehrung }).format(cent / 100);
const datumDe = (iso: string) => new Intl.DateTimeFormat("de-AT", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

/** Text zu einem Fehler der Storno-Route (nie die Rohmeldung des Servers). */
export function stornoFehler(e: unknown): string {
  if (e instanceof ApiFehler) {
    if (e.status === 403) return "Dafür fehlt das Recht.";
    if (e.status === 404) return "Die Rechnung gibt es nicht.";
    if (e.status === 400) return "Bitte gib einen Grund an (mindestens 3 Zeichen). Ein Storno lässt sich nicht stornieren.";
  }
  return "Das Storno hat nicht geklappt.";
}

const useRechte = (): readonly string[] => useWert(useRouter().zugang).rechte;

/** Dialog „Storno bestätigen“: erst mit Grund und Klick auf „Rechnung stornieren“ wird gesendet. */
export function StornoDialog({ eintrag, beiSchliessen, beiFertig, api }: { eintrag: Eintrag | null; beiSchliessen: () => void; beiFertig: (nummer: string) => void; api: Api }) {
  const [grund, setGrund] = useState("");
  const [meldung, setMeldung] = useState<string | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  useEffect(() => { setGrund(""); setMeldung(null); }, [eintrag?.id]);
  async function los(e: FormEvent) {
    e.preventDefault();
    if (!eintrag) return;
    setLaeuft(true);
    try {
      const r = await api<{ nummer: string }>(`/api/rechnungen/${encodeURIComponent(eintrag.id)}/storno`, { methode: "POST", body: { grund: grund.trim() } });
      beiFertig(r.nummer);
    } catch (x) { setMeldung(stornoFehler(x)); }
    setLaeuft(false);
  }
  return (
    <Dialog offen={eintrag !== null} beiSchliessen={beiSchliessen} titel={eintrag ? `Rechnung ${eintrag.nummer} stornieren?` : "Storno"}>
      <div className="rechnungen-dialog">
        <p className="rechnungen-hinweis">Es entsteht eine Stornorechnung mit eigener Nummer, die Rechnung selbst bleibt unverändert. Das lässt sich nicht zurücknehmen. Eine Erstattung des Geldes läuft getrennt über die Reklamation.</p>
        <form onSubmit={(e) => void los(e)}>
          <Input label="Grund (mindestens 3 Zeichen)" value={grund} required minLength={3} maxLength={500} onChange={(e) => setGrund(e.target.value)} />
          {meldung && <p role="alert" className="mylib-feld-fehler">{meldung}</p>}
          <div className="rechnungen-knoepfe">
            <Button type="button" variante="sekundaer" onClick={beiSchliessen}>Abbrechen</Button>
            <Button type="submit" disabled={laeuft || grund.trim().length < 3}>Rechnung stornieren</Button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}

export function ListeSeite({ api = erstelleApi(), start, rechte }: { api?: Api; start?: Liste; rechte: readonly string[] }) {
  const [nach, setNach] = useState<readonly string[]>([]);
  const [liste, setListe] = useState<Liste | undefined>(start);
  const [zaehler, setZaehler] = useState(0);
  const [storno, setStorno] = useState<Eintrag | null>(null);
  useEffect(() => {
    if (start && nach.length === 0 && zaehler === 0) return;
    const ab = new AbortController();
    setListe(undefined);
    api<Liste>("/api/rechnungen", { query: { vor: nach.at(-1), limit: 25 }, signal: ab.signal })
      .then(setListe, () => { if (!ab.signal.aborted) { setListe({ rechnungen: [], weiter: null }); zeigeToast("Die Rechnungen konnten nicht geladen werden.", { art: "fehler" }); } });
    return () => ab.abort();
  }, [api, start, nach, zaehler]);
  const darfStornieren = rechte.includes("rechnungen.stornieren");
  return (
    <Card className="rechnungen-admin">
      <h1>Rechnungen</h1>
      <p className="rechnungen-hinweis">Rechnungen entstehen aus bezahlten Bestellungen und sind unveränderlich. Storno legt eine Gegenrechnung an.</p>
      {liste === undefined ? <p className="rechnungen-hinweis" aria-busy="true">Lädt …</p>
        : liste.rechnungen.length === 0 ? <p className="rechnungen-hinweis">Noch keine Rechnungen.</p>
        : (
          <table className="rechnungen-tabelle">
            <thead><tr><th>Nummer</th><th>Datum</th><th>Name</th><th>Betrag</th><th>Dokumente</th></tr></thead>
            <tbody>
              {liste.rechnungen.map((r) => (
                <tr key={r.id}>
                  <td>{r.nummer}{r.art === "storno" && <span className="rechnungen-storno-art"> (Storno)</span>}</td>
                  <td>{datumDe(r.datum)}</td><td>{r.name ?? "gesperrt"}</td><td className="rechnungen-betrag">{geld(r.bruttoCent, r.waehrung)}</td>
                  <td>
                    <span className="rechnungen-aktionen">
                      <a href={`/api/rechnungen/${r.id}/pdf`} target="_blank" rel="noopener">PDF</a>
                      {r.art === "rechnung" && <a href={`/api/rechnungen/${r.id}/lieferschein`} target="_blank" rel="noopener">Lieferschein</a>}
                      {r.art === "rechnung" && darfStornieren && <Button variante="sekundaer" onClick={() => setStorno(r)}>Stornieren</Button>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      <div className="rechnungen-blaettern">
        {nach.length > 0 && <Button variante="sekundaer" onClick={() => setNach((n) => n.slice(0, -1))}>Zurück</Button>}
        {liste?.weiter && <Button variante="sekundaer" onClick={() => setNach((n) => [...n, liste.weiter!])}>Weiter</Button>}
      </div>
      <StornoDialog api={api} eintrag={storno} beiSchliessen={() => setStorno(null)} beiFertig={(nummer) => { setStorno(null); setZaehler((z) => z + 1); zeigeToast(`Stornorechnung ${nummer} angelegt.`, { art: "erfolg" }); }} />
    </Card>
  );
}

function Seite() {
  return <ListeSeite rechte={useRechte()} />;
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/rechnungen", titel: "Rechnungen", recht: "rechnungen.lesen", ansicht: () => <Seite /> },
];
