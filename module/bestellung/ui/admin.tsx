import { ApiFehler, Button, Card, Input, erstelleApi, useRouterOderNull, useWert, zeigeToast, type AdminSeiteDef, type Api, type SeitenProps } from "@mylib/web";
import type { SpaRouter } from "@mylib/web";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { STATUS_TEXT, geld, zeitAnzeige } from "./seiten";

/** Verwaltung des Moduls bestellung: Bestellungen (Liste, Detail, Versand) und Rabattcodes. CSS: css/bestellung.css. */

export interface ListenEintrag { readonly id: string; readonly status: string; readonly erstellt: string; readonly name: string | null; readonly gesamtCent: number; readonly waehrung: string; readonly anzahlPositionen: number }
export interface Liste { readonly bestellungen: readonly ListenEintrag[]; readonly weiter: string | null }
export interface Detail {
  readonly id: string; readonly status: string; readonly erstellt: string; readonly waehrung: string; readonly name: string | null; readonly email: string | null; readonly telefon: string | null;
  readonly lieferadresse: string | null; readonly rechnungsadresse: string | null; readonly notiz: string | null; readonly versandartName: string; readonly sendungsnummer: string | null;
  readonly warenwertCent: number; readonly rabattCent: number; readonly rabattCode: string | null; readonly versandCent: number; readonly gesamtCent: number; readonly erstattetCent: number; readonly pfandCent?: number; readonly land?: string | null;
  readonly zahlungId: string | null; readonly bezahltAm: string | null; readonly versendetAm: string | null; readonly gesperrt: boolean;
  readonly positionen: readonly { titel: string; variantenLabel: string | null; menge: number; einzelpreisCent: number; summeCent: number }[];
  readonly erstattungen: readonly { id: string; betragCent: number; zeit: string }[];
}
export interface Rabatt {
  readonly id: string; readonly code: string; readonly prozent: number | null; readonly betragCent: number | null; readonly mindestwertCent: number; readonly maxNutzungen: number | null;
  readonly gueltigBis: string | null; readonly aktiv: boolean; readonly genutzt: number;
}

const STATI = ["offen", "bezahlt", "versendet", "verfallen", "erstattet"] as const;

/**
 * Verweise auf Rechnung, Storno und Lieferschein der Bestellung (U-s3). Nur mit dem Recht `rechnungen.lesen` (das gibt es nur, wenn das
 * Modul aktiv ist): `GET /api/rechnungen?quelle=bestellung&quelleId=<id>`. Ohne Recht, ohne Treffer oder bei einem Fehler steht nichts da.
 */
export function RechnungsVerweise({ api, router, id }: { api: Api; router: SpaRouter; id: string }) {
  const darf = useWert(router.zugang).rechte.includes("rechnungen.lesen");
  const [liste, setListe] = useState<readonly { id: string; nummer: string; art: "rechnung" | "storno" }[]>([]);
  useEffect(() => {
    if (!darf) return;
    const ab = new AbortController();
    api<{ rechnungen: { id: string; nummer: string; art: "rechnung" | "storno" }[] }>("/api/rechnungen", { query: { quelle: "bestellung", quelleId: id, limit: 10 }, signal: ab.signal })
      .then((r) => setListe(r.rechnungen), () => { /* ohne Anzeige */ });
    return () => ab.abort();
  }, [api, darf, id]);
  if (!darf || liste.length === 0) return null;
  return (
    <p className="bestellung-dokumente">
      {liste.map((r) => (
        <span key={r.id}>
          <a href={`/api/rechnungen/${r.id}/pdf`} target="_blank" rel="noopener">{r.art === "storno" ? "Storno" : "Rechnung"} {r.nummer}</a>
          {r.art === "rechnung" && <> · <a href={`/api/rechnungen/${r.id}/lieferschein`} target="_blank" rel="noopener">Lieferschein</a></>}{" "}
        </span>
      ))}
    </p>
  );
}

function Dokumente({ api, id, status }: { api: Api; id: string; status: string }) {
  const router = useRouterOderNull();
  if (!router || !["bezahlt", "versendet", "erstattet"].includes(status)) return null;
  return <RechnungsVerweise api={api} router={router} id={id} />;
}

