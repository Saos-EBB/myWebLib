import { ApiFehler, Button, Input, erstelleApi, holeAltcha, type Api, type BlockDef } from "@mylib/web";
import { useState, type FormEvent } from "react";

/**
 * Block `kontakt.formular` (u01 Schritt 5): Kontaktformular mit Altcha (Header X-Altcha, Löser in @mylib/web).
 * Die App hängt ihn ans Ende der Startseite, wenn das Modul aktiv ist; es gibt keine Daten dazu in `inhalte`.
 * Herkunft: Zuschnitt des S2-Kontaktformulars (skeletons/s2-product/web), eigener Code. CSS: css/kontakt.css, nur Tokens.
 */

export interface FormularDaten { readonly name: string; readonly email: string; readonly telefon: string; readonly nachricht: string }
const LEER: FormularDaten = { name: "", email: "", telefon: "", nachricht: "" };

export type Ergebnis = { readonly art: "ok" } | { readonly art: "fehler"; readonly text: string };

/** Body wie ihn `POST /api/kontakt` erwartet: leeres Telefon fällt weg. */
export const kontaktBody = (d: FormularDaten) => ({ name: d.name.trim(), email: d.email.trim(), ...(d.telefon.trim() ? { telefon: d.telefon.trim() } : {}), nachricht: d.nachricht.trim() });

export function fehlerText(e: unknown): string {
  if (e instanceof ApiFehler) {
    if (e.status === 429) return "Zu viele Nachrichten in kurzer Zeit. Bitte versuche es später noch einmal.";
    if (e.status === 400 && e.code === "ungueltig") return "Bitte prüfe deine Angaben.";
    if (e.status === 400) return "Die Sicherheitsprüfung hat nicht geklappt. Bitte versuche es noch einmal.";
  }
  return "Das hat nicht geklappt. Bitte versuche es später noch einmal.";
}

/** Sendet das Formular: erst die Aufgabe lösen, dann mit `X-Altcha` abschicken. */
export async function sende(api: Api, d: FormularDaten, altcha: () => Promise<string> = () => holeAltcha()): Promise<Ergebnis> {
  try {
    const nutzlast = await altcha();
    await api("/api/kontakt", { methode: "POST", body: kontaktBody(d), headers: { "X-Altcha": nutzlast } });
    return { art: "ok" };
  } catch (e) {
    return { art: "fehler", text: fehlerText(e) };
  }
}

export function KontaktFormular({ api, altcha, daten }: { api?: Api; altcha?: () => Promise<string>; daten?: { titel?: string; platzhalter?: string; knopf?: string } }) {
  const client = api ?? erstelleApi();
  const [d, setD] = useState<FormularDaten>(LEER);
  const [ergebnis, setErgebnis] = useState<Ergebnis | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  const feld = (k: keyof FormularDaten) => (e: { target: { value: string } }) => setD((alt) => ({ ...alt, [k]: e.target.value }));
  async function los(e: FormEvent) {
    e.preventDefault();
    setLaeuft(true);
    const r = await sende(client, d, altcha);
    setLaeuft(false);
    setErgebnis(r);
    if (r.art === "ok") setD(LEER);
  }
  return (
    <section className="kontakt-formular" id="kontakt">
      <h2>{daten?.titel ?? "Schreib uns"}</h2>
      {ergebnis?.art === "ok" ? <p role="status">Danke, deine Nachricht ist angekommen. Wir melden uns.</p> : (
        <form onSubmit={(e) => void los(e)}>
          <Input label="Name" value={d.name} required maxLength={200} autoComplete="name" onChange={feld("name")} />
          <Input label="E-Mail" type="email" value={d.email} required maxLength={320} autoComplete="email" onChange={feld("email")} />
          <Input label="Telefon (optional)" value={d.telefon} maxLength={50} autoComplete="tel" onChange={feld("telefon")} />
          <div className="mylib-feld">
            <label htmlFor="kontakt-nachricht">Nachricht</label>
            <textarea id="kontakt-nachricht" value={d.nachricht} required maxLength={5000} rows={6} placeholder={daten?.platzhalter} onChange={feld("nachricht")} />
          </div>
          <Button type="submit" disabled={laeuft}>{laeuft ? "Wird geprüft …" : (daten?.knopf ?? "Senden")}</Button>
          {ergebnis?.art === "fehler" && <p role="alert" className="mylib-feld-fehler">{ergebnis.text}</p>}
        </form>
      )}
    </section>
  );
}

export const bloecke: BlockDef[] = [{ typ: "kontakt.formular", titel: "Kontaktformular", ansicht: ({ daten }) => <KontaktFormular daten={daten as { titel?: string; platzhalter?: string; knopf?: string }} /> }];
