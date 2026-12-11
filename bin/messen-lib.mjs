// A7: Rechen- und Schreibteile für `npm run messen` und `npm run messen:modelle` (ohne Last, ohne Netz).
// Eigener Code, keine Quelle. Werte-Ersetzung arbeitet auf dem Quelltext von module/<n>/src/index.ts,
// damit Formatierung und Kommentare der Manifeste erhalten bleiben.
import os from "node:os";

/** Zuwachs RAM in ganzen MB, aufgerundet, nie negativ. */
export function zuwachsRamMb(spitzeMb, basisMb) {
  return Math.max(0, Math.ceil(spitzeMb - basisMb - 1e-9));
}

/** Zuwachs CPU-Kerne, auf 0,1 aufgerundet, nie negativ (Rundung der Gleitkommafehler vorher). */
export function zuwachsCpuKerne(spitze, basis) {
  const d = Math.max(0, spitze - basis);
  return Math.ceil(Math.round(d * 1e6) / 1e5) / 10;
}

/** Lesbarer Maschinenname für `messMaschine`. */
export function maschinenName(info) {
  const i = info ?? {
    cpuModell: os.cpus()[0]?.model?.trim() || "unbekannte CPU",
    threads: os.availableParallelism?.() ?? os.cpus().length,
    ramMb: Math.round(os.totalmem() / 1048576),
    os: `${os.type()} ${os.release()}`,
  };
  return `${i.cpuModell}, ${i.threads} Threads, ${Math.round(i.ramMb / 1024)} GB RAM, ${i.os}`;
}

/** Kleiner Klammer-Zähler: Ende des Objekts, dessen `{` bei `von` steht (Strings werden übersprungen). */
function objektEnde(q, von) {
  let tiefe = 0, text = null;
  for (let i = von; i < q.length; i++) {
    const c = q[i];
    if (text) { if (c === "\\") i++; else if (c === text) text = null; continue; }
    if (c === '"' || c === "'" || c === "`") text = c;
    else if (c === "{") tiefe++;
    else if (c === "}" && --tiefe === 0) return i;
  }
  throw new Error("Klammer nicht geschlossen");
}

const literal = (v) => (typeof v === "string" ? JSON.stringify(v) : String(v));

/** Setzt `schluessel: wert` in `text`; Schlüssel nur ersetzen, wenn vorhanden. */
function setzeWerte(text, werte) {
  let t = text;
  for (const [k, v] of Object.entries(werte)) {
    if (v === undefined) continue;
    const re = new RegExp(`(\\b${k}:\\s*)(null|true|false|-?[\\d.]+|"(?:[^"\\\\]|\\\\.)*")`);
    if (!re.test(t)) throw new Error(`Feld ${k} fehlt im Manifest`);
    t = t.replace(re, (_, vor) => `${vor}${literal(v)}`);
  }
  return t;
}

/** Ersetzt die Werte im `bedarf`-Objekt (nicht in `bedarf.modelle`). */
export function ersetzeBedarf(quelle, werte) {
  const m = /\bbedarf:\s*\{/.exec(quelle);
  if (!m) throw new Error("kein bedarf-Objekt in der Quelle");
  const von = m.index + m[0].length - 1;
  const bis = objektEnde(quelle, von);
  const inner = quelle.slice(von, bis + 1);
  const mo = /\bmodelle:/.exec(inner);
  const kopf = mo ? inner.slice(0, mo.index) : inner;
  const rest = mo ? inner.slice(mo.index) : "";
  return quelle.slice(0, von) + setzeWerte(kopf, werte) + rest + quelle.slice(bis + 1);
}

/** Ersetzt die Werte im Eintrag `{ modell: "<name>", ... }` von `bedarf.modelle`. */
export function ersetzeModellWerte(quelle, modell, werte) {
  const esc = modell.replace(/[.*+?^${}()|[\]\\:]/g, "\\$&");
  const m = new RegExp(`\\{\\s*modell:\\s*"${esc}"[^}]*\\}`).exec(quelle);
  if (!m) throw new Error(`Modell ${modell} steht nicht in bedarf.modelle`);
  return quelle.slice(0, m.index) + setzeWerte(m[0], werte) + quelle.slice(m.index + m[0].length);
}
