import { useState, type ReactElement } from "react";
import type { Config, Data, Field } from "@puckeditor/core";
import { Bloecke, type BlockRegistry } from "@mylib/web";

/**
 * Editor-Felder aus dem JSON-Schema der Block-Typen (`GET /api/studio/bloecke`, kommt aus `inhalte`).
 * Es gibt keine eigene Feldliste je Block-Typ: ein neuer Typ in `inhalte` erscheint hier ohne Änderung.
 * Gespeichert wird `{ typ, daten }`; Puck kennt `{ type, props }` mit `id`. Geprüft wird im Backend, hier wird nur bereinigt
 * (leere optionale Felder weg, sonst lehnt das Schema `""` ab).
 * Puck: @puckeditor/core 0.24.3 (MIT), https://github.com/puckeditor/puck.
 */

export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  maxLength?: number;
  minItems?: number;
  minimum?: number;
  maximum?: number;
  description?: string;
  anyOf?: JsonSchema[];
}
export interface BlockTypInfo { readonly typ: string; readonly titel?: string; readonly schema: JsonSchema }
export interface BlockDaten { readonly typ: string; readonly daten: unknown }
/** Lädt eine Datei hoch (medien) und gibt den Pfad für `src` zurück. Nur gesetzt, wenn medien aktiv ist. */
export type Hochladen = (datei: File) => Promise<string>;

const LANG = 1000;
const PUCK_INTERN = new Set(["id", "puck", "editMode"]);

const beschriftung = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
const art = (s: JsonSchema): string | undefined => (Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type);

// ---------- Standardwerte und Bereinigung ----------

/** Startwert für einen neuen Block bzw. Listeneintrag: nur Pflichtfelder. */
export function standardAus(s: JsonSchema): unknown {
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  switch (art(s)) {
    case "object": {
      const o: Record<string, unknown> = {};
      for (const k of s.required ?? []) {
        const w = s.properties?.[k] ? standardAus(s.properties[k]) : undefined;
        if (w !== undefined) o[k] = w;
      }
      return o;
    }
    case "array": return s.items ? Array.from({ length: s.minItems ?? 0 }, () => standardAus(s.items!)) : [];
    case "string": return "";
    case "number": case "integer": return s.minimum ?? 0;
    case "boolean": return false;
    default: return undefined;
  }
}

/** Leere optionale Felder entfernen (rekursiv), Puck-Felder `id` usw. nie in die Daten. */
export function bereinige(wert: unknown, s: JsonSchema | undefined, oberste = false): unknown {
  if (Array.isArray(wert)) return wert.map((x) => bereinige(x, s?.items));
  if (wert !== null && typeof wert === "object") {
    const pflicht = new Set(s?.required ?? []);
    const aus: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(wert)) {
      if (oberste && PUCK_INTERN.has(k)) continue;
      const b = bereinige(v, s?.properties?.[k]);
      const leer = b === undefined || b === null || b === "" || (Array.isArray(b) && b.length === 0);
      if (leer && !pflicht.has(k)) continue;
      aus[k] = b;
    }
    return aus;
  }
  return wert;
}

// ---------- Puck-Daten ↔ Blöcke ----------

export function zuPuck(bloecke: readonly BlockDaten[], typen: readonly BlockTypInfo[]): { data: Data; unbekannt: string[] } {
  const bekannt = new Set(typen.map((t) => t.typ));
  const unbekannt = [...new Set(bloecke.filter((b) => !bekannt.has(b.typ)).map((b) => b.typ))];
  const content = bloecke.filter((b) => bekannt.has(b.typ)).map((b, i) => ({
    type: b.typ, props: { ...(b.daten as Record<string, unknown>), id: `${b.typ.replace(/\./g, "-")}-${i}` },
  }));
  return { data: { content, root: { props: {} } } as Data, unbekannt };
}

export function ausPuck(data: Pick<Data, "content">, typen: readonly BlockTypInfo[]): BlockDaten[] {
  const schema = new Map(typen.map((t) => [t.typ, t.schema]));
  return data.content.map((c) => ({ typ: c.type, daten: bereinige(c.props, schema.get(c.type), true) }));
}

// ---------- Felder ----------

function Beschriftet({ id, label, children, fehler }: { id: string; label: string; children: ReactElement; fehler?: string }) {
  return (
    <div className="mylib-feld">
      <label htmlFor={id}>{label}</label>
      {children}
      {fehler && <p className="mylib-feld-fehler" role="alert">{fehler}</p>}
    </div>
  );
}

/** Liste von Texten, einer je Zeile. */
function Zeilen({ id, label, wert, beiAenderung }: { id: string; label: string; wert: unknown; beiAenderung: (w: string[]) => void }) {
  const liste = Array.isArray(wert) ? (wert as string[]) : [];
  return (
    <Beschriftet id={id} label={`${label} (eine Zeile je Eintrag)`}>
      <textarea id={id} rows={Math.max(2, liste.length + 1)} value={liste.join("\n")} onChange={(e) => beiAenderung(e.target.value.split("\n").map((z) => z.trim()).filter(Boolean))} />
    </Beschriftet>
  );
}

