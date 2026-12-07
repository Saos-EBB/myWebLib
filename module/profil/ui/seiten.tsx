import { ApiFehler, Button, Card, Input, erstelleApi, type Api, type SeiteDef, type SeitenProps } from "@mylib/web";
import { useEffect, useState, type FormEvent } from "react";

/**
 * Seiten des Moduls profil (Handoff module/profil, Schritt 2). CSS: module/profil/css/profil.css, nur Tokens.
 * `api` und `start` sind für Tests und Vorschau: mit `start` lädt die Seite nichts nach.
 */

export type Sichtbarkeit = "oeffentlich" | "angemeldet" | "privat";
export interface Profil {
  readonly id: string;
  readonly anzeigename: string;
  readonly bild: { readonly id: string; readonly varianten: Readonly<Record<string, string>> } | null;
  readonly felder: Readonly<Record<string, string>>;
  readonly sichtbarkeit: Sichtbarkeit;
}

const SICHTBARKEIT: Record<Sichtbarkeit, string> = { oeffentlich: "Alle", angemeldet: "Nur Angemeldete", privat: "Nur ich" };

/** Feldname → Anzeige: `ueber_mich` → „Ueber mich“. Mandanten mit eigenen Feldern brauchen keine Übersetzung im Code. */
export const feldTitel = (f: string) => (f.charAt(0).toUpperCase() + f.slice(1)).replaceAll("_", " ");

/** Kleinste sinnvolle Variante fürs Profil: `klein`, sonst die erste. */
export function bildUrl(p: Pick<Profil, "bild">): string | null {
  if (!p.bild) return null;
  return p.bild.varianten.klein ?? Object.values(p.bild.varianten)[0] ?? null;
}

export function ProfilKarte({ p }: { p: Profil }) {
  const src = bildUrl(p);
  const felder = Object.entries(p.felder).filter(([, v]) => v.trim());
  return (
    <Card className="profil-karte">
      {src && <img className="profil-bild" src={src} alt="" width={160} height={160} decoding="async" />}
      <h1>{p.anzeigename}</h1>
      {felder.length > 0 && (
        <dl>
          {felder.map(([k, v]) => <div key={k}><dt>{feldTitel(k)}</dt><dd>{v}</dd></div>)}
        </dl>
      )}
    </Card>
  );
}

export function ProfilSeite({ params, api = erstelleApi(), start }: SeitenProps & { api?: Api; start?: Profil | null }) {
  const [p, setP] = useState<Profil | null | undefined>(start);
  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    api<Profil>(`/api/profil/${encodeURIComponent(params.id ?? "")}`, { signal: ab.signal })
      .then(setP, (e: unknown) => { if (!ab.signal.aborted) setP(e instanceof ApiFehler && e.status === 404 ? null : undefined); });
    return () => ab.abort();
  }, [api, params.id, start]);
  if (p === undefined) return <p className="profil-hinweis" aria-busy="true">Lädt …</p>;
  if (p === null) return <p className="profil-hinweis">Profil nicht gefunden.</p>;
  return <ProfilKarte p={p} />;
}

/** Bild hochladen (medien, Rohdaten als Body) und als Profilbild vormerken. Fertig ist es, wenn medien die Varianten hat. */
async function bildHochladen(api: Api, datei: File): Promise<{ wartet: boolean; profil: Profil }> {
  const r = await fetch("/api/medien", { method: "POST", body: datei, credentials: "same-origin", headers: { "content-type": datei.type || "application/octet-stream" } });
  const j = await r.json().catch(() => null) as { id?: string; fehler?: { nachricht?: string } } | null;
  if (!r.ok || !j?.id) throw new Error(j?.fehler?.nachricht ?? `Hochladen fehlgeschlagen (${r.status})`);
  return api("/api/profil/bild", { methode: "PUT", body: { medienId: j.id } });
}