/** `POST /api/bestellung/:id/versendet`. 409 (nicht bezahlt oder schon versendet) kommt als Text zurück. */
export async function markiereVersendet(api: Api, id: string, sendungsnummer: string): Promise<{ ok: true } | { ok: false; text: string }> {
  try {
    await api(`/api/bestellung/${encodeURIComponent(id)}/versendet`, { methode: "POST", body: sendungsnummer.trim() ? { sendungsnummer: sendungsnummer.trim() } : {} });
    return { ok: true };
  } catch (e) {
    return { ok: false, text: e instanceof ApiFehler && e.status === 409 ? "Nur bezahlte Bestellungen lassen sich als versendet markieren." : "Speichern fehlgeschlagen." };
  }
}

/** Betrag in Euro (Komma oder Punkt, höchstens 2 Stellen) → Cent, sonst null. */
export function zuCent(text: string): number | null {
  const m = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
}

export function ListeSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: Liste }) {
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [nach, setNach] = useState<readonly string[]>([]);
  const [liste, setListe] = useState<Liste | undefined>(start);
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    setListe(undefined);
    api<Liste>("/api/bestellung", { query: { status: status || undefined, q: q.trim().length >= 2 ? q.trim() : undefined, nach: nach.at(-1), limit: 25 }, signal: ab.signal })
      .then(setListe, () => { if (!ab.signal.aborted) { setListe({ bestellungen: [], weiter: null }); zeigeToast("Die Bestellungen konnten nicht geladen werden.", { art: "fehler" }); } });
    return () => ab.abort();
  }, [api, start, status, q, nach]);
  return (
    <Card className="bestellung-karte bestellung-admin">
      <h1>Bestellungen</h1>
      <div className="bestellung-filter">
        <div className="mylib-feld">
          <label htmlFor="bestellung-status">Status</label>
          <select id="bestellung-status" value={status} onChange={(e) => { setStatus(e.target.value); setNach([]); }}>
            <option value="">alle</option>
            {STATI.map((s) => <option key={s} value={s}>{STATUS_TEXT[s]}</option>)}
          </select>
        </div>
        <Input label="Suche (Name, E-Mail, Nummer)" value={q} maxLength={100} onChange={(e) => { setQ(e.target.value); setNach([]); }} />
      </div>
      {liste === undefined ? <p className="bestellung-hinweis" aria-busy="true">Lädt …</p>
        : liste.bestellungen.length === 0 ? <p className="bestellung-hinweis">Keine Bestellungen.</p>
        : (
          <table className="bestellung-tabelle">
            <thead><tr><th>Nummer</th><th>Datum</th><th>Name</th><th>Status</th><th>Positionen</th><th>Gesamt</th></tr></thead>
            <tbody>
              {liste.bestellungen.map((b) => (
                <tr key={b.id}>
                  <td><a href={`/admin/bestellung/${b.id}`}>{b.id.slice(0, 8)}</a></td>
                  <td>{zeitAnzeige(b.erstellt)}</td><td>{b.name ?? "–"}</td><td>{STATUS_TEXT[b.status] ?? b.status}</td><td>{b.anzahlPositionen}</td><td>{geld(b.gesamtCent, b.waehrung)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      <div className="bestellung-blaettern">
        {nach.length > 0 && <Button variante="sekundaer" onClick={() => setNach((n) => n.slice(0, -1))}>Zurück</Button>}
        {liste?.weiter && <Button variante="sekundaer" onClick={() => setNach((n) => [...n, liste.weiter!])}>Weiter</Button>}
      </div>
    </Card>
  );
}

export function DetailSeite({ api = erstelleApi(), params, start }: Partial<SeitenProps> & { api?: Api; start?: Detail }) {
  const id = params?.id ?? start?.id ?? "";
  const [d, setD] = useState<Detail | null | undefined>(start);
  const [nummer, setNummer] = useState("");
  const [zaehler, setZaehler] = useState(0);
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    api<Detail>(`/api/bestellung/admin/${encodeURIComponent(id)}`, { signal: ab.signal }).then(setD, () => { if (!ab.signal.aborted) setD(null); });
    return () => ab.abort();
  }, [api, start, id, zaehler]);
  const versende = useCallback(async () => {
    const r = await markiereVersendet(api, id, nummer);
    if (!r.ok) zeigeToast(r.text, { art: "fehler" });
    setZaehler((z) => z + 1);
  }, [api, id, nummer]);
  if (d === undefined) return <p className="bestellung-hinweis" aria-busy="true">Lädt …</p>;
  if (d === null) return <Card className="bestellung-karte"><p role="alert" className="mylib-feld-fehler">Bestellung nicht gefunden.</p></Card>;
  return (
    <Card className="bestellung-karte bestellung-admin">
      <h1>Bestellung {d.id.slice(0, 8)}</h1>
      <p className="bestellung-status" data-status={d.status}>{STATUS_TEXT[d.status] ?? d.status}{d.gesperrt ? " (gesperrt)" : ""}</p>
      <p className="bestellung-hinweis">Bestellt {zeitAnzeige(d.erstellt)}{d.bezahltAm ? ` · bezahlt ${zeitAnzeige(d.bezahltAm)}` : ""}{d.versendetAm ? ` · versendet ${zeitAnzeige(d.versendetAm)}` : ""}</p>
      <table className="bestellung-tabelle">
        <tbody>
          {d.positionen.map((p, i) => <tr key={i}><td>{p.menge} × {p.titel}{p.variantenLabel ? ` (${p.variantenLabel})` : ""}</td><td>{geld(p.summeCent, d.waehrung)}</td></tr>)}
          {d.rabattCent > 0 && <tr><td>Rabatt {d.rabattCode ?? ""}</td><td>−{geld(d.rabattCent, d.waehrung)}</td></tr>}
          {(d.pfandCent ?? 0) > 0 && <tr><td>Pfand</td><td>{geld(d.pfandCent!, d.waehrung)}</td></tr>}
          <tr><td>Versand ({d.versandartName})</td><td>{geld(d.versandCent, d.waehrung)}</td></tr>
          <tr className="bestellung-gesamt"><th>Gesamt</th><th>{geld(d.gesamtCent, d.waehrung)}</th></tr>
          {d.erstattungen.map((e) => <tr key={e.id}><td>Erstattung {zeitAnzeige(e.zeit)}</td><td>−{geld(e.betragCent, d.waehrung)}</td></tr>)}
        </tbody>
      </table>
      <h2>Kontakt</h2>
      <p>{d.name ?? "–"}<br />{d.email ?? "–"}{d.telefon ? <><br />{d.telefon}</> : null}</p>
      <h2>Adressen</h2>
      <p className="bestellung-adresse">Lieferung: {d.lieferadresse ?? "–"}{d.land ? `, ${d.land}` : ""}</p>
      {d.rechnungsadresse && <p className="bestellung-adresse">Rechnung: {d.rechnungsadresse}</p>}
      {d.notiz && <p>Anmerkung: {d.notiz}</p>}
      {d.zahlungId && <p className="bestellung-hinweis">Zahlung: {d.zahlungId}</p>}
      {d.sendungsnummer && <p>Sendungsnummer: <strong>{d.sendungsnummer}</strong></p>}
      <Dokumente api={api} id={d.id} status={d.status} />
      {d.status === "bezahlt" && (
        <form onSubmit={(e) => { e.preventDefault(); void versende(); }}>
          <Input label="Sendungsnummer (optional)" value={nummer} maxLength={100} onChange={(e) => setNummer(e.target.value)} />
          <Button type="submit">Versendet</Button>
        </form>
      )}
      <p><a href="/admin/bestellung">Zur Liste</a></p>
    </Card>
  );
}

export function RabatteSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: { rabatte: readonly Rabatt[] } }) {
  const [liste, setListe] = useState<readonly Rabatt[] | undefined>(start?.rabatte);
  const [zaehler, setZaehler] = useState(0);
  const [code, setCode] = useState("");
  const [art, setArt] = useState<"prozent" | "betrag">("prozent");
  const [wert, setWert] = useState("");
  const [mindest, setMindest] = useState("");
  const [max, setMax] = useState("");
  const [bis, setBis] = useState("");
  const [meldung, setMeldung] = useState<string | null>(null);
  useEffect(() => {
    if (start) return;
    const ab = new AbortController();
    api<{ rabatte: Rabatt[] }>("/api/bestellung/rabatte", { signal: ab.signal }).then((r) => setListe(r.rabatte), () => { if (!ab.signal.aborted) setListe([]); });
    return () => ab.abort();
  }, [api, start, zaehler]);
  async function anlegen(e: FormEvent) {
    e.preventDefault();
    const hoehe = art === "prozent" ? Number(wert) : zuCent(wert);
    const mw = mindest.trim() ? zuCent(mindest) : 0;
    if (hoehe === null || !Number.isFinite(hoehe) || mw === null) { setMeldung("Bitte prüfe die Zahlen."); return; }
    try {
      await api("/api/bestellung/rabatte", { methode: "POST", body: {
        code, ...(art === "prozent" ? { prozent: hoehe } : { betragCent: hoehe }), mindestwertCent: mw, maxNutzungen: max.trim() ? Number(max) : null, gueltigBis: bis ? new Date(`${bis}T23:59:59+01:00`).toISOString() : null,
      } });
      setMeldung(null); setCode(""); setWert(""); setMindest(""); setMax(""); setBis(""); setZaehler((z) => z + 1);
    } catch (e2) {
      setMeldung(e2 instanceof ApiFehler && e2.status === 409 ? "Diesen Code gibt es schon." : "Speichern fehlgeschlagen. Bitte prüfe die Angaben.");
    }
  }
  async function umschalten(r: Rabatt) {
    try { await api(`/api/bestellung/rabatte/${encodeURIComponent(r.id)}`, { methode: "PUT", body: { aktiv: !r.aktiv } }); } catch { zeigeToast("Speichern fehlgeschlagen.", { art: "fehler" }); }
    setZaehler((z) => z + 1);
  }
  return (
    <Card className="bestellung-karte bestellung-admin">
      <h1>Rabattcodes</h1>
      {liste === undefined ? <p className="bestellung-hinweis" aria-busy="true">Lädt …</p>
        : liste.length === 0 ? <p className="bestellung-hinweis">Noch keine Rabattcodes.</p>
        : (
          <table className="bestellung-tabelle">
            <thead><tr><th>Code</th><th>Höhe</th><th>Mindestwert</th><th>Genutzt</th><th>Gültig bis</th><th>Status</th><th /></tr></thead>
            <tbody>
              {liste.map((r) => (
                <tr key={r.id}>
                  <td>{r.code}</td><td>{r.prozent !== null ? `${r.prozent} %` : geld(r.betragCent ?? 0, "EUR")}</td>
                  <td>{r.mindestwertCent ? geld(r.mindestwertCent, "EUR") : "–"}</td><td>{r.genutzt}{r.maxNutzungen !== null ? ` / ${r.maxNutzungen}` : ""}</td>
                  <td>{r.gueltigBis ? zeitAnzeige(r.gueltigBis) : "–"}</td><td>{r.aktiv ? "aktiv" : "inaktiv"}</td>
                  <td><Button variante="sekundaer" onClick={() => void umschalten(r)}>{r.aktiv ? "Deaktivieren" : "Aktivieren"}</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      <h2>Neuer Code</h2>
      <form onSubmit={(e) => void anlegen(e)}>
        <Input label="Code (Buchstaben, Ziffern, - und _)" value={code} required maxLength={40} onChange={(e) => setCode(e.target.value)} />
        <div className="mylib-feld">
          <label htmlFor="rabatt-art">Art</label>
          <select id="rabatt-art" value={art} onChange={(e) => setArt(e.target.value as "prozent" | "betrag")}><option value="prozent">Prozent</option><option value="betrag">Fester Betrag (Euro)</option></select>
        </div>
        <Input label={art === "prozent" ? "Prozent (1 bis 100)" : "Betrag in Euro"} value={wert} required inputMode="decimal" onChange={(e) => setWert(e.target.value)} />
        <Input label="Mindestwert in Euro (optional)" value={mindest} inputMode="decimal" onChange={(e) => setMindest(e.target.value)} />
        <Input label="Höchstens so oft nutzbar (optional)" value={max} inputMode="numeric" onChange={(e) => setMax(e.target.value)} />
        <Input label="Gültig bis (optional)" type="date" value={bis} onChange={(e) => setBis(e.target.value)} />
        <Button type="submit">Anlegen</Button>
      </form>
      {meldung && <p role="alert" className="mylib-feld-fehler">{meldung}</p>}
    </Card>
  );
}

// Feste Pfade vor dem Parameter: /admin/bestellung/rabatte gehört nicht zu :id.
export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/bestellung", titel: "Bestellungen", recht: "bestellung.verwalten", ansicht: (p) => <ListeSeite {...p} /> },
  { pfad: "/admin/bestellung/rabatte", titel: "Rabatte", recht: "bestellung.rabatte", ansicht: (p) => <RabatteSeite {...p} /> },
  { pfad: "/admin/bestellung/:id", titel: "Bestellung", recht: "bestellung.verwalten", ansicht: (p) => <DetailSeite {...p} /> },
];
