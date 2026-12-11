import { XMLParser } from "fast-xml-parser";
import { dezimalZuCent } from "./geld";
import type { BelegFelder } from "./plausi";

/**
 * Felder aus Rechnungs-XML (Stufe 1, kein LLM): CII (Factur-X, ZUGFeRD, XRechnung-CII) und UBL (XRechnung-UBL).
 * Nicht Gefundenes bleibt `null`; die Plausi macht daraus `pruefen`. Der Parser läuft ohne Entitäten und ohne Typ-Umwandlung
 * (Beträge und Nummern bleiben Strings, kein Fließkomma).
 */

const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text",
  removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false, processEntities: false, trimValues: true,
});

type Knoten = unknown;
const ersterWert = (n: Knoten): Knoten => (Array.isArray(n) ? n[0] : n);
const kind = (n: Knoten, ...pfad: string[]): Knoten => {
  let k = ersterWert(n);
  for (const p of pfad) { if (k === null || typeof k !== "object") return undefined; k = ersterWert((k as Record<string, Knoten>)[p]); }
  return k;
};
const text = (n: Knoten): string | null => {
  const k = ersterWert(n);
  if (typeof k === "string") return k.trim() || null;
  if (k && typeof k === "object" && typeof (k as Record<string, unknown>)["#text"] === "string") return ((k as Record<string, string>)["#text"]).trim() || null;
  return null;
};
const cent = (n: Knoten): number | null => { const t = text(n); return t === null ? null : dezimalZuCent(t); };

/** "20250315" (CII Format 102) oder "2025-03-15" → "2025-03-15", sonst null. */
function datum(t: string | null): string | null {
  if (!t) return null;
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(t);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

export type XmlFelder = { [K in keyof BelegFelder]: BelegFelder[K] | null };

function cii(w: Knoten): XmlFelder {
  const dok = kind(w, "ExchangedDocument");
  const abwicklung = kind(w, "SupplyChainTradeTransaction", "ApplicableHeaderTradeSettlement");
  const verkaeufer = kind(w, "SupplyChainTradeTransaction", "ApplicableHeaderTradeAgreement", "SellerTradeParty");
  const summen = kind(abwicklung, "SpecifiedTradeSettlementHeaderMonetarySummation");
  const regs = kind(verkaeufer, "SpecifiedTaxRegistration");
  const alle = Array.isArray((verkaeufer as Record<string, unknown> | undefined)?.SpecifiedTaxRegistration)
    ? ((verkaeufer as Record<string, Knoten[]>).SpecifiedTaxRegistration) : [regs];
  const va = alle.find((r) => (kind(r, "ID") as Record<string, string> | undefined)?.["@_schemeID"] === "VA");
  return {
    lieferant: text(kind(verkaeufer, "Name")),
    rechnungsnummer: text(kind(dok, "ID")),
    datum: datum(text(kind(dok, "IssueDateTime", "DateTimeString"))),
    netto_cent: cent(kind(summen, "TaxBasisTotalAmount")),
    ust_cent: cent(kind(summen, "TaxTotalAmount")),
    brutto_cent: cent(kind(summen, "GrandTotalAmount")),
    waehrung: text(kind(abwicklung, "InvoiceCurrencyCode")),
    uid: text(kind(va, "ID")),
  };
}

function ubl(w: Knoten): XmlFelder {
  const partei = kind(w, "AccountingSupplierParty", "Party");
  const summen = kind(w, "LegalMonetaryTotal");
  return {
    lieferant: text(kind(partei, "PartyLegalEntity", "RegistrationName")) ?? text(kind(partei, "PartyName", "Name")),
    rechnungsnummer: text(kind(w, "ID")),
    datum: datum(text(kind(w, "IssueDate"))),
    netto_cent: cent(kind(summen, "TaxExclusiveAmount")),
    ust_cent: cent(kind(w, "TaxTotal", "TaxAmount")),
    brutto_cent: cent(kind(summen, "TaxInclusiveAmount")),
    waehrung: text(kind(w, "DocumentCurrencyCode")),
    uid: text(kind(partei, "PartyTaxScheme", "CompanyID")),
  };
}

/** Wirft bei kaputtem XML; unbekannte Wurzel → alle Felder null. */
export function felderAusXml(xml: string): XmlFelder {
  const baum = parser.parse(xml) as Record<string, Knoten>;
  if (baum.CrossIndustryInvoice) return cii(baum.CrossIndustryInvoice);
  if (baum.Invoice) return ubl(baum.Invoice);
  return { lieferant: null, rechnungsnummer: null, datum: null, netto_cent: null, ust_cent: null, brutto_cent: null, waehrung: null, uid: null };
}
