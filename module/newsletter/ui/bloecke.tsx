import { ApiFehler, Button, Input, erstelleApi, holeAltcha, type Api, type BlockDef } from "@mylib/web";
import { useState, type FormEvent } from "react";

/**
 * Block `newsletter.anmelden` (u01 Schritt 5): Eingabe der E-Mail-Adresse mit Altcha. Die Bestätigung läuft über den Link in der
 * Mail (Server-Seite `/api/newsletter/bestaetigen/:token`, Double-Opt-in). Die Antwort ist für neu, wartend und schon bestätigt dieselbe.
 * Die App hängt den Block ans Ende der Startseite, wenn das Modul aktiv ist. Herkunft: Zuschnitt des S2-Newsletters (skeletons/s2-product/web).
 * CSS: css/newsletter.css, nur Tokens.
 */

export type Ergebnis = { readonly art: "ok" } | { readonly art: "fehler"; readonly text: string };

export function fehlerText(e: unknown): string {
  if (e instanceof ApiFehler) {
    if (e.status === 429) return "Zu viele Versuche. Bitte warte kurz.";
    if (e.status === 400 && e.code === "ungueltig") return "Bitte prüfe die E-Mail-Adresse.";
    if (e.status === 400) return "Die Sicherheitsprüfung hat nicht geklappt. Bitte versuche es noch einmal.";
  }
  return "Das hat nicht geklappt. Bitte versuche es später noch einmal.";
}

export async function anmelden(api: Api, email: string, altcha: () => Promise<string> = () => holeAltcha()): Promise<Ergebnis> {
  try {
    const nutzlast = await altcha();
    await api("/api/newsletter/anmelden", { methode: "POST", body: { email: email.trim() }, headers: { "X-Altcha": nutzlast } });
    return { art: "ok" };
  } catch (e) {
    return { art: "fehler", text: fehlerText(e) };
  }
}

export function Anmelden({ api, altcha }: { api?: Api; altcha?: () => Promise<string> }) {
  const client = api ?? erstelleApi();
  const [email, setEmail] = useState("");
  const [ergebnis, setErgebnis] = useState<Ergebnis | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  async function los(e: FormEvent) {
    e.preventDefault();
    setLaeuft(true);
    const r = await anmelden(client, email, altcha);
    setLaeuft(false);
    setErgebnis(r);
    if (r.art === "ok") setEmail("");
  }
  return (
    <section className="newsletter-anmelden" id="newsletter">
      <h2>Newsletter</h2>
      {ergebnis?.art === "ok" ? <p role="status">Fast geschafft: Wir haben dir eine Mail geschickt. Mit dem Link darin bestätigst du die Anmeldung.</p> : (
        <form onSubmit={(e) => void los(e)}>
          <Input label="E-Mail" type="email" value={email} required maxLength={320} autoComplete="email" onChange={(e) => setEmail(e.target.value)} />
          <Button type="submit" disabled={laeuft}>{laeuft ? "Wird geprüft …" : "Anmelden"}</Button>
          <p className="newsletter-hinweis">Du bekommst erst eine Bestätigungsmail. Abmelden geht mit jeder Ausgabe.</p>
          {ergebnis?.art === "fehler" && <p role="alert" className="mylib-feld-fehler">{ergebnis.text}</p>}
        </form>
      )}
    </section>
  );
}

export const bloecke: BlockDef[] = [{ typ: "newsletter.anmelden", titel: "Newsletter-Anmeldung", ansicht: () => <Anmelden /> }];
