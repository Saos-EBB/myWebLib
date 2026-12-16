import { Button } from "@mylib/web";
import { datum, euro, ibanKurz } from "./format";

/** Datenformen der Routen (Spaltennamen wie im Backend) und Tabellen, die Mitglieds- und Admin-Seiten teilen. */

export interface Mitglied {
  readonly id: string; readonly vorname: string; readonly nachname: string; readonly email: string | null; readonly adresse: string;
  readonly mitgliedsart_id: string; readonly mitgliedsart: string; readonly eintritt_am: string; readonly austritt_am: string | null;
}
export interface Beitrag {
  readonly id: string; readonly jahr: number; readonly betrag_cent: number; readonly bezahlt_cent: number; readonly status: string;
  readonly mahnstufe: number; readonly faellig: string; readonly rechnung_id: string | null; readonly rechnung_nummer: string;
}
export interface Zahlung { readonly id: string; readonly beitrag_id: string | null; readonly datum: string; readonly betrag_cent: number; readonly verwendungszweck: string; readonly auftraggeber: string }
export interface Einwilligung { readonly id: string; readonly typ: string; readonly erteilt_am: string; readonly widerrufen_am: string | null }
export interface Mandat {
  readonly id: string; readonly mandats_id: string; readonly kontoinhaber: string; readonly iban: string; readonly unterschrieben_am: string;
  readonly einmalig: boolean; readonly widerrufen_am: string | null;
}
export interface Vollstaendig {
  readonly mitglied: Mitglied; readonly beitraege: readonly Beitrag[]; readonly zahlungen?: readonly Zahlung[];
  readonly einwilligungen: readonly Einwilligung[]; readonly mandate: readonly Mandat[];
}

export const rechnungPdf = (id: string) => `/api/rechnungen/${encodeURIComponent(id)}/pdf`;

export function BeitragTabelle({ beitraege }: { beitraege: readonly Beitrag[] }) {
  if (!beitraege.length) return <p className="mitglieder-hinweis">Keine Beiträge.</p>;
  return (
    <table className="mitglieder-tabelle">
      <thead><tr><th>Jahr</th><th>Betrag</th><th>Bezahlt</th><th>Status</th><th>Mahnstufe</th><th>Rechnung</th></tr></thead>
      <tbody>
        {beitraege.map((b) => (
          <tr key={b.id}>
            <td>{b.jahr}</td><td>{euro(b.betrag_cent)}</td><td>{euro(b.bezahlt_cent)}</td><td>{b.status}</td><td>{b.mahnstufe}</td>
            <td>{b.rechnung_id ? <a href={rechnungPdf(b.rechnung_id)} target="_blank" rel="noopener">{b.rechnung_nummer} (PDF)</a> : b.rechnung_nummer}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function MandatTabelle({ mandate, widerruf }: { mandate: readonly Mandat[]; widerruf?: (m: Mandat) => void }) {
  if (!mandate.length) return <p className="mitglieder-hinweis">Kein Lastschrift-Mandat.</p>;
  return (
    <table className="mitglieder-tabelle">
      <thead><tr><th>Mandats-ID</th><th>Kontoinhaber</th><th>IBAN</th><th>Unterschrieben am</th><th>Widerrufen am</th>{widerruf && <th />}</tr></thead>
      <tbody>
        {mandate.map((m) => (
          <tr key={m.id}>
            <td>{m.mandats_id}</td><td>{m.kontoinhaber}</td><td>{ibanKurz(m.iban)}</td><td>{datum(m.unterschrieben_am)}</td><td>{datum(m.widerrufen_am)}</td>
            {widerruf && <td>{!m.widerrufen_am && <Button variante="sekundaer" onClick={() => widerruf(m)}>Mandat widerrufen</Button>}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function EinwilligungListe({ einwilligungen, widerruf }: { einwilligungen: readonly Einwilligung[]; widerruf?: (e: Einwilligung) => void }) {
  if (!einwilligungen.length) return <p className="mitglieder-hinweis">Keine Einwilligungen.</p>;
  return (
    <table className="mitglieder-tabelle">
      <thead><tr><th>Art</th><th>Erteilt am</th><th>Widerrufen am</th>{widerruf && <th />}</tr></thead>
      <tbody>
        {einwilligungen.map((e) => (
          <tr key={e.id}>
            <td>{e.typ}</td><td>{datum(e.erteilt_am)}</td><td>{datum(e.widerrufen_am)}</td>
            {widerruf && <td>{!e.widerrufen_am && <Button variante="sekundaer" onClick={() => widerruf(e)}>Widerrufen</Button>}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
