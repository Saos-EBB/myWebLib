import { ApiFehler, Button, Card, Input, erstelleApi, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useCallback, useEffect, useState, type FormEvent } from "react";

/**
 * Seiten des Moduls orgs (Handoff module/orgs). CSS: module/orgs/css/orgs.css, nur Tokens.
 * `api` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 */

export type Rolle = "admin" | "mitglied";
export interface OrgKurz { readonly id: string; readonly name: string; readonly beschreibung: string | null; readonly rolle: Rolle; readonly mitglieder: number; readonly betreuungen?: number }
export interface Betreuung {
  readonly id: string; readonly betreuerId: string; readonly betreuerName: string | null; readonly betreutId: string; readonly betreutName: string | null;
  readonly orgId: string | null; readonly angenommen: string | null; readonly ablauf: string | null; readonly erstellt: string;
}
export interface OrgDetail {
  readonly id: string; readonly name: string; readonly beschreibung: string | null; readonly rolle: Rolle;
  readonly mitglieder: readonly { readonly nutzerId: string; readonly anzeigename: string | null; readonly rolle: Rolle; readonly seit: string }[];
  readonly betreuungen?: readonly Betreuung[];
}
export interface OrgsStart { readonly orgs: readonly OrgKurz[]; readonly darfAnlegen: boolean }
export interface BetreuungStart { readonly alsBetreuer: readonly Betreuung[]; readonly alsBetreut: readonly Betreuung[] }

const VERWALTEN = "orgs.verwalten";
const name = (n: string | null, id: string) => n ?? `Person ${id.slice(0, 8)}`;
const meldung = (e: unknown, fallback: string) => (e instanceof ApiFehler ? e.message : fallback);

/** Lädt einmal (und nach `neu()` wieder); mit `start` nichts. `undefined` = lädt, `null` = nicht verfügbar (404). */
function useLaden<T>(start: T | null | undefined, laden: (signal: AbortSignal) => Promise<T>): [T | null | undefined, () => void] {
  const [wert, setWert] = useState<T | null | undefined>(start);
  const [stand, setStand] = useState(0);
  useEffect(() => {
    if (start !== undefined && stand === 0) return;
    const ab = new AbortController();
    laden(ab.signal).then(setWert, (e: unknown) => { if (!ab.signal.aborted) setWert(e instanceof ApiFehler && e.status === 404 ? null : undefined); });
    return () => ab.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stand, start]);
  return [wert, useCallback(() => setStand((s) => s + 1), [])];
}

export function OrgsSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: OrgsStart }) {
  const [d, neu] = useLaden<OrgsStart>(start, async (signal) => {
    const [orgs, ich] = await Promise.all([api<OrgKurz[]>("/api/orgs", { signal }), api<{ rechte: string[] }>("/api/konto/ich", { signal })]);
    return { orgs, darfAnlegen: ich.rechte.includes(VERWALTEN) };
  });
  const [n, setN] = useState("");
  const [b, setB] = useState("");
  const [fehler, setFehler] = useState("");

  async function anlegen(e: FormEvent) {
    e.preventDefault();
    setFehler("");
    try {
      await api("/api/orgs", { methode: "POST", body: { name: n, ...(b.trim() ? { beschreibung: b } : {}) } });
      setN(""); setB(""); neu();
    } catch (x) { setFehler(meldung(x, "Anlegen fehlgeschlagen")); }
  }

  if (!d) return <p className="orgs-hinweis" aria-busy="true">Lädt …</p>;
  return (
    <Card className="orgs-seite">
      <h1>Organisationen</h1>
      {d.orgs.length === 0 ? <p className="orgs-hinweis">Du bist noch in keiner Organisation.</p> : (
        <ul>{d.orgs.map((o) => <li key={o.id}><a href={`/orgs/${encodeURIComponent(o.id)}`}>{o.name}</a><span className="orgs-hinweis">{o.rolle === "admin" ? "Admin" : "Mitglied"}, {o.mitglieder} Mitglieder</span></li>)}</ul>
      )}
      <p><a href="/orgs/betreuung">Betreuung</a></p>
      {d.darfAnlegen && (
        <form onSubmit={(e) => void anlegen(e)}>
          <h2>Organisation anlegen</h2>
          <Input label="Name" value={n} required minLength={2} maxLength={100} onChange={(e) => setN(e.target.value)} />
          <Input label="Beschreibung" value={b} maxLength={2000} onChange={(e) => setB(e.target.value)} />
          <Button type="submit">Anlegen</Button>
        </form>
      )}
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </Card>
  );
}

function BetreuungsListe({ liste }: { liste: readonly Betreuung[] }) {
  return <ul>{liste.map((b) => <li key={b.id}>{name(b.betreuerName, b.betreuerId)} betreut {name(b.betreutName, b.betreutId)}{b.angenommen ? "" : " (offen)"}</li>)}</ul>;
}

