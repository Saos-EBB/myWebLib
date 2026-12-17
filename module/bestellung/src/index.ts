import { createHash } from "node:crypto";
import { join } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type Baustein, type Bausteine, type ModulKontext } from "@mylib/kernel";
import { SCHLUESSEL_MIN, pruefeToken, tokenFuer } from "./link";
import { PruefAus, PruefEin, pruefeBloecke } from "./bloecke";
import { MAX_MENGE, MAX_POSITIONEN, RechenFehler, fasseZusammen, normalisiereCode, pruefeRabatt, pruefeWarenkorb, rabattCent, rechnungsZeilen, summen, summenMitPfand, pfandZeilen, verteile, type Rabattcode, type Wunsch } from "./rechnen";

/**
 * Modul `bestellung`: Warenkorb, Checkout (Gast und Konto), Rabattcodes, Bestellstatus, Versand (docs/kernel/module/bestellung.md).
 * Herkunft: Zuschnitt aus skeletons/s3-shop (shop-checkout, shop-discount, shop-orders, shop-follow-up, shop-fulfillment) und
 * skeletons/s2-product (shop.service, Gast-Kasse). Preise nur aus dem Port `katalog.preis`, Zahlung nur über den Port `zahlung.starten`.
 * Statuswechsel nur entlang der Tabelle `uebergaenge` (Trigger in der DB, dazu bedingtes UPDATE im Code).
 */

const ZEITZONE = "Europe/Vienna";
const SCHLUESSEL_ENV = "BESTELLUNG_LINK_SCHLUESSEL";
const REFERENZ = "bestellung:";
const STATUS = ["offen", "bezahlt", "versendet", "verfallen", "erstattet"] as const;

const Versandart = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/, "a-z, 0-9 und -, mit Buchstabe am Anfang"),
  name: z.string().trim().min(1).max(60),
  /** `null` = Preis noch nicht festgelegt (Wert des Betriebs): diese Versandart ist nicht bestellbar (409), die anderen schon. */
  preisCent: z.number().int().min(0).max(100_000_00).nullable(),
  /** Pflicht, außer die Kleinunternehmer-Option ist an (dann fehlt er oder ist 0); geprüft in `BestellungConfig`. */
  steuersatz: z.number().min(0).max(100).refine((s) => Math.round(s * 100) / 100 === s, "höchstens 2 Nachkommastellen").optional(),
}).strict();

export const BestellungConfig = z.object({
  /** Pflicht, kein Standard: ob Gäste ohne Konto bestellen dürfen, entscheidet der Betrieb. */
  gastCheckout: z.boolean(),
  /** Saos-/Mandantenwert (Preise und Steuersatz des Versands), kein Standard. `null` = nicht eingerichtet, der Checkout antwortet 409. */
  versandarten: z.array(Versandart).min(1).max(10).refine((a) => new Set(a.map((v) => v.id)).size === a.length, "doppelte Versandart-ID").nullable().default(null),
  /** Tage, die der Bestell-Link gültig bleibt. `null` = nicht eingerichtet. */
  linkTage: z.number().int().min(1).max(3650).nullable().default(null),
  /** Unbezahlte Bestellung verfällt nach so vielen Stunden. `null` = nie. */
  verfallStunden: z.number().int().min(1).max(87_600).nullable().default(null),
  /** Einmalige Erinnerung nach so vielen Stunden. `null` = nie; muss unter `verfallStunden` liegen. */
  nachfassStunden: z.number().int().min(1).max(87_600).nullable().default(null),
  /** Umsatzsteuersatz des Pfands in %. `null`/fehlt = nicht eingerichtet: ein Warenkorb mit Pfand wird dann mit 409 abgelehnt (RECHTLICH OFFEN, nur der Steuerberater legt ihn fest). */
  pfandSteuersatz: z.number().min(0).max(100).refine((s) => Math.round(s * 100) / 100 === s, "höchstens 2 Nachkommastellen").nullable().optional(),
  /**
   * Kleinunternehmerregelung (z. B. § 19 UStG): Text gesetzt = keine Umsatzsteuer; Ware, Versand und Pfand werden mit Satz 0 gespeichert,
   * `pfandSteuersatz` und die Steuersätze der Versandarten sind nicht nötig. Der Text steht in den Kundenmails. Fehlt oder leer = Option aus.
   */
  kleinunternehmerHinweis: z.string().trim().max(300).optional(),
  /** Länder (ISO 3166-1 Alpha-2), in die geliefert wird. `null`/fehlt = keine Einschränkung, kein Feld an der Kasse. */
  lieferlaender: z.array(z.string().regex(/^[A-Z]{2}$/, "zwei Großbuchstaben")).min(1).max(50).refine((a) => new Set(a).size === a.length, "Land doppelt").nullable().optional(),
  /** Bei bezahlter Bestellung geht eine Mail mit Link in die Verwaltung an diese Adresse. */
  inhaberMail: z.email().max(254).optional(),
  /** Für Links in Mails, z. B. https://shop.example. Ohne: relative Pfade im Text (nur Entwicklung). */
  basisUrl: z.url({ protocol: /^https?$/ }).optional(),
  /** Drosselung je IP und Minute: `checkoutMax` für checkout und bezahlen, `leseMax` für vorschau und ansehen. */
  rate: z.object({ checkoutMax: z.number().int().min(1).max(10_000).default(10), leseMax: z.number().int().min(1).max(10_000).default(60) }).strict().prefault({}),
}).strict().superRefine((c, ctx) => {
  if (c.nachfassStunden !== null && c.verfallStunden !== null && c.nachfassStunden >= c.verfallStunden) {
    ctx.addIssue({ code: "custom", path: ["nachfassStunden"], message: "muss kleiner als verfallStunden sein" });
  }
  (c.versandarten ?? []).forEach((v, i) => {
    if (c.kleinunternehmerHinweis ? v.steuersatz !== undefined && v.steuersatz !== 0 : v.steuersatz === undefined) {
      ctx.addIssue({ code: "custom", path: ["versandarten", i, "steuersatz"], message: c.kleinunternehmerHinweis ? "Kleinunternehmer: steuersatz weglassen oder 0" : "steuersatz fehlt (nur bei Kleinunternehmer entbehrlich)" });
    }
  });
});
export type BestellungConfig = z.output<typeof BestellungConfig>;
type Ctx = ModulKontext<BestellungConfig>;

const Uuid = z.uuid();
const Wunschposition = z.object({ produktId: Uuid, variantenId: Uuid.nullable(), menge: z.number().int().min(1).max(MAX_MENGE) }).strict();
const Positionen = z.array(Wunschposition).min(1).max(100);
const CodeText = z.string().trim().min(1).max(60);
const Versand = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);
const KONTAKT_NAME = z.string().trim().min(1).max(200);
const EMAIL = z.email().max(254).transform((e) => e.toLowerCase());

const VorschauBody = z.object({ positionen: Positionen, versandart: Versand.optional(), rabattcode: CodeText.optional() }).strict();
const CheckoutBody = z.object({
  positionen: Positionen,
  versandart: Versand,
  rabattcode: CodeText.optional(),
  name: KONTAKT_NAME,
  email: EMAIL,
  telefon: z.string().trim().min(1).max(40).optional(),
  lieferadresse: z.string().trim().min(1).max(500),
  rechnungsadresse: z.string().trim().min(1).max(500).optional(),
  notiz: z.string().trim().min(1).max(500).optional(),
  land: z.string().regex(/^[A-Z]{2}$/, "land: zwei Großbuchstaben").optional(),
}).strict();
const TokenBody = z.object({ token: z.string().max(300) }).strict();
const IDEM = /^[A-Za-z0-9_-]{8,100}$/;

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("bestellung braucht eine Datenbank");
  return ctx.db;
}

/** Ohne Versandarten oder Link-Gültigkeit (Werte des Betriebs) bleibt der Checkout aus. Lesen geht weiter. */
function eingerichtet(ctx: Ctx): { versandarten: NonNullable<BestellungConfig["versandarten"]>; linkTage: number } {
  const { versandarten, linkTage } = ctx.config;
  if (versandarten === null || linkTage === null) {
    throw new HttpFehler("konflikt", "Bestellung nicht eingerichtet: versandarten und linkTage fehlen in der Config", { grund: "nicht_eingerichtet" });
  }
  return { versandarten, linkTage };
}

const kleinunternehmer = (ctx: Ctx): string | undefined => ctx.config.kleinunternehmerHinweis || undefined;

