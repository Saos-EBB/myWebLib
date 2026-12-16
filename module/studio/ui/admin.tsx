import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { Data } from "@puckeditor/core";
import {
  ApiFehler, Button, erstelleApi, Input, ladeUi, useBlockRegistry, useRouter, useWert, zeigeToast,
  type AdminSeiteDef, type Api,
} from "@mylib/web";
import { baueConfig, ausPuck, zuPuck, type BlockTypInfo, type Hochladen } from "./felder";
import {
  FehlerListe, SeitenTabelle, StilFormular, stilBody, VersionenTabelle, VorschauAnsicht,
  type FehlerDetail, type SeiteZeile, type StilDaten, type StilWerte, type VersionZeile, type Vorschau,
} from "./ansichten";

/**
 * Admin-Seiten des Moduls studio (`ui.admin`, f02): Seitenliste, Editor (Puck), Vorschau, Versionen, Stil.
 * Nur Anzeige und Formulare: geprüft wird im Backend (Rechte, Block-Schemas über inhalte, Rahmen für Farben und Layout).
 * Das Backend ist verbindlich, die Knöpfe nach Recht sind nur Komfort.
 */

const PuckEditor = lazy(() => import("./editor.js").then((m) => ({ default: m.PuckEditor })));
const PFAD = /^[a-z0-9][a-z0-9-]{0,79}$/;

const meldung = (e: unknown) => (e instanceof ApiFehler ? e.message : e instanceof Error ? e.message : "Fehler");
const details = (e: unknown): FehlerDetail[] => (e instanceof ApiFehler && Array.isArray(e.details) ? (e.details as FehlerDetail[]) : []);

