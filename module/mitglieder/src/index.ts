import { createHash } from "node:crypto";
import { join } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext, type Nutzer } from "@mylib/kernel";
import { parseCent, parseCsv, parseDatum } from "./csv";
import { erzeugePain008, normalisiereIban, PAIN_VERSION, pruefeGlaeubigerId, pruefeIban, sepaText, sequenzTyp, type Sequenz } from "./sepa";

/**
 * Modul `mitglieder` (A4, docs/kernel/module/mitglieder.md): Mitgliederverwaltung für Vereine mit SEPA-Lastschrift (A4s, `sepa.ts`), ohne Dienstplan.
 * Beitragsrechnungen über den Port `rechnungen.offen_anlegen` (kein Import), Zahlungsabgleich per CSV nach Config, Mahnstufen
 * und Löschfrist aus der Config. Beträge sind ganze Cent, nie Float. Die Werte, die der Verein festlegt, haben kein Raten:
 * `loeschfristTage` null, `csv` null, `mahnstufen` [].
 */

const Csv = z.object({
  trennzeichen: z.string().length(1).refine((c) => !['"', "\n", "\r"].includes(c), "Trennzeichen darf kein Anführungszeichen oder Zeilenumbruch sein"),
  dezimal: z.enum([",", "."]),
  datumsformat: z.enum(["TT.MM.JJJJ", "JJJJ-MM-TT"]),
  /** Namen der Spalten in der Kopfzeile (erste Zeile der Datei). */
  spalten: z.object({
    datum: z.string().min(1), betrag: z.string().min(1), verwendungszweck: z.string().min(1), auftraggeber: z.string().min(1).optional(),
  }).strict(),
}).strict().refine((c) => c.trennzeichen !== c.dezimal, { message: "Trennzeichen und Dezimalzeichen müssen verschieden sein", path: ["dezimal"] });

export const MitgliederConfig = z.object({
  /** Tage nach dem Austritt, dann löscht der Job. null (Standard) = der Job tut nichts; den Wert legt der Verein fest. */
  loeschfristTage: z.number().int().min(0).max(36_500).nullable().default(null),
  /** Stufe n mahnt `tageNachFaellig` Tage nach Fälligkeit. Aufsteigend. Standard: keine Mahnung. */
  mahnstufen: z.array(z.object({ tageNachFaellig: z.number().int().min(0).max(3650) }).strict()).max(10).default([])
    .refine((s) => s.every((x, i) => i === 0 || x.tageNachFaellig > s[i - 1]!.tageNachFaellig), "tageNachFaellig muss aufsteigen"),
  /** Bankformat der CSV. null (Standard) = Import abgelehnt; das Format wird nie geraten. */
  csv: Csv.nullable().default(null),
  /** SEPA-Lastschrift. Alles null (Standard) = Lauf abgelehnt; Version und Gläubiger-Daten legt der Verein fest, nie raten. */
  sepa: z.object({
    version: z.literal(PAIN_VERSION).nullable().default(null),
    glaeubigerId: z.string().trim().min(1).refine(pruefeGlaeubigerId, "Gläubiger-ID: Prüfziffer falsch").nullable().default(null),
    glaeubigerName: z.string().trim().min(1).max(200).refine((k) => sepaText(k, 70).length > 0, "Gläubiger-Name braucht lateinische Buchstaben oder Ziffern").nullable().default(null),
    glaeubigerIban: z.string().trim().min(1).refine(pruefeIban, "IBAN: Prüfziffer falsch").nullable().default(null),
    glaeubigerBic: z.string().trim().regex(/^[A-Za-z]{6}[A-Za-z0-9]{2}([A-Za-z0-9]{3})?$/, "BIC ungültig").nullable().default(null),
  }).strict().default({ version: null, glaeubigerId: null, glaeubigerName: null, glaeubigerIban: null, glaeubigerBic: null }),
}).strict();
export type MitgliederConfig = z.output<typeof MitgliederConfig>;
type Ctx = ModulKontext<MitgliederConfig>;

const MAX_CSV_BYTES = 2 * 1024 * 1024;
const HEUTE = "(now() AT TIME ZONE 'Europe/Vienna')::date";
const Id = z.uuid();
const Text = (max: number) => z.string().trim().min(1).max(max);
const Datum = z.iso.date();
const Email = z.email().max(320).transform((e) => e.toLowerCase());

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("mitglieder braucht eine Datenbank");
  return ctx.db;
}
const idOderWeg = (s: string | undefined) => {
  const p = Id.safeParse(s);
  if (!p.success) throw new HttpFehler("nicht_gefunden", "Mitglied nicht gefunden");
  return p.data;
};
const angemeldet = (n: Nutzer | null): Nutzer => {
  if (!n) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
  return n;
};

const MITGLIED = `m.id, m.user_id, m.vorname, m.nachname, m.email, m.adresse, m.mitgliedsart_id, a.name AS mitgliedsart,
  a.beitrag_cent AS art_beitrag_cent, a.steuersatz::float AS art_steuersatz, m.eintritt_am::text AS eintritt_am, m.austritt_am::text AS austritt_am`;
const BEITRAG = `id, jahr, betrag_cent, rechnung_id, rechnung_nummer, faellig::text AS faellig, bezahlt_cent, status, mahnstufe, gemahnt_am`;
const EINWILLIGUNG = `id, typ, erteilt_am, widerrufen_am`;