/** Für Formen, die kein einfaches Feld sind (Unionen wie Preis oder Liste von Preisen): JSON-Text. */
function JsonFeld({ id, label, wert, beiAenderung }: { id: string; label: string; wert: unknown; beiAenderung: (w: unknown) => void }) {
  const [text, setText] = useState(wert === undefined ? "" : JSON.stringify(wert));
  const [fehler, setFehler] = useState<string | undefined>();
  return (
    <Beschriftet id={id} label={`${label} (JSON)`} fehler={fehler}>
      <textarea
        id={id} rows={2} value={text} aria-invalid={fehler ? true : undefined}
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value.trim() === "") { setFehler(undefined); return beiAenderung(undefined); }
          try { beiAenderung(JSON.parse(e.target.value)); setFehler(undefined); } catch { setFehler("Kein gültiges JSON"); }
        }}
      />
    </Beschriftet>
  );
}

/** Bildpfad, mit Upload an medien, wenn aktiv. Sonst nur das Pfad-Feld. */
function BildFeld({ id, label, wert, beiAenderung, hochladen }: { id: string; label: string; wert: unknown; beiAenderung: (w: string) => void; hochladen?: Hochladen }) {
  const [status, setStatus] = useState<string | undefined>();
  return (
    <Beschriftet id={id} label={label} fehler={status}>
      <div>
        <input id={id} type="text" value={typeof wert === "string" ? wert : ""} onChange={(e) => beiAenderung(e.target.value)} />
        {hochladen && (
          <input
            type="file" accept="image/jpeg,image/png,image/webp" aria-label={`${label}: Bild hochladen`}
            onChange={(e) => {
              const datei = e.target.files?.[0];
              if (!datei) return;
              setStatus("Lädt hoch …");
              hochladen(datei).then((pfad) => { beiAenderung(pfad); setStatus(undefined); }, (x: unknown) => setStatus(x instanceof Error ? x.message : "Upload fehlgeschlagen"));
            }}
          />
        )}
      </div>
    </Beschriftet>
  );
}

const zusammenfassung = (item: unknown): string => {
  if (item && typeof item === "object") for (const v of Object.values(item)) if (typeof v === "string" && v) return v.slice(0, 40);
  return "Eintrag";
};

export function feldAus(name: string, s: JsonSchema, hochladen?: Hochladen): Field {
  const label = beschriftung(name);
  if (Array.isArray(s.enum) && s.enum.every((x) => typeof x === "string")) {
    return { type: "select", label, options: s.enum.map((o) => ({ label: String(o), value: o as string })) };
  }
  switch (art(s)) {
    case "string":
      if (name === "src") return { type: "custom", label, render: ({ id, value, onChange }) => <BildFeld id={id} label={label} wert={value} beiAenderung={onChange} hochladen={hochladen} /> };
      return (s.maxLength ?? 0) >= LANG ? { type: "textarea", label } : { type: "text", label };
    case "number": case "integer": return { type: "number", label, ...(s.minimum !== undefined ? { min: s.minimum } : {}), ...(s.maximum !== undefined ? { max: s.maximum } : {}) };
    case "boolean": return { type: "radio", label, options: [{ label: "Ja", value: true }, { label: "Nein", value: false }] };
    case "object": return { type: "object", label, objectFields: felderAus(s, hochladen) };
    case "array":
      if (s.items && art(s.items) === "object") {
        return { type: "array", label, arrayFields: felderAus(s.items, hochladen), defaultItemProps: standardAus(s.items) as Record<string, unknown>, getItemSummary: zusammenfassung } as Field;
      }
      if (s.items && art(s.items) === "string") return { type: "custom", label, render: ({ id, value, onChange }) => <Zeilen id={id} label={label} wert={value} beiAenderung={onChange} /> };
      return { type: "custom", label, render: ({ id, value, onChange }) => <JsonFeld id={id} label={label} wert={value} beiAenderung={onChange} /> };
    default:
      return { type: "custom", label, render: ({ id, value, onChange }) => <JsonFeld id={id} label={label} wert={value} beiAenderung={onChange} /> };
  }
}

/** Felder der Eigenschaften eines Objekt-Schemas. */
export function felderAus(s: JsonSchema, hochladen?: Hochladen): Record<string, Field> {
  return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, feldAus(k, v, hochladen)]));
}

/** Puck-Konfiguration: eine Komponente je Block-Typ, gerendert über die Block-Registry (`BlockDef.ansicht`). */
export function baueConfig(typen: readonly BlockTypInfo[], registry: BlockRegistry, hochladen?: Hochladen): Config {
  const components: Record<string, unknown> = {};
  for (const t of typen) {
    components[t.typ] = {
      label: registry.get(t.typ)?.titel ?? t.titel ?? t.typ,
      fields: felderAus(t.schema, hochladen),
      defaultProps: standardAus(t.schema),
      render: (props: Record<string, unknown>) => <Bloecke liste={[{ typ: t.typ, daten: bereinige(props, t.schema, true) }]} registry={registry} beiProblem={() => {}} />,
    };
  }
  return { components } as unknown as Config;
}
