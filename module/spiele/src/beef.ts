import type { PoolClient } from "pg";
import { HttpFehler } from "@mylib/kernel";
import { cfg, db, istUuid, meldeBrett, seiteVon, sperre, teil, type BeefZeile, type Ctx } from "./basis";
import type { Aufteilung, Spielart } from "./config";
import { abbuchen, plane, planeErstattung, verarbeiteAuszahlungen } from "./geld";
import { SPIELE_NACH_NAME, SpielFehler, zugTimeoutSieger, type Seite } from "./spiele/index";
import { verteile } from "./verteilung";
import { naechster } from "./zustand";

/**
 * Beef: anlegen, freigeben, annehmen/kneifen, Wetten, Kommentare, Spielphase, Auflösung.
 * Quelle: S4 hidden/beef (beef.service, beef-game.service, beef-resolution.service). Jede Zustandsänderung läuft in
 * einer tx unter der Zeilensperre des Beefs (`sperre`); Geld geht nie in dieser tx über den Port (eigene Pools),
 * sondern vorher als Absicht (Flag/Status) und danach idempotent über die Referenz.
 */

const MS = 1000;

const bedingt = (e: unknown, constraint: string) => typeof e === "object" && e !== null && (e as { code?: string; constraint?: string }).code === "23505" && (e as { constraint?: string }).constraint === constraint;

/** Beide Seiten ins Exil (Dauer aus der Config; 0 = kein Exil). */
async function exilen(c: PoolClient, stunden: number, ...ids: string[]): Promise<void> {
  if (stunden <= 0) return;
  for (const id of ids) {
    await c.query(
      "INSERT INTO exil (user_id, bis) VALUES ($1, now() + make_interval(hours => $2)) ON CONFLICT (user_id) DO UPDATE SET bis = EXCLUDED.bis",
      [id, stunden],
    );
  }
}

async function badge(ctx: Ctx, c: PoolClient, b: BeefZeile, userId: string, art: "sieger" | "verlierer" | "feigling", faktor: number): Promise<void> {
  const r = await c.query<{ laeuft_ab: Date }>(
    "INSERT INTO badges (user_id, beef_id, art, laeuft_ab) VALUES ($1, $2, $3, now() + make_interval(secs => $4)) RETURNING laeuft_ab",
    [userId, b.id, art, b.dauer_sek * faktor],
  );
  await ctx.events.senden(c, "spiele.badge_verliehen", { userId, beefId: b.id, art, laeuftAb: r.rows[0]!.laeuft_ab.toISOString() });
}

// ---------------------------------------------------------------- anlegen

export interface BeefEingabe { zielId: string; tldr: string; dauerSek?: number; spielart?: Spielart }

/**
 * Beef anlegen. Mit Einsatz: erst Zeile in `wartet_einsatz` (Absicht, schützt vor dem Absturz), dann Abbuchung über den
 * Port, dann `freigabe`. Reicht das Guthaben nicht, ist der Beef wieder weg (400).
 */