/** Alle Daten eines Mitglieds (Export Art. 15, auch für `GET /ich`). */
async function vollstaendig(c: PoolClient, mitgliedId: string) {
  const m = (await c.query(`SELECT ${MITGLIED} FROM mitglied m JOIN mitgliedsart a ON a.id = m.mitgliedsart_id WHERE m.id = $1`, [mitgliedId])).rows[0];
  if (!m) return null;
  const beitraege = (await c.query(`SELECT ${BEITRAG} FROM beitrag WHERE mitglied_id = $1 ORDER BY jahr`, [mitgliedId])).rows;
  const zahlungen = (await c.query(
    `SELECT z.id, z.beitrag_id, z.datum::text AS datum, z.betrag_cent, z.verwendungszweck, z.auftraggeber, z.importiert
       FROM zahlung z JOIN beitrag b ON b.id = z.beitrag_id WHERE b.mitglied_id = $1 ORDER BY z.datum, z.importiert`, [mitgliedId])).rows;
  const einwilligungen = (await c.query(`SELECT ${EINWILLIGUNG} FROM einwilligung WHERE mitglied_id = $1 ORDER BY erteilt_am`, [mitgliedId])).rows;
  const mandate = (await c.query(
    `SELECT id, mandats_id, kontoinhaber, iban, bic, unterschrieben_am::text AS unterschrieben_am, einmalig, widerrufen_am::text AS widerrufen_am FROM mandat WHERE mitglied_id = $1 ORDER BY erstellt`, [mitgliedId])).rows;
  return { mitglied: m, beitraege, zahlungen, einwilligungen, mandate };
}

const MitgliedNeu = z.object({
  vorname: Text(200), nachname: Text(200), email: Email.nullable().default(null), adresse: z.string().trim().max(500).default(""),
  mitgliedsartId: Id, eintrittAm: Datum, userId: Id.nullable().default(null),
}).strict();
const MitgliedAenderung = z.object({
  vorname: Text(200), nachname: Text(200), email: Email.nullable(), adresse: z.string().trim().max(500),
  mitgliedsartId: Id, eintrittAm: Datum, userId: Id.nullable(),
}).partial().strict();

const SPALTE: Record<string, string> = {
  vorname: "vorname", nachname: "nachname", email: "email", adresse: "adresse",
  mitgliedsartId: "mitgliedsart_id", eintrittAm: "eintritt_am", userId: "user_id",
};

function pgFehler(e: unknown): never {
  const code = (e as { code?: string }).code;
  if (code === "23505") throw new HttpFehler("konflikt", "Dieser Wert ist schon vergeben (Nutzer-Verknüpfung oder Name)");
  if (code === "23503") throw new HttpFehler("ungueltig", "Die Mitgliedsart gibt es nicht");
  throw e;
}

