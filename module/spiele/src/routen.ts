import { z } from "zod";
import { HttpFehler, type Anfrage, type Route } from "@mylib/kernel";
import * as ansicht from "./ansicht";
import { cfg, db, teil, type Ctx } from "./basis";
import * as beef from "./beef";
import { SPIELARTEN } from "./config";
import * as teeth from "./teeth";
import { aktiveBadges } from "./badges";

export const MODERIEREN = "spiele.moderieren";

const Neu = z.object({
  zielId: z.uuid(),
  tldr: z.string().trim().min(1).max(50),
  dauerSek: z.number().int().positive().optional(),
  spielart: z.enum(SPIELARTEN).optional(),
}).strict();
const Antwort = z.object({ antwort: z.enum(["kaempfen", "kneifen"]) }).strict();
const Stimme = z.object({ seite: z.enum(["initiator", "ziel"]), einsatz: z.number().int().min(1).max(1_000_000) }).strict();
const Kommentar = z.object({ inhalt: z.string().trim().min(1).max(500) }).strict();
const Zug = z.object({ zug: z.record(z.string(), z.unknown()) }).strict();

/** Nur angemeldet: die Routen sind `oeffentlich`, der Handler verlangt die Sitzung (wie `guthaben`). */
function ich(a: Anfrage<any, any>) {
  if (!a.nutzer) throw new HttpFehler("nicht_angemeldet", "Anmeldung nötig");
  return { id: a.nutzer.id, mod: a.nutzer.rechte.has(MODERIEREN) };
}

export function routen(ctx: Ctx): Route<any, any>[] {
  const B = "/api/spiele";
  const get = (pfad: string, handler: (a: Anfrage<any, any>) => unknown): Route<any, any> => ({ methode: "GET", pfad: B + pfad, oeffentlich: true, handler });
  const post = <S>(pfad: string, body: z.ZodType<S> | undefined, handler: (a: Anfrage<any, S>) => unknown, rate?: { max: number; fensterSek: number }): Route<any, any> =>
    ({ methode: "POST", pfad: B + pfad, oeffentlich: true, ...(body ? { body } : {}), ...(rate ? { rate } : {}), handler });
  const arena = (f: (a: Anfrage<any, any>, u: { id: string; mod: boolean }) => unknown) => async (a: Anfrage<any, any>) => { await teil(ctx, "beef"); return f(a, ich(a)); };

  return [
    // Badges
    get("/badges", async (a) => aktiveBadges(ctx, ich(a).id)),
    get("/badges/:userId", async (a) => { ich(a); return aktiveBadges(ctx, a.params.userId!); }),

    // Teeth
    get("/teeth", async (a) => teeth.zaehne(ctx, ich(a).id)),
    get("/teeth/ketten", async (a) => teeth.ketten(ctx, ich(a).id)),
    post("/teeth/umwandeln", undefined, async (a) => teeth.umwandeln(ctx, ich(a).id)),

    // Beef anlegen und beantworten
    post("/beef", Neu, async (a) => { const u = ich(a); await teil(ctx, "beef"); return ansicht.beefAussen({ ...(await beef.anlegen(ctx, u.id, a.body)), initiator_name: null, ziel_name: null }); }, { max: 20, fensterSek: 3600 }),
    post("/beef/:id/antwort", Antwort, async (a) => {
      const b = await beef.antworten(ctx, ich(a).id, a.params.id!, a.body.antwort);
      return { id: b.id, status: b.status };
    }),

    // Listen
    get("/beef", arena(() => ansicht.aktive(ctx))),
    get("/beef/oeffentlich", arena((_a, u) => ansicht.oeffentliche(ctx, u.id))),
    get("/beef/eingang", arena((_a, u) => ansicht.eingang(ctx, u.id))),
    get("/beef/meine", arena((_a, u) => ansicht.meine(ctx, u.id))),
    get("/beef/rangliste", arena(() => ansicht.rangliste(ctx))),

    // Moderation (Recht), Audit in derselben tx wie die Änderung
    { methode: "GET", pfad: `${B}/beef/freigabe`, recht: MODERIEREN, handler: async () => { await teil(ctx, "beef"); return ansicht.freigabeListe(ctx); } },
    { methode: "PATCH", pfad: `${B}/beef/:id/freigeben`, recht: MODERIEREN, handler: async (a) => { const b = await beef.freigeben(ctx, a.nutzer!.id, a.params.id!); return { id: b.id, status: b.status }; } },
    { methode: "DELETE", pfad: `${B}/beef/:id/ablehnen`, recht: MODERIEREN, handler: async (a) => { await beef.ablehnen(ctx, a.nutzer!.id, a.params.id!); return undefined; } },

    // Ein Beef
    get("/beef/:id", arena(async (a, u) => ansicht.detail(ctx, a.params.id!, u.id, u.mod, (await cfg(ctx)).wetten))),
    post("/beef/:id/stimme", Stimme, async (a) => { await beef.stimmen(ctx, ich(a).id, a.params.id!, a.body.seite, a.body.einsatz); return { ok: true }; }, { max: 60, fensterSek: 60 }),
    post("/beef/:id/kommentar", Kommentar, async (a) => beef.kommentieren(ctx, ich(a).id, a.params.id!, a.body.inhalt), { max: 30, fensterSek: 60 }),
    get("/beef/:id/kommentare", arena((a, u) => ansicht.kommentare(ctx, a.params.id!, u.id, u.mod))),
    get("/beef/:id/stimmen", arena((a, u) => ansicht.stimmenAnsicht(ctx, a.params.id!, u.id, u.mod))),

    // Spiel
    post("/beef/:id/spiel/bereit", undefined, async (a) => { await beef.bereit(ctx, ich(a).id, a.params.id!); return { ok: true }; }),
    post("/beef/:id/spiel/zug", Zug, async (a) => { await beef.ziehen(ctx, ich(a).id, a.params.id!, a.body.zug); return { ok: true }; }, { max: 120, fensterSek: 60 }),
    get("/beef/:id/spiel", arena((a, u) => ansicht.spielAnsicht(ctx, a.params.id!, u.id, u.mod))),

    // Exil
    get("/exil", arena(async (_a, u) => {
      const r = await db(ctx).tx(u.id, (c) => c.query<{ bis: Date }>("SELECT bis FROM exil WHERE user_id = $1 AND bis > now()", [u.id]));
      return { imExil: r.rowCount! > 0, bis: r.rows[0]?.bis ?? null };
    })),
    post("/exil/verlassen", undefined, arena(async (_a, u) => { await db(ctx).tx(u.id, (c) => c.query("DELETE FROM exil WHERE user_id = $1", [u.id])); return undefined; })),
  ];
}