/** Eine Versandart mit Preis, sonst 409: ohne Preis (Wert des Betriebs) ist sie noch nicht bestellbar. */
function versandMitPreis(ctx: Ctx, v: { id: string; name: string; preisCent: number | null; steuersatz?: number | undefined }): { id: string; name: string; preisCent: number; steuersatz: number } {
  if (v.preisCent === null) throw new HttpFehler("konflikt", "Bestellung nicht eingerichtet: für diese Versandart fehlt der Preis", { grund: "nicht_eingerichtet" });
  return { id: v.id, name: v.name, preisCent: v.preisCent, steuersatz: kleinunternehmer(ctx) ? 0 : v.steuersatz ?? 0 };
}

const schluessel = (ctx: Ctx): string => ctx.secrets[SCHLUESSEL_ENV] ?? "";

// ---------------------------------------------------------------- Ports

interface PreisPosition { produktId: string; variantenId: string | null; sku: string; titel: string; variantenLabel: string | null; preisCent: number; steuersatz: number; bestand: number | null; lieferbar: boolean; pfandCent?: number | null }
interface Preise { waehrung: string; positionen: PreisPosition[] }
interface Gefuellt extends PreisPosition { menge: number; pfandCent: number }

/** Preise, Steuer und Bestand nur aus dem Katalog. Fehler des Ports werden zu 409 mit dem Index der Position. */
async function holePreise(ctx: Ctx, wuensche: readonly Wunsch[]): Promise<{ waehrung: string; positionen: Gefuellt[] }> {
  let r: Preise;
  try {
    r = (await ctx.ports.katalog!.preis!({ positionen: wuensche.map((w) => ({ produktId: w.produktId, variantenId: w.variantenId })) })) as Preise;
  } catch (e) {
    if ((e as { code?: string }).code === "katalog.nicht_verfuegbar") {
      throw new HttpFehler("konflikt", "Ein Artikel ist nicht mehr verfügbar", { grund: "nicht_verfuegbar", index: (e as { index?: number }).index ?? 0 });
    }
    throw e;
  }
  const positionen = r.positionen.map((p, i) => {
    const w = wuensche[i]!;
    if (p.preisCent < 1) throw new HttpFehler("konflikt", "Ein Artikel ist nicht mehr verfügbar", { grund: "nicht_verfuegbar", index: i });
    if (!p.lieferbar || (p.bestand !== null && p.bestand < w.menge)) throw new HttpFehler("konflikt", "Ein Artikel ist nicht in dieser Menge lieferbar", { grund: "nicht_lieferbar", index: i });
    return { ...p, ...(kleinunternehmer(ctx) ? { steuersatz: 0 } : {}), pfandCent: p.pfandCent ?? 0, menge: w.menge };
  });
  return { waehrung: r.waehrung, positionen };
}

/** Hat der Warenkorb Pfand, braucht es den Steuersatz dafür (Wert des Steuerberaters). Gibt ihn zurück oder null ohne Pfand. */
function pfandSatz(ctx: Ctx, positionen: readonly { pfandCent: number }[]): number | null {
  if (!positionen.some((p) => p.pfandCent > 0)) return null;
  if (kleinunternehmer(ctx)) return 0;
  const satz = ctx.config.pfandSteuersatz;
  if (satz === null || satz === undefined) {
    throw new HttpFehler("konflikt", "Bestellung nicht eingerichtet: pfandSteuersatz fehlt in der Config", { grund: "nicht_eingerichtet" });
  }
  return satz;
}

/** Land nur mit Liste: mit Liste Pflicht und aus der Liste, ohne Liste nicht erlaubt. */
function pruefeLand(ctx: Ctx, land: string | undefined): string | null {
  const liste = ctx.config.lieferlaender;
  if (!liste) {
    if (land !== undefined) throw new HttpFehler("ungueltig", "land: wird hier nicht abgefragt");
    return null;
  }
  if (land === undefined) throw new HttpFehler("ungueltig", "land: fehlt");
  if (!liste.includes(land)) throw new HttpFehler("ungueltig", "land: wir liefern nicht in dieses Land");
  return land;
}

async function starteZahlung(ctx: Ctx, id: string, betragCent: number, waehrung: string): Promise<{ id: string; url: string }> {
  return (await ctx.ports.zahlung!.starten!({ betragCent, waehrung, referenz: `${REFERENZ}${id}` })) as { id: string; url: string };
}

// ---------------------------------------------------------------- Rabatt

interface RabattZeile extends Rabattcode { id: string; code: string }
async function ladeCode(c: PoolClient, text: string, sperren: boolean): Promise<RabattZeile | null> {
  const r = (await c.query<{ id: string; code: string; prozent: number | null; betrag_cent: number | null; mindestwert_cent: number; max_nutzungen: number | null; gueltig_bis: Date | null; aktiv: boolean }>(
    `SELECT id, code, prozent, betrag_cent, mindestwert_cent, max_nutzungen, gueltig_bis, aktiv FROM rabattcodes WHERE code = $1${sperren ? " FOR UPDATE" : ""}`, [normalisiereCode(text)])).rows[0];
  return r ? { id: r.id, code: r.code, prozent: r.prozent, betragCent: r.betrag_cent, mindestwertCent: r.mindestwert_cent, maxNutzungen: r.max_nutzungen, gueltigBis: r.gueltig_bis, aktiv: r.aktiv } : null;
}

/** Aufgebraucht zählt Bestellungen mit dem Code außer `verfallen`; unter FOR UPDATE der Code-Zeile zählt niemand parallel. */
async function rabattErgebnis(c: PoolClient, text: string | undefined, warenwertCent: number, sperren: boolean): Promise<{ code: RabattZeile | null; rabattCent: number; fehler: string | null }> {
  if (!text) return { code: null, rabattCent: 0, fehler: null };
  const code = await ladeCode(c, text, sperren);
  const genutzt = code ? Number((await c.query<{ n: string }>("SELECT count(*) AS n FROM bestellungen WHERE rabattcode_id = $1 AND status <> 'verfallen'", [code.id])).rows[0]!.n) : 0;
  const fehler = pruefeRabatt(code, warenwertCent, genutzt, new Date());
  return fehler ? { code: null, rabattCent: 0, fehler } : { code, rabattCent: rabattCent(code!, warenwertCent), fehler: null };
}

// ---------------------------------------------------------------- Link und Mail

const tagFormat = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: ZEITZONE });
/** Der Wiener Kalendertag als `JJJJ-MM-TT`. */
export const wienTag = (d: Date): string => tagFormat.format(d);

function linkPfad(ctx: Ctx, id: string, erstellt: Date): string {
  return `/bestellung/status?token=${tokenFuer(schluessel(ctx), id, erstellt, eingerichtet(ctx).linkTage)}`;
}
const absolut = (ctx: Ctx, pfad: string): string => `${ctx.config.basisUrl?.replace(/\/+$/, "") ?? ""}${pfad}`;

const MailDaten = z.object({
  bestellungId: Uuid,
  name: z.string().max(200),
  link: z.string().max(500),
  gesamtCent: z.number().int(),
  waehrung: z.string().length(3),
  versandart: z.string().max(60),
  /** Kleinunternehmer (U-s3b): Hinweis unter den Fakten; alte Outbox-Zeilen ohne das Feld bleiben gültig. */
  steuerhinweis: z.string().max(300).optional(),
  sendungsnummer: z.string().max(100).nullable(),
  positionen: z.array(z.object({ titel: z.string(), menge: z.number().int(), summeCent: z.number().int() }).strict()),
  pfandCent: z.number().int().min(0).optional(),
}).strict();
type MailDaten = z.output<typeof MailDaten>;
type Vorlage = "aufgegeben" | "bezahlt" | "versendet" | "nachfass";

interface BestellZeile {
  id: string; nutzer_id: string | null; status: string; waehrung: string; warenwert_cent: number; rabatt_cent: number; versandart_name: string; versand_cent: number;
  versand_steuersatz: number; gesamt_cent: number; erstattet_cent: number; name: string | null; email: string | null; lieferadresse: string | null; rechnungsadresse: string | null;
  sendungsnummer: string | null; erstellt: Date; pfand_cent: number; pfand_steuersatz: number | null; land: string | null;
}
const SPALTEN = `id, nutzer_id, status, waehrung, warenwert_cent, rabatt_cent, versandart_name, versand_cent, versand_steuersatz::float8 AS versand_steuersatz, gesamt_cent,
  erstattet_cent, name, email, lieferadresse, rechnungsadresse, sendungsnummer, erstellt, pfand_cent, pfand_steuersatz::float8 AS pfand_steuersatz, land`;