/** Darf `nutzer` die Daten von Mitglied `id` verändern? Verwalter immer, sonst nur das verknüpfte Mitglied selbst. */
async function darfEinwilligung(c: PoolClient, nutzer: Nutzer, id: string): Promise<void> {
  if (nutzer.rechte.has("mitglieder.verwalten")) return;
  const r = await c.query("SELECT 1 FROM mitglied WHERE id = $1 AND user_id = $2", [id, nutzer.id]);
  if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Mitglied nicht gefunden");
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Offener Beitrag, dessen Rechnungsnummer im Verwendungszweck steht (Großschreibung egal, an Wortgrenzen). Längste Nummer gewinnt. */
async function findeBeitrag(c: PoolClient, zweck: string): Promise<{ id: string; betrag_cent: number; bezahlt_cent: number } | null> {
  const { rows } = await c.query<{ id: string; betrag_cent: number; bezahlt_cent: number; rechnung_nummer: string }>(
    `SELECT id, betrag_cent, bezahlt_cent, rechnung_nummer FROM beitrag
      WHERE status = 'offen' AND position(upper(rechnung_nummer) in upper($1)) > 0
      ORDER BY length(rechnung_nummer) DESC FOR UPDATE`, [zweck]);
  return rows.find((b) => new RegExp(`(^|[^A-Za-z0-9])${escapeRegex(b.rechnung_nummer)}($|[^A-Za-z0-9])`, "i").test(zweck)) ?? null;
}

interface ImportErgebnis { neu: number; dubletten: number; zugeordnet: number; ohneZuordnung: number; fehler: { zeile: number; grund: string }[] }

async function importiere(ctx: Ctx, text: string, nutzerId: string): Promise<ImportErgebnis> {
  const csv = ctx.config.csv;
  if (!csv) throw new HttpFehler("ungueltig", "CSV-Spalten in der Config festlegen");
  let zeilen;
  try { zeilen = parseCsv(text, csv.trennzeichen); } catch (e) { throw new HttpFehler("ungueltig", e instanceof Error ? e.message : "CSV nicht lesbar"); }
  const kopf = zeilen.shift();
  if (!kopf) throw new HttpFehler("ungueltig", "Die Datei ist leer");
  const idx = (name: string | undefined): number => (name === undefined ? -1 : kopf.felder.findIndex((f) => f.trim() === name));
  const sp = { datum: idx(csv.spalten.datum), betrag: idx(csv.spalten.betrag), zweck: idx(csv.spalten.verwendungszweck), name: idx(csv.spalten.auftraggeber) };
  for (const [feld, i] of [["datum", sp.datum], ["betrag", sp.betrag], ["verwendungszweck", sp.zweck]] as const) {
    if (i < 0) throw new HttpFehler("ungueltig", `Spalte für ${feld} fehlt in der Kopfzeile der Datei`);
  }
  const erg: ImportErgebnis = { neu: 0, dubletten: 0, zugeordnet: 0, ohneZuordnung: 0, fehler: [] };
  const gesehen = new Map<string, number>();
  await db(ctx).tx(nutzerId, async (c) => {
    for (const z of zeilen) {
      const datum = parseDatum(z.felder[sp.datum] ?? "", csv.datumsformat);
      if (!datum) { erg.fehler.push({ zeile: z.zeile, grund: `Datum ungültig (erwartet ${csv.datumsformat})` }); continue; }
      const cent = parseCent(z.felder[sp.betrag] ?? "", csv.dezimal);
      if (cent === null) { erg.fehler.push({ zeile: z.zeile, grund: "Betrag ungültig" }); continue; }
      if (cent <= 0) { erg.fehler.push({ zeile: z.zeile, grund: "Betrag ist nicht positiv (nur Eingänge werden abgeglichen)" }); continue; }
      const zweck = (z.felder[sp.zweck] ?? "").trim();
      const name = sp.name >= 0 ? (z.felder[sp.name] ?? "").trim() : "";
      const roh = JSON.stringify([datum, cent, zweck, name]);
      const nr = (gesehen.get(roh) ?? 0) + 1;
      gesehen.set(roh, nr);
      const schluessel = createHash("sha256").update(`${roh}#${nr}`).digest("hex");
      const neu = await c.query<{ id: string }>(
        `INSERT INTO zahlung (datum, betrag_cent, verwendungszweck, auftraggeber, schluessel) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (schluessel) DO NOTHING RETURNING id`, [datum, cent, zweck, name, schluessel]);
      if (!neu.rows[0]) { erg.dubletten++; continue; }
      erg.neu++;
      const b = await findeBeitrag(c, zweck);
      if (!b) { erg.ohneZuordnung++; continue; }
      const summe = b.bezahlt_cent + cent;
      await c.query("UPDATE beitrag SET bezahlt_cent = $2, status = $3 WHERE id = $1", [b.id, summe, summe >= b.betrag_cent ? "bezahlt" : "offen"]);
      await c.query("UPDATE zahlung SET beitrag_id = $2 WHERE id = $1", [neu.rows[0].id, b.id]);
      erg.zugeordnet++;
    }
  });
  return erg;
}

const MandatNeu = z.object({
  mandatsId: z.string().trim().regex(/^[A-Za-z0-9/\-?:().,'+]{1,35}$/, "Mandats-ID: 1 bis 35 Zeichen aus dem SEPA-Zeichensatz, ohne Leerzeichen"),
  // Nach dem Umsetzen auf den SEPA-Zeichensatz muss ein Name übrig bleiben, sonst wäre <Nm> leer (schemaungültig)
  kontoinhaber: Text(200).refine((k) => sepaText(k, 70).length > 0, "Kontoinhaber braucht lateinische Buchstaben oder Ziffern"),
  iban: z.string().trim().refine(pruefeIban, "IBAN ungültig (Prüfziffer oder Länge)").transform(normalisiereIban),
  bic: z.string().trim().regex(/^[A-Za-z]{6}[A-Za-z0-9]{2}([A-Za-z0-9]{3})?$/, "BIC ungültig").transform((b) => b.toUpperCase()).nullable().default(null),
  unterschriebenAm: Datum,
  einmalig: z.boolean().default(false),
}).strict();
const idOderWegM = (s: string | undefined) => {
  const p = Id.safeParse(s);
  if (!p.success) throw new HttpFehler("nicht_gefunden", "Nicht gefunden");
  return p.data;
};

const MahnDaten = z.object({
  vorname: z.string(), nachname: z.string(), jahr: z.number().int(), rechnungNummer: z.string(), offenCent: z.number().int(), stufe: z.number().int().min(1), faellig: z.iso.date(),
}).strict();
type MahnDaten = z.output<typeof MahnDaten>;
const euro = (cent: number) => `${Math.floor(cent / 100)},${String(cent % 100).padStart(2, "0")} EUR`;

/** Alle offenen Beiträge mit aktivem Mandat, die in keinem Lauf stehen: Restbetrag einziehen, Datei erzeugen, speichern. Eine Transaktion. */
async function lastschriftLauf(ctx: Ctx, einzugAm: string, nutzerId: string) {
  const s = ctx.config.sepa;
  if (!s.version) throw new HttpFehler("ungueltig", "SEPA-Version in der Config festlegen: Version mit der Bank klären");
  const fehlt = ([["glaeubigerId", "Gläubiger-ID"], ["glaeubigerName", "Gläubiger-Name"], ["glaeubigerIban", "Gläubiger-IBAN"]] as const).filter(([k]) => !s[k]).map(([, n]) => n);
  if (fehlt.length) throw new HttpFehler("ungueltig", `${fehlt.join(", ")} in der Config festlegen`);
  return db(ctx).tx(nutzerId, async (c) => {
    const { rows } = await c.query<{ beitrag_id: string; rest: number; rechnung_nummer: string; mandat_id: string; mandats_id: string; kontoinhaber: string; iban: string; bic: string | null; unterschrieben_am: string; einmalig: boolean; austritt: boolean; bisher: number }>(
      `SELECT b.id AS beitrag_id, b.betrag_cent - b.bezahlt_cent AS rest, b.rechnung_nummer, md.id AS mandat_id, md.mandats_id, md.kontoinhaber, md.iban, md.bic,
              md.unterschrieben_am::text AS unterschrieben_am, md.einmalig, m.austritt_am IS NOT NULL AS austritt,
              (SELECT count(*)::int FROM lastschrift_posten p WHERE p.mandat_id = md.id) AS bisher
         FROM beitrag b JOIN mitglied m ON m.id = b.mitglied_id JOIN mandat md ON md.mitglied_id = b.mitglied_id AND md.widerrufen_am IS NULL
        WHERE b.status = 'offen' AND b.betrag_cent - b.bezahlt_cent > 0
          AND NOT EXISTS (SELECT 1 FROM lastschrift_posten p WHERE p.beitrag_id = b.id)
          -- ein Einmal-Mandat zieht nur einmal ein
          AND NOT (md.einmalig AND EXISTS (SELECT 1 FROM lastschrift_posten p WHERE p.mandat_id = md.id))
        ORDER BY md.id, b.jahr, b.id LIMIT 5000 FOR UPDATE OF b`);
    if (!rows.length) throw new HttpFehler("ungueltig", "Keine offenen Beiträge mit aktivem Mandat");
    const jeMandat = new Map<string, number>();
    const posten = rows.map((r) => {
      // mehrere Beiträge desselben Mandats in einem Lauf: nur der erste ist FRST
      const dazu = jeMandat.get(r.mandat_id) ?? 0;
      jeMandat.set(r.mandat_id, dazu + 1);
      const sequenz: Sequenz = sequenzTyp({ einmalig: r.einmalig, bisherigeEinzuege: r.bisher + dazu, letzter: r.austritt });
      return { ...r, sequenz, endToEndId: `E2E-${r.beitrag_id.replace(/-/g, "").slice(0, 24)}` };
    });
    const erster = (await c.query("SELECT 1 FROM lastschrift_lauf LIMIT 1")).rowCount === 0;
    const summeCent = posten.reduce((a, p) => a + p.rest, 0);
    const jetzt = new Date();
    const msgId = `LS${jetzt.toISOString().replace(/\D/g, "").slice(0, 14)}-${crypto.randomUUID().slice(0, 8)}`;
    const xml = erzeugePain008({
      msgId, erstelltAm: jetzt.toISOString().slice(0, 19), einzugAm,
      glaeubiger: { id: s.glaeubigerId!, name: s.glaeubigerName!, iban: s.glaeubigerIban!, bic: s.glaeubigerBic },
      posten: posten.map((p) => ({
        endToEndId: p.endToEndId, betragCent: p.rest, sequenz: p.sequenz, mandatsId: p.mandats_id, unterschriebenAm: p.unterschrieben_am,
        schuldnerName: p.kontoinhaber, schuldnerIban: p.iban, schuldnerBic: p.bic, verwendungszweck: p.rechnung_nummer,
      })),
    });
    const lauf = (await c.query<{ id: string }>(
      "INSERT INTO lastschrift_lauf (msg_id, einzug_am, anzahl, summe_cent, xml) VALUES ($1, $2, $3, $4, $5) RETURNING id", [msgId, einzugAm, posten.length, summeCent, xml])).rows[0]!.id;
    for (const p of posten) {
      // Zwei gleichzeitige Läufe: UNIQUE(beitrag_id) verhindert den Doppeleinzug, hier als sauberer Konflikt
      await c.query("INSERT INTO lastschrift_posten (lauf_id, beitrag_id, mandat_id, betrag_cent, sequenz, end_to_end_id) VALUES ($1, $2, $3, $4, $5, $6)",
        [lauf, p.beitrag_id, p.mandat_id, p.rest, p.sequenz, p.endToEndId]).catch((e: unknown) => {
        if ((e as { code?: string }).code === "23505") throw new HttpFehler("konflikt", "Ein anderer Lastschrift-Lauf läuft gerade, bitte neu starten");
        throw e;
      });
    }
    await ctx.audit.log(c, { aktion: "lastschrift_erzeugt", ziel: lauf, details: { anzahl: posten.length, summeCent } });
    return new Antwort(201, {
      id: lauf, anzahl: posten.length, summeCent, ersterLauf: erster,
      ...(erster ? { hinweis: "Erster Lauf: vor dem Einreichen die Prüfliste in docs/kernel/module/mitglieder-sepa.md abarbeiten, Testdatei mit 1–2 Buchungen zuerst bei der Bank einreichen." } : {}),
    });
  });
}

export default defineModul({
  name: "mitglieder",
  version: "0.3.0",
  zweck: "Mitgliederverwaltung mit Beitragsrechnungen, Zahlungsabgleich per CSV, Mahnstufen und SEPA-Lastschrift (pain.008).",
  status: "live",
  bedarf: { ramMb: 28, cpuKerne: 0.3, diskMb: 1, gpu: false, gemessenAm: "2026-12-16", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: ["rechnungen"],
  config: MitgliederConfig,
  rechte: ["mitglieder.lesen", "mitglieder.verwalten", "mitglieder.kasse"],
  migrationen: join(__dirname, "../sql"),
  ui: { seiten: "./ui/seiten", admin: "./ui/admin" },
  daten: [
    { tabelle: "mitglied", personenbezug: ["vorname", "nachname", "email", "adresse", "user_id"], zweck: "Mitgliederverwaltung", aufbewahrung: "bis-loeschung" },
    { tabelle: "beitrag", personenbezug: ["mitglied_id", "rechnung_nummer"], zweck: "Mitgliedsbeiträge und Mahnstand", aufbewahrung: "bis-loeschung" },
    { tabelle: "zahlung", personenbezug: ["auftraggeber", "verwendungszweck"], zweck: "Zahlungsabgleich aus dem Konto-Import", aufbewahrung: "bis-loeschung" },
    { tabelle: "einwilligung", personenbezug: ["mitglied_id", "typ"], zweck: "Nachweis von Einwilligungen und Widerruf", aufbewahrung: "bis-loeschung" },
    { tabelle: "mandat", personenbezug: ["mitglied_id", "mandats_id", "kontoinhaber", "iban", "bic"], zweck: "SEPA-Lastschriftmandat", aufbewahrung: "bis-loeschung" },
    { tabelle: "lastschrift_lauf", personenbezug: ["xml"], zweck: "Gespeicherte Lastschriftdatei (Namen, IBAN, Beträge)", aufbewahrung: "bis-loeschung" },
    { tabelle: "lastschrift_posten", personenbezug: ["mandat_id", "beitrag_id"], zweck: "Einzelner Einzug eines Beitrags", aufbewahrung: "bis-loeschung" },
  ],
  // Art. 15: alles zum verknüpften Mitglied.
  export: async (personId, ctx) => db(ctx).tx(null, async (c) => {
    const m = (await c.query<{ id: string }>("SELECT id FROM mitglied WHERE user_id = $1", [personId])).rows[0];
    return (m && (await vollstaendig(c, m.id))) ?? {};
  }),
  // Art. 17: trennt nur die Verknüpfung zum Konto. Die Mitgliedsdaten folgen der Löschfrist des Vereins (RECHTLICH OFFEN, siehe Doku). Wiederholbar.
  loeschen: async (personId, ctx) => {
    await db(ctx).tx(null, (c) => c.query("UPDATE mitglied SET user_id = NULL WHERE user_id = $1", [personId]));
  },
  smoke: async (ctx) => { await ctx.db?.tx(null, (c) => c.query("SELECT 1 FROM mitglied LIMIT 1")); },
  mails: {
    mahnung: {
      daten: MahnDaten,
      erstelle: (d: MahnDaten, ctx) => {
        const b = ctx.mail.bausteine;
        return {
          betreff: `Erinnerung: Mitgliedsbeitrag ${d.jahr} offen`,
          ...ctx.mail.layout({
            titel: d.stufe > 1 ? `Mahnung ${d.stufe}: Mitgliedsbeitrag ${d.jahr}` : `Zahlungserinnerung: Mitgliedsbeitrag ${d.jahr}`,
            vorschau: `Offen: ${euro(d.offenCent)}`,
            grund: "Du bekommst diese Mail, weil du Mitglied bist und dein Beitrag offen ist.",
            inhalt: [
              b.absatz(`Hallo ${d.vorname} ${d.nachname}, dein Mitgliedsbeitrag ${d.jahr} ist noch offen. Falls du schon gezahlt hast, ignoriere diese Mail.`),
              b.fakten([["Rechnung", d.rechnungNummer], ["Fällig seit", d.faellig], ["Offen", euro(d.offenCent)]]),
            ],
          }),
        };
      },
    },
  },
  jobs: {
    // Täglich: pro offenem Beitrag höchstens eine Stufe je Lauf.
    mahnen: {
      cron: "30 6 * * *", policy: "singleton",
      handler: async (_d, c0) => {
        const ctx = c0 as Ctx;
        const stufen = ctx.config.mahnstufen;
        if (!stufen.length) return;
        await db(ctx).tx(null, async (c) => {
          const { rows } = await c.query<{ id: string; mitglied_id: string; jahr: number; rechnung_nummer: string; betrag_cent: number; bezahlt_cent: number; faellig: string; mahnstufe: number; email: string | null; vorname: string; nachname: string }>(
            `SELECT b.id, b.mitglied_id, b.jahr, b.rechnung_nummer, b.betrag_cent, b.bezahlt_cent, b.faellig::text AS faellig, b.mahnstufe, m.email, m.vorname, m.nachname
               FROM beitrag b JOIN mitglied m ON m.id = b.mitglied_id
              WHERE b.status = 'offen' AND b.mahnstufe < $2 AND b.faellig + ($1::int[])[b.mahnstufe + 1] <= ${HEUTE}
              ORDER BY b.faellig, b.id LIMIT 2000 FOR UPDATE OF b SKIP LOCKED`, [stufen.map((s) => s.tageNachFaellig), stufen.length]);
          for (const b of rows) {
            const stufe = b.mahnstufe + 1;
            await c.query("UPDATE beitrag SET mahnstufe = $2, gemahnt_am = now() WHERE id = $1", [b.id, stufe]);
            if (b.email) {
              await ctx.mail.senden(c, "mahnung", b.email, {
                vorname: b.vorname, nachname: b.nachname, jahr: b.jahr, rechnungNummer: b.rechnung_nummer, offenCent: b.betrag_cent - b.bezahlt_cent, stufe, faellig: b.faellig,
              } satisfies MahnDaten, { schluessel: `mahnung-${b.id}-${stufe}` });
            }
            await ctx.audit.log(c, { aktion: "gemahnt", ziel: b.mitglied_id, details: { beitragId: b.id, stufe } });
          }
        });
      },
    },
    // Täglich: nur mit `loeschfristTage` in der Config. Löscht Mitglieder, deren Austritt mehr als die Frist zurückliegt (strikt).
    loeschen: {
      cron: "45 3 * * *", policy: "singleton",
      handler: async (_d, c0) => {
        const ctx = c0 as Ctx;
        const frist = ctx.config.loeschfristTage;
        if (frist === null) return;
        await db(ctx).tx(null, async (c) => {
          const { rows } = await c.query<{ id: string }>(
            `DELETE FROM mitglied WHERE id IN (
               SELECT id FROM mitglied WHERE austritt_am IS NOT NULL AND austritt_am + $1::int < ${HEUTE} ORDER BY austritt_am LIMIT 1000 FOR UPDATE SKIP LOCKED)
             RETURNING id`, [frist]);
          for (const r of rows) await ctx.audit.log(c, { aktion: "geloescht", ziel: r.id });
        });
      },
    },
  },
  routen: (ctx) => [
    // Feste Pfade stehen vor `/:id`, damit sie nicht als ID gelesen werden (der Router bevorzugt feste Segmente ohnehin).
    {
      // Eigene Daten: angemeldet genügt, keine Rolle. Kein Mitglied hinter dem Konto: 404.
      methode: "GET", pfad: "/api/mitglieder/ich", oeffentlich: true,
      handler: async ({ nutzer }) => {
        const n = angemeldet(nutzer);
        const r = await db(ctx).tx(n.id, async (c) => {
          const m = (await c.query<{ id: string }>("SELECT id FROM mitglied WHERE user_id = $1", [n.id])).rows[0];
          return m ? vollstaendig(c, m.id) : null;
        });
        if (!r) throw new HttpFehler("nicht_gefunden", "Kein Mitglied zu diesem Konto");
        const { zahlungen: _z, ...ohneZahlungen } = r;
        return ohneZahlungen;
      },
    },
    {
      methode: "GET", pfad: "/api/mitglieder/arten", recht: "mitglieder.verwalten",
      handler: async () => (await db(ctx).tx(null, (c) => c.query("SELECT id, name, beitrag_cent, steuersatz::float AS steuersatz FROM mitgliedsart ORDER BY name"))).rows,
    },
    {
      methode: "POST", pfad: "/api/mitglieder/arten", recht: "mitglieder.verwalten",
      body: z.object({ name: Text(200), beitragCent: z.number().int().min(0).max(100_000_000), steuersatz: z.number().min(0).max(100) }).strict(),
      handler: async ({ body, nutzer }) => {
        try {
          const id = await db(ctx).tx(nutzer!.id, async (c) => (await c.query<{ id: string }>(
            "INSERT INTO mitgliedsart (name, beitrag_cent, steuersatz) VALUES ($1, $2, $3) RETURNING id", [body.name, body.beitragCent, body.steuersatz])).rows[0]!.id);
          return new Antwort(201, { id });
        } catch (e) { return pgFehler(e); }
      },
    },
    {
      // Je Mitglied, das im Jahr Mitglied ist, eine Rechnung über den Port. Zweimal = nichts doppelt (quelleId + UNIQUE).
      methode: "POST", pfad: "/api/mitglieder/beitraege", recht: "mitglieder.kasse",
      body: z.object({ jahr: z.number().int().min(1900).max(2200) }).strict(),
      handler: async ({ body, nutzer }) => {
        const { jahr } = body;
        const kandidaten = (await db(ctx).tx(null, (c) => c.query<{ id: string; user_id: string | null; vorname: string; nachname: string; email: string | null; adresse: string; art: string; beitrag_cent: number; steuersatz: number; hat: boolean }>(
          `SELECT m.id, m.user_id, m.vorname, m.nachname, m.email, m.adresse, a.name AS art, a.beitrag_cent, a.steuersatz::float AS steuersatz,
                  EXISTS (SELECT 1 FROM beitrag b WHERE b.mitglied_id = m.id AND b.jahr = $1) AS hat
             FROM mitglied m JOIN mitgliedsart a ON a.id = m.mitgliedsart_id
            WHERE m.eintritt_am <= make_date($1, 12, 31) AND (m.austritt_am IS NULL OR m.austritt_am >= make_date($1, 1, 1)) ORDER BY m.id`, [jahr]))).rows;
        let angelegt = 0;
        let vorhanden = 0;
        for (const m of kandidaten) {
          if (m.hat) { vorhanden++; continue; }
          // Beitrag 0: nichts zu berechnen, keine Rechnung
          if (m.beitrag_cent === 0) continue;
          const rechnung = await ctx.ports.rechnungen!.offen_anlegen!({
            quelle: "mitglieder", quelleId: `${m.id}-${jahr}`, userId: m.user_id,
            empfaenger: { name: `${m.vorname} ${m.nachname}`, ...(m.adresse ? { adresse: m.adresse } : {}), ...(m.email ? { email: m.email } : {}) },
            positionen: [{ bezeichnung: `Mitgliedsbeitrag ${jahr} (${m.art})`, menge: 1, einzelBruttoCent: m.beitrag_cent, steuersatz: m.steuersatz }],
          }) as { id: string; nummer: string; bruttoCent: number; faellig: string };
          const neu = await db(ctx).tx(nutzer!.id, (c) => c.query(
            `INSERT INTO beitrag (mitglied_id, jahr, betrag_cent, rechnung_id, rechnung_nummer, faellig) VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (mitglied_id, jahr) DO NOTHING`, [m.id, jahr, rechnung.bruttoCent, rechnung.id, rechnung.nummer, rechnung.faellig]));
          if (neu.rowCount) angelegt++; else vorhanden++;
        }
        return { angelegt, vorhanden };
      },
    },
    {
      methode: "POST", pfad: "/api/mitglieder/zahlungen/import", recht: "mitglieder.kasse",
      roh: { maxBytes: MAX_CSV_BYTES, typen: ["text/csv"] },
      handler: async ({ body, nutzer }) => {
        let text: string;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(body as Buffer); } catch { throw new HttpFehler("ungueltig", "Die Datei ist kein gültiges UTF-8"); }
        return importiere(ctx, text, nutzer!.id);
      },
    },
    {
      // `offen=1`: Zahlungen ohne Zuordnung. Ohne: die letzten 500.
      methode: "GET", pfad: "/api/mitglieder/zahlungen", recht: "mitglieder.kasse",
      query: z.object({ offen: z.enum(["1"]).optional() }).strict(),
      handler: async ({ query }) => (await db(ctx).tx(null, (c) => c.query(
        `SELECT id, beitrag_id, datum::text AS datum, betrag_cent, verwendungszweck, auftraggeber, importiert FROM zahlung
          WHERE ($1::boolean IS NOT TRUE OR beitrag_id IS NULL) ORDER BY datum DESC, importiert DESC LIMIT 500`, [query.offen === "1" ? true : null]))).rows,
    },
    {
      methode: "POST", pfad: "/api/mitglieder/mandate/:mid/widerruf", recht: "mitglieder.kasse",
      handler: async ({ params, nutzer }) => {
        const mid = idOderWegM(params.mid);
        const r = await db(ctx).tx(nutzer!.id, (c) => c.query(`UPDATE mandat SET widerrufen_am = COALESCE(widerrufen_am, ${HEUTE}) WHERE id = $1`, [mid]));
        if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Mandat nicht gefunden");
        return { ok: true };
      },
    },
    {
      // Alle Beiträge mit Namen für die Kasse. `offen=1` nur offene, `jahr` optional.
      methode: "GET", pfad: "/api/mitglieder/beitraege", recht: "mitglieder.kasse",
      query: z.object({ jahr: z.coerce.number().int().min(1900).max(2200).optional(), offen: z.enum(["1"]).optional() }).strict(),
      handler: async ({ query }) => (await db(ctx).tx(null, (c) => c.query(
        `SELECT b.id, b.mitglied_id, m.vorname, m.nachname, b.jahr, b.betrag_cent, b.bezahlt_cent, b.status, b.mahnstufe, b.faellig::text AS faellig, b.rechnung_id, b.rechnung_nummer
           FROM beitrag b JOIN mitglied m ON m.id = b.mitglied_id
          WHERE ($1::int IS NULL OR b.jahr = $1) AND ($2::boolean IS NOT TRUE OR b.status = 'offen')
          ORDER BY b.faellig, m.nachname, m.vorname, b.id LIMIT 5000`, [query.jahr ?? null, query.offen === "1" ? true : null]))).rows,
    },
    {
      // Läufe ohne die Datei selbst (die kommt über `/lastschrift/:id/xml`).
      methode: "GET", pfad: "/api/mitglieder/lastschrift", recht: "mitglieder.kasse",
      handler: async () => (await db(ctx).tx(null, (c) => c.query(
        "SELECT id, msg_id, einzug_am::text AS einzug_am, anzahl, summe_cent::float8 AS summe_cent, erstellt FROM lastschrift_lauf ORDER BY erstellt DESC, id DESC LIMIT 500"))).rows,
    },
    {
      methode: "POST", pfad: "/api/mitglieder/lastschrift", recht: "mitglieder.kasse",
      body: z.object({ einzugAm: Datum }).strict(),
      handler: async ({ body, nutzer }) => lastschriftLauf(ctx, body.einzugAm, nutzer!.id),
    },
    {
      methode: "GET", pfad: "/api/mitglieder/lastschrift/:id/xml", recht: "mitglieder.kasse",
      handler: async ({ params }) => {
        const r = await db(ctx).tx(null, (c) => c.query<{ xml: string }>("SELECT xml FROM lastschrift_lauf WHERE id = $1", [idOderWegM(params.id)]));
        if (!r.rows[0]) throw new HttpFehler("nicht_gefunden", "Lauf nicht gefunden");
        return new Antwort(200, Buffer.from(r.rows[0].xml, "utf8"), { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "private, no-store" });
      },
    },
    {
      methode: "POST", pfad: "/api/mitglieder/:id/mandate", recht: "mitglieder.kasse", body: MandatNeu,
      handler: async ({ params, body, nutzer }) => {
        const id = idOderWeg(params.id);
        try {
          const mid = await db(ctx).tx(nutzer!.id, async (c) => (await c.query<{ id: string }>(
            `INSERT INTO mandat (mitglied_id, mandats_id, kontoinhaber, iban, bic, unterschrieben_am, einmalig) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [id, body.mandatsId, body.kontoinhaber, body.iban, body.bic, body.unterschriebenAm, body.einmalig])).rows[0]!.id);
          return new Antwort(201, { id: mid });
        } catch (e) {
          const code = (e as { code?: string }).code;
          if (code === "23505") throw new HttpFehler("konflikt", "Das Mitglied hat schon ein aktives Mandat, oder die Mandats-ID ist vergeben");
          if (code === "23503") throw new HttpFehler("nicht_gefunden", "Mitglied nicht gefunden");
          throw e;
        }
      },
    },
    {
      methode: "GET", pfad: "/api/mitglieder", recht: "mitglieder.lesen",
      handler: async () => (await db(ctx).tx(null, (c) => c.query(
        `SELECT ${MITGLIED} FROM mitglied m JOIN mitgliedsart a ON a.id = m.mitgliedsart_id ORDER BY m.nachname, m.vorname, m.id LIMIT 5000`))).rows,
    },
    {
      methode: "POST", pfad: "/api/mitglieder", recht: "mitglieder.verwalten", body: MitgliedNeu,
      handler: async ({ body, nutzer }) => {
        try {
          const id = await db(ctx).tx(nutzer!.id, async (c) => (await c.query<{ id: string }>(
            `INSERT INTO mitglied (user_id, vorname, nachname, email, adresse, mitgliedsart_id, eintritt_am) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [body.userId, body.vorname, body.nachname, body.email, body.adresse, body.mitgliedsartId, body.eintrittAm])).rows[0]!.id);
          return new Antwort(201, { id });
        } catch (e) { return pgFehler(e); }
      },
    },
    {
      methode: "GET", pfad: "/api/mitglieder/:id", recht: "mitglieder.lesen",
      handler: async ({ params }) => {
        const r = await db(ctx).tx(null, (c) => vollstaendig(c, idOderWeg(params.id)));
        if (!r) throw new HttpFehler("nicht_gefunden", "Mitglied nicht gefunden");
        return r;
      },
    },
    {
      methode: "GET", pfad: "/api/mitglieder/:id/export", recht: "mitglieder.lesen",
      handler: async ({ params }) => {
        const r = await db(ctx).tx(null, (c) => vollstaendig(c, idOderWeg(params.id)));
        if (!r) throw new HttpFehler("nicht_gefunden", "Mitglied nicht gefunden");
        return r;
      },
    },
    {
      methode: "PATCH", pfad: "/api/mitglieder/:id", recht: "mitglieder.verwalten", body: MitgliedAenderung,
      handler: async ({ params, body, nutzer }) => {
        const id = idOderWeg(params.id);
        const felder = Object.entries(body).filter(([, v]) => v !== undefined);
        if (!felder.length) throw new HttpFehler("ungueltig", "Nichts zu ändern");
        try {
          const r = await db(ctx).tx(nutzer!.id, (c) => c.query(
            // Spaltennamen kommen aus der festen Tabelle SPALTE, Werte als Parameter
            `UPDATE mitglied SET ${felder.map(([k], i) => `${SPALTE[k]} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...felder.map(([, v]) => v)]));
          if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Mitglied nicht gefunden");
        } catch (e) { if (e instanceof HttpFehler) throw e; pgFehler(e); }
        return { ok: true };
      },
    },
    {
      methode: "POST", pfad: "/api/mitglieder/:id/austritt", recht: "mitglieder.verwalten", body: z.object({ datum: Datum }).strict(),
      handler: async ({ params, body, nutzer }) => {
        const r = await db(ctx).tx(nutzer!.id, (c) => c.query(
          "UPDATE mitglied SET austritt_am = $2 WHERE id = $1 AND $2::date >= eintritt_am", [idOderWeg(params.id), body.datum]));
        if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Mitglied nicht gefunden oder Austritt vor Eintritt");
        return { ok: true };
      },
    },
    {
      // Verwalter oder das Mitglied selbst: darum `oeffentlich` mit eigener Prüfung.
      methode: "POST", pfad: "/api/mitglieder/:id/einwilligungen", oeffentlich: true, body: z.object({ typ: Text(100) }).strict(),
      handler: async ({ params, body, nutzer }) => {
        const n = angemeldet(nutzer);
        const id = idOderWeg(params.id);
        const eid = await db(ctx).tx(n.id, async (c) => {
          await darfEinwilligung(c, n, id);
          return (await c.query<{ id: string }>("INSERT INTO einwilligung (mitglied_id, typ) VALUES ($1, $2) RETURNING id", [id, body.typ])).rows[0]!.id;
        });
        return new Antwort(201, { id: eid });
      },
    },
    {
      methode: "POST", pfad: "/api/mitglieder/:id/einwilligungen/:eid/widerruf", oeffentlich: true,
      handler: async ({ params, nutzer }) => {
        const n = angemeldet(nutzer);
        const id = idOderWeg(params.id);
        const eid = Id.safeParse(params.eid);
        if (!eid.success) throw new HttpFehler("nicht_gefunden", "Einwilligung nicht gefunden");
        await db(ctx).tx(n.id, async (c) => {
          await darfEinwilligung(c, n, id);
          const r = await c.query("UPDATE einwilligung SET widerrufen_am = COALESCE(widerrufen_am, now()) WHERE id = $1 AND mitglied_id = $2", [eid.data, id]);
          if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Einwilligung nicht gefunden");
        });
        return { ok: true };
      },
    },
  ],
});
