import type { PoolClient } from "pg";
import { HttpFehler } from "@mylib/kernel";
import { db, istUuid, seiteVon, type BeefZeile, type Ctx } from "./basis";
import { SPIELE_NACH_NAME, type Seite } from "./spiele/index";

/** Lesende Ansichten: Listen, Detail, Spielstand, Stimmen, Kommentare, Rangliste. Antworten sind camelCase und enthalten nie Geheimnisse. */

const NAME = "SELECT beefs.*, pi.anzeigename AS initiator_name, pz.anzeigename AS ziel_name FROM beefs LEFT JOIN profile pi ON pi.user_id = beefs.initiator_id LEFT JOIN profile pz ON pz.user_id = beefs.ziel_id";

type MitNamen = BeefZeile & { initiator_name: string | null; ziel_name: string | null };

export function beefAussen(b: MitNamen) {
  return {
    id: b.id, initiatorId: b.initiator_id, zielId: b.ziel_id, initiatorName: b.initiator_name, zielName: b.ziel_name,
    tldr: b.tldr, status: b.status, siegerId: b.sieger_id, spielart: b.spielart, dauerSek: b.dauer_sek,
    endet: b.endet, einsatz: b.einsatz, pot: b.pot, antwortBis: b.antwort_bis, spielFrist: b.spiel_frist,
    kommentarBis: b.kommentar_bis, erstellt: b.erstellt,
  };
}

const NICHT_OEFFENTLICH = ["wartet_einsatz", "freigabe", "abgelehnt"];

export async function liste(ctx: Ctx, bedingung: string, werte: unknown[], reihenfolge: string, limit = 50) {
  const r = await db(ctx).tx(null, (c) => c.query<MitNamen>(`${NAME} WHERE ${bedingung} ORDER BY ${reihenfolge} LIMIT ${limit}`, werte));
  return r.rows.map(beefAussen);
}

export const aktive = (ctx: Ctx) => liste(ctx, "status = 'aktiv'", [], "beefs.erstellt DESC");
export const oeffentliche = (ctx: Ctx, userId: string) =>
  liste(ctx, "status IN ('aktiv','spiel_bereit','im_spiel') AND initiator_id <> $1 AND ziel_id <> $1", [userId], "beefs.endet ASC");
export const eingang = (ctx: Ctx, userId: string) => liste(ctx, "ziel_id = $1 AND status = 'wartet'", [userId], "beefs.erstellt DESC");
export const meine = (ctx: Ctx, userId: string) =>
  liste(ctx, "(initiator_id = $1 OR ziel_id = $1) AND status IN ('wartet_einsatz','freigabe','wartet','aktiv','spiel_bereit','im_spiel')", [userId], "beefs.erstellt DESC");
export const freigabeListe = (ctx: Ctx) => liste(ctx, "status = 'freigabe'", [], "beefs.erstellt ASC", 200);

export async function rangliste(ctx: Ctx) {
  const r = await db(ctx).tx(null, (c) => c.query<{ user_id: string; anzeigename: string | null; siege: string }>(
    `SELECT b.sieger_id AS user_id, p.anzeigename, count(*) AS siege FROM beefs b LEFT JOIN profile p ON p.user_id = b.sieger_id
      WHERE b.status = 'beendet' AND b.sieger_id IS NOT NULL GROUP BY b.sieger_id, p.anzeigename ORDER BY siege DESC, b.sieger_id LIMIT 20`));
  return r.rows.map((x) => ({ userId: x.user_id, name: x.anzeigename, siege: Number(x.siege) }));
}

/** Beef laden und Sichtbarkeit prüfen: nicht freigegebene nur Beteiligte und Moderation, sonst 404 (kein Hinweis, dass es sie gibt). */
export async function beefFuer(c: PoolClient, id: string, userId: string, mod: boolean): Promise<MitNamen> {
  const b = istUuid(id) ? (await c.query<MitNamen>(`${NAME} WHERE beefs.id = $1`, [id])).rows[0] : undefined;
  if (!b || (NICHT_OEFFENTLICH.includes(b.status) && !mod && !seiteVon(b, userId))) throw new HttpFehler("nicht_gefunden", "Beef nicht gefunden");
  return b;
}

