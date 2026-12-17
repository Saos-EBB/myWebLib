import { join } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { Antwort, defineModul, HttpFehler, type ModulKontext } from "@mylib/kernel";
import { betrag, datumDe, lieferscheinPdf, rechnungPdf, type PdfDaten } from "./pdf";

/**
 * Modul `rechnungen` (Handoff docs/kernel/module/rechnungen.md), Schritt 1: Manifest, Nummernkreis, unveränderliche Rechnungen.
 * RECHTLICH OFFEN, VOR VERKAUF PRÜFEN: Pflichtangaben (§ 11 UStG AT / § 14 UStG DE) und E-Rechnung sind nicht geklärt.
 * Quelle: Reusable `lueckenlose-nummern-zaehlertabelle`, `append-only-tabelle-per-trigger`; S3 `shop-invoice.service.ts`.
 */

export const RechnungenConfig = z.object({
  /** Vor die Nummer: `RE-2026-00001`. Storno: `ST-2026-00001`. */
  nummernPrefix: z.string().regex(/^[A-Z0-9-]{0,10}$/).default("RE-"),
  stornoPrefix: z.string().regex(/^[A-Z0-9-]{0,10}$/).default("ST-"),
  zahlungszielTage: z.number().int().min(0).max(365).default(14),
  waehrung: z.string().regex(/^[A-Z]{3}$/).default("EUR"),
  /** Rechnungsaussteller. Welche Angaben Pflicht sind, ist offen (siehe oben). */
  firma: z.object({
    name: z.string().min(1).max(200),
    adresse: z.string().min(1).max(500),
    uid: z.string().max(30).optional(),
    email: z.email().optional(),
  }).strict(),
  /**
   * Kleinunternehmerregelung (U-s3b, z. B. § 19 UStG): Text gesetzt = keine Umsatzsteuer ausweisen und berechnen, der Text steht auf
   * Rechnung (PDF) und in der Mail. Leer (Standard) = Option aus. Der Text wird je Rechnung gespeichert (Snapshot).
   */
  kleinunternehmerHinweis: z.string().trim().max(300).default(""),
  /**
   * Text unten auf dem Lieferschein (U-s3): `schlusssatz` (Dank, Gruß) und `hinweis` (z. B. Pflege oder Kontakt). `{email}` = `firma.email`.
   * Nur Text; Aussehen und Rechnung bleiben unverändert.
   */
  lieferschein: z.object({
    schlusssatz: z.string().trim().min(1).max(1000).optional(),
    hinweis: z.string().trim().min(1).max(1000).optional(),
  }).strict().optional(),
}).strict().refine((c) => !(c.lieferschein && JSON.stringify(c.lieferschein).includes("{email}")) || !!c.firma.email, { message: "lieferschein nutzt {email}, firma.email fehlt", path: ["lieferschein"] });
export type RechnungenConfig = z.output<typeof RechnungenConfig>;
type Ctx = ModulKontext<RechnungenConfig>;

const Position = z.object({
  bezeichnung: z.string().min(1).max(300),
  menge: z.number().int().positive().max(1_000_000),
  /** Bruttopreis je Einheit in Cent (Endkundenpreis). */
  einzelBruttoCent: z.number().int().min(0),
  /** Prozent, z. B. 20, 13, 10, 0. */
  steuersatz: z.number().min(0).max(100),
}).strict();

export const RechnungEingabe = z.object({
  quelle: z.string().regex(/^[a-z][a-z0-9-]*$/),
  quelleId: z.string().min(1).max(200),
  userId: z.uuid().nullable(),
  empfaenger: z.object({ name: z.string().min(1).max(200), adresse: z.string().max(500).default(""), email: z.email().optional() }).strict(),
  positionen: z.array(Position).min(1).max(500),
  /** Standard: heute (Europe/Vienna). */
  datum: z.iso.date().optional(),
}).strict();
export type RechnungEingabe = z.input<typeof RechnungEingabe>;

/**
 * Vertrag für `bestellung` (noch nicht gebaut): Snapshot der bezahlten Bestellung, damit die Rechnung nichts
 * nachschlagen muss (Schema-Trennung). Versand kommt als eigene Position.
 */
export const BestellungBezahlt = z.object({
  bestellungId: z.string().min(1).max(200),
  userId: z.uuid().nullable(),
  empfaenger: RechnungEingabe.shape.empfaenger,
  positionen: RechnungEingabe.shape.positionen,
  datum: z.iso.date().optional(),
});