export function OrgSeite({ params, api = erstelleApi(), start }: SeitenProps & { api?: Api; start?: OrgDetail | null }) {
  const [o, neu] = useLaden<OrgDetail>(start, (signal) => api<OrgDetail>(`/api/orgs/${encodeURIComponent(params.id ?? "")}`, { signal }));
  const [nutzer, setNutzer] = useState("");
  const [rolle, setRolle] = useState<Rolle>("mitglied");
  const [fehler, setFehler] = useState("");

  async function hinzu(e: FormEvent) {
    e.preventDefault();
    setFehler("");
    try {
      await api(`/api/orgs/${encodeURIComponent(params.id ?? "")}/mitglieder`, { methode: "POST", body: { nutzerId: nutzer.trim(), rolle } });
      setNutzer(""); neu();
    } catch (x) { setFehler(meldung(x, "Hinzufügen fehlgeschlagen")); }
  }
  async function weg(id: string) {
    setFehler("");
    try { await api(`/api/orgs/${encodeURIComponent(params.id ?? "")}/mitglieder/${encodeURIComponent(id)}`, { methode: "DELETE" }); neu(); }
    catch (x) { setFehler(meldung(x, "Entfernen fehlgeschlagen")); }
  }

  if (o === undefined) return <p className="orgs-hinweis" aria-busy="true">Lädt …</p>;
  if (o === null) return <p className="orgs-hinweis">Organisation nicht gefunden.</p>;
  const istAdmin = o.rolle === "admin";
  return (
    <Card className="orgs-seite">
      <h1>{o.name}</h1>
      {o.beschreibung && <p>{o.beschreibung}</p>}
      <h2>Mitglieder</h2>
      <ul>
        {o.mitglieder.map((m) => (
          <li key={m.nutzerId}>
            <span>{name(m.anzeigename, m.nutzerId)} <span className="orgs-hinweis">{m.rolle === "admin" ? "Admin" : "Mitglied"}</span></span>
            {istAdmin && <Button variante="sekundaer" onClick={() => void weg(m.nutzerId)}>Entfernen</Button>}
          </li>
        ))}
      </ul>
      {istAdmin && (
        <form onSubmit={(e) => void hinzu(e)}>
          <h2>Mitglied hinzufügen</h2>
          <Input label="Nutzer-ID (steht im Profil-Link)" value={nutzer} required onChange={(e) => setNutzer(e.target.value)} />
          <label>Rolle <select value={rolle} onChange={(e) => setRolle(e.target.value as Rolle)}><option value="mitglied">Mitglied</option><option value="admin">Admin</option></select></label>
          <Button type="submit">Hinzufügen</Button>
        </form>
      )}
      {o.betreuungen && <><h2>Betreuungen</h2>{o.betreuungen.length === 0 ? <p className="orgs-hinweis">Keine.</p> : <BetreuungsListe liste={o.betreuungen} />}</>}
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </Card>
  );
}

export function BetreuungSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: BetreuungStart | null }) {
  const [d, neu] = useLaden<BetreuungStart>(start, (signal) => api<BetreuungStart>("/api/orgs/betreuung", { signal }));
  const [nutzer, setNutzer] = useState("");
  const [org, setOrg] = useState("");
  const [ablauf, setAblauf] = useState("");
  const [fehler, setFehler] = useState("");

  async function tun(f: () => Promise<unknown>, fallback: string) {
    setFehler("");
    try { await f(); neu(); } catch (x) { setFehler(meldung(x, fallback)); }
  }
  const einladen = (e: FormEvent) => {
    e.preventDefault();
    void tun(() => api("/api/orgs/betreuung", {
      methode: "POST",
      body: { nutzerId: nutzer.trim(), ...(org.trim() ? { orgId: org.trim() } : {}), ...(ablauf ? { ablauf: new Date(ablauf).toISOString() } : {}) },
    }).then(() => { setNutzer(""); setOrg(""); setAblauf(""); }), "Einladen fehlgeschlagen");
  };

  if (d === undefined) return <p className="orgs-hinweis" aria-busy="true">Lädt …</p>;
  if (d === null) return <p className="orgs-hinweis">Betreuung ist hier nicht aktiviert.</p>;
  const beenden = (id: string) => void tun(() => api(`/api/orgs/betreuung/${encodeURIComponent(id)}`, { methode: "DELETE" }), "Beenden fehlgeschlagen");
  return (
    <Card className="orgs-seite">
      <h1>Betreuung</h1>
      <h2>Ich betreue</h2>
      {d.alsBetreuer.length === 0 ? <p className="orgs-hinweis">Niemand.</p> : (
        <ul>{d.alsBetreuer.map((b) => (
          <li key={b.id}><span>{name(b.betreutName, b.betreutId)}{b.angenommen ? "" : " (wartet auf Annahme)"}</span><Button variante="sekundaer" onClick={() => beenden(b.id)}>Beenden</Button></li>
        ))}</ul>
      )}
      <h2>Ich werde betreut</h2>
      {d.alsBetreut.length === 0 ? <p className="orgs-hinweis">Niemand.</p> : (
        <ul>{d.alsBetreut.map((b) => (
          <li key={b.id}>
            <span>{name(b.betreuerName, b.betreuerId)}{b.angenommen ? "" : " (Anfrage)"}</span>
            <span>
              {!b.angenommen && <Button onClick={() => void tun(() => api(`/api/orgs/betreuung/${encodeURIComponent(b.id)}/annehmen`, { methode: "POST" }), "Annehmen fehlgeschlagen")}>Annehmen</Button>}
              <Button variante="sekundaer" onClick={() => beenden(b.id)}>Beenden</Button>
            </span>
          </li>
        ))}</ul>
      )}
      <form onSubmit={einladen}>
        <h2>Betreuung anbieten</h2>
        <Input label="Nutzer-ID der betreuten Person" value={nutzer} required onChange={(e) => setNutzer(e.target.value)} />
        <Input label="Organisation (ID, optional)" value={org} onChange={(e) => setOrg(e.target.value)} />
        <Input label="Läuft ab (optional)" type="datetime-local" value={ablauf} onChange={(e) => setAblauf(e.target.value)} />
        <Button type="submit">Einladen</Button>
      </form>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </Card>
  );
}

// Feste Pfade vor `:id`.
export const seiten: SeiteDef[] = [
  { pfad: "/orgs", angemeldet: true, ansicht: OrgsSeite },
  { pfad: "/orgs/betreuung", angemeldet: true, ansicht: BetreuungSeite },
  { pfad: "/orgs/:id", angemeldet: true, ansicht: OrgSeite },
];
