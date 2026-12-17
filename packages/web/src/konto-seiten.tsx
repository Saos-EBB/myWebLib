import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ApiFehler, erstelleApi, ladeUi, type Api } from "./api.js";
import { Button, Card, Input, zeigeToast } from "./atome/index.js";
import { sichererZurueck } from "./router.js";
import type { AdminSeiteDef, SeiteDef } from "./seiten.js";

/**
 * Feste Konto-Seiten der App (wie `kernelAdmin`, kein Modul-UI): Anmelden (mit zweitem Faktor), Registrieren,
 * Abmelden, „Meine Daten“ (k06: Export, Löschen, Einwilligungen) und Admin für Nutzer und Rollen.
 * Nur Anzeige und Formular: geprüft wird im Kernel (Rechte, Passwort, Drossel). CSS: css/konto.css, nur Tokens.
 */

const meldung = (e: unknown, fallback = "Das hat nicht geklappt") => (e instanceof ApiFehler ? e.message : fallback);
/** Nach Anmeldung/Abmeldung neu laden, damit `/api/kernel/ui` (Rechte, Navigation) frisch ist. */
const gehe = (ziel: string) => { window.location.assign(ziel); };

type Weiter = (ziel: string) => void;

// ---------- Anmelden ----------
// Die eine Anmeldeseite aller Auslieferungen (U-app; vereint die Seite aus U-s2 `konto.tsx` und die aus U-s4): E-Mail und Passwort,
// bei aktivem zweiten Faktor der Code (TOTP oder Wiederherstellungscode). Die Meldungen sagen nie, ob eine Adresse existiert.
// Passkeys kommen mit der Domain (rpId/origin), sobald der Betrieb sie konfiguriert hat.

export type Schritt = { readonly art: "passwort" } | { readonly art: "code"; readonly ticket: string };
export type Ergebnis = { readonly art: "angemeldet" } | { readonly art: "code"; readonly ticket: string } | { readonly art: "fehler"; readonly text: string };

const FALSCH = "E-Mail oder Passwort stimmen nicht.";

export function fehlerText(e: unknown): string {
  if (e instanceof ApiFehler) {
    if (e.status === 429) return "Zu viele Versuche. Bitte warte kurz.";
    if (e.status === 401) return FALSCH;
  }
  return "Das hat nicht geklappt. Bitte versuche es später noch einmal.";
}

export async function meldeAn(api: Api, email: string, passwort: string): Promise<Ergebnis> {
  try {
    const r = await api<{ zweiterFaktor?: boolean; ticket?: string }>("/api/konto/anmelden", { methode: "POST", body: { email: email.trim(), passwort } });
    return r?.zweiterFaktor && r.ticket ? { art: "code", ticket: r.ticket } : { art: "angemeldet" };
  } catch (e) {
    return { art: "fehler", text: fehlerText(e) };
  }
}

export async function pruefeCode(api: Api, ticket: string, code: string): Promise<Ergebnis> {
  try {
    await api("/api/konto/anmelden/zweiter-faktor", { methode: "POST", body: { ticket, code: code.trim() } });
    return { art: "angemeldet" };
  } catch (e) {
    return { art: "fehler", text: e instanceof ApiFehler && e.status === 401 ? "Der Code stimmt nicht oder ist abgelaufen." : fehlerText(e) };
  }
}

/** Ziel nach der Anmeldung: nur Pfade dieser Seite, ohne Angabe `standard` (die Verwaltung). */
export const zielNachAnmeldung = (suche: string, standard = "/admin"): string => {
  const z = new URLSearchParams(suche).get("zurueck");
  const s = sichererZurueck(z);
  return s === "/" && !z ? standard : s;
};

export interface AnmeldenProps {
  readonly api?: Api;
  /** Query-String der Seite (`?zurueck=…`); Standard: die aktuelle Adresse. */
  readonly suche?: string;
  readonly weiter?: Weiter;
  readonly start?: Schritt;
  /** Kurzform von `start={{ art: "code", ticket }}`. */
  readonly ticket?: string;
  /** Link „Registrieren“ nur bei offener Registrierung (`/api/kernel/ui`); Standard: ja. */
  readonly registrierung?: boolean;
  /** Ziel ohne `zurueck`; Standard `/admin` (Kunden mit Seiten), eine App ohne Startseite nimmt `/`. */
  readonly standardZiel?: string;
}