interface PosZeile { pfand_cent: number; position: number; produkt_id: string; varianten_id: string | null; sku: string; titel: string; varianten_label: string | null; menge: number; einzelpreis_cent: number; steuersatz: number; rabatt_cent: number }
async function ladePositionen(c: PoolClient, id: string): Promise<PosZeile[]> {
  return (await c.query<PosZeile>(
    `SELECT position, produkt_id, varianten_id, sku, titel, varianten_label, menge, einzelpreis_cent, steuersatz::float8 AS steuersatz, rabatt_cent, pfand_cent
       FROM positionen WHERE bestellung_id = $1 ORDER BY position`, [id])).rows;
}

/** Mail in die Outbox, in der tx der Statusänderung. Ohne Adresse (nach `loeschen`) gibt es keine Mail. */
async function sendeMail(ctx: Ctx, c: PoolClient, vorlage: Vorlage, b: BestellZeile, pos: readonly PosZeile[]): Promise<void> {
  if (!b.email || !b.name) return;
  const daten: MailDaten = {
    bestellungId: b.id, name: b.name, link: absolut(ctx, linkPfad(ctx, b.id, b.erstellt)), gesamtCent: b.gesamt_cent, waehrung: b.waehrung,
    versandart: b.versandart_name, sendungsnummer: b.sendungsnummer, ...(kleinunternehmer(ctx) ? { steuerhinweis: kleinunternehmer(ctx)! } : {}), ...(b.pfand_cent > 0 ? { pfandCent: b.pfand_cent } : {}),
    positionen: pos.map((p) => ({ titel: p.varianten_label ? `${p.titel} (${p.varianten_label})` : p.titel, menge: p.menge, summeCent: p.einzelpreis_cent * p.menge })),
  };
  await ctx.mail.senden(c, vorlage, b.email, daten, { schluessel: `${vorlage}-${b.id}` });
}

function linkBaustein(b: Bausteine, href: string, label: string, hinweis: string): Baustein[] {
  return /^https:\/\/|^http:\/\/localhost[:/]/.test(href) ? [b.knopf(href, label)] : [b.absatz(`${hinweis} ${href}`)];
}

function mailVorlage(art: Vorlage) {
  return {
    daten: MailDaten,
    sensibel: true,
    erstelle: (d: MailDaten, ctx: ModulKontext<BestellungConfig>) => {
      const b = ctx.mail.bausteine;
      const sprache = ctx.text("sprache");
      const geld = (cent: number) => new Intl.NumberFormat(sprache, { style: "currency", currency: d.waehrung }).format(cent / 100);
      const nr = d.bestellungId.slice(0, 8);
      const zeilen: [string, string][] = [
        ...d.positionen.map((p): [string, string] => [`${p.menge} × ${p.titel}`, geld(p.summeCent)]),
        ...(d.pfandCent ? [[ctx.text("pfand"), geld(d.pfandCent)] as [string, string]] : []),
        [d.versandart, ""],
        [ctx.text("gesamt"), geld(d.gesamtCent)],
      ];
      if (art === "versendet" && d.sendungsnummer) zeilen.push([ctx.text("sendungsnummer"), d.sendungsnummer]);
      const bezahlbar = art === "aufgegeben" || art === "nachfass";
      return {
        betreff: ctx.text(`${art}Betreff`, { nr }),
        ...ctx.mail.layout({
          titel: ctx.text(`${art}Titel`),
          vorschau: ctx.text(`${art}Betreff`, { nr }),
          grund: ctx.text("grund"),
          inhalt: [
            b.absatz(ctx.text(`${art}Text`, { name: d.name })),
            b.fakten(zeilen),
            ...(d.steuerhinweis ? [b.klein(d.steuerhinweis)] : []),
            ...linkBaustein(b, d.link, ctx.text(bezahlbar ? "linkBezahlen" : "linkAnsehen"), ctx.text("linkHinweis")),
          ],
        }),
      };
    },
  };
}

const InhaberDaten = z.object({
  bestellungId: Uuid, nr: z.string().max(20), name: z.string().max(200), gesamtCent: z.number().int(), waehrung: z.string().length(3), link: z.string().max(500),
}).strict();
type InhaberDaten = z.output<typeof InhaberDaten>;

/** Mail an den Inhaber: Nummer, Summe, Link in die Verwaltung. Nur der Name des Kunden, sonst keine Kundendaten. */
const inhaberVorlage = {
  daten: InhaberDaten,
  sensibel: true,
  erstelle: (d: InhaberDaten, ctx: ModulKontext<BestellungConfig>) => {
    const b = ctx.mail.bausteine;
    const geld = new Intl.NumberFormat(ctx.text("sprache"), { style: "currency", currency: d.waehrung }).format(d.gesamtCent / 100);
    return {
      betreff: ctx.text("neueBestellungBetreff", { nr: d.nr }),
      ...ctx.mail.layout({
        titel: ctx.text("neueBestellungTitel"),
        vorschau: ctx.text("neueBestellungBetreff", { nr: d.nr }),
        grund: ctx.text("neueBestellungGrund"),
        inhalt: [
          b.absatz(ctx.text("neueBestellungText", { name: d.name })),
          b.fakten([[ctx.text("nummer"), d.nr], [ctx.text("gesamt"), geld]]),
          ...linkBaustein(b, d.link, ctx.text("linkVerwaltung"), ctx.text("linkHinweisVerwaltung")),
        ],
      }),
    };
  },
};

// ---------------------------------------------------------------- Events

const Position = z.object({ produktId: Uuid, variantenId: Uuid.nullable(), menge: z.number().int().min(1) }).strict();
const Aufgegeben = z.object({ id: Uuid, positionen: z.array(Position).min(1) }).strict();
/** Wie `BestellungBezahlt` in module/rechnungen (Vertrag dort festgelegt): Snapshot, Versand als eigene Position. */
const Bezahlt = z.object({
  bestellungId: z.string().min(1).max(200),
  userId: Uuid.nullable(),
  empfaenger: z.object({ name: z.string().min(1).max(200), adresse: z.string().max(500), email: z.email().optional() }).strict(),
  positionen: z.array(z.object({ bezeichnung: z.string().min(1).max(300), menge: z.number().int().positive(), einzelBruttoCent: z.number().int().min(0), steuersatz: z.number().min(0).max(100) }).strict()).min(1).max(500),
  datum: z.iso.date().optional(),
}).strict();
const Versendet = z.object({ id: Uuid, sendungsnummer: z.string().min(1).max(100).nullable() }).strict();
const Storniert = z.object({ id: Uuid, grund: z.enum(["verfallen", "erstattet"]) }).strict();

const Eingegangen = z.object({ zahlungId: z.string(), referenz: z.string(), betragCent: z.number().int(), waehrung: z.string() });
const Erstattet = z.object({ zahlungId: z.string(), referenz: z.string(), erstattungId: Uuid, betragCent: z.number().int().positive(), waehrung: z.string() });

/** `bestellung:<uuid>` → ID, fremde Präfixe und kaputte IDs → null (ignorieren). */
function bestellungAusReferenz(referenz: string): string | null {
  if (!referenz.startsWith(REFERENZ)) return null;
  const id = Uuid.safeParse(referenz.slice(REFERENZ.length));
  return id.success ? id.data : null;
}

