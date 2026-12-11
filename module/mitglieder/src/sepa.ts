import { XMLBuilder } from "fast-xml-parser";

/**
 * SEPA-Lastschrift (A4s): Prüfziffern, Sequenztyp und pain.008.001.08. Reine Funktionen, keine Datenbank.
 * Eigenbau nach dem ISO-20022-Schema (kein fremder Code übernommen); XML-Ausgabe mit fast-xml-parser 5.12.1 (MIT).
 * Das XSD liegt nicht im Repo (ISO-Schema, nicht frei weitergebbar), die Prüfung läuft nur lokal (docs/kernel/module/mitglieder-sepa.md).
 */

export const PAIN_VERSION = "pain.008.001.08";
export type Sequenz = "FRST" | "RCUR" | "OOFF" | "FNAL";

/** IBAN-Längen der SEPA-Länder (Landeskennzeichen → Stellen gesamt). */
const IBAN_LAENGE: Record<string, number> = {
  AD: 24, AL: 28, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GR: 27,
  HR: 21, HU: 28, IE: 22, IS: 26, IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, ME: 22, MK: 19, MT: 31, NL: 18, NO: 15, PL: 28,
  PT: 25, RO: 24, RS: 22, SE: 24, SI: 19, SK: 24, SM: 27, VA: 22,
};

/** Buchstaben → 10..35, Ziffern bleiben; dann Mod 97 stückweise (kein BigInt nötig). */
function mod97(text: string): number {
  let rest = 0;
  for (const z of text) {
    const n = /\d/.test(z) ? z : String(z.charCodeAt(0) - 55);
    for (const ziffer of n) rest = (rest * 10 + Number(ziffer)) % 97;
  }
  return rest;
}

export const normalisiereIban = (iban: string): string => iban.replace(/\s+/g, "").toUpperCase();

export function pruefeIban(iban: string): boolean {
  const s = normalisiereIban(iban);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(s)) return false;
  if (IBAN_LAENGE[s.slice(0, 2)] !== s.length) return false;
  return mod97(s.slice(4) + s.slice(0, 4)) === 1;
}

/** Creditor-ID: Länderkennung, 2 Prüfziffern, 3 Stellen Geschäftsbereich, nationale Kennung. Prüfziffer über Kennung + Land + Ziffern ohne Geschäftsbereich. */
export function pruefeGlaeubigerId(id: string): boolean {
  const s = id.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{3}[A-Z0-9]{1,28}$/.test(s)) return false;
  return mod97(s.slice(7) + s.slice(0, 4)) === 1;
}

export function sequenzTyp(o: { einmalig: boolean; bisherigeEinzuege: number; letzter: boolean }): Sequenz {
  if (o.einmalig) return "OOFF";
  if (o.letzter) return "FNAL";
  return o.bisherigeEinzuege === 0 ? "FRST" : "RCUR";
}

/** Auf den SEPA-Zeichensatz bringen: Umlaute/ß umschreiben, Akzente weg, `&` → `+`, Rest → Leerzeichen, auf `max` Stellen. */
export function sepaText(text: string, max: number): string {
  const s = text
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue").replace(/ß/g, "ss").replace(/ẞ/g, "SS")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/&/g, "+")
    .replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, " ")
    .replace(/\s+/g, " ").trim();
  return s.slice(0, max).trim();
}

/** Ganze Cent → "123.45" (Punkt, 2 Stellen), ohne Float. */
export const betragText = (cent: number): string => `${Math.floor(cent / 100)}.${String(cent % 100).padStart(2, "0")}`;

export interface Pain008Posten {
  endToEndId: string; betragCent: number; sequenz: Sequenz; mandatsId: string; unterschriebenAm: string;
  schuldnerName: string; schuldnerIban: string; schuldnerBic: string | null; verwendungszweck: string;
}
export interface Pain008Lauf {
  msgId: string; erstelltAm: string; einzugAm: string;
  glaeubiger: { id: string; name: string; iban: string; bic: string | null };
  posten: Pain008Posten[];
}

const REIHENFOLGE: Sequenz[] = ["FRST", "RCUR", "OOFF", "FNAL"];
const bank = (bic: string | null) => (bic ? { FinInstnId: { BICFI: bic } } : { FinInstnId: { Othr: { Id: "NOTPROVIDED" } } });

export function erzeugePain008(lauf: Pain008Lauf): string {
  const summe = (p: Pain008Posten[]) => p.reduce((a, x) => a + x.betragCent, 0);
  const gruppen = REIHENFOLGE.map((seq) => ({ seq, posten: lauf.posten.filter((p) => p.sequenz === seq) })).filter((g) => g.posten.length);
  const g = lauf.glaeubiger;
  const dok = {
    Document: {
      "@_xmlns": `urn:iso:std:iso:20022:tech:xsd:${PAIN_VERSION}`,
      CstmrDrctDbtInitn: {
        GrpHdr: {
          MsgId: sepaText(lauf.msgId, 35), CreDtTm: lauf.erstelltAm, NbOfTxs: String(lauf.posten.length), CtrlSum: betragText(summe(lauf.posten)),
          InitgPty: { Nm: sepaText(g.name, 70) },
        },
        PmtInf: gruppen.map(({ seq, posten }) => ({
          PmtInfId: sepaText(`${lauf.msgId}-${seq}`, 35), PmtMtd: "DD", BtchBookg: "true", NbOfTxs: String(posten.length), CtrlSum: betragText(summe(posten)),
          PmtTpInf: { SvcLvl: { Cd: "SEPA" }, LclInstrm: { Cd: "CORE" }, SeqTp: seq },
          ReqdColltnDt: lauf.einzugAm,
          Cdtr: { Nm: sepaText(g.name, 70) },
          CdtrAcct: { Id: { IBAN: normalisiereIban(g.iban) } },
          CdtrAgt: bank(g.bic),
          ChrgBr: "SLEV",
          CdtrSchmeId: { Id: { PrvtId: { Othr: { Id: g.id.replace(/\s+/g, "").toUpperCase(), SchmeNm: { Prtry: "SEPA" } } } } },
          DrctDbtTxInf: posten.map((p) => ({
            PmtId: { EndToEndId: sepaText(p.endToEndId, 35) },
            InstdAmt: { "@_Ccy": "EUR", "#text": betragText(p.betragCent) },
            DrctDbtTx: { MndtRltdInf: { MndtId: sepaText(p.mandatsId, 35), DtOfSgntr: p.unterschriebenAm } },
            DbtrAgt: bank(p.schuldnerBic),
            Dbtr: { Nm: sepaText(p.schuldnerName, 70) },
            DbtrAcct: { Id: { IBAN: normalisiereIban(p.schuldnerIban) } },
            RmtInf: { Ustrd: sepaText(p.verwendungszweck, 140) },
          })),
        })),
      },
    },
  };
  const xml = new XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: "@_", format: true, indentBy: "  " }).build(dok) as string;
  return `<?xml version="1.0" encoding="UTF-8"?>\n${xml}`;
}