export interface Rechnung {
  readonly id: string;
  readonly nummer: string;
  readonly nettoCent: number;
  readonly steuerCent: number;
  readonly bruttoCent: number;
  readonly neu: boolean;
}

/** Steuer aus dem Bruttobetrag je Zeile: brutto · satz / (100 + satz), kaufmännisch gerundet. */
export function rechnePositionen(ps: readonly z.output<typeof Position>[]) {
  const zeilen = ps.map((p) => {
    const bruttoCent = p.einzelBruttoCent * p.menge;
    const steuerCent = Math.round((bruttoCent * p.steuersatz) / (100 + p.steuersatz));
    return { ...p, bruttoCent, steuerCent };
  });
  const brutto = zeilen.reduce((s, z0) => s + z0.bruttoCent, 0);
  const steuer = zeilen.reduce((s, z0) => s + z0.steuerCent, 0);
  return { zeilen, bruttoCent: brutto, steuerCent: steuer, nettoCent: brutto - steuer };
}

function db(ctx: Ctx) {
  if (!ctx.db) throw new Error("rechnungen braucht eine Datenbank");
  return ctx.db;
}

/** Zieht die nächste Nummer im Kreis. Muss in der tx der Rechnung laufen: Rollback = keine Lücke. */
async function naechsteNummer(c: PoolClient, kreis: "rechnung" | "storno", jahr: number): Promise<number> {
  const r = await c.query(
    `INSERT INTO nummernkreise (kreis, jahr, letzte) VALUES ($1, $2, 1)
     ON CONFLICT (kreis, jahr) DO UPDATE SET letzte = nummernkreise.letzte + 1 RETURNING letzte`,
    [kreis, jahr],
  );
  return r.rows[0].letzte;
}

const heute = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Vienna" }).format(new Date());

/**
 * Erstellt eine Rechnung mit der nächsten Nummer. Dieselbe Quelle (`quelle`, `quelleId`) liefert die vorhandene
 * Rechnung statt einer zweiten (Events kommen mindestens einmal). In `c` (tx des Aufrufers) oder einer eigenen tx.
 */
export async function erstelleRechnung(ctx: Ctx, eingabe: RechnungEingabe, c?: PoolClient): Promise<Rechnung> {
  const e = RechnungEingabe.parse(eingabe);
  const lauf = async (c: PoolClient): Promise<Rechnung> => {
    // Gleiche Quelle gleichzeitig: die zweite wartet am Advisory-Lock und findet dann die erste.
    await c.query("SELECT pg_advisory_xact_lock(hashtext('rechnungen:' || $1 || ':' || $2))", [e.quelle, e.quelleId]);
    const da = await c.query("SELECT id, nummer, netto_cent, steuer_cent, brutto_cent FROM rechnungen WHERE quelle = $1 AND quelle_id = $2 AND art = 'rechnung'", [e.quelle, e.quelleId]);
    if (da.rowCount) {
      const r = da.rows[0];
      return { id: r.id, nummer: r.nummer, nettoCent: r.netto_cent, steuerCent: r.steuer_cent, bruttoCent: r.brutto_cent, neu: false };
    }
    const datum = e.datum ?? heute();
    const jahr = Number(datum.slice(0, 4));
    const nr = await naechsteNummer(c, "rechnung", jahr);
    const nummer = `${ctx.config.nummernPrefix}${jahr}-${String(nr).padStart(5, "0")}`;
    const hinweis = ctx.config.kleinunternehmerHinweis || null;
    // Kleinunternehmer: keine Umsatzsteuer ausweisen (wäre sonst geschuldet, § 14c UStG), Satz der Eingabe wird ignoriert.
    if (hinweis && e.positionen.some((p) => p.steuersatz !== 0)) ctx.log("warn", "steuersatz_ignoriert", { quelle: e.quelle });
    const s = rechnePositionen(hinweis ? e.positionen.map((p) => ({ ...p, steuersatz: 0 })) : e.positionen);
    const r = await c.query(
      `INSERT INTO rechnungen (nummer, art, user_id, empfaenger, positionen, netto_cent, steuer_cent, brutto_cent, waehrung, datum, faellig, quelle, quelle_id, steuerhinweis)
       VALUES ($1, 'rechnung', $2, $3, $4, $5, $6, $7, $8, $9, $9::date + $10::integer, $11, $12, $13) RETURNING id`,
      [nummer, e.userId, JSON.stringify(e.empfaenger), JSON.stringify(s.zeilen), s.nettoCent, s.steuerCent, s.bruttoCent, ctx.config.waehrung, datum, ctx.config.zahlungszielTage, e.quelle, e.quelleId, hinweis],
    );
    const id = r.rows[0].id;
    await ctx.events.senden(c, "rechnungen.erstellt", { rechnungId: id, nummer, quelle: e.quelle, quelleId: e.quelleId, bruttoCent: s.bruttoCent, waehrung: ctx.config.waehrung });
    // Mit Adresse: Rechnung als PDF per Mail, in derselben tx (Rollback = keine Mail), einmal je Rechnung.
    if (e.empfaenger.email) await ctx.mail.senden(c, "rechnung", e.empfaenger.email, { rechnungId: id }, { schluessel: `rechnung-${id}` });
    return { id, nummer, nettoCent: s.nettoCent, steuerCent: s.steuerCent, bruttoCent: s.bruttoCent, neu: true };
  };
  return c ? lauf(c) : db(ctx).tx(null, lauf);
}

