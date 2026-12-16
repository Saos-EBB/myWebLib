import { useState, type FormEvent } from "react";
import { ApiFehler, erstelleApi, type Api } from "./api.js";
import { Button, Card, Input } from "./atome/index.js";
import { sichererZurueck } from "./router.js";
import type { SeitenProps } from "./seiten.js";

/**
 * Anmeldeseite der App (`/konto/anmelden`, der Standard-Pfad des Wächters): E-Mail und Passwort, bei aktivem zweiten Faktor
 * der Code (TOTP oder Wiederherstellungscode). Danach `weiter(sichererZurueck(zurueck))`; eine fremde Adresse im Parameter
 * `zurueck` führt zurück auf `/`. Passkeys kommen mit der Domain (rpId/origin), sobald der Betrieb sie konfiguriert hat.
 * Die Meldungen sagen nie, ob eine Adresse existiert.
 */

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
    return r.zweiterFaktor && r.ticket ? { art: "code", ticket: r.ticket } : { art: "angemeldet" };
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

/** Ziel nach der Anmeldung: nur Pfade dieser Seite, sonst die Verwaltung. */
export const zielNachAnmeldung = (suche: string): string => {
  const z = new URLSearchParams(suche).get("zurueck");
  const s = sichererZurueck(z);
  return s === "/" && !z ? "/admin" : s;
};

export function AnmeldeSeite({ api, suche, weiter, start }: Partial<SeitenProps> & { api?: Api; suche?: string; weiter?: (ziel: string) => void; start?: Schritt }) {
  const client = api ?? erstelleApi();
  const [schritt, setSchritt] = useState<Schritt>(start ?? { art: "passwort" });
  const [email, setEmail] = useState("");
  const [passwort, setPasswort] = useState("");
  const [code, setCode] = useState("");
  const [fehler, setFehler] = useState("");
  const [laeuft, setLaeuft] = useState(false);
  const fertig = () => (weiter ?? ((z: string) => location.assign(z)))(zielNachAnmeldung(suche ?? (typeof location === "undefined" ? "" : location.search)));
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
    <Card className="mylib-anmelden">
      <h1>Anmelden</h1>
      <form onSubmit={(e) => void los(e)}>
        {schritt.art === "passwort" ? (
          <>
            <Input label="E-Mail" type="email" value={email} required maxLength={254} autoComplete="username" onChange={(e) => setEmail(e.target.value)} />
            <Input label="Passwort" type="password" value={passwort} required maxLength={200} autoComplete="current-password" onChange={(e) => setPasswort(e.target.value)} />
          </>
        ) : (
          <Input label="Code aus der Authenticator-App" value={code} required maxLength={40} autoComplete="one-time-code" inputMode="numeric" onChange={(e) => setCode(e.target.value)} />
        )}
        <Button type="submit" disabled={laeuft}>{schritt.art === "passwort" ? "Anmelden" : "Bestätigen"}</Button>
        {fehler && <p role="alert" className="mylib-feld-fehler">{fehler}</p>}
      </form>
    </Card>
  );
}
