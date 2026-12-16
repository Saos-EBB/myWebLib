import { z } from "zod";
import { Antwort, HttpFehler, type Route } from "@mylib/kernel";
import { beispiele, korrigiere, KorrekturEin } from "./labels";
import { db, MAX_TEXT, type Ctx } from "./lauf";

const Uuid = z.uuid();
const uuid = (v: string | undefined): string => {
  const r = Uuid.safeParse(v);
  if (!r.success) throw new HttpFehler("ungueltig", "ID ungültig");
  return r.data;
};

const RegelEin = z.object({
  muster: z.string().min(1).max(200),
  grossKlein: z.boolean().default(false),
  kategorie: z.string().min(1).max(100),
  aktiv: z.boolean().default(true),
}).strict();
const RegelnBody = z.object({ regeln: z.array(RegelEin).max(200) }).strict();
const PromptBody = z.object({ kontext: z.string().min(1).max(4000) }).strict();
const KorrekturBody = z.object({ lauf: z.uuid(), kategorie: z.string().min(1).max(100), text: z.string().min(1).max(MAX_TEXT).optional() }).strict();
const LaeufeQuery = z.object({
  verfahren: z.enum(["regel", "modell", "fehler"]).optional(),
  kategorie: z.string().regex(/^[a-z][a-z0-9_]*$/).max(100).optional(),
  korrigiert: z.enum(["true", "false"]).optional(),
  vor: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/).optional(),
}).strict();
const LabelsQuery = z.object({ satz: z.enum(["beispiel", "pruefung"]).optional() }).strict();

const SEITE = 50;

async function regelnLesen(ctx: Ctx, nutzer: string | null) {
  return (await db(ctx).tx(nutzer, (c) => c.query(
    `SELECT id, muster, gross_klein AS "grossKlein", kategorie, prio, aktiv FROM regeln ORDER BY prio, erstellt`))).rows;
}

