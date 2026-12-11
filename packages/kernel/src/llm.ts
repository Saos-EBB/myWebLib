import { z, type ZodType } from "zod";

/*
 * llmStructured: Ollama /api/chat mit JSON-Schema als `format`, Antwort durch das zod-Schema.
 * Herkunft (nur die Idee, eigener Code): Reusable llm/ausgabe-pruefung/json-aus-llm-antwort,
 * Variante ollama-format (Schema als `format`, stream false, temperature 0, Hülle und Inhalt doppelt parsen).
 */

/** Auch nach einer Wiederholung keine Antwort, die zum Schema passt. Enthält bewusst weder Prompt noch Rohantwort. */
export class LlmAntwortUngueltig extends Error {
  constructor(readonly grund: "kein-json" | "schema" | "leer") {
    super(`Das Sprachmodell lieferte keine gültige Antwort (${grund})`);
    this.name = "LlmAntwortUngueltig";
  }
}

/** Das Modell antwortete nicht innerhalb von `timeoutMs`. Wird nicht wiederholt. Enthält weder Prompt noch Rohantwort. */
export class LlmZeitueberschreitung extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Das Sprachmodell antwortete nicht innerhalb von ${timeoutMs} ms`);
    this.name = "LlmZeitueberschreitung";
  }
}

export interface LlmStructuredOptionen<S extends ZodType> {
  readonly model: string;
  readonly schema: S;
  readonly prompt: string;
  /** Base64-kodierte Bilder. */
  readonly images?: readonly string[];
  /** Standard: `process.env.OLLAMA_URL` oder http://localhost:11434 */
  readonly url?: string;
  /** Höchstdauer je Anfrage (Verbindung bis Antwort-Ende) in ms. Bei Überschreitung `LlmZeitueberschreitung`, keine Wiederholung. Ohne: unbegrenzt. */
  readonly timeoutMs?: number;
}

const VERSUCHE = 2; // erster Aufruf + höchstens 1 Wiederholung

export async function llmStructured<S extends ZodType>(opt: LlmStructuredOptionen<S>): Promise<z.infer<S>> {
  const url = (opt.url ?? process.env.OLLAMA_URL ?? "http://localhost:11434").replace(/\/+$/, "");
  const body = JSON.stringify({
    model: opt.model,
    messages: [{ role: "user", content: opt.prompt, ...(opt.images ? { images: opt.images } : {}) }],
    format: z.toJSONSchema(opt.schema),
    stream: false,
    options: { temperature: 0 },
  });
  let grund: "kein-json" | "schema" | "leer" = "leer";
  for (let i = 0; i < VERSUCHE; i++) {
    const signal = opt.timeoutMs === undefined ? undefined : AbortSignal.timeout(opt.timeoutMs);
    let huelle: { message?: { content?: unknown } };
    try {
      const res = await fetch(`${url}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body, ...(signal ? { signal } : {}) });
      if (!res.ok) throw new Error(`Ollama antwortete mit HTTP ${res.status}`);
      huelle = (await res.json()) as { message?: { content?: unknown } };
    } catch (e) {
      if (signal?.aborted) throw new LlmZeitueberschreitung(opt.timeoutMs!);
      throw e;
    }
    const inhalt = huelle.message?.content;
    if (typeof inhalt !== "string" || inhalt === "") { grund = "leer"; continue; }
    let roh: unknown;
    try { roh = JSON.parse(inhalt); } catch { grund = "kein-json"; continue; }
    const r = opt.schema.safeParse(roh);
    if (r.success) return r.data;
    grund = "schema";
  }
  throw new LlmAntwortUngueltig(grund);
}

export interface LlmEmbedOptionen {
  readonly model: string;
  readonly input: readonly string[];
  /** Standard: `process.env.OLLAMA_URL` oder http://localhost:11434 */
  readonly url?: string;
}

const EmbedAntwort = z.object({ embeddings: z.array(z.array(z.number())) });

/**
 * llmEmbed: Ollama `POST /api/embed` mit `{ model, input: string[] }`, Antwort `{ embeddings: number[][] }`
 * (Form nach Ollama-API-Doku, Repo ollama/ollama docs/api.md; die Doku war beim Bau nicht abrufbar, die Form stammt aus dem Stand der Aufgabe).
 * Ein Vektor je Eingabe in derselben Reihenfolge; andere Anzahl oder Form → Fehler (ohne Eingabetexte in der Meldung).
 */
export async function llmEmbed(opt: LlmEmbedOptionen): Promise<number[][]> {
  const url = (opt.url ?? process.env.OLLAMA_URL ?? "http://localhost:11434").replace(/\/+$/, "");
  const res = await fetch(`${url}/api/embed`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: opt.model, input: opt.input }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Ollama antwortete mit HTTP ${res.status}`);
  const r = EmbedAntwort.safeParse(await res.json());
  if (!r.success) throw new Error("Ollama lieferte keine gültigen Embeddings");
  if (r.data.embeddings.length !== opt.input.length) throw new Error("Ollama lieferte eine falsche Anzahl Embeddings");
  return r.data.embeddings;
}
