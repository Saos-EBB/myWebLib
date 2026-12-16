import { ApiFehler, Card, erstelleApi, type AdminSeiteDef, type Api } from "@mylib/web";
import { useEffect, useState } from "react";

/** Verwaltung des Moduls newsletter (Recht newsletter.senden): Abonnenten und Ausgaben, nur Lesen. CSS: css/newsletter.css. */

export interface Abonnent { readonly email: string; readonly status: string; readonly angefragt: string; readonly bestaetigt_am: string | null }
export interface Ausgabe { readonly id: string; readonly betreff: string; readonly erstellt: string; readonly versendet: string | null; readonly empfaenger: number | null }
export interface Daten { readonly abonnenten: readonly Abonnent[]; readonly bestaetigt: number; readonly ausgaben: readonly Ausgabe[] }

const zeit = new Intl.DateTimeFormat("de-AT", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Vienna" });
const STATUS: Record<string, string> = { wartet: "Wartet auf Bestätigung", bestaetigt: "Bestätigt" };

export function NewsletterSeite({ api = erstelleApi(), start }: { api?: Api; start?: Daten }) {
  const [d, setD] = useState<Daten | undefined>(start);
  const [fehler, setFehler] = useState("");
  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    Promise.all([
      api<{ abonnenten: Abonnent[]; bestaetigt: number }>("/api/newsletter/abonnenten", { signal: ab.signal }),
      api<{ ausgaben: Ausgabe[] }>("/api/newsletter/ausgaben", { signal: ab.signal }),
    ]).then(([a, b]) => setD({ abonnenten: a.abonnenten, bestaetigt: a.bestaetigt, ausgaben: b.ausgaben }),
      (e: unknown) => { if (!ab.signal.aborted) setFehler(e instanceof ApiFehler && e.status === 403 ? "Dafür fehlt das Recht." : "Laden fehlgeschlagen."); });
    return () => ab.abort();
  }, [api, start]);
  return (
    <Card className="newsletter-admin">
      <h1>Newsletter</h1>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      {d === undefined && !fehler ? <p className="newsletter-hinweis" aria-busy="true">Lädt …</p> : d && (
        <>
          <h2>Abonnenten ({d.bestaetigt} bestätigt)</h2>
          <table className="newsletter-tabelle">
            <thead><tr><th scope="col">E-Mail</th><th scope="col">Status</th><th scope="col">Angefragt</th><th scope="col">Bestätigt</th></tr></thead>
            <tbody>
              {d.abonnenten.map((a) => <tr key={a.email}><td>{a.email}</td><td>{STATUS[a.status] ?? a.status}</td><td>{zeit.format(new Date(a.angefragt))}</td><td>{a.bestaetigt_am ? zeit.format(new Date(a.bestaetigt_am)) : "–"}</td></tr>)}
              {d.abonnenten.length === 0 && <tr><td colSpan={4}>Noch keine Abonnenten.</td></tr>}
            </tbody>
          </table>
          <h2>Ausgaben</h2>
          <table className="newsletter-tabelle">
            <thead><tr><th scope="col">Betreff</th><th scope="col">Erstellt</th><th scope="col">Versendet</th><th scope="col">Empfänger</th></tr></thead>
            <tbody>
              {d.ausgaben.map((a) => <tr key={a.id}><td>{a.betreff}</td><td>{zeit.format(new Date(a.erstellt))}</td><td>{a.versendet ? zeit.format(new Date(a.versendet)) : "läuft"}</td><td>{a.empfaenger ?? "–"}</td></tr>)}
              {d.ausgaben.length === 0 && <tr><td colSpan={4}>Noch keine Ausgaben.</td></tr>}
            </tbody>
          </table>
        </>
      )}
    </Card>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/newsletter", titel: "Newsletter", recht: "newsletter.senden", ansicht: () => <NewsletterSeite /> },
];
