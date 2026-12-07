import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { ClientBase } from "pg";

/**
 * Strukturtests (Handoff k14 Schritt 2). Regeln, die kein Reviewer übersehen soll:
 * - kein Modul importiert ein anderes (Chat Nachr. 23 Regel 3: Module reden nur über Events/Ports),
 * - jeder Fremdschlüssel hat einen Index (sonst sperrt DELETE beim Elternteil die ganze Kindtabelle).
 * „Jede Route braucht Recht oder oeffentlich“ erzwingt schon Router.add (k01).
 */

const DATEI = /\.(c|m)?(t|j)sx?$/;
// import … from "x", export … from "x", import("x"), require("x"), import "x"
const SPEZ = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

function dateien(ordner: string): string[] {
  const aus: string[] = [];
  for (const n of readdirSync(ordner)) {
    if (n === "node_modules" || n === "dist" || n.startsWith(".")) continue;
    const p = join(ordner, n);
    if (statSync(p).isDirectory()) aus.push(...dateien(p));
    else if (DATEI.test(n)) aus.push(p);
  }
  return aus;
}

export interface ImportVerstoss {
  readonly datei: string;
  readonly zeile: number;
  readonly import: string;
  readonly ziel: string;
}

/**
 * `wurzel` enthält je Modul einen Ordner `<name>/`. Verstoß: relativer Pfad, der in einem anderen Modulordner
 * landet, oder Paket `@mylib/modul-<anderes>`. `@mylib/kernel` und fremde Pakete sind erlaubt.
 */
export function modulImporte(wurzel: string): ImportVerstoss[] {
  const w = resolve(wurzel);
  const module = readdirSync(w).filter((n) => statSync(join(w, n)).isDirectory());
  const verstoesse: ImportVerstoss[] = [];
  for (const modul of module) {
    for (const datei of dateien(join(w, modul))) {
      const zeilen = readFileSync(datei, "utf8").split("\n");
      zeilen.forEach((text, i) => {
        for (const [, spez] of text.matchAll(SPEZ)) {
          let ziel: string | undefined;
          if (spez!.startsWith(".")) {
            const r = relative(w, resolve(dirname(datei), spez!));
            const erstes = r.split(sep)[0]!;
            if (r.startsWith("..") || erstes !== modul) ziel = r.startsWith("..") ? "außerhalb der Module" : erstes;
          } else {
            const m = /^@mylib\/modul-([a-z0-9-]+)/.exec(spez!);
            if (m && m[1] !== modul) ziel = m[1];
          }
          if (ziel) verstoesse.push({ datei: relative(w, datei), zeile: i + 1, import: spez!, ziel });
        }
      });
    }
  }
  return verstoesse;
}

export interface FkOhneIndex {
  readonly tabelle: string;
  readonly constraint: string;
  readonly spalten: readonly string[];
}

/**
 * Fremdschlüssel, deren Spalten nicht am Anfang eines Index stehen (Reihenfolge egal).
 * `schemas` leer = alle außer System und kernel_queue (pg-boss).
 */
export async function fkOhneIndex(c: ClientBase, schemas: readonly string[] = []): Promise<FkOhneIndex[]> {
  const { rows } = await c.query<{ tabelle: string; constraint: string; spalten: string[] }>(
    `SELECT format('%I.%I', n.nspname, t.relname) AS tabelle, con.conname AS constraint,
            array(SELECT a.attname::text FROM unnest(con.conkey) k JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k ORDER BY a.attname) AS spalten
       FROM pg_constraint con
       JOIN pg_class t ON t.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE con.contype = 'f'
        AND (cardinality($1::text[]) = 0 OR n.nspname = ANY($1))
        AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'kernel_queue')
        AND NOT EXISTS (
          SELECT 1 FROM pg_index i
           WHERE i.indrelid = con.conrelid
             AND (SELECT array_agg(x ORDER BY x) FROM unnest((i.indkey::int2[])[0:cardinality(con.conkey) - 1]) x)
               = (SELECT array_agg(x ORDER BY x) FROM unnest(con.conkey) x))
      ORDER BY 1, 2`,
    [schemas],
  );
  return rows;
}