/** Zahlung eingegangen: offen/verfallen → bezahlt, wenn Betrag und Währung stimmen. Idempotent. */
async function zahlungEingegangen(daten: unknown, ctx: Ctx): Promise<void> {
  const d = Eingegangen.parse(daten);
  const id = bestellungAusReferenz(d.referenz);
  if (!id) return;
  await db(ctx).tx(null, async (c) => {
    const b = (await c.query<BestellZeile>(`SELECT ${SPALTEN} FROM bestellungen WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!b) { ctx.log("warn", "bestellung: Zahlung zu unbekannter Bestellung", { bestellungId: id }); return; }
    if (b.status !== "offen" && b.status !== "verfallen") return;
    const abweichung = d.betragCent !== b.gesamt_cent || d.waehrung !== b.waehrung ? "zahlung_abweichend" : !b.name ? "zahlung_ohne_kontakt" : null;
    if (abweichung || !b.name) {
      ctx.log("error", "bestellung: Zahlung passt nicht zur Bestellung", { bestellungId: id, grund: abweichung });
      await ctx.audit.log(c, { aktion: "zahlung_abweichend", ziel: id, details: { grund: abweichung } });
      return;
    }
    const r = await c.query("UPDATE bestellungen SET status = 'bezahlt', bezahlt_am = now(), geaendert = now() WHERE id = $1 AND status = ANY($2::text[])", [id, ["offen", "verfallen"]]);
    if (!r.rowCount) return;
    const pos = await ladePositionen(c, id);
    await ctx.events.senden(c, "bestellung.aufgegeben", { id, positionen: pos.map((p) => ({ produktId: p.produkt_id, variantenId: p.varianten_id, menge: p.menge })) });
    const zeilen = rechnungsZeilen(pos.map((p) => ({
      bezeichnung: (p.varianten_label ? `${p.titel} – ${p.varianten_label}` : p.titel).slice(0, 300), menge: p.menge, einzelpreisCent: p.einzelpreis_cent, rabattCent: p.rabatt_cent, steuersatz: p.steuersatz,
    })));
    if (b.pfand_cent > 0) {
      zeilen.push(...pfandZeilen(pos.map((p) => ({ bezeichnung: p.titel, menge: p.menge, pfandCent: p.pfand_cent })), b.pfand_steuersatz ?? 0));
    }
    if (b.versand_cent > 0) zeilen.push({ bezeichnung: `Versand: ${b.versandart_name}`.slice(0, 300), menge: 1, einzelBruttoCent: b.versand_cent, steuersatz: b.versand_steuersatz });
    await ctx.events.senden(c, "bestellung.bezahlt", {
      bestellungId: id, userId: b.nutzer_id,
      empfaenger: { name: b.name, adresse: [b.rechnungsadresse ?? b.lieferadresse ?? "", b.land].filter(Boolean).join(", ").slice(0, 500), ...(b.email ? { email: b.email } : {}) },
      positionen: zeilen, datum: wienTag(new Date()),
    });
    await ctx.audit.log(c, { aktion: "bezahlt", ziel: id, details: { gesamtCent: b.gesamt_cent } });
    await sendeMail(ctx, c, "bezahlt", { ...b, status: "bezahlt" }, pos);
    // Schlüssel je Bestellung: eine Mail, auch wenn das Ereignis doppelt kommt (das bedingte UPDATE oben lässt es ohnehin nur einmal durch).
    if (ctx.config.inhaberMail) {
      await ctx.mail.senden(c, "neue-bestellung", ctx.config.inhaberMail,
        { bestellungId: id, nr: id.slice(0, 8), name: b.name, gesamtCent: b.gesamt_cent, waehrung: b.waehrung.trim(), link: absolut(ctx, `/admin/bestellung/${id}`) }, { schluessel: `inhaber-${id}` });
    }
  });
}

/** Erstattung: jede `erstattungId` zählt einmal; ist alles erstattet, wird die Bestellung `erstattet`. */
async function zahlungErstattet(daten: unknown, ctx: Ctx): Promise<void> {
  const d = Erstattet.parse(daten);
  const id = bestellungAusReferenz(d.referenz);
  if (!id) return;
  await db(ctx).tx(null, async (c) => {
    const b = (await c.query<{ status: string; gesamt_cent: number; erstattet_cent: number; waehrung: string }>("SELECT status, gesamt_cent, erstattet_cent, waehrung FROM bestellungen WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!b) { ctx.log("warn", "bestellung: Erstattung zu unbekannter Bestellung", { bestellungId: id }); return; }
    if (b.status !== "bezahlt" && b.status !== "versendet" && b.status !== "erstattet") return;
    const neu = await c.query("INSERT INTO erstattungen (erstattung_id, bestellung_id, betrag_cent) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [d.erstattungId, id, d.betragCent]);
    if (!neu.rowCount) return;
    const summe = b.erstattet_cent + d.betragCent;
    if (summe > b.gesamt_cent || d.waehrung !== b.waehrung) {
      ctx.log("error", "bestellung: Erstattung passt nicht zur Bestellung", { bestellungId: id });
      throw new Error("bestellung: Erstattung über dem Gesamtbetrag oder in anderer Währung");
    }
    const voll = summe === b.gesamt_cent;
    await c.query("UPDATE bestellungen SET erstattet_cent = $2, status = CASE WHEN $3::boolean THEN 'erstattet' ELSE status END, geaendert = now() WHERE id = $1", [id, summe, voll]);
    await ctx.audit.log(c, { aktion: "erstattet", ziel: id, details: { betragCent: d.betragCent, vollstaendig: voll } });
    if (voll && b.status !== "erstattet") await ctx.events.senden(c, "bestellung.storniert", { id, grund: "erstattet" });
  });
}

// ---------------------------------------------------------------- Jobs

const JOB_MAX = 100;

async function verfallenLassen(ctx: Ctx): Promise<void> {
  const h = ctx.config.verfallStunden;
  if (h === null) return;
  await db(ctx).tx(null, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `UPDATE bestellungen SET status = 'verfallen', geaendert = now()
        WHERE id IN (SELECT id FROM bestellungen WHERE status = 'offen' AND erstellt < now() - make_interval(hours => $1) ORDER BY erstellt LIMIT ${JOB_MAX} FOR UPDATE SKIP LOCKED)
          AND status = 'offen' RETURNING id`, [h]);
    for (const r of rows) await ctx.events.senden(c, "bestellung.storniert", { id: r.id, grund: "verfallen" });
    if (rows.length) await ctx.audit.log(c, { aktion: "verfallen", details: { anzahl: rows.length } });
  });
}

/** Genau eine Erinnerung je Bestellung: `nachgefasst_am` wird im selben UPDATE gesetzt, das die Mail einreiht. */
async function nachfassen(ctx: Ctx): Promise<void> {
  const h = ctx.config.nachfassStunden;
  if (h === null) return;
  await db(ctx).tx(null, async (c) => {
    const { rows } = await c.query<BestellZeile>(
      `UPDATE bestellungen SET nachgefasst_am = now()
        WHERE id IN (SELECT id FROM bestellungen WHERE status = 'offen' AND nachgefasst_am IS NULL AND email IS NOT NULL AND erstellt < now() - make_interval(hours => $1)
                      ORDER BY erstellt LIMIT ${JOB_MAX} FOR UPDATE SKIP LOCKED)
          AND status = 'offen' AND nachgefasst_am IS NULL
        RETURNING ${SPALTEN}`, [h]);
    for (const b of rows) await sendeMail(ctx, c, "nachfass", b, await ladePositionen(c, b.id));
  });
}

// ---------------------------------------------------------------- Checkout

class Verloren extends Error {}

interface Vorhanden { id: string; idem_hash: string; erstellt: Date; status: string; gesamt_cent: number; waehrung: string }
const finde = (ctx: Ctx, key: string) => db(ctx).tx(null, async (c) =>
  (await c.query<Vorhanden>("SELECT id, idem_hash, erstellt, status, gesamt_cent, waehrung FROM bestellungen WHERE idem_schluessel = $1", [key])).rows[0]);

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function pruefeKorb(positionen: readonly Wunsch[]): Wunsch[] {
  const merged = fasseZusammen(positionen);
  try { pruefeWarenkorb(merged); } catch (e) {
    if (e instanceof RechenFehler) throw new HttpFehler("ungueltig", e.grund === "menge" ? `Menge je Artikel 1 bis ${MAX_MENGE}` : `Höchstens ${MAX_POSITIONEN} verschiedene Artikel`);
    throw e;
  }
  return merged;
}

type Angelegt = { id: string; erstellt: Date; idem_hash: string };

async function legeAn(ctx: Ctx, nutzerId: string | null, key: string, hash: string, k: { waehrung: string; positionen: Gefuellt[] }, b: z.output<typeof CheckoutBody>, versand: { id: string; name: string; preisCent: number; steuersatz: number }, land: string | null, pfandSteuersatz: number | null): Promise<Angelegt> {
  return db(ctx).tx(nutzerId, async (c) => {
    const warenwert = k.positionen.reduce((a, p) => a + p.preisCent * p.menge, 0);
    const rabatt = await rabattErgebnis(c, b.rabattcode, warenwert, true);
    if (rabatt.fehler) throw new HttpFehler("konflikt", "Der Rabattcode ist nicht gültig", { grund: "rabatt", rabattFehler: rabatt.fehler });
    const s = summenMitPfand(k.positionen, rabatt.rabattCent, versand.preisCent);
    if (s.gesamtCent < 1) throw new HttpFehler("ungueltig", "Der Gesamtbetrag muss größer als 0 sein");
    const ins = await c.query<{ id: string; erstellt: Date }>(
      `INSERT INTO bestellungen (nutzer_id, waehrung, warenwert_cent, rabatt_cent, rabattcode_id, rabatt_code, versandart, versandart_name, versand_cent, versand_steuersatz, gesamt_cent,
                                 name, email, telefon, lieferadresse, rechnungsadresse, notiz, idem_schluessel, idem_hash, pfand_cent, pfand_steuersatz, land)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
       ON CONFLICT (idem_schluessel) DO NOTHING RETURNING id, erstellt`,
      [nutzerId, k.waehrung, s.warenwertCent, s.rabattCent, rabatt.code?.id ?? null, rabatt.code?.code ?? null, versand.id, versand.name, s.versandCent, versand.steuersatz, s.gesamtCent,
        b.name, b.email, b.telefon ?? null, b.lieferadresse, b.rechnungsadresse ?? null, b.notiz ?? null, key, hash, s.pfandCent, s.pfandCent > 0 ? pfandSteuersatz : null, land]);
    // Zweiter gleichzeitiger Aufruf mit demselben Schlüssel: diese tx zurückrollen (auch die Rabatt-Sperre), der Aufrufer liest die andere.
    if (!ins.rows[0]) throw new Verloren();
    const { id, erstellt } = ins.rows[0];
    const anteile = verteile(k.positionen.map((p) => p.preisCent * p.menge), s.rabattCent);
    for (const [i, p] of k.positionen.entries()) {
      await c.query(
        `INSERT INTO positionen (bestellung_id, position, produkt_id, varianten_id, sku, titel, varianten_label, menge, einzelpreis_cent, steuersatz, rabatt_cent, pfand_cent)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [id, i + 1, p.produktId, p.variantenId, p.sku, p.titel, p.variantenLabel, p.menge, p.preisCent, p.steuersatz, anteile[i], p.pfandCent]);
    }
    await ctx.audit.log(c, { aktion: "angelegt", ziel: id, details: { gesamtCent: s.gesamtCent, positionen: k.positionen.length, rabatt: rabatt.code !== null } });
    const row = (await c.query<BestellZeile>(`SELECT ${SPALTEN} FROM bestellungen WHERE id = $1`, [id])).rows[0]!;
    await sendeMail(ctx, c, "aufgegeben", row, await ladePositionen(c, id));
    return { id, erstellt, idem_hash: hash };
  });
}