/**
 * Storno als Gegenrechnung: neue Zeile `art = 'storno'` mit eigener Nummer (`ST-<jahr>-<00001>`), allen Beträgen negativ
 * und `bezug_id` auf die Rechnung. Die Rechnung selbst bleibt unverändert. Je Rechnung höchstens ein Storno
 * (UNIQUE quelle+quelle_id+art), ein zweiter Aufruf liefert das vorhandene. Audit `storniert` mit Grund.
 */
export async function storniere(ctx: Ctx, rechnungId: string, grund: string, c: PoolClient): Promise<Rechnung | undefined> {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('rechnungen:storno:' || $1))", [rechnungId]);
  const r = (await c.query("SELECT * FROM rechnungen WHERE id = $1", [rechnungId])).rows[0];
  if (!r) return undefined;
  if (r.art !== "rechnung") throw new HttpFehler("ungueltig", "Nur Rechnungen lassen sich stornieren");
  const da = await c.query("SELECT id, nummer, netto_cent, steuer_cent, brutto_cent FROM rechnungen WHERE bezug_id = $1 AND art = 'storno'", [rechnungId]);
  if (da.rowCount) {
    const x = da.rows[0];
    return { id: x.id, nummer: x.nummer, nettoCent: x.netto_cent, steuerCent: x.steuer_cent, bruttoCent: x.brutto_cent, neu: false };
  }
  const datum = heute();
  const jahr = Number(datum.slice(0, 4));
  const nummer = `${ctx.config.stornoPrefix}${jahr}-${String(await naechsteNummer(c, "storno", jahr)).padStart(5, "0")}`;
  const positionen = (r.positionen as { einzelBruttoCent: number; bruttoCent: number; steuerCent: number }[]).map((p) => ({
    ...p, einzelBruttoCent: -p.einzelBruttoCent, bruttoCent: -p.bruttoCent, steuerCent: -p.steuerCent,
  }));
  const n = await c.query(
    `INSERT INTO rechnungen (nummer, art, bezug_id, user_id, empfaenger, positionen, netto_cent, steuer_cent, brutto_cent, waehrung, datum, faellig, quelle, quelle_id, steuerhinweis)
     VALUES ($1, 'storno', $2, $3, $4, $5, $6, $7, $8, $9, $10, $10, $11, $12, $13) RETURNING id`,
    [nummer, r.id, r.user_id, JSON.stringify(r.empfaenger), JSON.stringify(positionen), -r.netto_cent, -r.steuer_cent, -r.brutto_cent, r.waehrung, datum, r.quelle, r.quelle_id, r.steuerhinweis],
  );
  const id = n.rows[0].id;
  await ctx.audit.log(c, { aktion: "storniert", ziel: r.id, grund, details: { stornoId: id, stornoNummer: nummer, rechnungNummer: r.nummer, bruttoCent: -r.brutto_cent } });
  await ctx.events.senden(c, "rechnungen.storniert", { rechnungId: r.id, stornoId: id, nummer, bezugNummer: r.nummer, quelle: r.quelle, quelleId: r.quelle_id, bruttoCent: -r.brutto_cent, waehrung: r.waehrung });
  if (r.empfaenger.email) await ctx.mail.senden(c, "rechnung", r.empfaenger.email, { rechnungId: id }, { schluessel: `rechnung-${id}` });
  return { id, nummer, nettoCent: -r.netto_cent, steuerCent: -r.steuer_cent, bruttoCent: -r.brutto_cent, neu: true };
}