export function routen(ctx: Ctx): Route<any, any>[] {
  const nutzerId = (n: { id: string } | null | undefined) => n?.id ?? null;
  return [
    {
      methode: "GET", pfad: "/api/automation/regeln", recht: "automation.regeln",
      handler: async ({ nutzer }) => {
        const n = nutzerId(nutzer);
        const prompts = (await db(ctx).tx(n, (c) => c.query(
          `SELECT id, kontext, status, treffer, geprueft, geprueft_am AS "geprueftAm", erstellt FROM prompt_versionen ORDER BY erstellt DESC`))).rows;
        return {
          kategorien: ctx.config.kategorien.map((k) => ({ name: k.name, aktion: k.aktion ?? null, prompt: k.prompt ?? null })),
          regeln: await regelnLesen(ctx, n),
          prompts,
        };
      },
    },
    {
      // Ganze Liste ersetzen. Reihenfolge = Priorität. Erst prüfen, dann in einer tx austauschen: bei Fehler bleibt die alte Liste.
      methode: "PUT", pfad: "/api/automation/regeln", recht: "automation.regeln", body: RegelnBody,
      handler: async ({ body, nutzer }) => {
        const b = body as z.output<typeof RegelnBody>;
        const namen = new Set(ctx.config.kategorien.map((k) => k.name));
        const probleme: { pfad: string; nachricht: string }[] = [];
        b.regeln.forEach((r, i) => {
          if (!namen.has(r.kategorie)) probleme.push({ pfad: `regeln.${i}.kategorie`, nachricht: "Kategorie gibt es nicht" });
          try { new RegExp(r.muster, r.grossKlein ? "u" : "iu"); } catch { probleme.push({ pfad: `regeln.${i}.muster`, nachricht: "Kein gültiger regulärer Ausdruck" }); }
        });
        if (probleme.length) throw new HttpFehler("ungueltig", "Regeln ungültig", probleme);
        await db(ctx).tx(nutzerId(nutzer), async (c) => {
          await c.query("DELETE FROM regeln");
          for (const [i, r] of b.regeln.entries()) {
            await c.query("INSERT INTO regeln (muster, gross_klein, kategorie, prio, aktiv) VALUES ($1, $2, $3, $4, $5)", [r.muster, r.grossKlein, r.kategorie, i, r.aktiv]);
          }
          await ctx.audit.log(c, { aktion: "regeln_ersetzt", details: { anzahl: b.regeln.length } });
        });
        return { regeln: await regelnLesen(ctx, nutzerId(nutzer)) };
      },
    },
    {
      // Neue Anweisung als Kandidat; der Nacht-Bench entscheidet. Höchstens ein offener Kandidat.
      methode: "POST", pfad: "/api/automation/prompts", recht: "automation.regeln", body: PromptBody,
      handler: async ({ body, nutzer }) => {
        const { kontext } = body as z.output<typeof PromptBody>;
        try {
          return await db(ctx).tx(nutzerId(nutzer), async (c) => {
            if ((await c.query("SELECT 1 FROM prompt_versionen WHERE status = 'kandidat'")).rowCount) throw new HttpFehler("konflikt", "Es gibt schon einen offenen Kandidaten");
            const r = await c.query<{ id: string }>("INSERT INTO prompt_versionen (kontext, status) VALUES ($1, 'kandidat') RETURNING id", [kontext]);
            await ctx.audit.log(c, { aktion: "kandidat_angelegt", ziel: r.rows[0]!.id });
            return new Antwort(201, { id: r.rows[0]!.id });
          });
        } catch (e) {
          if ((e as { code?: string }).code === "23505") throw new HttpFehler("konflikt", "Es gibt schon einen offenen Kandidaten");
          throw e;
        }
      },
    },
    {
      // Beispiele für das Schreiben eines Kandidaten. Nie das Prüfset.
      methode: "GET", pfad: "/api/automation/beispiele", recht: "automation.regeln",
      handler: async () => ({ beispiele: await beispiele(ctx) }),
    },
    {
      methode: "GET", pfad: "/api/automation/laeufe", recht: "automation.korrigieren", query: LaeufeQuery,
      handler: async ({ query, nutzer }) => {
        const q = query as z.output<typeof LaeufeQuery>;
        const r = await db(ctx).tx(nutzerId(nutzer), (c) => c.query(
          `SELECT id, quelle, ref, kategorie, verfahren, regel_id AS "regelId", prompt_id AS "promptId", korrigiert, erstellt,
                  to_char(erstellt AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor
             FROM laeufe
            WHERE ($1::text IS NULL OR verfahren = $1) AND ($2::text IS NULL OR kategorie = $2)
              AND ($3::boolean IS NULL OR korrigiert = $3) AND ($4::timestamptz IS NULL OR erstellt < $4::timestamptz)
            ORDER BY erstellt DESC, id DESC LIMIT ${SEITE + 1}`,
          [q.verfahren ?? null, q.kategorie ?? null, q.korrigiert === undefined ? null : q.korrigiert === "true", q.vor ?? null]));
        const seite = r.rows.slice(0, SEITE);
        return { laeufe: seite.map(({ cursor: _c, ...rest }) => rest), weiter: r.rows.length > SEITE ? (seite.at(-1)!.cursor as string) : null };
      },
    },
    {
      methode: "POST", pfad: "/api/automation/korrektur", recht: "automation.korrigieren", body: KorrekturBody,
      handler: async ({ body, nutzer }) => {
        const b = body as z.output<typeof KorrekturBody>;
        let text = b.text;
        if (text === undefined) {
          // Ohne Text nur bei kontakt: der Text liegt dort, nicht bei uns.
          const l = (await db(ctx).tx(nutzerId(nutzer), (c) => c.query<{ quelle: string; ref: string }>("SELECT quelle, ref FROM laeufe WHERE id = $1", [b.lauf]))).rows[0];
          if (!l) throw new HttpFehler("nicht_gefunden", "Lauf gibt es nicht");
          const lesen = l.quelle === "kontakt" ? ctx.ports.kontakt?.anfrage_lesen : undefined;
          const a = lesen && z.uuid().safeParse(l.ref).success ? ((await lesen({ id: l.ref })) as { nachricht: string } | null) : null;
          if (!a) throw new HttpFehler("ungueltig", "Text fehlt", [{ pfad: "text", nachricht: "Pflichtfeld" }]);
          text = a.nachricht.slice(0, MAX_TEXT);
        }
        return korrigiere(ctx, KorrekturEin.parse({ lauf: b.lauf, kategorie: b.kategorie, text }), nutzerId(nutzer));
      },
    },
    {
      methode: "GET", pfad: "/api/automation/labels", recht: "automation.korrigieren", query: LabelsQuery,
      handler: async ({ query, nutzer }) => {
        const satz = (query as z.output<typeof LabelsQuery>).satz ?? null;
        const r = await db(ctx).tx(nutzerId(nutzer), (c) => c.query(
          `SELECT id, lauf_id AS lauf, text, kategorie, satz, erstellt FROM labels WHERE $1::text IS NULL OR satz = $1 ORDER BY erstellt DESC, id LIMIT 200`, [satz]));
        return { labels: r.rows };
      },
    },
    {
      // Labels enthalten Falltext und keine Nutzer-ID: gezieltes Entfernen (Art. 17) geht nur hier oder über die Frist.
      methode: "DELETE", pfad: "/api/automation/labels/:id", recht: "automation.korrigieren",
      handler: async ({ params, nutzer }) => {
        const id = uuid(params.id);
        return db(ctx).tx(nutzerId(nutzer), async (c) => {
          const r = await c.query("DELETE FROM labels WHERE id = $1", [id]);
          if (!r.rowCount) throw new HttpFehler("nicht_gefunden", "Label gibt es nicht");
          await ctx.audit.log(c, { aktion: "label_geloescht", ziel: id });
          return { ok: true };
        });
      },
    },
  ];
}