export function AnmeldenSeite({ api, suche, weiter = gehe, start, ticket, registrierung = true, standardZiel }: AnmeldenProps) {
  const client = useMemo(() => api ?? erstelleApi(), [api]);
  const [schritt, setSchritt] = useState<Schritt>(start ?? (ticket ? { art: "code", ticket } : { art: "passwort" }));
  const [email, setEmail] = useState("");
  const [passwort, setPasswort] = useState("");
  const [code, setCode] = useState("");
  const [fehler, setFehler] = useState("");
  const [laeuft, setLaeuft] = useState(false);
  const fertig = () => weiter(zielNachAnmeldung(suche ?? (typeof window === "undefined" ? "" : window.location.search), standardZiel));
  async function los(e: FormEvent) {
    e.preventDefault();
    setLaeuft(true); setFehler("");
    const r = schritt.art === "passwort" ? await meldeAn(client, email, passwort) : await pruefeCode(client, schritt.ticket, code);
    setLaeuft(false);
    if (r.art === "angemeldet") fertig();
    else if (r.art === "code") setSchritt({ art: "code", ticket: r.ticket });
    else setFehler(r.text);
  }
  return (
    <form className="konto-form" onSubmit={(e) => void los(e)} aria-labelledby="konto-anmelden-titel">
      <h1 id="konto-anmelden-titel">Anmelden</h1>
      {schritt.art === "passwort" ? (
        <>
          <Input label="E-Mail" type="email" autoComplete="username" value={email} required maxLength={254} onChange={(e) => setEmail(e.target.value)} />
          <Input label="Passwort" type="password" autoComplete="current-password" value={passwort} required maxLength={200} onChange={(e) => setPasswort(e.target.value)} />
        </>
      ) : (
        <Input label="Code aus der Authenticator-App oder Backup-Code" autoComplete="one-time-code" inputMode="numeric" value={code} required maxLength={40} onChange={(e) => setCode(e.target.value)} />
      )}
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      <Button type="submit" disabled={laeuft}>{schritt.art === "passwort" ? "Anmelden" : "Bestätigen"}</Button>
      {schritt.art === "passwort" && registrierung && <p><a href="/konto/registrieren">Noch kein Konto? Registrieren</a></p>}
    </form>
  );
}

// ---------- Registrieren ----------

/** Zeigt das Formular nur bei offener Registrierung (`registrierung` aus `/api/kernel/ui`); sonst ein Hinweis. */
export function RegistrierenSeite({ api = erstelleApi(), registrierung }: { api?: Api; registrierung?: boolean }) {
  const [offen, setOffen] = useState<boolean | undefined>(registrierung);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [passwort, setPasswort] = useState("");
  const [fertig, setFertig] = useState<string | undefined>();
  const [fehler, setFehler] = useState<string | undefined>();
  useEffect(() => {
    if (registrierung !== undefined) return;
    void ladeUi(api).then((u) => setOffen(u.registrierung === true), () => setOffen(false));
  }, [api, registrierung]);
  async function senden(e: FormEvent) {
    e.preventDefault();
    setFehler(undefined);
    try {
      const r = await api<{ nachricht: string }>("/api/konto/registrieren", { methode: "POST", body: { email, passwort, name } });
      setFertig(r?.nachricht ?? "Konto angelegt.");
    } catch (x) {
      setFehler(meldung(x));
    }
  }
  if (offen === undefined) return <p>Lädt …</p>;
  if (!offen) return <section className="konto-form"><h1>Registrieren</h1><p>Hier kann man sich nicht selbst registrieren.</p><p><a href="/konto/anmelden">Zur Anmeldung</a></p></section>;
  if (fertig) return <section className="konto-form"><h1>Registrieren</h1><p role="status">{fertig}</p><p><a href="/konto/anmelden">Jetzt anmelden</a></p></section>;
  return (
    <form className="konto-form" onSubmit={(e) => void senden(e)} aria-labelledby="konto-reg-titel">
      <h1 id="konto-reg-titel">Registrieren</h1>
      <Input label="Name" autoComplete="nickname" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      <Input label="E-Mail" type="email" autoComplete="email" value={email} required onChange={(e) => setEmail(e.target.value)} />
      <Input label="Passwort" type="password" autoComplete="new-password" hinweis="Mindestens 12 Zeichen" minLength={12} value={passwort} required onChange={(e) => setPasswort(e.target.value)} />
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      <Button type="submit">Konto anlegen</Button>
    </form>
  );
}