/** Zahlung über den Port starten und die URL an der Bestellung merken. Scheitert der Port: 503 mit ID und Link, die Bestellung bleibt offen. */
async function zahlungFuer(ctx: Ctx, id: string, erstellt: Date, gesamt: number, waehrung: string): Promise<string> {
  const link = linkPfad(ctx, id, erstellt);
  let z: { id: string; url: string };
  try {
    z = await starteZahlung(ctx, id, gesamt, waehrung);
  } catch (e) {
    ctx.log("error", "bestellung: Zahlung starten fehlgeschlagen", { bestellungId: id, fehler: e instanceof Error ? e.name : "unbekannt" });
    throw new HttpFehler("ueberlastet", "Die Zahlung konnte nicht gestartet werden. Bitte versuche es mit demselben Link noch einmal.", { id, link });
  }
  await db(ctx).tx(null, (c) => c.query("UPDATE bestellungen SET zahlung_id = $2, zahlung_url = $3, geaendert = now() WHERE id = $1 AND (zahlung_id IS DISTINCT FROM $2 OR zahlung_url IS DISTINCT FROM $3)", [id, z.id, z.url]));
  return z.url;
}

// ---------------------------------------------------------------- Lesen

const ansicht = (b: BestellZeile & { zahlung_url?: string | null }, pos: readonly PosZeile[]) => ({
  id: b.id, status: b.status, erstellt: b.erstellt.toISOString(),
  positionen: pos.map((p) => ({ titel: p.titel, variantenLabel: p.varianten_label, menge: p.menge, einzelpreisCent: p.einzelpreis_cent, rabattCent: p.rabatt_cent, summeCent: p.einzelpreis_cent * p.menge - p.rabatt_cent, ...(p.pfand_cent > 0 ? { pfandCent: p.pfand_cent } : {}) })),
  warenwertCent: b.warenwert_cent, rabattCent: b.rabatt_cent, pfandCent: b.pfand_cent, land: b.land, versandCent: b.versand_cent, gesamtCent: b.gesamt_cent, waehrung: b.waehrung, erstattetCent: b.erstattet_cent,
  versandartName: b.versandart_name, name: b.name, lieferadresse: b.lieferadresse, sendungsnummer: b.sendungsnummer,
});

/** Kein Treffer, falsches, abgelaufenes oder gesperrtes Token: immer dieselbe 404 (kein Abklopfen). */
async function ladeViaToken(ctx: Ctx, token: string): Promise<BestellZeile> {
  const id = pruefeToken(schluessel(ctx), token);
  const b = id ? await db(ctx).tx(null, async (c) => (await c.query<BestellZeile>(`SELECT ${SPALTEN} FROM bestellungen WHERE id = $1 AND gesperrt_am IS NULL`, [id])).rows[0]) : undefined;
  if (!b) throw new HttpFehler("nicht_gefunden", "Bestellung nicht gefunden");
  return b;
}

const Cursor = z.string().regex(/^[A-Za-z0-9_-]{10,200}$/);
const ListeQuery = z.object({
  status: z.enum(STATUS).optional(),
  q: z.string().trim().min(2).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  nach: Cursor.optional(),
}).strict();
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

const RabattBody = z.object({
  code: z.string().min(3).max(40).transform(normalisiereCode).pipe(z.string().regex(/^[A-Z0-9][A-Z0-9_-]{2,39}$/)),
  prozent: z.number().int().min(1).max(100).optional(),
  betragCent: z.number().int().min(1).max(100_000_000).optional(),
  mindestwertCent: z.number().int().min(0).max(100_000_000).default(0),
  maxNutzungen: z.number().int().min(1).max(1_000_000).nullable().default(null),
  gueltigBis: z.iso.datetime({ offset: true }).nullable().default(null),
  aktiv: z.boolean().default(true),
}).strict().refine((r) => (r.prozent === undefined) !== (r.betragCent === undefined), { message: "genau eins von prozent oder betragCent", path: ["prozent"] });
const RabattAenderung = z.object({
  aktiv: z.boolean().optional(),
  mindestwertCent: z.number().int().min(0).max(100_000_000).optional(),
  maxNutzungen: z.number().int().min(1).max(1_000_000).nullable().optional(),
  gueltigBis: z.iso.datetime({ offset: true }).nullable().optional(),
}).strict().refine((r) => Object.keys(r).length > 0, { message: "nichts zu ändern" });

const rabattAnsicht = (r: { id: string; code: string; prozent: number | null; betrag_cent: number | null; mindestwert_cent: number; max_nutzungen: number | null; gueltig_bis: Date | null; aktiv: boolean; genutzt?: string | number }) => ({
  id: r.id, code: r.code, prozent: r.prozent, betragCent: r.betrag_cent, mindestwertCent: r.mindestwert_cent, maxNutzungen: r.max_nutzungen,
  gueltigBis: r.gueltig_bis ? r.gueltig_bis.toISOString() : null, aktiv: r.aktiv, ...(r.genutzt === undefined ? {} : { genutzt: Number(r.genutzt) }),
});
// Port `kauf_pruefen` (Vertrag von `bewertungen`, docs/kernel/verbindungen.md): hat dieser Käufer das Produkt gekauft und bezahlt?
const KaufEin = z.object({
  produktId: Uuid,
  kaeufer: z.union([z.object({ konto: Uuid }).strict(), z.object({ token: z.string().min(1).max(200) }).strict()]),
}).strict();
const KaufAus = z.object({ bestellungId: Uuid.nullable() }).strict();
/** Gekauft = bezahlt oder versendet (auch teilweise erstattet), nicht verfallen, nicht ganz erstattet, nicht gesperrt (S3 `SHOP_BOUGHT_STATUSES`). */
async function kaufPruefen(ein: z.output<typeof KaufEin>, ctx: Ctx): Promise<z.output<typeof KaufAus>> {
  const nachToken = "token" in ein.kaeufer;
  // Unbekanntes, falsches oder abgelaufenes Token ist kein Fehler, sondern „kein Kauf“.
  const wer = "token" in ein.kaeufer ? pruefeToken(schluessel(ctx), ein.kaeufer.token) : ein.kaeufer.konto;
  if (!wer) return { bestellungId: null };
  const { rows } = await db(ctx).tx(null, (c) => c.query<{ id: string }>(
    `SELECT b.id FROM bestellungen b
      WHERE ${nachToken ? "b.id" : "b.nutzer_id"} = $1 AND b.status IN ('bezahlt', 'versendet') AND b.gesperrt_am IS NULL
        AND EXISTS (SELECT 1 FROM positionen p WHERE p.bestellung_id = b.id AND p.produkt_id = $2)
      ORDER BY b.erstellt DESC, b.id DESC LIMIT 1`, [wer, ein.produktId]));
  return { bestellungId: rows[0]?.id ?? null };
}