/** Texte des Lieferscheins mit eingesetzter Firmen-Adresse (`{email}`). */
export function lieferscheinTexte(l: { schlusssatz?: string | undefined; hinweis?: string | undefined }, email: string | undefined): { schlusssatz?: string; hinweis?: string } {
  const e = (t: string) => t.replaceAll("{email}", email ?? "");
  return { ...(l.schlusssatz ? { schlusssatz: e(l.schlusssatz) } : {}), ...(l.hinweis ? { hinweis: e(l.hinweis) } : {}) };
}

/** Lädt eine Rechnung als PDF-Daten. Ohne Treffer: undefined. */
export async function pdfDaten(ctx: Ctx, id: string): Promise<(PdfDaten & { userId: string | null }) | undefined> {
  const r = (await db(ctx).tx(null, (c) => c.query(
    `SELECT r.*, r.datum::text AS datum_t, r.faellig::text AS faellig_t, b.nummer AS bezug_nummer
     FROM rechnungen r LEFT JOIN rechnungen b ON b.id = r.bezug_id WHERE r.id = $1`, [id],
  ))).rows[0];
  if (!r) return undefined;
  return {
    userId: r.user_id, art: r.art, nummer: r.nummer, bezugNummer: r.bezug_nummer ?? undefined, datum: r.datum_t, faellig: r.faellig_t,
    firma: ctx.config.firma, empfaenger: { name: r.empfaenger.name, adresse: r.empfaenger.adresse ?? "" }, positionen: r.positionen,
    nettoCent: r.netto_cent, steuerCent: r.steuer_cent, bruttoCent: r.brutto_cent, waehrung: r.waehrung,
    ...(r.steuerhinweis ? { steuerhinweis: r.steuerhinweis } : {}),
    ...(ctx.config.lieferschein ? { lieferschein: lieferscheinTexte(ctx.config.lieferschein, ctx.config.firma.email) } : {}),
  };
}

const Liste = z.object({
  vor: z.string().regex(/^[A-Z0-9-]+$/).optional(), limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Nur Rechnungen und Stornos zu einer Quelle (z. B. `quelle=bestellung&quelleId=<id>`), für Verweise aus anderen Verwaltungsseiten. */
  quelle: RechnungEingabe.shape.quelle.optional(), quelleId: RechnungEingabe.shape.quelleId.optional(),
}).strict();

