import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, type Host, type Kernel, type ModulKontext, type ModulManifest } from "@mylib/kernel";
import { admin, testDb, type TestDb } from "@mylib/kernel/dist/testdb";
import { beefFristen, einsatzAbgleich } from "./beef";
import spiele from "./index";

/** Test-Hilfe N-spiele. Module importieren sich nicht: `guthaben` und `profil` sind Fakes mit denselben Ports/Events. */

export const A = "9c8f5c1e-1111-4222-8333-000000000001";
export const B = "9c8f5c1e-1111-4222-8333-000000000002";
export const C = "9c8f5c1e-1111-4222-8333-000000000003";
export const D = "9c8f5c1e-1111-4222-8333-000000000004";
export const E = "9c8f5c1e-1111-4222-8333-000000000005";
export const MOD = "9c8f5c1e-1111-4222-8333-0000000000f1";
export const FREMD = "9c8f5c1e-1111-4222-8333-0000000000f2";
export const NIEMAND = "9c8f5c1e-1111-4222-8333-0000000000ff";
export const AUFTEILUNG = { hausPct: 10, gewinnerPct: 30, chunkPct: 5, maxProWetterPct: 20 };

export interface Buchung { userId: string; betrag: number; art: "abbuchung" | "gutschrift"; referenz: string }

/** Fake von `guthaben` mit denselben Ports (Ergebnis statt Exception, Referenz idempotent, Stand nie negativ). */
export function fakeGuthaben() {
  const stand = new Map<string, number>();
  const buchungen = new Map<string, Buchung>();
  const sperren = new Set<string>();
  const z0 = { ausfall: 0 };
  const buche = (art: "abbuchung" | "gutschrift") => async (e: { userId: string; betrag: number; referenz: string }) => {
    if (z0.ausfall > 0) { z0.ausfall--; throw new Error("Port ausgefallen"); }
    const vorhanden = buchungen.get(e.referenz);
    const betrag = art === "abbuchung" ? -e.betrag : e.betrag;
    if (vorhanden) {
      if (vorhanden.userId !== e.userId || vorhanden.betrag !== betrag) return { ok: false as const, fehler: "referenz_belegt" as const };
      return { ok: true as const, buchungId: crypto.randomUUID(), stand: stand.get(e.userId) ?? 0, neu: false };
    }
    if (sperren.has(e.userId)) return { ok: false as const, fehler: "gesperrt" as const };
    const neu = (stand.get(e.userId) ?? 0) + betrag;
    if (neu < 0) return { ok: false as const, fehler: "nicht_genug" as const };
    stand.set(e.userId, neu);
    buchungen.set(e.referenz, { userId: e.userId, betrag, art, referenz: e.referenz });
    return { ok: true as const, buchungId: crypto.randomUUID(), stand: neu, neu: true };
  };
  const ein = z.object({ userId: z.uuid(), betrag: z.number().int().positive(), referenz: z.string().min(1).max(200), grund: z.string().optional() });
  const aus = z.any();
  const manifest = defineModul({
    name: "guthaben", version: "0.1.0", zweck: "Fake des Guthaben-Moduls für den Spiele-Test.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
    daten: "keine", smoke: async () => {},
    ports: { abbuchen: { ein, aus, fn: buche("abbuchung") }, gutschreiben: { ein, aus, fn: buche("gutschrift" as never) } },
  } as any) as ModulManifest;
  return {
    manifest, buchungen, sperren, ausfall: (n: number) => { z0.ausfall = n; },
    stand: (u: string) => stand.get(u) ?? 0,
    gib: (u: string, n: number) => { stand.set(u, (stand.get(u) ?? 0) + n); },
    mit: (praefix: string) => [...buchungen.values()].filter((b) => b.referenz.startsWith(praefix)),
  };
}

function fakeProfil(): ModulManifest {
  return defineModul({
    name: "profil", version: "0.1.0", zweck: "Fake des Profil-Moduls für den Spiele-Test.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
    daten: "keine", smoke: async () => {},
    events: { sendet: { "profil.geaendert": z.object({ id: z.uuid(), anzeigename: z.string(), bildMedienId: z.uuid().nullable(), sichtbarkeit: z.enum(["oeffentlich", "angemeldet", "privat"]) }) } },
  } as any) as ModulManifest;
}

const RECHTE: Record<string, [string, string[]]> = {
  a: [A, []], b: [B, []], c: [C, []], d: [D, []], e: [E, []], fremd: [FREMD, []], mod: [MOD, ["spiele.moderieren"]],
};