// Port `fuer_reklamation` (Vertrag von `reklamation`, docs/kernel/verbindungen.md): die Bestellung zum Token (Kundin) oder zur ID (Admin).
const ReklEin = z.object({ token: z.string().min(1).max(200) }).strict().or(z.object({ id: Uuid }).strict());
const ReklAus = z.object({
  bestellung: z.object({
    id: Uuid, nutzerId: Uuid.nullable(), status: z.enum(STATUS), waehrung: z.string(), gesamtCent: z.number().int(), erstattetCent: z.number().int(),
    bezahltAm: z.iso.datetime({ offset: true }).nullable(), versendetAm: z.iso.datetime({ offset: true }).nullable(),
    name: z.string().nullable(), email: z.string().nullable(), zahlungReferenz: z.string(),
  }).strict().nullable(),
}).strict();
/** Falsches, abgelaufenes, gesperrtes oder unbekanntes Token und gesperrte ID sind `bestellung: null`, kein Fehler. Prüft keine Nutzerrechte. */
async function fuerReklamation(ein: z.output<typeof ReklEin>, ctx: Ctx): Promise<z.output<typeof ReklAus>> {
  const id = "token" in ein ? pruefeToken(schluessel(ctx), ein.token) : ein.id;
  if (!id) return { bestellung: null };
  const b = (await db(ctx).tx(null, (c) => c.query<{
    id: string; nutzer_id: string | null; status: (typeof STATUS)[number]; waehrung: string; gesamt_cent: number; erstattet_cent: number;
    bezahlt_am: Date | null; versendet_am: Date | null; name: string | null; email: string | null;
  }>(`SELECT id, nutzer_id, status, waehrung, gesamt_cent, erstattet_cent, bezahlt_am, versendet_am, name, email FROM bestellungen WHERE id = $1 AND gesperrt_am IS NULL`, [id]))).rows[0];
  if (!b) return { bestellung: null };
  return { bestellung: {
    id: b.id, nutzerId: b.nutzer_id, status: b.status, waehrung: b.waehrung, gesamtCent: b.gesamt_cent, erstattetCent: b.erstattet_cent,
    bezahltAm: b.bezahlt_am?.toISOString() ?? null, versendetAm: b.versendet_am?.toISOString() ?? null, name: b.name, email: b.email, zahlungReferenz: `${REFERENZ}${b.id}`,
  } };
}

const RABATT_SPALTEN = "id, code, prozent, betrag_cent, mindestwert_cent, max_nutzungen, gueltig_bis, aktiv";

