import type { OffenesPostfach, Postfach, RohMail } from "./postfach";

/** Nur für Tests: Postfach im Speicher, merkt sich, was damit passiert ist. */
export class FakePostfach implements Postfach {
  uidValidity = "1";
  mails: RohMail[] = [];
  /** Alle Aufrufe in Reihenfolge, z. B. ["oeffne", "neue:0:50", "schliesse"]. */
  readonly ereignisse: string[] = [];
  /** true: oeffne() wirft (Server nicht erreichbar). */
  kaputt = false;

  async oeffne(): Promise<OffenesPostfach> {
    this.ereignisse.push("oeffne");
    if (this.kaputt) throw new Error("IMAP nicht erreichbar (ECONNREFUSED)");
    return {
      uidValidity: this.uidValidity,
      neue: (abUid, max) => {
        this.ereignisse.push(`neue:${abUid}:${max}`);
        const liste = this.mails.filter((m) => m.uid > abUid).sort((a, b) => a.uid - b.uid).slice(0, max);
        return (async function* () { yield* liste; })();
      },
      schliesse: async () => { this.ereignisse.push("schliesse"); },
    };
  }
}

export function mail(uid: number, o: Partial<RohMail> = {}): RohMail {
  return {
    uid, messageId: `<m${uid}@beispiel.test>`, von: `absender${uid}@beispiel.test`, antwortAn: null, betreff: `Betreff ${uid}`,
    datum: new Date(Date.UTC(2026, 11, 1, 10, uid)), text: `Text der Mail ${uid}`, autoAntwort: false, ...o,
  };
}