export function BearbeitenSeite({ api = erstelleApi(), start }: Partial<SeitenProps> & { api?: Api; start?: Profil | null }) {
  const [p, setP] = useState<Profil | null | undefined>(start);
  const [name, setName] = useState(start?.anzeigename ?? "");
  const [sicht, setSicht] = useState<Sichtbarkeit>(start?.sichtbarkeit ?? "angemeldet");
  const [ueber, setUeber] = useState(start?.felder.ueber_mich ?? "");
  const [meldung, setMeldung] = useState("");
  const [fehler, setFehler] = useState("");

  useEffect(() => {
    if (start !== undefined) return;
    const ab = new AbortController();
    // Eigene ID liefert /api/kernel/ui nicht; das Profil kommt über die eigene Sitzung.
    api<{ nutzer: { id: string } }>("/api/konto/ich", { signal: ab.signal })
      .then((ich) => api<Profil>(`/api/profil/${ich.nutzer.id}`, { signal: ab.signal }))
      .then((x) => { setP(x); setName(x.anzeigename); setSicht(x.sichtbarkeit); setUeber(x.felder.ueber_mich ?? ""); },
        () => { if (!ab.signal.aborted) setP(null); });
    return () => ab.abort();
  }, [api, start]);

  async function speichern(e: FormEvent) {
    e.preventDefault();
    setFehler(""); setMeldung("");
    try {
      const x = await api<Profil>("/api/profil", { methode: "PUT", body: { anzeigename: name, sichtbarkeit: sicht, felder: { ...p?.felder, ueber_mich: ueber } } });
      setP(x); setMeldung("Gespeichert.");
    } catch (e) {
      setFehler(e instanceof ApiFehler ? e.message : "Speichern fehlgeschlagen");
    }
  }

  async function bild(datei: File | undefined) {
    if (!datei) return;
    setFehler(""); setMeldung("");
    try {
      const r = await bildHochladen(api, datei);
      setP(r.profil);
      setMeldung(r.wartet ? "Bild wird verarbeitet und erscheint gleich." : "Bild gesetzt.");
    } catch (e) {
      setFehler(e instanceof Error ? e.message : "Hochladen fehlgeschlagen");
    }
  }

  async function bildWeg() {
    setFehler(""); setMeldung("");
    try {
      setP((await api<{ profil: Profil }>("/api/profil/bild", { methode: "PUT", body: { medienId: null } })).profil);
    } catch (e) {
      setFehler(e instanceof ApiFehler ? e.message : "Fehlgeschlagen");
    }
  }

  if (p === undefined) return <p className="profil-hinweis" aria-busy="true">Lädt …</p>;
  const src = p ? bildUrl(p) : null;
  return (
    <Card className="profil-bearbeiten">
      <h1>Profil bearbeiten</h1>
      <form onSubmit={(e) => void speichern(e)}>
        <Input label="Anzeigename" value={name} required maxLength={60} onChange={(e) => setName(e.target.value)} />
        <div className="mylib-feld">
          <label htmlFor="profil-ueber">Über mich</label>
          <textarea id="profil-ueber" value={ueber} maxLength={2000} rows={5} onChange={(e) => setUeber(e.target.value)} />
        </div>
        <fieldset>
          <legend>Wer sieht mein Profil?</legend>
          {(Object.keys(SICHTBARKEIT) as Sichtbarkeit[]).map((s) => (
            <label key={s}><input type="radio" name="sichtbarkeit" value={s} checked={sicht === s} onChange={() => setSicht(s)} /> {SICHTBARKEIT[s]}</label>
          ))}
        </fieldset>
        <Button type="submit">Speichern</Button>
      </form>
      {/* Bild erst, wenn es ein Profil gibt: PUT /api/profil/bild ändert nur ein vorhandenes. */}
      {p && (
        <section className="profil-bild-bereich" aria-label="Profilbild">
          {src && <img className="profil-bild" src={src} alt="Aktuelles Profilbild" width={160} height={160} />}
          <div className="mylib-feld">
            <label htmlFor="profil-datei">Neues Bild</label>
            <input id="profil-datei" type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => void bild(e.target.files?.[0])} />
          </div>
          {p.bild && <Button variante="sekundaer" onClick={() => void bildWeg()}>Bild entfernen</Button>}
        </section>
      )}
      <p role="status" className="profil-hinweis">{meldung}</p>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
    </Card>
  );
}

export const seiten: SeiteDef[] = [
  { pfad: "/profil/bearbeiten", angemeldet: true, ansicht: BearbeitenSeite },
  { pfad: "/profil/:id", oeffentlich: true, ansicht: ProfilSeite },
];