export default defineModul({
  name: "bestellung",
  version: "0.2.0",
  zweck: "Warenkorb, Checkout (Gast und Konto), Rabattcodes, Bestellstatus, Versand.",
  status: "live",
  // Noch nicht gemessen (null): `npm run messen` trägt die Werte ein, danach `npm run katalog`.
  bedarf: { ramMb: 36, cpuKerne: 0, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["katalog", "zahlung"],
  nutzt: [],
  config: BestellungConfig,
  rechte: ["bestellung.verwalten", "bestellung.rabatte"],
  secrets: [SCHLUESSEL_ENV],
  migrationen: join(__dirname, "../sql"),
  ui: {
    seiten: "./ui/seiten",
    admin: "./ui/admin",
    bloecke: "./ui/bloecke",
    navigation: [
      { label: "Warenkorb", pfad: "/bestellung/warenkorb" },
      { label: "Bestellungen", pfad: "/admin/bestellung", recht: "bestellung.verwalten" },
      { label: "Rabatte", pfad: "/admin/bestellung/rabatte", recht: "bestellung.rabatte" },
    ],
  },
  texte: {
    de: {
      sprache: "de-AT", gesamt: "Gesamt", pfand: "Pfand", nummer: "Bestellnummer",
      neueBestellungBetreff: "Neue Bestellung {nr}", neueBestellungTitel: "Neue bezahlte Bestellung", neueBestellungText: "{name} hat bestellt und bezahlt.",
      neueBestellungGrund: "Du bekommst diese Mail als Inhaber des Shops.", linkVerwaltung: "Bestellung in der Verwaltung öffnen", linkHinweisVerwaltung: "Bestellung in der Verwaltung:", sendungsnummer: "Sendungsnummer", grund: "Du bekommst diese Mail, weil du bei uns bestellt hast.",
      linkBezahlen: "Bestellung ansehen und bezahlen", linkAnsehen: "Bestellung ansehen", linkHinweis: "Status und Zahlung (Link bitte nicht weitergeben):",
      aufgegebenBetreff: "Deine Bestellung {nr}", aufgegebenTitel: "Danke für deine Bestellung",
      aufgegebenText: "Hallo {name}, wir haben deine Bestellung erhalten. Sie wird bearbeitet, sobald die Zahlung eingegangen ist.",
      bezahltBetreff: "Zahlung erhalten: Bestellung {nr}", bezahltTitel: "Deine Zahlung ist da",
      bezahltText: "Hallo {name}, deine Zahlung ist eingegangen. Wir bereiten den Versand vor.",
      versendetBetreff: "Bestellung {nr} ist unterwegs", versendetTitel: "Deine Bestellung ist unterwegs",
      versendetText: "Hallo {name}, deine Bestellung wurde versendet.",
      nachfassBetreff: "Deine Bestellung {nr} wartet auf die Zahlung", nachfassTitel: "Deine Bestellung ist noch offen",
      nachfassText: "Hallo {name}, deine Bestellung ist noch nicht bezahlt. Über den Link kannst du sie abschließen.",
    },
    en: {
      sprache: "en", gesamt: "Total", pfand: "Deposit", nummer: "Order number",
      neueBestellungBetreff: "New order {nr}", neueBestellungTitel: "New paid order", neueBestellungText: "{name} placed and paid an order.",
      neueBestellungGrund: "You receive this email as the owner of the shop.", linkVerwaltung: "Open order in the admin area", linkHinweisVerwaltung: "Order in the admin area:", sendungsnummer: "Tracking number", grund: "You receive this email because you placed an order with us.",
      linkBezahlen: "View and pay your order", linkAnsehen: "View your order", linkHinweis: "Status and payment (please do not share this link):",
      aufgegebenBetreff: "Your order {nr}", aufgegebenTitel: "Thank you for your order",
      aufgegebenText: "Hello {name}, we received your order. It will be processed once the payment has arrived.",
      bezahltBetreff: "Payment received: order {nr}", bezahltTitel: "Your payment has arrived",
      bezahltText: "Hello {name}, your payment has arrived. We are preparing the shipment.",
      versendetBetreff: "Order {nr} is on its way", versendetTitel: "Your order is on its way",
      versendetText: "Hello {name}, your order has been shipped.",
      nachfassBetreff: "Your order {nr} is waiting for payment", nachfassTitel: "Your order is still open",
      nachfassText: "Hello {name}, your order has not been paid yet. You can complete it with the link.",
    },
  },
  ports: {
    bloecke_pruefen: { ein: PruefEin, aus: PruefAus, fn: (ein: z.output<typeof PruefEin>) => pruefeBloecke(ein.bloecke) },
    kauf_pruefen: { ein: KaufEin, aus: KaufAus, fn: (ein: z.output<typeof KaufEin>, ctx) => kaufPruefen(ein, ctx as Ctx) },
    fuer_reklamation: { ein: ReklEin, aus: ReklAus, fn: (ein: z.output<typeof ReklEin>, ctx) => fuerReklamation(ein, ctx as Ctx) },
  },
  events: {
    sendet: { "bestellung.aufgegeben": Aufgegeben, "bestellung.bezahlt": Bezahlt, "bestellung.versendet": Versendet, "bestellung.storniert": Storniert },
    hoert: {
      "zahlung.eingegangen": zahlungEingegangen,
      "zahlung.erstattet": zahlungErstattet,
    },
  },
  mails: { "neue-bestellung": inhaberVorlage, aufgegeben: mailVorlage("aufgegeben"), bezahlt: mailVorlage("bezahlt"), versendet: mailVorlage("versendet"), nachfass: mailVorlage("nachfass") },
  jobs: {
    verfallen: { cron: "* * * * *", policy: "singleton", handler: (_d, ctx) => verfallenLassen(ctx as Ctx) },
    nachfassen: { cron: "* * * * *", policy: "singleton", handler: (_d, ctx) => nachfassen(ctx as Ctx) },
  },
  daten: [
    {
      tabelle: "bestellungen",
      personenbezug: ["nutzer_id", "name", "email", "telefon", "lieferadresse", "rechnungsadresse", "notiz"],
      zweck: "Vertragserfüllung",
      // Frist mit Rechtsquelle ist offen (RECHTLICH OFFEN): bis dahin sperren statt löschen, kein Löschjob.
      aufbewahrung: "gesetzlich",
    },
  ],
  // Art. 15: eigene Bestellungen (mit nutzer_id) samt Positionen, ohne Link.
  export: async (personId, ctx) => db(ctx as Ctx).tx(null, async (c) => {
    const { rows } = await c.query<BestellZeile & { telefon: string | null; notiz: string | null; rabatt_code: string | null }>(
      `SELECT ${SPALTEN}, telefon, notiz, rabatt_code FROM bestellungen WHERE nutzer_id = $1 ORDER BY erstellt, id`, [personId]);
    const bestellungen = [];
    for (const b of rows) bestellungen.push({ ...ansicht(b, await ladePositionen(c, b.id)), email: b.email, telefon: b.telefon, rechnungsadresse: b.rechnungsadresse, notiz: b.notiz, rabattCode: b.rabatt_code });
    return { bestellungen };
  }),
  // Art. 17, wiederholbar. Unbezahlte: Kontaktfelder leeren und verfallen. Bezahlte: sperren und vom Konto lösen, die Daten bleiben bis zur gesetzlichen Frist.
  loeschen: async (personId, ctx) => {
    await db(ctx as Ctx).tx(null, async (c) => {
      await c.query(
        `UPDATE bestellungen SET name = NULL, email = NULL, telefon = NULL, lieferadresse = NULL, rechnungsadresse = NULL, notiz = NULL,
                status = 'verfallen', nutzer_id = NULL, gesperrt_am = COALESCE(gesperrt_am, now()), geaendert = now()
          WHERE nutzer_id = $1 AND status IN ('offen', 'verfallen')`, [personId]);
      await c.query(
        "UPDATE bestellungen SET gesperrt_am = COALESCE(gesperrt_am, now()), nutzer_id = NULL, geaendert = now() WHERE nutzer_id = $1 AND status IN ('bezahlt', 'versendet', 'erstattet')", [personId]);
    });
  },
  smoke: async (ctx) => {
    if (schluessel(ctx as Ctx).length < SCHLUESSEL_MIN) throw new Error(`${SCHLUESSEL_ENV} muss mindestens ${SCHLUESSEL_MIN} Zeichen haben`);
    await ctx.db?.tx(null, async (c) => {
      await c.query("SELECT 1 FROM bestellungen LIMIT 1");
      await c.query("SELECT 1 FROM rabattcodes LIMIT 1");
    });
  },
  routen: (ctx) => {
    const rateOeffentlich = { max: ctx.config.rate.leseMax, fensterSek: 60 };
    const rateCheckout = { max: ctx.config.rate.checkoutMax, fensterSek: 60 };
    return [
    {
      // Gesamtpreis für Warenkorb und Kasse. Schreibt nichts.
      methode: "POST", pfad: "/api/bestellung/vorschau", oeffentlich: true, rate: rateOeffentlich, body: VorschauBody,
      handler: async ({ body }) => {
        const cfg = eingerichtet(ctx);
        const k = await holePreise(ctx, pruefeKorb(body.positionen));
        const versandart = body.versandart ? cfg.versandarten.find((v) => v.id === body.versandart) : undefined;
        if (body.versandart && !versandart) throw new HttpFehler("ungueltig", "Unbekannte Versandart");
        const warenwert = k.positionen.reduce((a, p) => a + p.preisCent * p.menge, 0);
        const rabatt = await db(ctx).tx(null, (c) => rabattErgebnis(c, body.rabattcode, warenwert, false));
        pfandSatz(ctx, k.positionen);
        const s = summenMitPfand(k.positionen, rabatt.rabattCent, versandart ? versandMitPreis(ctx, versandart).preisCent : 0);
        return {
          waehrung: k.waehrung,
          positionen: k.positionen.map((p) => ({
            produktId: p.produktId, variantenId: p.variantenId, titel: p.titel, variantenLabel: p.variantenLabel, menge: p.menge, einzelpreisCent: p.preisCent, summeCent: p.preisCent * p.menge, ...(p.pfandCent > 0 ? { pfandCent: p.pfandCent } : {}),
          })),
          warenwertCent: s.warenwertCent, rabattCent: s.rabattCent, pfandCent: s.pfandCent, rabattFehler: rabatt.fehler, versandarten: cfg.versandarten.map((v) => ({ id: v.id, name: v.name, preisCent: v.preisCent })),
          versandCent: s.versandCent, gesamtCent: s.gesamtCent, lieferlaender: ctx.config.lieferlaender ?? null,
        };
      },
    },
    {
      methode: "POST", pfad: "/api/bestellung/checkout", oeffentlich: true, rate: rateCheckout, body: CheckoutBody,
      handler: async ({ nutzer, body, req }) => {
        const cfg = eingerichtet(ctx);
        if (!ctx.config.gastCheckout && !nutzer) throw new HttpFehler("nicht_angemeldet", "Bitte melde dich an, um zu bestellen");
        const rohKey = req.headers["idempotency-key"];
        const key = typeof rohKey === "string" && IDEM.test(rohKey) ? rohKey : null;
        if (!key) throw new HttpFehler("ungueltig", "Header Idempotency-Key fehlt oder ist ungültig (8 bis 100 Zeichen: A-Z a-z 0-9 _ -)");
        const versand = cfg.versandarten.find((v) => v.id === body.versandart);
        if (!versand) throw new HttpFehler("ungueltig", "Unbekannte Versandart");
        const versandMitSatz = versandMitPreis(ctx, versand);
        const korb = pruefeKorb(body.positionen);
        const land = pruefeLand(ctx, body.land);
        const hash = sha256(JSON.stringify({
          p: korb.map((p) => [p.produktId, p.variantenId, p.menge]).sort((a, b) => String(a).localeCompare(String(b))), v: body.versandart,
          r: body.rabattcode ? normalisiereCode(body.rabattcode) : null, n: body.name, e: body.email, t: body.telefon ?? null, l: body.lieferadresse,
          ra: body.rechnungsadresse ?? null, no: body.notiz ?? null, u: nutzer?.id ?? null, ...(land ? { la: land } : {}),
        }));
        let zeile: Vorhanden | undefined = await finde(ctx, key);
        if (!zeile) {
          const preise = await holePreise(ctx, korb);
          const pfandSteuersatz = pfandSatz(ctx, preise.positionen);
          try {
            const a = await legeAn(ctx, nutzer?.id ?? null, key, hash, preise, body, versandMitSatz, land, pfandSteuersatz);
            zeile = await finde(ctx, key);
            if (!zeile || zeile.id !== a.id) throw new Error("bestellung: angelegte Bestellung nicht lesbar");
          } catch (e) {
            if (!(e instanceof Verloren)) throw e;
            zeile = await finde(ctx, key);
            if (!zeile) throw e;
          }
        }
        if (zeile.idem_hash !== hash) throw new HttpFehler("konflikt", "Der Idempotency-Key wurde schon mit anderem Inhalt benutzt", { grund: "idempotency_key_wiederverwendet" });
        const link = linkPfad(ctx, zeile.id, zeile.erstellt);
        const zahlungUrl = zeile.status === "offen" ? await zahlungFuer(ctx, zeile.id, zeile.erstellt, zeile.gesamt_cent, zeile.waehrung.trim()) : null;
        return new Antwort(201, { id: zeile.id, link, zahlungUrl });
      },
    },
    {
      // Token im Body statt im Pfad: der Kernel schreibt den Pfad bei Fehlern ins Log.
      methode: "POST", pfad: "/api/bestellung/ansehen", oeffentlich: true, rate: rateOeffentlich, body: TokenBody,
      handler: async ({ body }) => {
        const b = await ladeViaToken(ctx, body.token);
        return ansicht(b, await db(ctx).tx(null, (c) => ladePositionen(c, b.id)));
      },
    },
    {
      methode: "POST", pfad: "/api/bestellung/bezahlen", oeffentlich: true, rate: rateCheckout, body: TokenBody,
      handler: async ({ body }) => {
        const b = await ladeViaToken(ctx, body.token);
        if (b.status !== "offen") throw new HttpFehler("konflikt", "Die Bestellung ist nicht mehr offen");
        return { zahlungUrl: await zahlungFuer(ctx, b.id, b.erstellt, b.gesamt_cent, b.waehrung.trim()) };
      },
    },
    {
      methode: "GET", pfad: "/api/bestellung", recht: "bestellung.verwalten", query: ListeQuery,
      handler: async ({ query }) => {
        let cursor: [string, string] | null = null;
        if (query.nach) {
          try {
            const j = z.tuple([z.string().max(40), Uuid]).parse(JSON.parse(Buffer.from(query.nach, "base64url").toString("utf8")));
            cursor = [j[0], j[1]];
          } catch { throw new HttpFehler("ungueltig", "nach ist kein gültiger Cursor"); }
        }
        const werte: unknown[] = [];
        const w: string[] = [];
        if (query.status) { werte.push(query.status); w.push(`b.status = $${werte.length}`); }
        if (cursor) { werte.push(cursor[0], cursor[1]); w.push(`(b.erstellt, b.id) < ($${werte.length - 1}::timestamptz, $${werte.length}::uuid)`); }
        if (query.q) {
          werte.push(`%${likeEscape(query.q)}%`, `${likeEscape(query.q.toLowerCase())}%`);
          w.push(`(b.name ILIKE $${werte.length - 1} ESCAPE '\\' OR b.email ILIKE $${werte.length - 1} ESCAPE '\\' OR b.id::text LIKE $${werte.length} ESCAPE '\\')`);
        }
        werte.push(query.limit + 1);
        const { rows } = await db(ctx).tx(null, (c) => c.query<{ id: string; status: string; erstellt: Date; ts: string; name: string | null; gesamt_cent: number; waehrung: string; anzahl: number }>(
          `SELECT b.id, b.status, b.erstellt, to_char(b.erstellt AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ts, b.name, b.gesamt_cent, b.waehrung,
                  (SELECT count(*)::int FROM positionen p WHERE p.bestellung_id = b.id) AS anzahl
             FROM bestellungen b ${w.length ? `WHERE ${w.join(" AND ")}` : ""} ORDER BY b.erstellt DESC, b.id DESC LIMIT $${werte.length}`, werte));
        const seite = rows.slice(0, query.limit);
        const letzte = seite[seite.length - 1];
        return {
          bestellungen: seite.map((r) => ({ id: r.id, status: r.status, erstellt: r.erstellt.toISOString(), name: r.name, gesamtCent: r.gesamt_cent, waehrung: r.waehrung.trim(), anzahlPositionen: r.anzahl })),
          weiter: rows.length > query.limit && letzte ? Buffer.from(JSON.stringify([letzte.ts, letzte.id])).toString("base64url") : null,
        };
      },
    },
    {
      methode: "GET", pfad: "/api/bestellung/admin/:id", recht: "bestellung.verwalten",
      handler: async ({ params }) => {
        const id = Uuid.safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Bestellung nicht gefunden");
        return db(ctx).tx(null, async (c) => {
          const b = (await c.query<BestellZeile & { telefon: string | null; notiz: string | null; rabatt_code: string | null; zahlung_id: string | null; bezahlt_am: Date | null; versendet_am: Date | null; gesperrt_am: Date | null }>(
            `SELECT ${SPALTEN}, telefon, notiz, rabatt_code, zahlung_id, bezahlt_am, versendet_am, gesperrt_am FROM bestellungen WHERE id = $1`, [id.data])).rows[0];
          if (!b) throw new HttpFehler("nicht_gefunden", "Bestellung nicht gefunden");
          const erst = (await c.query<{ erstattung_id: string; betrag_cent: number; zeit: Date }>("SELECT erstattung_id, betrag_cent, zeit FROM erstattungen WHERE bestellung_id = $1 ORDER BY zeit", [id.data])).rows;
          return {
            ...ansicht(b, await ladePositionen(c, b.id)),
            email: b.email, telefon: b.telefon, rechnungsadresse: b.rechnungsadresse, notiz: b.notiz, rabattCode: b.rabatt_code, zahlungId: b.zahlung_id,
            bezahltAm: b.bezahlt_am?.toISOString() ?? null, versendetAm: b.versendet_am?.toISOString() ?? null, gesperrt: b.gesperrt_am !== null,
            erstattungen: erst.map((e) => ({ id: e.erstattung_id, betragCent: e.betrag_cent, zeit: e.zeit.toISOString() })),
          };
        });
      },
    },
    {
      methode: "POST", pfad: "/api/bestellung/:id/versendet", recht: "bestellung.verwalten",
      body: z.object({ sendungsnummer: z.string().trim().min(1).max(100).optional() }).strict(),
      handler: async ({ nutzer, params, body }) => {
        const id = Uuid.safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Bestellung nicht gefunden");
        await db(ctx).tx(nutzer!.id, async (c) => {
          const r = await c.query<BestellZeile>(
            `UPDATE bestellungen SET status = 'versendet', versendet_am = now(), sendungsnummer = $2, geaendert = now()
              WHERE id = $1 AND status = ANY($3::text[]) RETURNING ${SPALTEN}`, [id.data, body.sendungsnummer ?? null, ["bezahlt"]]);
          const b = r.rows[0];
          if (!b) {
            const da = await c.query("SELECT 1 FROM bestellungen WHERE id = $1", [id.data]);
            throw da.rowCount ? new HttpFehler("konflikt", "Nur bezahlte Bestellungen lassen sich als versendet markieren") : new HttpFehler("nicht_gefunden", "Bestellung nicht gefunden");
          }
          await ctx.events.senden(c, "bestellung.versendet", { id: b.id, sendungsnummer: b.sendungsnummer });
          await ctx.audit.log(c, { aktion: "versendet", ziel: b.id, details: { mitSendungsnummer: b.sendungsnummer !== null } });
          await sendeMail(ctx, c, "versendet", b, await ladePositionen(c, b.id));
        });
        return { ok: true };
      },
    },
    {
      methode: "GET", pfad: "/api/bestellung/rabatte", recht: "bestellung.rabatte",
      handler: async () => {
        const { rows } = await db(ctx).tx(null, (c) => c.query<Parameters<typeof rabattAnsicht>[0]>(
          `SELECT ${RABATT_SPALTEN.split(", ").map((s) => `r.${s}`).join(", ")},
                  (SELECT count(*) FROM bestellungen b WHERE b.rabattcode_id = r.id AND b.status <> 'verfallen') AS genutzt
             FROM rabattcodes r ORDER BY r.erstellt DESC, r.id`));
        return { rabatte: rows.map(rabattAnsicht) };
      },
    },
    {
      methode: "POST", pfad: "/api/bestellung/rabatte", recht: "bestellung.rabatte", body: RabattBody,
      handler: async ({ nutzer, body }) => {
        try {
          const r = await db(ctx).tx(nutzer!.id, async (c) => {
            const z = (await c.query<Parameters<typeof rabattAnsicht>[0]>(
              `INSERT INTO rabattcodes (code, prozent, betrag_cent, mindestwert_cent, max_nutzungen, gueltig_bis, aktiv) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${RABATT_SPALTEN}`,
              [body.code, body.prozent ?? null, body.betragCent ?? null, body.mindestwertCent, body.maxNutzungen, body.gueltigBis, body.aktiv])).rows[0]!;
            await ctx.audit.log(c, { aktion: "rabatt_angelegt", ziel: z.id, details: { code: z.code } });
            return z;
          });
          return new Antwort(201, rabattAnsicht(r));
        } catch (e) {
          if ((e as { code?: string }).code === "23505") throw new HttpFehler("konflikt", "Diesen Code gibt es schon", { grund: "code_doppelt" });
          throw e;
        }
      },
    },
    {
      methode: "PUT", pfad: "/api/bestellung/rabatte/:id", recht: "bestellung.rabatte", body: RabattAenderung,
      handler: async ({ nutzer, params, body }) => {
        const id = Uuid.safeParse(params.id);
        if (!id.success) throw new HttpFehler("nicht_gefunden", "Rabattcode nicht gefunden");
        const r = await db(ctx).tx(nutzer!.id, async (c) => {
          const z = (await c.query<Parameters<typeof rabattAnsicht>[0]>(
            `UPDATE rabattcodes SET aktiv = COALESCE($2, aktiv), mindestwert_cent = COALESCE($3, mindestwert_cent),
                    max_nutzungen = CASE WHEN $4::boolean THEN $5 ELSE max_nutzungen END, gueltig_bis = CASE WHEN $6::boolean THEN $7 ELSE gueltig_bis END, geaendert = now()
              WHERE id = $1 RETURNING ${RABATT_SPALTEN}`,
            [id.data, body.aktiv ?? null, body.mindestwertCent ?? null, "maxNutzungen" in body, body.maxNutzungen ?? null, "gueltigBis" in body, body.gueltigBis ?? null])).rows[0];
          if (!z) throw new HttpFehler("nicht_gefunden", "Rabattcode nicht gefunden");
          await ctx.audit.log(c, { aktion: "rabatt_geaendert", ziel: z.id, details: { code: z.code, felder: Object.keys(body) } });
          return z;
        });
        return rabattAnsicht(r);
      },
    },
    ];
  },
});