export async function detail(ctx: Ctx, id: string, userId: string, mod: boolean, wetten: boolean) {
  return db(ctx).tx(userId, async (c) => {
    const b = await beefFuer(c, id, userId, mod);
    const st = (await c.query<{ waehler_id: string; seite: Seite; einsatz: number }>("SELECT waehler_id, seite, einsatz FROM beef_stimmen WHERE beef_id = $1 AND gebucht", [b.id])).rows;
    const summe = (s: Seite) => st.filter((x) => x.seite === s).reduce((n, x) => n + x.einsatz, 0);
    const eigene = st.find((x) => x.waehler_id === userId);
    return {
      ...beefAussen(b), du: seiteVon(b, userId), wetten,
      summen: { initiator: summe("initiator"), ziel: summe("ziel"), anzahl: st.length },
      eigeneStimme: eigene ? { seite: eigene.seite, einsatz: eigene.einsatz } : null,
    };
  });
}

/** Wer auf welche Seite gesetzt hat, erst nach dem Ende; solange es läuft, nur die Summen je Seite. */
export async function stimmenAnsicht(ctx: Ctx, id: string, userId: string, mod: boolean) {
  return db(ctx).tx(userId, async (c) => {
    const b = await beefFuer(c, id, userId, mod);
    const st = (await c.query<{ waehler_id: string; seite: Seite; einsatz: number }>("SELECT waehler_id, seite, einsatz FROM beef_stimmen WHERE beef_id = $1 AND gebucht ORDER BY erstellt", [b.id])).rows;
    const summe = (s: Seite) => st.filter((x) => x.seite === s).reduce((n, x) => n + x.einsatz, 0);
    const summen = { initiator: summe("initiator"), ziel: summe("ziel"), anzahl: st.length };
    if (b.status !== "beendet") return { summen };
    return { summen, stimmen: st.map((x) => ({ waehlerId: x.waehler_id, seite: x.seite, einsatz: x.einsatz })) };
  });
}

export async function kommentare(ctx: Ctx, id: string, userId: string, mod: boolean) {
  return db(ctx).tx(userId, async (c) => {
    const b = await beefFuer(c, id, userId, mod);
    const r = await c.query<{ id: string; user_id: string; inhalt: string; erstellt: Date; name: string | null }>(
      `SELECT k.id, k.user_id, k.inhalt, k.erstellt, p.anzeigename AS name FROM beef_kommentare k LEFT JOIN profile p ON p.user_id = k.user_id
        WHERE k.beef_id = $1 ORDER BY k.erstellt, k.id LIMIT 500`, [b.id]);
    return r.rows.map((k) => ({ id: k.id, userId: k.user_id, name: k.name, inhalt: k.inhalt, erstellt: k.erstellt }));
  });
}

/** Spielstand für `userId`: Spieler sehen ihr Brett (Geheimnisse geschwärzt), Zuschauer erst ab Spielende mehr. */
export async function spielAnsicht(ctx: Ctx, id: string, userId: string, mod: boolean) {
  return db(ctx).tx(userId, async (c) => {
    const b = await beefFuer(c, id, userId, mod);
    const s = (await c.query<{ spielart: BeefZeile["spielart"]; state: unknown; zug_frist: Date | null; initiator_bereit: boolean; ziel_bereit: boolean; fertig: boolean; sieger_id: string | null }>(
      "SELECT spielart, state, zug_frist, initiator_bereit, ziel_bereit, fertig, sieger_id FROM beef_spiele WHERE beef_id = $1", [b.id])).rows[0];
    if (!s) return { status: b.status, spiel: null };
    const du = seiteVon(b, userId) ?? "zuschauer";
    return {
      status: b.status, spielart: s.spielart, du,
      bereit: { initiator: s.initiator_bereit, ziel: s.ziel_bereit },
      spielFrist: b.spiel_frist, zugFrist: s.zug_frist, fertig: s.fertig, siegerId: s.sieger_id,
      brett: s.state === null ? null : SPIELE_NACH_NAME[s.spielart].sicht(s.state, du, s.fertig, Date.now()),
    };
  });
}