export default defineModul({
  name: "rechnungen",
  version: "0.7.0",
  zweck: "Rechnung und Lieferschein als PDF, lückenlose Nummern, Storno als Gegenrechnung.",
  status: "live",
  bedarf: { ramMb: 22, cpuKerne: 0.1, diskMb: 1, gpu: false, gemessenAm: "2026-12-17", messMaschine: "AMD Ryzen 7 PRO 5850U with Radeon Graphics, 16 Threads, 30 GB RAM, Linux 7.3.8-300.fc45.x86_64" },
  braucht: [],
  config: RechnungenConfig,
  rechte: ["rechnungen.lesen", "rechnungen.erstellen", "rechnungen.stornieren"],
  routen: (ctx) => [
    {
      // Mit Recht rechnungen.lesen jede, sonst nur die eigene (angemeldet). Fremde = 404, damit IDs nichts verraten.
      methode: "GET", pfad: "/api/rechnungen/:id/pdf", oeffentlich: true,
      handler: async (a) => {
        if (!a.nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
        const id = z.uuid().safeParse(a.params.id);
        const d = id.success ? await pdfDaten(ctx, id.data) : undefined;
        if (!d || (!a.nutzer.rechte.has("rechnungen.lesen") && d.userId !== a.nutzer.id)) throw new HttpFehler("nicht_gefunden");
        const pdf = await rechnungPdf(d);
        return new Antwort(200, pdf, { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${d.nummer}.pdf"`, "Cache-Control": "private, no-store" });
      },
    },
    {
      methode: "POST", pfad: "/api/rechnungen/:id/storno", recht: "rechnungen.stornieren", body: z.object({ grund: z.string().trim().min(3).max(500) }).strict(),
      handler: async (a) => {
        const id = z.uuid().safeParse(a.params.id);
        const s = id.success ? await db(ctx).tx(a.nutzer!.id, (c) => storniere(ctx, id.data, (a.body as { grund: string }).grund, c)) : undefined;
        if (!s) throw new HttpFehler("nicht_gefunden");
        return new Antwort(s.neu ? 201 : 200, { id: s.id, nummer: s.nummer, bruttoCent: s.bruttoCent, neu: s.neu });
      },
    },
    {
      // Lieferschein: aus der Rechnung, ohne Preise, ohne eigene Nummer (Bezug = Rechnungsnummer).
      methode: "GET", pfad: "/api/rechnungen/:id/lieferschein", recht: "rechnungen.lesen",
      handler: async (a) => {
        const id = z.uuid().safeParse(a.params.id);
        const d = id.success ? await pdfDaten(ctx, id.data) : undefined;
        if (!d || d.art !== "rechnung") throw new HttpFehler("nicht_gefunden");
        const pdf = await lieferscheinPdf(d);
        return new Antwort(200, pdf, { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="LS-${d.nummer}.pdf"`, "Cache-Control": "private, no-store" });
      },
    },
    {
      methode: "GET", pfad: "/api/rechnungen", recht: "rechnungen.lesen", query: Liste,
      handler: async (a) => {
        const q = a.query as z.output<typeof Liste>;
        const r = await db(ctx).tx(a.nutzer!.id, (c) => c.query(
          `SELECT r.id, r.nummer, r.art, r.empfaenger->>'name' AS name, r.brutto_cent, r.waehrung, r.datum::text, r.faellig::text, (s.rechnung_id IS NOT NULL) AS gesperrt
           FROM rechnungen r LEFT JOIN sperren s ON s.rechnung_id = r.id
           WHERE ($1::text IS NULL OR r.nummer < $1) AND ($3::text IS NULL OR r.quelle = $3) AND ($4::text IS NULL OR r.quelle_id = $4)
           ORDER BY r.nummer DESC LIMIT $2`,
          [q.vor ?? null, q.limit, q.quelle ?? null, q.quelleId ?? null],
        ));
        // Gesperrte (Art. 17) nur mit Nummer und Betrag, ohne Namen.
        const zeilen = r.rows.map((x) => ({ id: x.id, nummer: x.nummer, art: x.art, name: x.gesperrt ? null : x.name, bruttoCent: x.brutto_cent, waehrung: x.waehrung, datum: x.datum, faellig: x.faellig, gesperrt: x.gesperrt }));
        return { rechnungen: zeilen, weiter: zeilen.length === q.limit ? zeilen.at(-1)!.nummer : null };
      },
    },
  ],
  migrationen: join(__dirname, "..", "sql"),
  ui: { admin: "./ui/admin", navigation: [{ label: "Rechnungen", pfad: "/admin/rechnungen", recht: "rechnungen.lesen" }] },
  events: {
    hoert: {
      // Idempotent: gleiche Bestellung = dieselbe Rechnung. Kaputte Daten werfen (Job landet nach 5 Versuchen in kernel.tot).
      "bestellung.bezahlt": async (daten, ctx) => {
        const d = BestellungBezahlt.parse(daten);
        await erstelleRechnung(ctx, { quelle: "bestellung", quelleId: d.bestellungId, userId: d.userId, empfaenger: d.empfaenger, positionen: d.positionen, datum: d.datum });
      },
    },
    sendet: {
      "rechnungen.erstellt": z.object({ rechnungId: z.uuid(), nummer: z.string(), quelle: z.string(), quelleId: z.string(), bruttoCent: z.number().int(), waehrung: z.string() }).strict(),
      "rechnungen.storniert": z.object({ rechnungId: z.uuid(), stornoId: z.uuid(), nummer: z.string(), bezugNummer: z.string(), quelle: z.string(), quelleId: z.string(), bruttoCent: z.number().int(), waehrung: z.string() }).strict(),
    },
  },
  mails: {
    // PDF wird erst beim Versand aus der unveränderlichen Zeile gebaut (Anhänge stehen nicht in der Outbox).
    rechnung: {
      daten: z.object({ rechnungId: z.uuid() }).strict(),
      erstelle: async (d: { rechnungId: string }, ctx) => {
        const r = await pdfDaten(ctx as Ctx, d.rechnungId);
        if (!r) throw new Error(`Rechnung ${d.rechnungId} fehlt`);
        const b = ctx.mail.bausteine;
        const storno = r.art === "storno";
        const titel = storno ? `Stornorechnung ${r.nummer}` : `Rechnung ${r.nummer}`;
        return {
          betreff: titel,
          ...ctx.mail.layout({
            titel,
            vorschau: storno ? `Storno zu Rechnung ${r.bezugNummer}` : `${betrag(r.bruttoCent, r.waehrung)}, fällig am ${datumDe(r.faellig)}`,
            grund: "Du bekommst diese Mail, weil du bei uns bestellt hast.",
            inhalt: [
              b.absatz(`Hallo ${r.empfaenger.name},`),
              b.absatz(storno ? `deine Rechnung ${r.bezugNummer} wurde storniert. Anbei die Stornorechnung als PDF.` : "anbei deine Rechnung als PDF."),
              b.fakten(storno
                ? [["Stornorechnung", r.nummer], ["Zu Rechnung", r.bezugNummer ?? ""], ["Betrag", betrag(r.bruttoCent, r.waehrung)]]
                : [["Rechnung", r.nummer], ["Betrag", betrag(r.bruttoCent, r.waehrung)], ["Fällig am", datumDe(r.faellig)]]),
              ...(r.steuerhinweis ? [b.klein(r.steuerhinweis)] : []),
              b.klein(r.firma.name),
            ],
          }),
          anhaenge: [{ name: `${r.nummer}.pdf`, typ: "application/pdf", inhalt: await rechnungPdf(r) }],
        };
      },
    },
  },
  ports: {
    // Nachträglich offene Rechnung anlegen (A4r). Prüft keine Nutzerrechte: der aufrufende Code ist dafür verantwortlich.
    // `bestellung` gehört dem Weg über `bestellung.bezahlt`. Gleiche quelle + quelleId = dieselbe Rechnung (neu: false).
    offen_anlegen: {
      ein: RechnungEingabe.refine((e) => e.quelle !== "bestellung", { message: "quelle bestellung ist verboten", path: ["quelle"] }),
      aus: z.object({
        id: z.uuid(), nummer: z.string(), nettoCent: z.number().int(), steuerCent: z.number().int(), bruttoCent: z.number().int(),
        waehrung: z.string(), datum: z.iso.date(), faellig: z.iso.date(), neu: z.boolean(),
      }),
      fn: async (ein: RechnungEingabe, ctx) => db(ctx).tx(null, async (c) => {
        const r = await erstelleRechnung(ctx, ein, c);
        const z0 = (await c.query("SELECT datum::text AS datum, faellig::text AS faellig, waehrung FROM rechnungen WHERE id = $1", [r.id])).rows[0];
        return { ...r, waehrung: z0.waehrung, datum: z0.datum, faellig: z0.faellig };
      }),
    },
  },
  daten: [{ tabelle: "rechnungen", personenbezug: ["name", "adresse", "email"], zweck: "Rechnungsstellung", aufbewahrung: "gesetzlich" }],
  // Art. 15: alle Rechnungen der Person mit Snapshot.
  export: async (personId, ctx) => {
    const r = await db(ctx).tx(null, (c) => c.query(
      "SELECT nummer, art, empfaenger, positionen, netto_cent, steuer_cent, brutto_cent, waehrung, datum::text, steuerhinweis FROM rechnungen WHERE user_id = $1 ORDER BY nummer", [personId],
    ));
    return { rechnungen: r.rows };
  },
  // Art. 17 mit gesetzlicher Aufbewahrung: nichts löschen, nur sperren. Wiederholbar.
  loeschen: async (personId, ctx) => {
    await db(ctx).tx(null, (c) => c.query(
      "INSERT INTO sperren (rechnung_id) SELECT id FROM rechnungen WHERE user_id = $1 ON CONFLICT DO NOTHING", [personId],
    ));
  },
  smoke: async (ctx) => {
    if (ctx.db) await ctx.db.tx(null, (c) => c.query("SELECT 1 FROM rechnungen LIMIT 1"));
  },
});
