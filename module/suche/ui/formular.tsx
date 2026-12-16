import { Button, Input } from "@mylib/web";

/**
 * Suchformular: einfaches GET-Formular nach /suche, funktioniert auch ohne JavaScript.
 * Gemeinsam für den Block `suche.suchfeld` und die Seite `/suche`. CSS: module/suche/css/suche.css, nur Tokens.
 */
export function SuchFormular({ platzhalter, wert }: { platzhalter?: string; wert?: string }) {
  return (
    <form className="suche-formular" role="search" action="/suche" method="get">
      <Input label="Suche" type="search" name="q" defaultValue={wert} placeholder={platzhalter} minLength={2} maxLength={100} required autoComplete="off" />
      <Button type="submit">Suchen</Button>
    </form>
  );
}