// ---------- Abmelden ----------

export function AbmeldenSeite({ api = erstelleApi(), weiter = gehe }: { api?: Api; weiter?: Weiter }) {
  useEffect(() => { void api("/api/konto/abmelden", { methode: "POST" }).catch(() => {}).finally(() => weiter("/")); }, [api, weiter]);
  return <p>Abmelden …</p>;
}

// ---------- Meine Daten (k06) ----------

export interface ExportEintrag { readonly id: string; readonly status: "wartet" | "fertig" | "fehler" | string; readonly erstellt: string; readonly fertig: string | null; readonly ablauf: string | null }
export interface EinwilligungEintrag { readonly zweck: string; readonly version: string; readonly erteilt: boolean; readonly zeit: string }
const datum = (s: string | null) => (s ? new Date(s).toLocaleString("de-AT") : "–");

export function DatenSeite({ api = erstelleApi(), exporte: e0, einwilligungen: w0, weiter = gehe }: { api?: Api; exporte?: readonly ExportEintrag[]; einwilligungen?: readonly EinwilligungEintrag[]; weiter?: Weiter }) {
  const [exporte, setExporte] = useState<readonly ExportEintrag[]>(e0 ?? []);
  const [einw, setEinw] = useState<readonly EinwilligungEintrag[]>(w0 ?? []);
  const [passwort, setPasswort] = useState("");
  const [bestaetigt, setBestaetigt] = useState(false);
  const [fehler, setFehler] = useState<string | undefined>();
  const laden = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([api<ExportEintrag[]>("/api/dsgvo/export"), api<EinwilligungEintrag[]>("/api/dsgvo/einwilligungen")]);
      setExporte(a); setEinw(b);
    } catch (x) { setFehler(meldung(x)); }
  }, [api]);
  useEffect(() => { if (!e0) void laden(); }, [e0, laden]);
  async function exportAnfordern() {
    try { await api("/api/dsgvo/export", { methode: "POST" }); zeigeToast("Export angefordert. Er erscheint gleich in der Liste."); await laden(); }
    catch (x) { zeigeToast(meldung(x), { art: "fehler" }); }
  }
  async function loeschen(e: FormEvent) {
    e.preventDefault();
    setFehler(undefined);
    try {
      await api("/api/dsgvo/loeschen", { methode: "POST", body: { bestaetigen: true, ...(passwort ? { passwort } : {}) } });
      zeigeToast("Löschung beauftragt. Du wirst abgemeldet.");
      weiter("/");
    } catch (x) { setFehler(meldung(x)); }
  }
  return (
    <div className="konto-daten">
      <h1>Meine Daten</h1>
      <Card>
        <h2>Auskunft (Export)</h2>
        <p>Alle Daten, die wir zu dir haben, als ZIP-Datei. Der Download bleibt 30 Tage.</p>
        <Button onClick={() => void exportAnfordern()}>Export anfordern</Button>
        {exporte.length > 0 && (
          <ul aria-label="Exporte">
            {exporte.map((x) => (
              <li key={x.id}>
                {datum(x.erstellt)}: {x.status === "fertig" ? <a href={`/api/dsgvo/export/${x.id}`} download>Herunterladen</a> : x.status === "wartet" ? "wird erstellt …" : x.status}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <h2>Einwilligungen</h2>
        {einw.length === 0 ? <p>Keine gespeichert.</p> : (
          <ul aria-label="Einwilligungen">{einw.map((x) => <li key={x.zweck}>{x.zweck} (Version {x.version}): {x.erteilt ? "erteilt" : "widerrufen"}, {datum(x.zeit)}</li>)}</ul>
        )}
      </Card>
      <Card>
        <form onSubmit={(e) => void loeschen(e)} aria-labelledby="konto-loeschen-titel">
          <h2 id="konto-loeschen-titel">Konto löschen</h2>
          <p>Löscht dein Konto und alle Daten dazu. Das lässt sich nicht rückgängig machen.</p>
          <Input label="Passwort zur Bestätigung" type="password" autoComplete="current-password" value={passwort} onChange={(e) => setPasswort(e.target.value)} />
          <label className="konto-check"><input type="checkbox" checked={bestaetigt} onChange={(e) => setBestaetigt(e.target.checked)} /> Ich will mein Konto endgültig löschen</label>
          {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
          <Button type="submit" variante="sekundaer" disabled={!bestaetigt}>Konto löschen</Button>
        </form>
      </Card>
    </div>
  );
}

// ---------- Admin: Nutzer ----------

export interface NutzerEintrag {
  readonly id: string; readonly email: string; readonly name: string; readonly erstellt: string;
  readonly gesperrt: string | null; readonly gesperrtGrund: string | null; readonly rollen: readonly string[]; readonly zweiFaktor: boolean; readonly passkeys: number;
}
export interface RolleEintrag { readonly name: string; readonly rechte: readonly string[]; readonly nutzer: number }

/** „a, b  c“ → ["a","b","c"] (Komma und Leerzeichen trennen, doppelte fallen weg). */
export const listeAusText = (t: string): string[] => [...new Set(t.split(/[\s,]+/).filter(Boolean))];

function NutzerZeile({ n, api, neuLaden }: { n: NutzerEintrag; api: Api; neuLaden: () => void }) {
  const [rollen, setRollen] = useState(n.rollen.join(", "));
  const [grund, setGrund] = useState("");
  const [fehler, setFehler] = useState<string | undefined>();
  async function tu(pfad: string, methode: "PUT" | "POST", body: unknown, ok: string) {
    setFehler(undefined);
    try { await api(`/api/konto/admin/nutzer/${n.id}/${pfad}`, { methode, body }); zeigeToast(ok); setGrund(""); neuLaden(); }
    catch (x) { setFehler(meldung(x)); }
  }
  return (
    <li className="konto-nutzer">
      <strong>{n.name || n.email}</strong> <span>{n.email}</span>
      {n.gesperrt && <span> · gesperrt{n.gesperrtGrund ? ` (${n.gesperrtGrund})` : ""}</span>}
      {n.zweiFaktor && <span> · 2FA</span>}
      <Input label={`Rollen von ${n.email}`} value={rollen} onChange={(e) => setRollen(e.target.value)} hinweis="Komma getrennt" />
      <Input label={`Grund für ${n.email}`} value={grund} maxLength={500} onChange={(e) => setGrund(e.target.value)} />
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      <div className="konto-aktionen">
        <Button variante="sekundaer" disabled={!grund.trim()} onClick={() => void tu("rollen", "PUT", { rollen: listeAusText(rollen), grund: grund.trim() }, "Rollen gespeichert")}>Rollen setzen</Button>
        {n.gesperrt
          ? <Button variante="sekundaer" disabled={!grund.trim()} onClick={() => void tu("entsperren", "POST", { grund: grund.trim() }, "Entsperrt")}>Entsperren</Button>
          : <Button variante="sekundaer" disabled={!grund.trim()} onClick={() => void tu("sperren", "POST", { grund: grund.trim() }, "Gesperrt")}>Sperren</Button>}
      </div>
    </li>
  );
}

export function NutzerAdminSeite({ api = erstelleApi(), start }: { api?: Api; start?: readonly NutzerEintrag[] }) {
  const [liste, setListe] = useState<readonly NutzerEintrag[]>(start ?? []);
  const [suche, setSuche] = useState("");
  const [fehler, setFehler] = useState<string | undefined>();
  const laden = useCallback(async (q: string) => {
    try { setListe(await api<NutzerEintrag[]>("/api/konto/admin/nutzer", { query: q.trim() ? { suche: q.trim() } : undefined })); setFehler(undefined); }
    catch (x) { setFehler(meldung(x)); }
  }, [api]);
  useEffect(() => { if (!start) void laden(""); }, [start, laden]);
  return (
    <div className="konto-admin">
      <h1>Nutzer</h1>
      <form role="search" onSubmit={(e) => { e.preventDefault(); void laden(suche); }}>
        <Input label="Suche nach Name oder E-Mail" value={suche} onChange={(e) => setSuche(e.target.value)} />
        <Button type="submit" variante="sekundaer">Suchen</Button>
      </form>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      <ul aria-label="Nutzer">{liste.map((n) => <NutzerZeile key={n.id} n={n} api={api} neuLaden={() => void laden(suche)} />)}</ul>
    </div>
  );
}

// ---------- Admin: Rollen ----------

export function RollenAdminSeite({ api = erstelleApi(), start, vergebbar: v0 }: { api?: Api; start?: readonly RolleEintrag[]; vergebbar?: readonly string[] }) {
  const [rollenListe, setListe] = useState<readonly RolleEintrag[]>(start ?? []);
  const [vergebbar, setVergebbar] = useState<readonly string[]>(v0 ?? []);
  const [name, setName] = useState("");
  const [rechte, setRechte] = useState("");
  const [fehler, setFehler] = useState<string | undefined>();
  const laden = useCallback(async () => {
    try { const r = await api<{ rollen: RolleEintrag[]; rechte: string[] }>("/api/konto/admin/rollen"); setListe(r.rollen); setVergebbar(r.rechte); setFehler(undefined); }
    catch (x) { setFehler(meldung(x)); }
  }, [api]);
  useEffect(() => { if (!start) void laden(); }, [start, laden]);
  async function speichern(e: FormEvent) {
    e.preventDefault();
    try { await api(`/api/konto/admin/rollen/${encodeURIComponent(name.trim())}`, { methode: "PUT", body: { rechte: listeAusText(rechte) } }); zeigeToast("Rolle gespeichert"); setName(""); setRechte(""); await laden(); }
    catch (x) { setFehler(meldung(x)); }
  }
  async function entfernen(r: string) {
    try { await api(`/api/konto/admin/rollen/${encodeURIComponent(r)}`, { methode: "DELETE" }); zeigeToast("Rolle gelöscht"); await laden(); }
    catch (x) { setFehler(meldung(x)); }
  }
  return (
    <div className="konto-admin">
      <h1>Rollen</h1>
      {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      <ul aria-label="Rollen">
        {rollenListe.map((r) => (
          <li key={r.name}>
            <strong>{r.name}</strong> ({r.nutzer} Nutzer): {r.rechte.join(", ") || "keine Rechte"}{" "}
            <Button variante="leise" onClick={() => { setName(r.name); setRechte(r.rechte.join(", ")); }}>Bearbeiten</Button>
            <Button variante="leise" onClick={() => void entfernen(r.name)}>Löschen</Button>
          </li>
        ))}
      </ul>
      <form onSubmit={(e) => void speichern(e)} aria-labelledby="konto-rolle-titel">
        <h2 id="konto-rolle-titel">Rolle anlegen oder ändern</h2>
        <Input label="Name" value={name} required maxLength={60} onChange={(e) => setName(e.target.value)} />
        <Input label="Rechte" value={rechte} onChange={(e) => setRechte(e.target.value)} hinweis={vergebbar.length ? `Möglich: ${vergebbar.join(", ")}` : "Komma getrennt"} />
        <Button type="submit">Speichern</Button>
      </form>
    </div>
  );
}

// ---------- Eintragung in die App ----------

const oeffentlich = (pfad: string, ansicht: SeiteDef["ansicht"]): SeiteDef => ({ pfad, oeffentlich: true, ansicht });
/** Seiten für `ladeSeiten({ eigene })`. */
export const kontoSeiten: readonly SeiteDef[] = [
  oeffentlich("/konto/anmelden", () => <AnmeldenSeite />),
  oeffentlich("/konto/registrieren", () => <RegistrierenSeite />),
  oeffentlich("/konto/abmelden", () => <AbmeldenSeite />),
  { pfad: "/konto/daten", angemeldet: true, ansicht: () => <DatenSeite /> },
];
/** Für `ladeSeiten({ festeAdmin: { konto: kontoAdmin } })`. */
export const kontoAdmin: readonly AdminSeiteDef[] = [
  { pfad: "/admin/konto/nutzer", titel: "Nutzer", recht: "konto.admin", ansicht: () => <NutzerAdminSeite /> },
  { pfad: "/admin/konto/rollen", titel: "Rollen", recht: "konto.admin", ansicht: () => <RollenAdminSeite /> },
];