export async function anlegen(ctx: Ctx, userId: string, ein: BeefEingabe): Promise<BeefZeile> {
  const c = await teil(ctx, "beef");
  if (ein.zielId === userId) throw new HttpFehler("ungueltig", "Kein Beef gegen dich selbst");
  const spielart = ein.spielart ?? c.spielarten[0]!;
  if (!c.spielarten.includes(spielart)) throw new HttpFehler("ungueltig", "Diese Spielart gibt es hier nicht");
  const dauer = ein.dauerSek ?? c.dauerSek.standard;
  if (dauer < c.dauerSek.min || dauer > c.dauerSek.max) throw new HttpFehler("ungueltig", `Dauer muss zwischen ${c.dauerSek.min} und ${c.dauerSek.max} Sekunden liegen`);
  const einsatz = c.einsatz ?? 0;
  let beef: BeefZeile;
  try {
    beef = await db(ctx).tx(userId, async (cl) => {
      if (!(await cl.query("SELECT 1 FROM profile WHERE user_id = $1", [ein.zielId])).rowCount) throw new HttpFehler("nicht_gefunden", "Person nicht gefunden");
      if ((await cl.query("SELECT 1 FROM exil WHERE user_id = $1 AND bis > now()", [ein.zielId])).rowCount) throw new HttpFehler("ungueltig", "Die Person ist im Exil und kann nicht gebeeft werden");
      // Wer selbst beefen will, verlässt das eigene Exil (wie in der Quelle).
      await cl.query("DELETE FROM exil WHERE user_id = $1", [userId]);
      const r = await cl.query<BeefZeile>(
        `INSERT INTO beefs (initiator_id, ziel_id, tldr, status, dauer_sek, einsatz, spielart)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [userId, ein.zielId, ein.tldr, einsatz > 0 ? "wartet_einsatz" : "freigabe", dauer, einsatz, spielart],
      );
      return r.rows[0]!;
    });
  } catch (e) {
    // Zwei gleichzeitige Anfragen kommen beide an einer Vorprüfung vorbei; der Index lässt nur eine durch (Quelle Migration 020).
    if (bedingt(e, "beefs_ein_laufender_je_paar")) throw new HttpFehler("konflikt", "Es läuft bereits ein Beef zwischen euch");
    throw e;
  }
  if (einsatz > 0) {
    const r = await einsatzAbschliessen(ctx, beef.id);
    if (r === "geloescht") throw new HttpFehler("ungueltig", "Dein Guthaben reicht für den Einsatz nicht");
    return (await holen(ctx, beef.id))!;
  }
  return beef;
}

/**
 * Zweiter Schritt des Anlegens, auch vom Job `einsatz_abgleich` gerufen (gleiche Referenz = keine zweite Buchung):
 * `wartet_einsatz` → abbuchen → `freigabe`. Reicht das Guthaben nicht, wird der Beef gelöscht.
 */
export async function einsatzAbschliessen(ctx: Ctx, beefId: string): Promise<"freigabe" | "geloescht" | "nichts"> {
  const b = await holen(ctx, beefId);
  if (!b || b.status !== "wartet_einsatz") return "nichts";
  const r = await abbuchen(ctx, b.initiator_id, b.einsatz, `spiele:beef:${b.id}:eroeffnen:${b.initiator_id}`, "Beef-Einsatz");
  return db(ctx).tx(null, async (c) => {
    const x = await sperre(c, beefId);
    if (!x || x.status !== "wartet_einsatz") {
      // Hat ein anderer Lauf (Anfrage und Job gleichzeitig) schon freigegeben, ist alles gut. Ist der Beef aber weg
      // (Konto gelöscht o. Ä.) und die Abbuchung da, geht sie zurück.
      if (r.ok && (!x || !x.initiator_zahlte)) await plane(c, { referenz: `spiele:beef:${beefId}:erstattung:${b.initiator_id}`, userId: b.initiator_id, betrag: b.einsatz, beefId, grund: "Erstattung Beef-Einsatz" });
      return "nichts" as const;
    }
    if (!r.ok) {
      await c.query("DELETE FROM beefs WHERE id = $1", [beefId]);
      return "geloescht" as const;
    }
    naechster(x.status, "einsatz_ok");
    await c.query("UPDATE beefs SET status = 'freigabe', pot = pot + einsatz, initiator_zahlte = true, geaendert = now() WHERE id = $1", [beefId]);
    return "freigabe" as const;
  }).then(async (res) => { if (res === "nichts") await verarbeiteAuszahlungen(ctx, beefId); return res; });
}

export async function holen(ctx: Ctx, id: string): Promise<BeefZeile | null> {
  if (!istUuid(id)) return null;
  return (await db(ctx).tx(null, (c) => c.query<BeefZeile>("SELECT * FROM beefs WHERE id = $1", [id]))).rows[0] ?? null;
}

// ---------------------------------------------------------------- Moderation

/** Moderation: Beef freigeben. Ab jetzt sieht das Ziel die Anfrage; die Antwortfrist beginnt. */
export async function freigeben(ctx: Ctx, moderatorId: string, beefId: string): Promise<BeefZeile> {
  const c = await teil(ctx, "beef");
  return db(ctx).tx(moderatorId, async (cl) => {
    const b = await sperre(cl, beefId);
    if (!b) throw new HttpFehler("nicht_gefunden", "Beef nicht gefunden");
    if (b.status !== "freigabe") throw new HttpFehler("ungueltig", "Bereits verarbeitet");
    naechster(b.status, "freigeben");
    const r = await cl.query<BeefZeile>(
      "UPDATE beefs SET status = 'wartet', antwort_bis = now() + make_interval(hours => $2), geaendert = now() WHERE id = $1 RETURNING *",
      [beefId, c.antwortFristStunden],
    );
    await ctx.audit.log(cl, { aktion: "beef_freigegeben", ziel: beefId });
    await ctx.events.senden(cl, "spiele.beef_angefragt", { beefId, initiatorId: b.initiator_id, zielId: b.ziel_id });
    return r.rows[0]!;
  });
}

/** Moderation: Beef ablehnen. Der Einsatz des Initiators geht zurück. */
export async function ablehnen(ctx: Ctx, moderatorId: string, beefId: string, grund?: string): Promise<void> {
  await teil(ctx, "beef");
  const b = await db(ctx).tx(moderatorId, async (cl) => {
    const x = await sperre(cl, beefId);
    if (!x) throw new HttpFehler("nicht_gefunden", "Beef nicht gefunden");
    if (x.status !== "freigabe") throw new HttpFehler("ungueltig", "Nur Beefs in der Freigabe können abgelehnt werden");
    naechster(x.status, "ablehnen");
    await cl.query("UPDATE beefs SET status = 'abgelehnt', geaendert = now() WHERE id = $1", [beefId]);
    await planeErstattung(cl, x);
    await ctx.audit.log(cl, { aktion: "beef_abgelehnt", ziel: beefId, ...(grund ? { grund } : {}) });
    return x;
  });
  await verarbeiteAuszahlungen(ctx, b.id);
}

// ---------------------------------------------------------------- Antwort des Ziels

/** Kneifen: Status, Badge `feigling` für das Ziel, Exil, Einsatz des Initiators zurück. In der tx des Aufrufers (Beef gesperrt). */
async function kneifenIn(ctx: Ctx, c: PoolClient, b: BeefZeile, faktor: number, exilStunden: number): Promise<void> {
  naechster(b.status, "kneifen");
  await c.query("UPDATE beefs SET status = 'gekniffen', geaendert = now() WHERE id = $1", [b.id]);
  await badge(ctx, c, b, b.ziel_id, "feigling", faktor);
  await exilen(c, exilStunden, b.initiator_id, b.ziel_id);
  await planeErstattung(c, b);
  await ctx.events.senden(c, "spiele.beef_beendet", { beefId: b.id, initiatorId: b.initiator_id, zielId: b.ziel_id, siegerId: null, ausgang: "gekniffen" });
}

export async function antworten(ctx: Ctx, userId: string, beefId: string, antwort: "kaempfen" | "kneifen"): Promise<BeefZeile> {
  const c = await teil(ctx, "beef");
  if (antwort === "kneifen") {
    await db(ctx).tx(userId, async (cl) => {
      const b = await sperre(cl, beefId);
      if (!b || b.ziel_id !== userId) throw new HttpFehler("nicht_gefunden", "Beef nicht gefunden");
      if (b.status !== "wartet" || b.annahme_laeuft) throw new HttpFehler("ungueltig", "Der Beef wartet nicht auf eine Antwort");
      await kneifenIn(ctx, cl, b, c.badgeFaktor, c.exilStunden);
    });
    await verarbeiteAuszahlungen(ctx, beefId);
    meldeBrett(ctx, (await holen(ctx, beefId))!);
    return (await holen(ctx, beefId))!;
  }
  // Annehmen: Absicht speichern (annahme_laeuft), abbuchen, abschließen. Ohne Einsatz entfällt die Abbuchung.
  const b0 = await db(ctx).tx(userId, async (cl) => {
    const b = await sperre(cl, beefId);
    if (!b || b.ziel_id !== userId) throw new HttpFehler("nicht_gefunden", "Beef nicht gefunden");
    if (b.status !== "wartet" || b.annahme_laeuft) throw new HttpFehler("ungueltig", "Der Beef wartet nicht auf eine Antwort");
    if (b.einsatz > 0) await cl.query("UPDATE beefs SET annahme_laeuft = true, geaendert = now() WHERE id = $1", [beefId]);
    return b;
  });
  const fertig = await annahmeAbschliessen(ctx, beefId, b0.einsatz === 0);
  if (fertig === "nicht_genug") throw new HttpFehler("ungueltig", "Dein Guthaben reicht für den Einsatz nicht");
  const b = (await holen(ctx, beefId))!;
  meldeBrett(ctx, b);
  return b;
}

/**
 * Zweiter Schritt der Annahme, auch vom Job gerufen: abbuchen (idempotent), dann `wartet` → `aktiv` mit Ende und Pot.
 * Reicht das Guthaben nicht, wird die Absicht zurückgenommen.
 */
export async function annahmeAbschliessen(ctx: Ctx, beefId: string, ohneEinsatz = false): Promise<"aktiv" | "nicht_genug" | "nichts"> {
  const b = await holen(ctx, beefId);
  if (!b || b.status !== "wartet" || (!ohneEinsatz && !b.annahme_laeuft)) return "nichts";
  const r = b.einsatz > 0 ? await abbuchen(ctx, b.ziel_id, b.einsatz, `spiele:beef:${b.id}:annehmen:${b.ziel_id}`, "Beef-Einsatz") : null;
  const res = await db(ctx).tx(null, async (c) => {
    const x = await sperre(c, beefId);
    if (!x || x.status !== "wartet") {
      // Wie beim Einsatz: ein paralleler Lauf hat schon angenommen (ziel_zahlte) → nichts zurück; Beef weg → zurück.
      if (r?.ok && (!x || !x.ziel_zahlte)) await plane(c, { referenz: `spiele:beef:${beefId}:erstattung:${b.ziel_id}`, userId: b.ziel_id, betrag: b.einsatz, beefId, grund: "Erstattung Beef-Einsatz" });
      return "nichts" as const;
    }
    if (r && !r.ok) {
      await c.query("UPDATE beefs SET annahme_laeuft = false, geaendert = now() WHERE id = $1", [beefId]);
      return "nicht_genug" as const;
    }
    naechster(x.status, "annehmen");
    await c.query(
      `UPDATE beefs SET status = 'aktiv', annahme_laeuft = false, ziel_zahlte = $2, pot = pot + $3,
              endet = now() + make_interval(secs => dauer_sek), geaendert = now() WHERE id = $1`,
      [beefId, b.einsatz > 0, b.einsatz],
    );
    await ctx.events.senden(c, "spiele.beef_angenommen", { beefId, initiatorId: x.initiator_id, zielId: x.ziel_id });
    return "aktiv" as const;
  });
  if (res === "nichts") await verarbeiteAuszahlungen(ctx, beefId);
  return res;
}

// ---------------------------------------------------------------- Wetten und Kommentare

export async function stimmen(ctx: Ctx, userId: string, beefId: string, seite: Seite, einsatz: number): Promise<void> {
  const c = await teil(ctx, "beef");
  if (!c.wetten || c.einsatz === null) throw new HttpFehler("nicht_gefunden", "Wetten sind hier nicht eingeschaltet");
  await db(ctx).tx(userId, async (cl) => {
    const b = await sperre(cl, beefId);
    if (!b) throw new HttpFehler("nicht_gefunden", "Beef nicht gefunden");
    // Die Streitenden wetten nicht auf ihren eigenen Beef.
    if (seiteVon(b, userId)) throw new HttpFehler("ungueltig", "Auf den eigenen Beef kann nicht gewettet werden");
    if (b.status !== "aktiv") throw new HttpFehler("ungueltig", "Auf diesen Beef kann nicht mehr gewettet werden");
    try {
      await cl.query("INSERT INTO beef_stimmen (beef_id, waehler_id, seite, einsatz) VALUES ($1, $2, $3, $4)", [beefId, userId, seite, einsatz]);
    } catch (e) {
      if (bedingt(e, "beef_stimmen_pkey")) throw new HttpFehler("konflikt", "Du hast schon gewettet");
      throw e;
    }
  });
  await stimmeAbschliessen(ctx, beefId, userId);
}

/** Abbuchung der Wette und Flag. Auch vom Job gerufen. Ist der Beef nicht mehr offen, geht das Geld zurück. */
export async function stimmeAbschliessen(ctx: Ctx, beefId: string, userId: string): Promise<"gebucht" | "abgelehnt" | "nichts"> {
  const s = (await db(ctx).tx(null, (c) => c.query<{ einsatz: number; gebucht: boolean }>("SELECT einsatz, gebucht FROM beef_stimmen WHERE beef_id = $1 AND waehler_id = $2", [beefId, userId]))).rows[0];
  if (!s || s.gebucht) return "nichts";
  const referenz = `spiele:beef:${beefId}:stimme:${userId}`;
  const r = await abbuchen(ctx, userId, s.einsatz, referenz, "Beef-Wette");
  const res = await db(ctx).tx(null, async (c) => {
    const b = await sperre(c, beefId);
    // Hat ein paralleler Lauf (Anfrage und Job) die Wette schon verbucht, bleibt sie und es geht nichts zurück.
    const jetzt = (await c.query<{ gebucht: boolean }>("SELECT gebucht FROM beef_stimmen WHERE beef_id = $1 AND waehler_id = $2", [beefId, userId])).rows[0];
    if (jetzt?.gebucht) return "gebucht" as const;
    if (!r.ok) {
      await c.query("DELETE FROM beef_stimmen WHERE beef_id = $1 AND waehler_id = $2 AND NOT gebucht", [beefId, userId]);
      return "abgelehnt" as const;
    }
    if (!b || b.status !== "aktiv") {
      await c.query("DELETE FROM beef_stimmen WHERE beef_id = $1 AND waehler_id = $2 AND NOT gebucht", [beefId, userId]);
      await plane(c, { referenz: `spiele:beef:${beefId}:erstattung-stimme:${userId}`, userId, betrag: s.einsatz, beefId, grund: "Erstattung Beef-Wette" });
      return "abgelehnt" as const;
    }
    await c.query("UPDATE beef_stimmen SET gebucht = true WHERE beef_id = $1 AND waehler_id = $2", [beefId, userId]);
    return "gebucht" as const;
  });
  await verarbeiteAuszahlungen(ctx, beefId);
  if (res === "abgelehnt" && !r.ok) throw new HttpFehler("ungueltig", "Dein Guthaben reicht für die Wette nicht");
  if (res === "abgelehnt") throw new HttpFehler("ungueltig", "Auf diesen Beef kann nicht mehr gewettet werden");
  return res;
}

const KOMMENTIERBAR = ["aktiv", "spiel_bereit", "im_spiel"];

export async function kommentieren(ctx: Ctx, userId: string, beefId: string, inhalt: string): Promise<{ id: string }> {
  const c = await teil(ctx, "beef");
  const r = await db(ctx).tx(userId, async (cl) => {
    if (!istUuid(beefId)) throw new HttpFehler("nicht_gefunden", "Beef nicht gefunden");
    const b = (await cl.query<BeefZeile>("SELECT * FROM beefs WHERE id = $1", [beefId])).rows[0];
    if (!b) throw new HttpFehler("nicht_gefunden", "Beef nicht gefunden");
    const imFenster = b.status === "beendet" && b.kommentar_bis !== null && b.kommentar_bis > new Date();
    if (!KOMMENTIERBAR.includes(b.status) && !imFenster) throw new HttpFehler("ungueltig", "Hier kann nicht kommentiert werden");
    // Die Zählung für den Bonus darf nicht doppelt laufen.
    await cl.query("SELECT pg_advisory_xact_lock(hashtext('spiele:kommentar:' || $1 || $2))", [beefId, userId]);
    const id = (await cl.query<{ id: string }>("INSERT INTO beef_kommentare (beef_id, user_id, inhalt) VALUES ($1, $2, $3) RETURNING id", [beefId, userId, inhalt])).rows[0]!.id;
    const n = Number((await cl.query("SELECT count(*) AS n FROM beef_kommentare WHERE beef_id = $1 AND user_id = $2", [beefId, userId])).rows[0]!.n);
    if (c.kommentarBonus !== null && n <= 3) {
      await plane(cl, { referenz: `spiele:beef:${beefId}:kommentar:${userId}:${n}`, userId, betrag: c.kommentarBonus, beefId, grund: "Kommentar-Bonus" });
    }
    return { id };
  });
  await verarbeiteAuszahlungen(ctx, beefId);
  return r;
}

// ---------------------------------------------------------------- Spielphase

/** `aktiv` und abgelaufen → `spiel_bereit`, legt das Spiel an. Wiederholbar: wer nicht mehr `aktiv` ist, wird übersprungen. */
export async function spielphaseStarten(ctx: Ctx, beefId: string): Promise<boolean> {
  const c = await cfg(ctx);
  const b = await db(ctx).tx(null, async (cl) => {
    const x = await sperre(cl, beefId);
    if (!x || x.status !== "aktiv" || !x.endet || x.endet > new Date()) return null;
    naechster(x.status, "spielphase");
    await cl.query("UPDATE beefs SET status = 'spiel_bereit', spiel_frist = now() + make_interval(secs => $2), geaendert = now() WHERE id = $1", [beefId, c.bereitFristSek]);
    await cl.query("INSERT INTO beef_spiele (beef_id, spielart, state) VALUES ($1, $2, $3)", [beefId, x.spielart, JSON.stringify(SPIELE_NACH_NAME[x.spielart].anfang(Math.random))]);
    return x;
  });
  if (b) meldeBrett(ctx, b);
  return b !== null;
}

interface SpielZeile {
  beef_id: string; spielart: Spielart; state: unknown; zug_frist: Date | null;
  initiator_bereit: boolean; ziel_bereit: boolean; fertig: boolean; sieger_id: string | null;
}

export async function bereit(ctx: Ctx, userId: string, beefId: string): Promise<void> {
  const c = await teil(ctx, "beef");
  const b = await db(ctx).tx(userId, async (cl) => {
    const x = await sperre(cl, beefId);
    if (!x) throw new HttpFehler("nicht_gefunden", "Beef nicht gefunden");
    const seite = seiteVon(x, userId);
    if (!seite) throw new HttpFehler("verboten", "Das ist nicht dein Beef");
    // Die Frist löst `beef_fristen` unter derselben Sperre ein; ein Klick nach Ablauf zählt nicht mehr.
    if (x.status !== "spiel_bereit" || !x.spiel_frist || x.spiel_frist <= new Date()) throw new HttpFehler("ungueltig", "Die Bereit-Frist ist vorbei");
    await cl.query(`UPDATE beef_spiele SET ${seite}_bereit = true, aktualisiert = now() WHERE beef_id = $1`, [beefId]);
    const s = (await cl.query<SpielZeile>("SELECT * FROM beef_spiele WHERE beef_id = $1", [beefId])).rows[0]!;
    if (s.initiator_bereit && s.ziel_bereit) {
      naechster(x.status, "kampf");
      const spiel = SPIELE_NACH_NAME[x.spielart];
      const state = spiel.beginn ? spiel.beginn(s.state, Date.now(), Math.random) : s.state;
      await cl.query("UPDATE beef_spiele SET state = $2, zug_frist = now() + make_interval(secs => $3) WHERE beef_id = $1", [beefId, JSON.stringify(state), c.zugFristSek]);
      await cl.query("UPDATE beefs SET status = 'im_spiel', geaendert = now() WHERE id = $1", [beefId]);
    }
    return x;
  });
  meldeBrett(ctx, b);
}

export async function ziehen(ctx: Ctx, userId: string, beefId: string, zug: unknown): Promise<void> {
  const c = await teil(ctx, "beef");
  const aus = await db(ctx).tx(userId, async (cl) => {
    const x = await sperre(cl, beefId);
    if (!x) throw new HttpFehler("nicht_gefunden", "Beef nicht gefunden");
    const seite = seiteVon(x, userId);
    if (!seite) throw new HttpFehler("verboten", "Das ist nicht dein Beef");
    if (x.status !== "im_spiel") throw new HttpFehler("ungueltig", "Der Beef ist nicht im Spiel");
    const s = (await cl.query<SpielZeile>("SELECT * FROM beef_spiele WHERE beef_id = $1", [beefId])).rows[0];
    if (!s || s.fertig) throw new HttpFehler("ungueltig", "Das Spiel ist vorbei");
    if (s.zug_frist && s.zug_frist <= new Date()) throw new HttpFehler("ungueltig", "Die Zugfrist ist abgelaufen");
    const spiel = SPIELE_NACH_NAME[x.spielart];
    let r;
    // Die Zeit nimmt immer der Server (Reaktionsklick, Mastermind-Abgabe), nie der Client.
    try { r = spiel.zug(s.state, zug, seite, Date.now()); } catch (e) {
      if (e instanceof SpielFehler) throw new HttpFehler("ungueltig", e.message);
      throw e;
    }
    await speichereZug(ctx, cl, x, c.zugFristSek, c.exilStunden, c.badgeFaktor, c.kommentarFensterMin, c.aufteilung, r.zustand, r.fertig);
    return x;
  });
  await verarbeiteAuszahlungen(ctx, beefId);
  meldeBrett(ctx, aus);
}

async function speichereZug(
  ctx: Ctx, c: PoolClient, b: BeefZeile, zugFristSek: number, exilStunden: number, faktor: number, fensterMin: number,
  aufteilung: Aufteilung | null, state: unknown, fertig: boolean,
): Promise<void> {
  const spiel = SPIELE_NACH_NAME[b.spielart];
  await c.query("UPDATE beef_spiele SET state = $2, zug_frist = now() + make_interval(secs => $3), aktualisiert = now() WHERE beef_id = $1", [b.id, JSON.stringify(state), zugFristSek]);
  if (fertig) await schliesseIn(ctx, c, b, spiel.sieger(state), { exilStunden, faktor, fensterMin, aufteilung });
}

// ---------------------------------------------------------------- Auflösung

export interface SchliessOptionen { exilStunden: number; faktor: number; fensterMin: number; aufteilung: Aufteilung | null }

/**
 * Beef beenden (`spiel_bereit`/`im_spiel` → `beendet`) in der tx des Aufrufers, der den Beef gesperrt hat. Ein zweiter
 * Abschluss sieht `beendet` und tut nichts, also keine doppelten Badges, Zähne oder Auszahlungen.
 * `sieger` null = Unentschieden: zwei Verlierer-Badges, Einsätze und Wetten gehen zurück.
 */
export async function schliesseIn(ctx: Ctx, c: PoolClient, b: BeefZeile, sieger: Seite | null, o: SchliessOptionen): Promise<boolean> {
  const aktuell = (await c.query<{ status: BeefZeile["status"] }>("SELECT status FROM beefs WHERE id = $1", [b.id])).rows[0];
  if (!aktuell || (aktuell.status !== "spiel_bereit" && aktuell.status !== "im_spiel")) return false;
  naechster(aktuell.status, "schliessen");
  const siegerId = sieger === null ? null : sieger === "initiator" ? b.initiator_id : b.ziel_id;
  const verliererId = sieger === null ? null : sieger === "initiator" ? b.ziel_id : b.initiator_id;
  await c.query(
    "UPDATE beefs SET status = 'beendet', sieger_id = $2, kommentar_bis = now() + make_interval(mins => $3), geaendert = now() WHERE id = $1",
    [b.id, siegerId, o.fensterMin],
  );
  await c.query("UPDATE beef_spiele SET fertig = true, sieger_id = $2, zug_frist = NULL, aktualisiert = now() WHERE beef_id = $1", [b.id, siegerId]);
  await exilen(c, o.exilStunden, b.initiator_id, b.ziel_id);

  if (siegerId === null) {
    await badge(ctx, c, b, b.initiator_id, "verlierer", o.faktor);
    await badge(ctx, c, b, b.ziel_id, "verlierer", o.faktor);
    await planeErstattung(c, { ...b, initiator_zahlte: b.initiator_zahlte, ziel_zahlte: b.ziel_zahlte });
  } else {
    await badge(ctx, c, b, siegerId, "sieger", o.faktor);
    await badge(ctx, c, b, verliererId!, "verlierer", o.faktor);
    await c.query("INSERT INTO zaehne (besitzer_id, von_user_id, beef_id) VALUES ($1, $2, $3)", [siegerId, verliererId, b.id]);
    if (b.pot > 0 || (await c.query("SELECT 1 FROM beef_stimmen WHERE beef_id = $1 AND gebucht", [b.id])).rowCount) {
      if (o.aufteilung === null) {
        // Geld da, aber keine Verteilregel (Config danach geändert): lieber zurückgeben als verschwinden lassen.
        await planeErstattung(c, b);
      } else {
        const st = (await c.query<{ waehler_id: string; seite: Seite; einsatz: number }>("SELECT waehler_id, seite, einsatz FROM beef_stimmen WHERE beef_id = $1 AND gebucht ORDER BY waehler_id", [b.id])).rows;
        const v = verteile({ pot: b.pot, stimmen: st.map((s) => ({ waehlerId: s.waehler_id, seite: s.seite, einsatz: s.einsatz })), sieger: sieger!, aufteilung: o.aufteilung });
        await plane(c, { referenz: `spiele:beef:${b.id}:sieger`, userId: siegerId, betrag: v.siegerAnteil, beefId: b.id, grund: "Beef gewonnen" });
        for (const w of v.wetter) await plane(c, { referenz: `spiele:beef:${b.id}:wette:${w.waehlerId}`, userId: w.waehlerId, betrag: w.betrag, beefId: b.id, grund: "Beef-Wette gewonnen" });
      }
    }
  }
  await ctx.events.senden(c, "spiele.beef_beendet", { beefId: b.id, initiatorId: b.initiator_id, zielId: b.ziel_id, siegerId, ausgang: siegerId === null ? "unentschieden" : "sieg" });
  return true;
}

/** Beef in eigener tx beenden (Job, Tests). Liefert false, wenn schon beendet. */
export async function schliesse(ctx: Ctx, beefId: string, sieger: Seite | null): Promise<boolean> {
  const c = await cfg(ctx);
  const ok = await db(ctx).tx(null, async (cl) => {
    const b = await sperre(cl, beefId);
    if (!b) return false;
    return schliesseIn(ctx, cl, b, sieger, { exilStunden: c.exilStunden, faktor: c.badgeFaktor, fensterMin: c.kommentarFensterMin, aufteilung: c.aufteilung });
  });
  if (ok) {
    await verarbeiteAuszahlungen(ctx, beefId);
    const b = await holen(ctx, beefId);
    if (b) meldeBrett(ctx, b);
  }
  return ok;
}

// ---------------------------------------------------------------- Fristen (Job beef_fristen)

/** Bereit-Frist abgelaufen: wer bereit war, gewinnt; keiner oder beide (unmöglich) = Unentschieden. */
async function bereitTimeout(ctx: Ctx, beefId: string): Promise<boolean> {
  const c = await cfg(ctx);
  const ok = await db(ctx).tx(null, async (cl) => {
    const b = await sperre(cl, beefId);
    if (!b || b.status !== "spiel_bereit" || !b.spiel_frist || b.spiel_frist > new Date()) return false;
    const s = (await cl.query<SpielZeile>("SELECT * FROM beef_spiele WHERE beef_id = $1", [beefId])).rows[0]!;
    const sieger: Seite | null = s.initiator_bereit && !s.ziel_bereit ? "initiator" : s.ziel_bereit && !s.initiator_bereit ? "ziel" : null;
    return schliesseIn(ctx, cl, b, sieger, { exilStunden: c.exilStunden, faktor: c.badgeFaktor, fensterMin: c.kommentarFensterMin, aufteilung: c.aufteilung });
  });
  if (ok) { await verarbeiteAuszahlungen(ctx, beefId); const b = await holen(ctx, beefId); if (b) meldeBrett(ctx, b); }
  return ok;
}

/** Zugfrist abgelaufen: Rundenspiel → Zufallszug für den, der dran ist; sonst gewinnt, wer gehandelt hat. */
async function zugTimeout(ctx: Ctx, beefId: string): Promise<boolean> {
  const c = await cfg(ctx);
  const ok = await db(ctx).tx(null, async (cl) => {
    const b = await sperre(cl, beefId);
    if (!b || b.status !== "im_spiel") return false;
    const s = (await cl.query<SpielZeile>("SELECT * FROM beef_spiele WHERE beef_id = $1", [beefId])).rows[0];
    if (!s || s.fertig || !s.zug_frist || s.zug_frist > new Date()) return false;
    const spiel = SPIELE_NACH_NAME[b.spielart];
    const dran = spiel.amZug(s.state);
    if (spiel.zufallszug && dran) {
      const r = spiel.zug(s.state, spiel.zufallszug(s.state, Math.random), dran, Date.now());
      await speichereZug(ctx, cl, b, c.zugFristSek, c.exilStunden, c.badgeFaktor, c.kommentarFensterMin, c.aufteilung, r.zustand, r.fertig);
      return true;
    }
    return schliesseIn(ctx, cl, b, zugTimeoutSieger(spiel, s.state), { exilStunden: c.exilStunden, faktor: c.badgeFaktor, fensterMin: c.kommentarFensterMin, aufteilung: c.aufteilung });
  });
  if (ok) { await verarbeiteAuszahlungen(ctx, beefId); const b = await holen(ctx, beefId); if (b) meldeBrett(ctx, b); }
  return ok;
}

/** Keine Antwort in `antwortFristStunden`: das Ziel hat gekniffen. */
async function autoKneifen(ctx: Ctx, beefId: string): Promise<boolean> {
  const c = await cfg(ctx);
  const ok = await db(ctx).tx(null, async (cl) => {
    const b = await sperre(cl, beefId);
    if (!b || b.status !== "wartet" || b.annahme_laeuft || !b.antwort_bis || b.antwort_bis > new Date()) return false;
    await kneifenIn(ctx, cl, b, c.badgeFaktor, c.exilStunden);
    return true;
  });
  if (ok) { await verarbeiteAuszahlungen(ctx, beefId); const b = await holen(ctx, beefId); if (b) meldeBrett(ctx, b); }
  return ok;
}

/** Job `beef_fristen`: Spielphase starten, Bereit-/Zug-Fristen einlösen, automatisch kneifen. Jeder Beef für sich. */
export async function beefFristen(ctx: Ctx): Promise<{ spielphase: number; bereit: number; zug: number; kneifen: number }> {
  const c = await cfg(ctx);
  const aus = { spielphase: 0, bereit: 0, zug: 0, kneifen: 0 };
  if (!c.aktiv.includes("beef")) return aus;
  const ids = async (sql: string) => (await db(ctx).tx(null, (cl) => cl.query<{ id: string }>(sql))).rows.map((r) => r.id);
  const lauf = async (art: keyof typeof aus, liste: string[], f: (id: string) => Promise<boolean>) => {
    for (const id of liste) {
      try { if (await f(id)) aus[art]++; } catch (e) { ctx.log("error", "spiele: Frist nicht eingelöst", { art, beefId: id, fehler: e instanceof Error ? e.name : "unbekannt" }); }
    }
  };
  await lauf("spielphase", await ids("SELECT id FROM beefs WHERE status = 'aktiv' AND endet <= now() ORDER BY endet LIMIT 200"), (id) => spielphaseStarten(ctx, id));
  await lauf("bereit", await ids("SELECT id FROM beefs WHERE status = 'spiel_bereit' AND spiel_frist <= now() ORDER BY spiel_frist LIMIT 200"), (id) => bereitTimeout(ctx, id));
  await lauf("zug", await ids("SELECT b.id FROM beefs b JOIN beef_spiele s ON s.beef_id = b.id WHERE b.status = 'im_spiel' AND NOT s.fertig AND s.zug_frist <= now() ORDER BY s.zug_frist LIMIT 200"), (id) => zugTimeout(ctx, id));
  await lauf("kneifen", await ids("SELECT id FROM beefs WHERE status = 'wartet' AND NOT annahme_laeuft AND antwort_bis <= now() ORDER BY antwort_bis LIMIT 200"), (id) => autoKneifen(ctx, id));
  return aus;
}

/**
 * Job `einsatz_abgleich`: holt nach, was nach einem Absturz zwischen Absicht und Buchung hängt (gleiche Referenz = nie
 * doppelt) und bucht offene Auszahlungen. Nur Zeilen, die schon eine Minute liegen, damit laufende Anfragen nicht stören.
 */
export async function einsatzAbgleich(ctx: Ctx): Promise<{ einsatz: number; annahme: number; stimmen: number; auszahlungen: number }> {
  const aus = { einsatz: 0, annahme: 0, stimmen: 0, auszahlungen: 0 };
  const q = async <T extends object>(sql: string) => (await db(ctx).tx(null, (cl) => cl.query<T>(sql))).rows;
  for (const r of await q<{ id: string }>("SELECT id FROM beefs WHERE status = 'wartet_einsatz' AND geaendert < now() - interval '1 minute' LIMIT 200")) {
    try { if ((await einsatzAbschliessen(ctx, r.id)) !== "nichts") aus.einsatz++; } catch (e) { ctx.log("error", "spiele: Einsatz-Abgleich fehlgeschlagen", { beefId: r.id, fehler: e instanceof Error ? e.name : "unbekannt" }); }
  }
  for (const r of await q<{ id: string }>("SELECT id FROM beefs WHERE status = 'wartet' AND annahme_laeuft AND geaendert < now() - interval '1 minute' LIMIT 200")) {
    try { if ((await annahmeAbschliessen(ctx, r.id)) !== "nichts") aus.annahme++; } catch (e) { ctx.log("error", "spiele: Annahme-Abgleich fehlgeschlagen", { beefId: r.id, fehler: e instanceof Error ? e.name : "unbekannt" }); }
  }
  for (const r of await q<{ beef_id: string; waehler_id: string }>("SELECT beef_id, waehler_id FROM beef_stimmen WHERE NOT gebucht AND erstellt < now() - interval '1 minute' LIMIT 200")) {
    try { await stimmeAbschliessen(ctx, r.beef_id, r.waehler_id); aus.stimmen++; } catch (e) {
      // HttpFehler bei zu wenig Guthaben/Beef zu: die Zeile ist damit erledigt.
      if (e instanceof HttpFehler) aus.stimmen++; else ctx.log("error", "spiele: Wetten-Abgleich fehlgeschlagen", { beefId: r.beef_id, fehler: e instanceof Error ? e.name : "unbekannt" });
    }
  }
  aus.auszahlungen = await verarbeiteAuszahlungen(ctx);
  return aus;
}

