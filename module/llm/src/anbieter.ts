/**
 * Schnittstelle zum Modellserver (Reusable llm/provider/llm-provider-interface-registry, Idee).
 * Wo der Server läuft, ist offen: heute gibt es nur den Fake. Ein OpenAI-kompatibler Anbieter (lokaler Server je Mandant)
 * kommt, wenn der Host entschieden ist, und implementiert dieselbe Schnittstelle.
 */
export interface Nachricht {
  readonly rolle: "system" | "nutzer" | "assistent";
  readonly text: string;
}

export interface Anfrage {
  readonly modell: string;
  readonly nachrichten: readonly Nachricht[];
  readonly maxTokens?: number;
  readonly temperatur?: number;
  readonly signal?: AbortSignal;
}

export interface Ergebnis {
  readonly text: string;
  readonly tokensEin?: number;
  readonly tokensAus?: number;
}

export interface Anbieter {
  readonly art: string;
  /** Modelle, die der Server gerade anbietet. Wirft, wenn er nicht erreichbar ist. */
  modelle(): Promise<string[]>;
  erzeugen(a: Anfrage): Promise<Ergebnis>;
}

/**
 * Für Tests und lokale Entwicklung: antwortet ohne Netz. Steht der letzte Nutzertext in `antworten`, kommt diese Antwort,
 * sonst ein Echo. `fehler: true` simuliert einen ausgefallenen Server.
 */
export class FakeAnbieter implements Anbieter {
  readonly art = "fake";
  constructor(private readonly opt: { readonly antworten?: Readonly<Record<string, string>>; readonly fehler?: boolean; readonly modelle?: readonly string[] } = {}) {}

  async modelle(): Promise<string[]> {
    if (this.opt.fehler) throw new Error("Fake-Server aus");
    return [...(this.opt.modelle ?? ["fake"])];
  }

  async erzeugen(a: Anfrage): Promise<Ergebnis> {
    a.signal?.throwIfAborted();
    if (!(await this.modelle()).includes(a.modell)) throw new Error(`Modell nicht geladen: ${a.modell}`);
    const letzte = [...a.nachrichten].reverse().find((n) => n.rolle === "nutzer")?.text ?? "";
    const text = this.opt.antworten?.[letzte] ?? `echo: ${letzte}`;
    const woerter = (s: string) => s.split(/\s+/).filter(Boolean).length;
    return { text, tokensEin: a.nachrichten.reduce((n, x) => n + woerter(x.text), 0), tokensAus: woerter(text) };
  }
}
