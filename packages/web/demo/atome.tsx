// Alle Atome auf einer Seite: für den Paletten-Test im E2E (zwei Mandanten, hell und dunkel).
import { useState } from "react";
import { Button, Card, Dialog, Input, zeigeToast } from "@mylib/web";

export function AtomSeite() {
  const [offen, setOffen] = useState(false);
  return (
    <section style={{ padding: "var(--s4)", display: "grid", gap: "var(--s4)" }}>
      <h1>Atome</h1>
      <div style={{ display: "flex", gap: "var(--s3)" }}>
        <Button variante="primaer">Primär</Button>
        <Button variante="sekundaer">Sekundär</Button>
        <Button variante="leise">Leise</Button>
      </div>
      <Card><Input label="E-Mail" hinweis="Nur für die Bestätigung." fehler="Bitte ausfüllen." /></Card>
      <div style={{ display: "flex", gap: "var(--s3)" }}>
        <Button onClick={() => setOffen(true)}>Dialog öffnen</Button>
        <Button variante="sekundaer" onClick={() => zeigeToast("Gespeichert", { art: "erfolg", dauerMs: 1500 })}>Toast</Button>
      </div>
      <Dialog offen={offen} beiSchliessen={() => setOffen(false)} titel="Wirklich löschen?">
        <p>Das lässt sich nicht rückgängig machen.</p>
        <Button variante="sekundaer" onClick={() => setOffen(false)}>Abbrechen</Button>
      </Dialog>
    </section>
  );
}
