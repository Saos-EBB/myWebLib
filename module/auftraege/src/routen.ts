import { z } from "zod";
import { Antwort, HttpFehler, type Route } from "@mylib/kernel";
import { Kategorie } from "./config";
import { einstufungSpeichern } from "./einstufen";
import { nichtGefunden, personEntfernen, personSpeichern, teamLesen, TeamEin } from "./team";
import {
  auftragSperren, auftragsText, db, sperre, uebergang, waehle, zuweisen, type Ctx,
} from "./zuweisen";

const uuid = (v: string | undefined): string => {
  const r = z.uuid().safeParse(v);
  if (!r.success) throw nichtGefunden();
  return r.data;
};

const MAX_TAGE = 62;
const Zeit = z.iso.datetime({ offset: true });
const NeuBody = z.object({
  titel: z.string().trim().min(1).max(200),
  beschreibung: z.string().max(19000).default(""),
  von: Zeit.optional(),
  bis: Zeit.optional(),
}).strict()
  .refine((b) => (b.von === undefined) === (b.bis === undefined), { message: "von und bis nur zusammen", path: ["bis"] })
  .refine((b) => b.von === undefined || Date.parse(b.bis!) > Date.parse(b.von), { message: "bis liegt nicht nach von", path: ["bis"] })
  .refine((b) => b.von === undefined || Date.parse(b.bis!) - Date.parse(b.von) <= MAX_TAGE * 86400_000, { message: `höchstens ${MAX_TAGE} Tage`, path: ["bis"] });
const ListeQuery = z.object({
  status: z.enum(["neu", "offen", "zugewiesen", "abgeschlossen"]).optional(),
  vor: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/).optional(),
}).strict();
const KategorieBody = z.object({ kategorie: Kategorie }).strict();
const GrundBody = z.object({ grund: z.string().trim().min(1).max(500) }).strict();
const UmhaengenBody = z.object({ person: z.uuid(), grund: z.string().trim().min(1).max(500) }).strict();

const SEITE = 50;

/** Aktive Zuweisung eines Auftrags als JSON-Objekt (oder null), für Listen. */
const AKTIVE_ZUWEISUNG = `(SELECT json_build_object('person', z.person_id, 'name', p.name, 'regel', z.regel, 'grund', z.grund)
    FROM zuweisungen z LEFT JOIN personen p ON p.person_id = z.person_id WHERE z.auftrag_id = t.id AND z.aktiv) AS zuweisung`;
const KOPF = "t.id, t.titel, t.status, t.kategorie, t.verfahren, t.von, t.bis, t.erstellt";