export interface Umgebung {
  basis: string; k: Kernel; ctx: ModulKontext<any>; db: string; g: ReturnType<typeof fakeGuthaben>;
  api(wer: string | null, pfad: string, method?: string, body?: unknown): Promise<Response>;
  sql(q: string, p?: unknown[]): Promise<any[]>;
  job(name: string): Promise<any>;
  profile(...ids: string[]): Promise<void>;
  /** Beef direkt in die DB legen (überspringt die Schritte davor). */
  beef(o: { i?: string; z?: string; status: string; spielart?: string; einsatz?: number; pot?: number; izahlte?: boolean; zzahlte?: boolean; dauer?: number; endet?: string; antwortBis?: string; spielFrist?: string; annahme?: boolean; geaendert?: string }): Promise<string>;
  spiel(beefId: string, state: unknown, o?: { zugFrist?: string; ibereit?: boolean; zbereit?: boolean }): Promise<void>;
  events(name: string): Promise<any[]>;
  stop(): Promise<void>;
}

export async function starte(db: string, config: Record<string, unknown>): Promise<Umgebung> {
  const g = fakeGuthaben();
  const t: TestDb = await testDb(db, ["spiele", "guthaben", "profil"]);
  const k = await ladeKernel({ manifeste: [spiele, g.manifest, fakeProfil()], tenant: { module: { spiele: config, guthaben: {}, profil: {} } }, env: {}, db: t.db, queue: false, log: () => {} });
  const ctx = k.module.find((m) => m.manifest.name === "spiele")!.kontext;
  const host: Host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => {
    const e = RECHTE[String(req.headers["x-test"])];
    return e ? { id: e[0], rechte: new Set(e[1]) } : null;
  } });
  const basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  const sql = async (q: string, p: unknown[] = []) => (await admin(q.replace(/\$(\d+)/g, (_, i) => lit(p[Number(i) - 1])), db)).rows;
  const u: Umgebung = {
    basis, k, ctx, db, g, sql,
    api: (wer, pfad, method = "GET", body) => fetch(`${basis}/api/spiele${pfad}`, { method, headers: { ...(wer ? { "x-test": wer } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }),
    job: (name) => name === "beef-fristen" ? beefFristen(ctx as any) : einsatzAbgleich(ctx as any),
    profile: async (...ids) => {
      for (const id of ids) await (spiele.events!.hoert!["profil.geaendert"] as any)({ id, anzeigename: `Name-${id.slice(-2)}`, bildMedienId: null, sichtbarkeit: "angemeldet" }, ctx);
    },
    beef: async (o) => {
      // Ein laufender Beef je Paar: Reste früherer Tests räumt die Hilfe weg.
      await sql("DELETE FROM spiele.beefs WHERE LEAST(initiator_id, ziel_id) = LEAST($1::uuid, $2::uuid) AND GREATEST(initiator_id, ziel_id) = GREATEST($1::uuid, $2::uuid) AND status IN ('wartet_einsatz','freigabe','wartet','aktiv','spiel_bereit','im_spiel')", [o.i ?? A, o.z ?? B]);
      return String((await sql(
      `INSERT INTO spiele.beefs (initiator_id, ziel_id, tldr, status, dauer_sek, einsatz, pot, initiator_zahlte, ziel_zahlte, spielart, endet, antwort_bis, spiel_frist, annahme_laeuft, geaendert)
       VALUES ($1, $2, 'Streit', $3, $4, $5, $6, $7, $8, $9, ${o.endet ?? "NULL"}, ${o.antwortBis ?? "NULL"}, ${o.spielFrist ?? "NULL"}, $10, ${o.geaendert ?? "now()"}) RETURNING id`,
      [o.i ?? A, o.z ?? B, o.status, o.dauer ?? 3600, o.einsatz ?? 0, o.pot ?? 0, o.izahlte ?? false, o.zzahlte ?? false, o.spielart ?? "rps", o.annahme ?? false]))[0].id);
    },
    spiel: async (beefId, state, o = {}) => {
      const b = (await sql("SELECT spielart FROM spiele.beefs WHERE id = $1", [beefId]))[0];
      await sql(`INSERT INTO spiele.beef_spiele (beef_id, spielart, state, zug_frist, initiator_bereit, ziel_bereit) VALUES ($1, $2, $3, ${o.zugFrist ?? "NULL"}, $4, $5)
                 ON CONFLICT (beef_id) DO UPDATE SET state = EXCLUDED.state, zug_frist = EXCLUDED.zug_frist, initiator_bereit = EXCLUDED.initiator_bereit, ziel_bereit = EXCLUDED.ziel_bereit`,
        [beefId, b.spielart, JSON.stringify(state), o.ibereit ?? false, o.zbereit ?? false]);
    },
    events: async (name) => (await sql("SELECT daten FROM kernel.outbox WHERE name = $1 ORDER BY id", [name])).map((r) => r.daten),
    stop: async () => { await host.stoppen(); await k.stoppen(); await t.abraeumen(); },
  };
  return u;
}

/** Nur für feste, vom Test selbst erzeugte Werte. */
function lit(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  return `'${String(v).replace(/'/g, "''")}'`;
}
