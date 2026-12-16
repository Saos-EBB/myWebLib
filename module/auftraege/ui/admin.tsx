import { ApiFehler, Button, Card, Input, erstelleApi, zeigeToast, type AdminSeiteDef, type Api } from "@mylib/web";
import { useEffect, useState, type FormEvent } from "react";
import { GrundDialog, REGEL_TEXT } from "./seiten";

/**
 * Admin-Seiten des Moduls auftraege (Handoff module/auftraege): Auftragsliste mit Begründung und Verlauf, Kategorie setzen,
 * Umhängen mit Pflicht-Grund; Team und Qualifikationen. CSS: module/auftraege/css/auftraege.css, nur Tokens.
 * Keine Ansicht zählt, vergleicht oder sortiert Personen. `api` und `start` sind für Tests und Vorschau.
 */
export type Status = "neu" | "offen" | "zugewiesen" | "abgeschlossen";
export interface Zuweisung { readonly person: string; readonly name: string | null; readonly regel: string; readonly grund: string }
export interface Auftrag {
  readonly id: string; readonly titel: string; readonly status: Status; readonly kategorie: string | null; readonly verfahren: string | null;
  readonly von: string | null; readonly bis: string | null; readonly erstellt: string; readonly zuweisung: Zuweisung | null;
}
export interface Liste { readonly auftraege: readonly Auftrag[]; readonly weiter: string | null }
export interface VerlaufEintrag { readonly id: string; readonly person: string; readonly name: string | null; readonly regel: string; readonly grund: string; readonly aktiv: boolean; readonly rueckgabeGrund: string | null }
export interface Person { readonly person: string; readonly name: string; readonly aktiv: boolean; readonly qualifikationen: readonly string[] }
export interface TeamDaten { readonly personen: readonly Person[]; readonly reihenfolge: readonly string[]; readonly anforderungen: Readonly<Record<string, readonly string[]>> }

const fehlerText = (e: unknown, sonst: string) => (e instanceof ApiFehler ? e.message : sonst);
export const STATUS_TEXT: Record<Status, string> = { neu: "Neu", offen: "Offen", zugewiesen: "Zugewiesen", abgeschlossen: "Abgeschlossen" };

/** Offen mit Kategorie = findet niemanden (Engpass); offen ohne Kategorie = wartet auf die Einstufung von Hand. */
export const nichtZuweisbar = (a: Pick<Auftrag, "status" | "kategorie">) => a.status === "offen" && a.kategorie !== null;

export const umhaengen = (api: Api, id: string, person: string, grund: string) =>
  api(`/api/auftraege/${encodeURIComponent(id)}/umhaengen`, { methode: "POST", body: { person, grund: grund.trim() } });
export const kategorieSetzen = (api: Api, id: string, kategorie: string) =>
  api(`/api/auftraege/${encodeURIComponent(id)}/kategorie`, { methode: "PUT", body: { kategorie: kategorie.trim() } });