/** Lädt beim Öffnen und auf Wunsch neu. */
function useLaden<T>(laden: () => Promise<T>): { daten: T | null; fehler: string | null; neu: () => void } {
  const [daten, setDaten] = useState<T | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [zaehler, setZaehler] = useState(0);
  useEffect(() => {
    let aktiv = true;
    laden().then((d) => { if (aktiv) { setDaten(d); setFehler(null); } }, (e: unknown) => { if (aktiv) setFehler(meldung(e)); });
    return () => { aktiv = false; };
    // `laden` ist je Render neu; geladen wird nur beim Öffnen und bei `neu()`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zaehler]);
  return { daten, fehler, neu: useCallback(() => setZaehler((z) => z + 1), []) };
}

const useRechte = () => useWert(useRouter().zugang).rechte;

// ---------- Seiten ----------

export function SeitenSeite({ api = erstelleApi() }: { api?: Api }) {
  const router = useRouter();
  const [neu, setNeu] = useState("");
  const { daten, fehler } = useLaden(() => api<{ seiten: SeiteZeile[] }>("/api/studio/seiten"));
  const pfadFehler = neu !== "" && !PFAD.test(neu) ? "Nur a-z, 0-9 und -, höchstens 80 Zeichen" : undefined;
  return (
    <>
      <h1>Seiten</h1>
      {fehler && <p role="alert">{fehler}</p>}
      {daten ? <SeitenTabelle seiten={daten.seiten} /> : !fehler && <p>Lädt …</p>}
      <form className="studio-neu" onSubmit={(e) => { e.preventDefault(); if (PFAD.test(neu)) router.navigiere(`/admin/studio/seite/${neu}`); }}>
        <Input label="Neue Seite (Pfad)" value={neu} onChange={(e) => setNeu(e.target.value)} fehler={pfadFehler} maxLength={80} />
        <Button type="submit" disabled={!PFAD.test(neu)}>Anlegen</Button>
      </form>
    </>
  );
}

// ---------- Editor ----------

interface EntwurfAntwort { id: string | null; pfad: string; stand: number; quelle: string; titel: string; beschreibung: string; bloecke: { typ: string; daten: unknown }[] }
const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Upload an medien: Datei als Body, dann auf die Varianten warten. Gibt den Pfad für das Bild zurück. */
function ladeHoch(api: Api): Hochladen {
  return async (datei) => {
    const r = await fetch("/api/medien", { method: "POST", headers: { "Content-Type": datei.type }, body: datei, credentials: "same-origin" });
    if (!r.ok) throw new Error(r.status === 403 ? "Keine Berechtigung zum Hochladen" : "Das Bild wurde abgelehnt (erlaubt: JPEG, PNG, WebP)");
    const { id } = (await r.json()) as { id: string };
    for (let i = 0; i < 30; i++) {
      await warte(1000);
      const s = await api<{ status: string; varianten: Record<string, unknown> | null }>(`/api/medien/${id}`);
      if (s.status === "fehler") throw new Error("Das Bild ist beschädigt");
      if (s.status === "fertig") {
        const v = s.varianten ?? {};
        const name = "mittel" in v ? "mittel" : Object.keys(v).find((k) => k !== "original");
        if (name) return `/medien/${id}/${name}`;
      }
    }
    throw new Error("Das Bild wird noch verarbeitet. Bitte später noch einmal versuchen.");
  };
}

export function EditorSeite({ pfad, api = erstelleApi() }: { pfad: string; api?: Api }) {
  const registry = useBlockRegistry();
  const rechte = useRechte();
  const { daten: start, fehler: ladeFehler } = useLaden(async () => {
    const [typen, entwurf, ui] = await Promise.all([
      api<{ typen: BlockTypInfo[] }>("/api/studio/bloecke"),
      api<EntwurfAntwort>(`/api/studio/entwuerfe/${pfad}`),
      ladeUi(api).catch(() => null),
    ]);
    return { typen: typen.typen, entwurf, medien: ui?.module.some((m) => m.name === "medien") ?? false };
  });
  const [titel, setTitel] = useState("");
  const [beschreibung, setBeschreibung] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [unbekannt, setUnbekannt] = useState<string[]>([]);
  const [stand, setStand] = useState(0);
  const [entwurfId, setEntwurfId] = useState<string | null>(null);
  const [fehler, setFehler] = useState<FehlerDetail[]>([]);
  const [konflikt, setKonflikt] = useState(false);
  const [laeuft, setLaeuft] = useState(false);

  useEffect(() => {
    if (!start) return;
    const p = zuPuck(start.entwurf.bloecke, start.typen);
    setData(p.data); setUnbekannt(p.unbekannt);
    setTitel(start.entwurf.titel); setBeschreibung(start.entwurf.beschreibung);
    setStand(start.entwurf.stand); setEntwurfId(start.entwurf.id);
  }, [start]);

  const config = useMemo(() => (start ? baueConfig(start.typen, registry, start.medien && rechte.includes("medien.hochladen") ? ladeHoch(api) : undefined) : null), [start, registry, rechte, api]);

  const speichern = async () => {
    if (!start || !data) return;
    setLaeuft(true); setFehler([]); setKonflikt(false);
    try {
      const r = await api<{ id: string; stand: number }>(`/api/studio/entwuerfe/${pfad}`, {
        methode: "PUT", body: { titel, beschreibung, bloecke: ausPuck(data, start.typen), stand },
      });
      setStand(r.stand); setEntwurfId(r.id);
      zeigeToast("Entwurf gespeichert", { art: "erfolg" });
    } catch (e) {
      if (e instanceof ApiFehler && e.code === "konflikt") setKonflikt(true);
      else setFehler(details(e).length ? details(e) : [{ pfad: "", nachricht: meldung(e) }]);
    } finally {
      setLaeuft(false);
    }
  };

  if (ladeFehler) return <p role="alert">{ladeFehler}</p>;
  if (!start || !data || !config) return <p>Lädt …</p>;
  const feldFehler = (name: string) => fehler.find((f) => f.pfad === name)?.nachricht;
  return (
    <>
      <h1>Seite <code>{pfad}</code></h1>
      {unbekannt.length > 0 && <p role="status">Blöcke mit nicht erlaubtem Typ ({unbekannt.join(", ")}) werden nicht angezeigt und beim Speichern entfernt.</p>}
      {konflikt && <p role="alert">Der Entwurf wurde inzwischen von jemand anderem geändert. Bitte die Seite neu laden, bevor du weiterarbeitest.</p>}
      <div className="studio-kopf">
        <Input label="Titel" value={titel} onChange={(e) => setTitel(e.target.value)} fehler={feldFehler("titel")} maxLength={200} />
        <Input label="Beschreibung" value={beschreibung} onChange={(e) => setBeschreibung(e.target.value)} fehler={feldFehler("beschreibung")} maxLength={300} />
      </div>
      <FehlerListe details={fehler.filter((f) => f.pfad !== "titel" && f.pfad !== "beschreibung")} />
      <div className="studio-leiste">
        <Button disabled={laeuft || konflikt} onClick={() => void speichern()}>Entwurf speichern</Button>
        {entwurfId && <a href={`/admin/studio/vorschau/${entwurfId}`}>Vorschau</a>}
      </div>
      <Suspense fallback={<p>Editor lädt …</p>}>
        <PuckEditor config={config} data={data} beiAenderung={setData} />
      </Suspense>
    </>
  );
}

// ---------- Vorschau ----------

export function VorschauSeite({ id, api = erstelleApi() }: { id: string; api?: Api }) {
  const rechte = useRechte();
  const { daten, fehler } = useLaden(() => api<Vorschau>(`/api/studio/vorschau/${id}`));
  const [laeuft, setLaeuft] = useState(false);
  const [version, setVersion] = useState<number | null>(null);
  const [problem, setProblem] = useState<FehlerDetail[]>([]);
  const freigeben = async () => {
    setLaeuft(true); setProblem([]);
    try {
      const r = await api<{ version: number }>(`/api/studio/freigeben/${id}`, { methode: "POST" });
      setVersion(r.version);
      zeigeToast(`Freigegeben (Version ${r.version})`, { art: "erfolg" });
    } catch (e) {
      setProblem(details(e).length ? details(e) : [{ pfad: "", nachricht: meldung(e) }]);
    } finally {
      setLaeuft(false);
    }
  };
  if (fehler) return <p role="alert">{fehler}</p>;
  if (!daten) return <p>Lädt …</p>;
  return (
    <>
      {version !== null && <p role="status">Freigegeben als Version {version}. Die Seite wird gleich veröffentlicht.</p>}
      <FehlerListe details={problem} />
      <VorschauAnsicht vorschau={daten} darfFreigeben={rechte.includes("studio.freigeben")} beiFreigeben={() => void freigeben()} laeuft={laeuft} />
    </>
  );
}

// ---------- Versionen ----------

export function VersionenSeite({ pfad, api = erstelleApi() }: { pfad: string; api?: Api }) {
  const rechte = useRechte();
  const { daten, fehler, neu } = useLaden(() => api<{ versionen: VersionZeile[] }>("/api/studio/versionen", { query: { art: "seite", pfad } }));
  const [laeuft, setLaeuft] = useState(false);
  const [problem, setProblem] = useState<FehlerDetail[]>([]);
  const zurueck = async (id: number) => {
    setLaeuft(true); setProblem([]);
    try {
      const r = await api<{ version: number }>(`/api/studio/zurueck/${id}`, { methode: "POST" });
      zeigeToast(`Zurückgerollt (neue Version ${r.version})`, { art: "erfolg" });
      neu();
    } catch (e) {
      setProblem(details(e).length ? details(e) : [{ pfad: "", nachricht: meldung(e) }]);
    } finally {
      setLaeuft(false);
    }
  };
  return (
    <>
      <h1>Versionen von <code>{pfad}</code></h1>
      {fehler && <p role="alert">{fehler}</p>}
      <FehlerListe details={problem} />
      {daten && <VersionenTabelle versionen={daten.versionen} darfZurueck={rechte.includes("studio.freigeben")} beiZurueck={(id) => void zurueck(id)} laeuft={laeuft} />}
    </>
  );
}

// ---------- Stil ----------

interface StilAntwort extends StilDaten { inhalt: StilWerte }

export function StilSeite({ api = erstelleApi() }: { api?: Api }) {
  const rechte = useRechte();
  const { daten, fehler: ladeFehler, neu } = useLaden(async () => {
    const [stil, versionen] = await Promise.all([api<StilAntwort>("/api/studio/stil"), api<{ versionen: VersionZeile[] }>("/api/studio/versionen", { query: { art: "stil" } })]);
    return { stil, versionen: versionen.versionen };
  });
  const [werte, setWerte] = useState<{ hell: Record<string, string>; dunkel: Record<string, string> }>({ hell: {}, dunkel: {} });
  const [layout, setLayout] = useState("");
  const [stand, setStand] = useState(0);
  const [id, setId] = useState<string | null>(null);
  const [fehler, setFehler] = useState<FehlerDetail[]>([]);
  const [laeuft, setLaeuft] = useState(false);

  useEffect(() => {
    if (!daten) return;
    // Mit Entwurf: dessen Stand, sonst der freigegebene.
    const quelle = daten.stil.id ? daten.stil.inhalt : daten.stil.aktiv;
    setWerte({ hell: { ...quelle.hell }, dunkel: { ...quelle.dunkel } });
    setLayout(quelle.layout ?? "");
    setStand(daten.stil.stand); setId(daten.stil.id);
  }, [daten]);

  const melde = (e: unknown) => setFehler(details(e).length ? details(e) : [{ pfad: "", nachricht: meldung(e) }]);
  const speichern = async () => {
    setLaeuft(true); setFehler([]);
    try {
      const r = await api<{ id: string; stand: number }>("/api/studio/stil", { methode: "PUT", body: stilBody(werte, layout, stand) });
      setStand(r.stand); setId(r.id);
      zeigeToast("Entwurf gespeichert", { art: "erfolg" });
    } catch (e) { melde(e); } finally { setLaeuft(false); }
  };
  const freigeben = async () => {
    if (!id) return;
    setLaeuft(true); setFehler([]);
    try {
      const r = await api<{ version: number }>(`/api/studio/freigeben/${id}`, { methode: "POST" });
      zeigeToast(`Freigegeben (Version ${r.version})`, { art: "erfolg" });
      neu();
    } catch (e) { melde(e); } finally { setLaeuft(false); }
  };
  const zurueck = async (v: number) => {
    setLaeuft(true); setFehler([]);
    try {
      const r = await api<{ version: number }>(`/api/studio/zurueck/${v}`, { methode: "POST" });
      zeigeToast(`Zurückgerollt (neue Version ${r.version})`, { art: "erfolg" });
      neu();
    } catch (e) { melde(e); } finally { setLaeuft(false); }
  };

  if (ladeFehler) return <p role="alert">{ladeFehler}</p>;
  if (!daten) return <p>Lädt …</p>;
  return (
    <>
      <h1>Stil</h1>
      <StilFormular
        daten={daten.stil} werte={werte} layout={layout} fehler={fehler} laeuft={laeuft}
        beiFarbe={(look, name, wert) => setWerte((w) => {
          const neuLook = { ...w[look] };
          if (wert === null) delete neuLook[name]; else neuLook[name] = wert;
          return { ...w, [look]: neuLook };
        })}
        beiLayout={setLayout} beiSpeichern={() => void speichern()}
      />
      {id && (
        <div className="studio-leiste">
          <a href={`/admin/studio/vorschau/${id}`}>Vorschau</a>
          {rechte.includes("studio.freigeben") && <Button disabled={laeuft} onClick={() => void freigeben()}>Entwurf freigeben</Button>}
        </div>
      )}
      <h2>Verlauf</h2>
      <VersionenTabelle versionen={daten.versionen} darfZurueck={rechte.includes("studio.freigeben")} beiZurueck={(v) => void zurueck(v)} laeuft={laeuft} />
    </>
  );
}

/** Vom Router geladen: `/admin/studio/…` (Rechte wie bei den API-Routen, das Backend prüft verbindlich). */
export const admin: AdminSeiteDef[] = [
  { pfad: "/admin/studio", titel: "Seiten", recht: "studio.bearbeiten", ansicht: () => <SeitenSeite /> },
  { pfad: "/admin/studio/stil", titel: "Stil", recht: "studio.bearbeiten", ansicht: () => <StilSeite /> },
  { pfad: "/admin/studio/seite/:pfad", titel: "Editor", recht: "studio.bearbeiten", ansicht: ({ params }) => <EditorSeite key={params.pfad} pfad={params.pfad!} /> },
  { pfad: "/admin/studio/vorschau/:id", titel: "Vorschau", recht: "studio.bearbeiten", ansicht: ({ params }) => <VorschauSeite key={params.id} id={params.id!} /> },
  { pfad: "/admin/studio/versionen/:pfad", titel: "Versionen", recht: "studio.bearbeiten", ansicht: ({ params }) => <VersionenSeite key={params.pfad} pfad={params.pfad!} /> },
];
