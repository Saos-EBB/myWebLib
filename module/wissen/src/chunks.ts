/**
 * Text in Chunks teilen: nach Absätzen (Leerzeile), zusammengepackt bis `groesse` Zeichen, zu lange Absätze an
 * Leerraum geteilt. Jeder Chunk ab dem zweiten beginnt mit den letzten `ueberlappung` Zeichen (an Wortgrenze) des vorigen.
 */
export function teile(text: string, groesse: number, ueberlappung: number): string[] {
  const einheiten: string[] = [];
  for (const absatz of text.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    let rest = absatz.trim();
    while (rest.length > groesse) {
      let stelle = rest.lastIndexOf(" ", groesse);
      if (stelle < groesse / 2) stelle = rest.lastIndexOf("\n", groesse);
      if (stelle < groesse / 2) stelle = groesse;
      einheiten.push(rest.slice(0, stelle).trim());
      rest = rest.slice(stelle).trim();
    }
    if (rest) einheiten.push(rest);
  }
  const inhalte: string[] = [];
  let aktuell = "";
  for (const e of einheiten) {
    if (aktuell && aktuell.length + 2 + e.length > groesse) { inhalte.push(aktuell); aktuell = e; }
    else aktuell = aktuell ? `${aktuell}\n\n${e}` : e;
  }
  if (aktuell) inhalte.push(aktuell);
  return inhalte.map((c, i) => {
    if (i === 0 || ueberlappung <= 0) return c;
    const vorher = inhalte[i - 1]!;
    let ende = vorher.slice(-ueberlappung);
    if (vorher.length > ueberlappung) { const w = ende.search(/\s/); ende = w >= 0 ? ende.slice(w + 1) : ""; }
    return ende ? `${ende}\n\n${c}` : c;
  });
}