export function routen(ctx: Ctx): Route<any, any>[] {
  const nutzerId = (n: { id: string } | null | undefined) => n?.id ?? null;
  return [
    {
      methode: "GET", pfad: "/api/auftraege", recht: "auftraege.verwalten", query: ListeQuery,
      handler: async ({ query, nutzer }) => {
        const q = query as z.output<typeof ListeQuery>;
        const r = await db(ctx).tx(nutzerId(nutzer), (c) => c.query(
          `SELECT ${KOPF}, ${AKTIVE_ZUWEISUNG},
                  to_char(t.erstellt AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor
             FROM auftraege t
            WHERE ($1::text IS NULL OR t.status = $1) AND ($2::timestamptz IS NULL OR t.erstellt < $2::timestamptz)
            ORDER BY t.erstellt DESC, t.id DESC LIMIT ${SEITE + 1}`, [q.status ?? null, q.vor ?? null]));
        const seite = r.rows.slice(0, SEITE);
        return { auftraege: seite.map(({ cursor: _c, ...rest }) => rest), weiter: r.rows.length > SEITE ? (seite.at(-1)!.cursor as string) : null };
      },
    },
    {
      methode: "POST", pfad: "/api/auftraege", recht: "auftraege.verwalten", body: NeuBody,
      handler: async ({ body, nutzer }) => {
        const b = body as z.output<typeof NeuBody>;
        const id = await db(ctx).tx(nutzerId(nutzer), async (c) => {
          const r = await c.query<{ id: string }>("INSERT INTO auftraege (titel, beschreibung, von, bis) VALUES ($1, $2, $3, $4) RETURNING id",
            [b.titel, b.beschreibung, b.von ?? null, b.bis ?? null]);
          await ctx.audit.log(c, { aktion: "angelegt", ziel: r.rows[0]!.id });
          return r.rows[0]!.id;
        });
        // Nach dem Commit; geht das Einreihen verloren, holt der tägliche Job `engpass` den Auftrag nach.
        await ctx.jobs.senden("einstufen", { auftrag: id }, { schluessel: id }).catch(() => ctx.log("warn", "auftraege: Einstufen nicht eingereiht"));
        return new Antwort(201, { id });
      },
    },
    {
      // Nur eigene, noch laufende Aufträge. Keine Zahlen je Person.
      methode: "GET", pfad: "/api/auftraege/meine", recht: "auftraege.bearbeiten",
      handler: async ({ nutzer }) => {
        const r = await db(ctx).tx(nutzerId(nutzer), (c) => c.query(
          `SELECT t.id, t.titel, t.beschreibung, t.kategorie, t.von, t.bis, z.regel, z.grund
             FROM zuweisungen z JOIN auftraege t ON t.id = z.auftrag_id
            WHERE z.person_id = $1 AND z.aktiv AND t.status = 'zugewiesen' ORDER BY t.erstellt, t.id`, [nutzer!.id]));
        return { auftraege: r.rows };
      },
    },
    {
      methode: "GET", pfad: "/api/auftraege/team", recht: "auftraege.regeln",
      handler: async ({ nutzer }) => teamLesen(ctx, nutzerId(nutzer)),
    },
    {
      methode: "PUT", pfad: "/api/auftraege/team/:person", recht: "auftraege.regeln", body: TeamEin,
      handler: async ({ params, body, nutzer }) => {
        await personSpeichern(ctx, uuid(params.person), body as TeamEin, nutzerId(nutzer));
        return { ok: true };
      },
    },
    {
      methode: "DELETE", pfad: "/api/auftraege/team/:person", recht: "auftraege.regeln",
      handler: async ({ params, nutzer }) => {
        if (!(await personEntfernen(ctx, uuid(params.person), nutzerId(nutzer), true))) throw nichtGefunden();
        return { ok: true };
      },
    },
    {
      // Für die zugewiesene Person: der Auftrag und ihre eigene Zuweisung, sonst 404 (kein Hinweis, dass es ihn gibt).
      methode: "GET", pfad: "/api/auftraege/:id", recht: "auftraege.bearbeiten",
      handler: async ({ params, nutzer }) => {
        const id = uuid(params.id);
        const r = await db(ctx).tx(nutzerId(nutzer), (c) => c.query(
          `SELECT t.id, t.titel, t.beschreibung, t.status, t.kategorie, t.von, t.bis, z.regel, z.grund
             FROM zuweisungen z JOIN auftraege t ON t.id = z.auftrag_id
            WHERE t.id = $1 AND z.person_id = $2 AND z.aktiv`, [id, nutzer!.id]));
        if (!r.rows[0]) throw nichtGefunden();
        return r.rows[0];
      },
    },
    {
      // Für die Verwaltung: Auftrag und Verlauf der Zuweisungen mit Gründen, neueste zuletzt.
      methode: "GET", pfad: "/api/auftraege/:id/verlauf", recht: "auftraege.verwalten",
      handler: async ({ params, nutzer }) => {
        const id = uuid(params.id);
        return db(ctx).tx(nutzerId(nutzer), async (c) => {
          const a = (await c.query(`SELECT ${KOPF}, t.beschreibung FROM auftraege t WHERE t.id = $1`, [id])).rows[0];
          if (!a) throw nichtGefunden();
          const verlauf = (await c.query(
            `SELECT z.id, z.person_id AS person, p.name, z.regel, z.grund, z.aktiv, z.rueckgabe_grund AS "rueckgabeGrund", z.erstellt
               FROM zuweisungen z LEFT JOIN personen p ON p.person_id = z.person_id WHERE z.auftrag_id = $1 ORDER BY z.erstellt, z.id`, [id])).rows;
          return { ...a, verlauf };
        });
      },
    },
    {
      // Einstufung von Hand (auch nach einem Modellfehler). Hat der Auftrag einen Lauf, ist das eine Korrektur: automation lernt daraus.
      methode: "PUT", pfad: "/api/auftraege/:id/kategorie", recht: "auftraege.verwalten", body: KategorieBody,
      handler: async ({ params, body, nutzer }) => {
        const id = uuid(params.id);
        const { kategorie } = body as z.output<typeof KategorieBody>;
        const a = (await db(ctx).tx(nutzerId(nutzer), (c) => c.query<{ titel: string; beschreibung: string; lauf: string | null; status: string }>(
          "SELECT titel, beschreibung, lauf, status FROM auftraege WHERE id = $1", [id]))).rows[0];
        if (!a) throw nichtGefunden();
        if (a.status === "abgeschlossen") throw new HttpFehler("konflikt", "Der Auftrag ist abgeschlossen");
        // Fehler von automation (unbekannte Kategorie 400, Text passt nicht 409) kommen unverändert durch; dann ist nichts geändert.
        if (a.lauf) await ctx.ports.automation!.korrigieren!({ lauf: a.lauf, kategorie, text: auftragsText(a) });
        await db(ctx).tx(nutzerId(nutzer), async (c) => {
          await sperre(c);
          const jetzt = await auftragSperren(c, id);
          if (!jetzt) throw nichtGefunden();
          if (jetzt.status === "abgeschlossen") throw new HttpFehler("konflikt", "Der Auftrag ist abgeschlossen");
          if (jetzt.status === "zugewiesen") {
            // Die Zuweisung ändert sich nicht ungefragt.
            await c.query("UPDATE auftraege SET kategorie = $2, verfahren = 'hand' WHERE id = $1", [id, kategorie]);
            await ctx.audit.log(c, { aktion: "eingestuft", ziel: id, details: { verfahren: "hand" } });
          } else {
            await einstufungSpeichern(ctx, c, jetzt, { kategorie, lauf: jetzt.lauf, verfahren: "hand" });
          }
        });
        return { ok: true };
      },
    },
    {
      methode: "POST", pfad: "/api/auftraege/:id/zurueckgeben", recht: "auftraege.bearbeiten", body: GrundBody,
      handler: async ({ params, body, nutzer }) => {
        const id = uuid(params.id);
        const { grund } = body as z.output<typeof GrundBody>;
        await db(ctx).tx(nutzer!.id, async (c) => {
          await sperre(c);
          const a = await auftragSperren(c, id);
          const z = a ? (await c.query<{ id: string }>("SELECT id FROM zuweisungen WHERE auftrag_id = $1 AND person_id = $2 AND aktiv", [id, nutzer!.id])).rows[0] : undefined;
          if (!a || !z) throw nichtGefunden();
          uebergang("zurueckgegeben", a.status); // 409, wenn der Auftrag schon abgeschlossen ist
          await c.query("UPDATE zuweisungen SET aktiv = false, rueckgabe_grund = $2 WHERE id = $1", [z.id, grund]);
          const w = await waehle(ctx, c, a, [nutzer!.id]);
          if (w) await zuweisen(ctx, c, a, w, "weitergegeben");
          else await c.query("UPDATE auftraege SET status = $2 WHERE id = $1", [id, uebergang("zurueckgegeben", a.status)]);
          await ctx.audit.log(c, { aktion: "zurueckgegeben", ziel: id, details: { neu_verteilt: w !== null } });
        });
        return { ok: true };
      },
    },
    {
      methode: "POST", pfad: "/api/auftraege/:id/umhaengen", recht: "auftraege.verwalten", body: UmhaengenBody,
      handler: async ({ params, body, nutzer }) => {
        const id = uuid(params.id);
        const b = body as z.output<typeof UmhaengenBody>;
        await db(ctx).tx(nutzerId(nutzer), async (c) => {
          await sperre(c);
          const a = await auftragSperren(c, id);
          if (!a) throw nichtGefunden();
          const art = a.status === "zugewiesen" ? "weitergegeben" : "zugewiesen";
          uebergang(art, a.status);
          if (!(await c.query("SELECT 1 FROM personen WHERE person_id = $1 AND aktiv", [b.person])).rowCount) {
            throw new HttpFehler("ungueltig", "Person ist nicht im Team", [{ pfad: "person", nachricht: "nicht im Team oder nicht aktiv" }]);
          }
          const alt = (await c.query<{ id: string; person_id: string }>("SELECT id, person_id FROM zuweisungen WHERE auftrag_id = $1 AND aktiv", [id])).rows[0];
          if (alt?.person_id === b.person) throw new HttpFehler("konflikt", "Der Auftrag gehört der Person schon");
          if (alt) await c.query("UPDATE zuweisungen SET aktiv = false WHERE id = $1", [alt.id]);
          await zuweisen(ctx, c, a, { person: b.person, regel: "manuell", grund: b.grund }, art);
        });
        return { ok: true };
      },
    },
    {
      methode: "POST", pfad: "/api/auftraege/:id/abschliessen", recht: "auftraege.bearbeiten",
      handler: async ({ params, nutzer }) => {
        const id = uuid(params.id);
        await db(ctx).tx(nutzer!.id, async (c) => {
          const a = await auftragSperren(c, id);
          const z = a ? (await c.query("SELECT 1 FROM zuweisungen WHERE auftrag_id = $1 AND person_id = $2 AND aktiv", [id, nutzer!.id])).rowCount : 0;
          if (!a || !z) throw nichtGefunden();
          const nach = uebergang("abgeschlossen", a.status);
          // Kein Abschlusszeitpunkt: sonst ließe sich je Person eine Bearbeitungsdauer ableiten.
          await c.query("UPDATE auftraege SET status = $2 WHERE id = $1", [id, nach]);
          await ctx.audit.log(c, { aktion: "abgeschlossen", ziel: id });
          await ctx.events.senden(c, "auftraege.abgeschlossen", { auftrag: id, kategorie: a.kategorie });
        });
        return { ok: true };
      },
    },
  ];
}