export const qualifikationenAus = (text: string) => [...new Set(text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];

function Verlauf({ eintraege }: { eintraege: readonly VerlaufEintrag[] }) {
  return (
    <ol className="auftraege-verlauf">
      {eintraege.map((v) => (
        <li key={v.id}>
          <strong>{v.name ?? "gelöscht"}</strong> ({REGEL_TEXT[v.regel] ?? v.regel}{v.aktiv ? ", aktiv" : ""}): {v.grund}
          {v.rueckgabeGrund && <span className="auftraege-hinweis"> Zurückgegeben: {v.rueckgabeGrund}</span>}
        </li>
      ))}
    </ol>
  );
}

export function AuftraegeSeite({ api = erstelleApi(), start, team: startTeam }: { api?: Api; start?: Liste; team?: readonly Person[] }) {
  const [liste, setListe] = useState<Liste | undefined>(start);
  const [team, setTeam] = useState<readonly Person[]>(startTeam ?? []);
  const [filter, setFilter] = useState<"" | Status>("");
  const [titel, setTitel] = useState("");
  const [beschreibung, setBeschreibung] = useState("");
  const [offen, setOffen] = useState<string | null>(null);
  const [verlauf, setVerlauf] = useState<Readonly<Record<string, readonly VerlaufEintrag[]>>>({});
  const [umId, setUmId] = useState<string | null>(null);
  const [umPerson, setUmPerson] = useState("");
  const [kat, setKat] = useState("");

  const laden = (f: "" | Status) => api<Liste>(`/api/auftraege${f ? `?status=${f}` : ""}`).then(setListe, (e: unknown) => zeigeToast(fehlerText(e, "Laden fehlgeschlagen"), { art: "fehler" }));
  useEffect(() => {
    if (start !== undefined) return;
    void laden(filter);
    // Das Team braucht das Recht auftraege.regeln; ohne bleibt die Auswahl beim Umhängen leer.
    api<TeamDaten>("/api/auftraege/team").then((t) => setTeam(t.personen), () => {});
  }, [api, start, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  async function anlegen(e: FormEvent) {
    e.preventDefault();
    try {
      await api("/api/auftraege", { methode: "POST", body: { titel: titel.trim(), ...(beschreibung ? { beschreibung } : {}) } });
      setTitel(""); setBeschreibung("");
      zeigeToast("Auftrag angelegt, die Einstufung läuft", { art: "erfolg" });
      await laden(filter);
    } catch (x) { zeigeToast(fehlerText(x, "Anlegen fehlgeschlagen"), { art: "fehler" }); }
  }
  async function aufklappen(id: string) {
    setOffen(offen === id ? null : id);
    if (verlauf[id]) return;
    try { const v = await api<{ verlauf: VerlaufEintrag[] }>(`/api/auftraege/${encodeURIComponent(id)}/verlauf`); setVerlauf((x) => ({ ...x, [id]: v.verlauf })); }
    catch (x) { zeigeToast(fehlerText(x, "Verlauf laden fehlgeschlagen"), { art: "fehler" }); }
  }
  async function haengeUm(grund: string) {
    const id = umId;
    setUmId(null);
    if (!id || !umPerson) return;
    try { await umhaengen(api, id, umPerson, grund); setVerlauf(({ [id]: _w, ...rest }) => rest); zeigeToast("Umgehängt", { art: "erfolg" }); await laden(filter); }
    catch (x) { zeigeToast(fehlerText(x, "Umhängen fehlgeschlagen"), { art: "fehler" }); }
  }
  async function setzeKategorie(id: string) {
    if (!kat.trim()) return;
    try { await kategorieSetzen(api, id, kat); setKat(""); zeigeToast("Kategorie gesetzt", { art: "erfolg" }); await laden(filter); }
    catch (x) { zeigeToast(fehlerText(x, "Kategorie setzen fehlgeschlagen"), { art: "fehler" }); }
  }

  if (liste === undefined) return <p className="auftraege-hinweis" aria-busy="true">Lädt …</p>;
  return (
    <div className="auftraege-seite">
      <Card>
        <h1>Aufträge</h1>
        <form onSubmit={(e) => void anlegen(e)}>
          <Input label="Neuer Auftrag" value={titel} maxLength={200} required onChange={(e) => setTitel(e.target.value)} />
          <div className="mylib-feld">
            <label htmlFor="auftraege-beschreibung">Beschreibung</label>
            <textarea id="auftraege-beschreibung" rows={3} maxLength={19000} value={beschreibung} onChange={(e) => setBeschreibung(e.target.value)} />
          </div>
          <Button type="submit" disabled={!titel.trim()}>Anlegen</Button>
        </form>
      </Card>
      <div className="auftraege-filter mylib-feld">
        <label>Status
          <select value={filter} onChange={(e) => setFilter(e.target.value as "" | Status)}>
            <option value="">Alle</option>
            {(Object.keys(STATUS_TEXT) as Status[]).map((s) => <option key={s} value={s}>{STATUS_TEXT[s]}</option>)}
          </select>
        </label>
      </div>
      {liste.auftraege.length === 0 && <p className="auftraege-hinweis">Keine Aufträge.</p>}
      <ul className="auftraege-liste">
        {liste.auftraege.map((a) => (
          <li key={a.id} className={nichtZuweisbar(a) ? "auftraege-engpass" : undefined}>
            <Card>
              <h2>{a.titel}</h2>
              <p className="auftraege-hinweis">{STATUS_TEXT[a.status]}{a.kategorie ? ` · ${a.kategorie}` : " · ohne Kategorie"}</p>
              {nichtZuweisbar(a) && <p role="alert" className="auftraege-warnung">Niemand erfüllt alle Regeln. Der Auftrag ist nicht zuweisbar.</p>}
              {a.status === "offen" && a.kategorie === null && <p role="alert" className="auftraege-warnung">Nicht eingestuft. Bitte Kategorie setzen.</p>}
              {a.zuweisung && <p className="auftraege-grund"><strong>{a.zuweisung.name ?? "gelöscht"}</strong> ({REGEL_TEXT[a.zuweisung.regel] ?? a.zuweisung.regel}): {a.zuweisung.grund}</p>}
              <div className="auftraege-knoepfe">
                <Button variante="leise" onClick={() => void aufklappen(a.id)}>{offen === a.id ? "Verlauf zuklappen" : "Verlauf"}</Button>
                {(a.status === "zugewiesen" || a.status === "offen") && <Button variante="sekundaer" onClick={() => { setUmId(a.id); setUmPerson(""); }}>Umhängen</Button>}
              </div>
              {offen === a.id && <Verlauf eintraege={verlauf[a.id] ?? []} />}
              {(a.status === "neu" || a.status === "offen" || a.status === "zugewiesen") && offen === a.id && (
                <div className="auftraege-knoepfe">
                  <Input label="Kategorie setzen" value={kat} maxLength={100} onChange={(e) => setKat(e.target.value)} />
                  <Button variante="sekundaer" disabled={!kat.trim()} onClick={() => void setzeKategorie(a.id)}>Setzen</Button>
                </div>
              )}
            </Card>
          </li>
        ))}
      </ul>
      {liste.weiter && <Button variante="sekundaer" onClick={() => void api<Liste>(`/api/auftraege?${filter ? `status=${filter}&` : ""}vor=${encodeURIComponent(liste.weiter!)}`).then((m) => setListe({ auftraege: [...liste.auftraege, ...m.auftraege], weiter: m.weiter }))}>Weitere laden</Button>}
      <GrundDialog
        offen={umId !== null} titel="Auftrag umhängen" beiSchliessen={() => setUmId(null)} beiSenden={(g) => void haengeUm(g)} gesperrt={!umPerson}
        davor={(
          <div className="mylib-feld">
            <label htmlFor="auftraege-person">Neue Person</label>
            <select id="auftraege-person" value={umPerson} onChange={(e) => setUmPerson(e.target.value)}>
              <option value="">Person wählen</option>
              {team.filter((p) => p.aktiv).map((p) => <option key={p.person} value={p.person}>{p.name}</option>)}
            </select>
          </div>
        )}
      />
    </div>
  );
}

export function RegelnSeite({ api = erstelleApi(), start }: { api?: Api; start?: TeamDaten }) {
  const [d, setD] = useState<TeamDaten | undefined>(start);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [qual, setQual] = useState("");
  const [aktiv, setAktiv] = useState(true);

  const laden = () => api<TeamDaten>("/api/auftraege/team").then(setD, (e: unknown) => zeigeToast(fehlerText(e, "Laden fehlgeschlagen"), { art: "fehler" }));
  useEffect(() => { if (start === undefined) void laden(); }, [api, start]); // eslint-disable-line react-hooks/exhaustive-deps

  async function speichern(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`/api/auftraege/team/${encodeURIComponent(id.trim())}`, { methode: "PUT", body: { name: name.trim(), aktiv, qualifikationen: qualifikationenAus(qual) } });
      setId(""); setName(""); setQual(""); setAktiv(true);
      zeigeToast("Gespeichert", { art: "erfolg" });
      await laden();
    } catch (x) { zeigeToast(fehlerText(x, "Speichern fehlgeschlagen"), { art: "fehler" }); }
  }
  async function entfernen(person: string) {
    try { await api(`/api/auftraege/team/${encodeURIComponent(person)}`, { methode: "DELETE" }); zeigeToast("Entfernt, offene Aufträge werden neu verteilt", { art: "erfolg" }); await laden(); }
    catch (x) { zeigeToast(fehlerText(x, "Entfernen fehlgeschlagen"), { art: "fehler" }); }
  }
  const bearbeiten = (p: Person) => { setId(p.person); setName(p.name); setQual(p.qualifikationen.join(" ")); setAktiv(p.aktiv); };

  if (d === undefined) return <p className="auftraege-hinweis" aria-busy="true">Lädt …</p>;
  return (
    <div className="auftraege-seite">
      <Card>
        <h1>Regeln</h1>
        <p>Reihenfolge: {d.reihenfolge.map((r) => REGEL_TEXT[r] ?? r).join(" → ")}</p>
        <h2>Anforderungen je Kategorie</h2>
        {Object.keys(d.anforderungen).length === 0
          ? <p className="auftraege-hinweis">Keine Anforderungen: jede Kategorie darf an alle.</p>
          : <ul>{Object.entries(d.anforderungen).map(([k, q]) => <li key={k}><strong>{k}</strong>: {q.join(", ") || "–"}</li>)}</ul>}
        <p className="auftraege-hinweis">Reihenfolge und Anforderungen ändert der Owner unter <a href="/admin/kernel/einstellungen">Einstellungen</a>.</p>
      </Card>
      <Card>
        <h2>Team</h2>
        <table className="auftraege-tabelle">
          <thead><tr><th>Name</th><th>Qualifikationen</th><th>Aktiv</th><th /></tr></thead>
          <tbody>
            {d.personen.map((p) => (
              <tr key={p.person}>
                <td>{p.name}</td><td>{p.qualifikationen.join(", ") || "–"}</td><td>{p.aktiv ? "ja" : "nein"}</td>
                <td className="auftraege-knoepfe">
                  <Button variante="sekundaer" onClick={() => bearbeiten(p)}>Bearbeiten</Button>
                  <Button variante="leise" onClick={() => void entfernen(p.person)}>Entfernen</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {d.personen.length === 0 && <p className="auftraege-hinweis">Noch niemand im Team.</p>}
        <form onSubmit={(e) => void speichern(e)}>
          <Input label="Konto-ID" value={id} required onChange={(e) => setId(e.target.value)} />
          <Input label="Name" value={name} maxLength={100} required onChange={(e) => setName(e.target.value)} />
          <Input label="Qualifikationen" hinweis="Getrennt durch Leerzeichen oder Komma, kleingeschrieben" value={qual} onChange={(e) => setQual(e.target.value)} />
          <label><input type="checkbox" checked={aktiv} onChange={(e) => setAktiv(e.target.checked)} /> Bekommt Aufträge</label>
          <Button type="submit" disabled={!id.trim() || !name.trim()}>Speichern</Button>
        </form>
      </Card>
    </div>
  );
}

export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/auftraege", titel: "Aufträge", recht: "auftraege.verwalten", ansicht: () => <AuftraegeSeite /> },
  { pfad: "/admin/auftraege/regeln", titel: "Regeln", recht: "auftraege.regeln", ansicht: () => <RegelnSeite /> },
];
