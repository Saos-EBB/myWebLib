import { z } from "zod";
import { defineModul, erstelleHost, ladeKernel, Trockenlauf, type Host, type Kernel, type ModulKontext, type ModulManifest } from "@mylib/kernel";
import { admin, testDb, type TestDb } from "@mylib/kernel/dist/testdb";
import mitglieder from "./index";

/** Test-Hilfe A4. Module importieren sich nicht: `rechnungen` ist ein Fake mit Port `offen_anlegen` (Form wie docs/plan/status/A4r.md). */
export const ANNA = "9c8f5c1e-1111-4222-8333-444455556666";
export const BERT = "9c8f5c1e-2222-4222-8333-444455556666";
export const OBMANN = "9c8f5c1e-3333-4222-8333-444455556666";
export const KASSIER = "9c8f5c1e-4444-4222-8333-444455556666";
export const FREMD = "9c8f5c1e-5555-4222-8333-444455556666";

export const heute = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Vienna", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
export const plusTage = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

export interface RechnungAufruf { quelle: string; quelleId: string; userId: string | null; empfaenger: { name: string; email?: string }; positionen: { bezeichnung: string; menge: number; einzelBruttoCent: number; steuersatz: number }[]; datum?: string }

export function fakeRechnungen() {
  const aufrufe: RechnungAufruf[] = [];
  const rechnungen = new Map<string, { id: string; nummer: string; bruttoCent: number }>();
  const manifest = defineModul({
    name: "rechnungen", version: "0.1.0", zweck: "Fake des Rechnungs-Moduls für den Mitglieder-Test.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {},
    daten: "keine", smoke: async () => {},
    ports: { offen_anlegen: {
      ein: z.object({ quelle: z.string(), quelleId: z.string(), userId: z.string().nullable(), empfaenger: z.object({ name: z.string(), adresse: z.string().optional(), email: z.string().optional() }),
        positionen: z.array(z.object({ bezeichnung: z.string(), menge: z.number(), einzelBruttoCent: z.number(), steuersatz: z.number() })).min(1).max(500), datum: z.string().optional() }),
      aus: z.object({ id: z.string(), nummer: z.string(), nettoCent: z.number(), steuerCent: z.number(), bruttoCent: z.number(), waehrung: z.string(), datum: z.string(), faellig: z.string(), neu: z.boolean() }),
      fn: async (e: RechnungAufruf) => {
        aufrufe.push(e);
        const datum = e.datum ?? heute();
        const brutto = e.positionen.reduce((s, p) => s + Math.round(p.menge * p.einzelBruttoCent), 0);
        const schluessel = `${e.quelle}/${e.quelleId}`;
        const alt = rechnungen.get(schluessel);
        const r = alt ?? { id: crypto.randomUUID(), nummer: `RE-2031-${String(rechnungen.size + 1).padStart(5, "0")}`, bruttoCent: brutto };
        rechnungen.set(schluessel, r);
        return { id: r.id, nummer: r.nummer, nettoCent: brutto, steuerCent: 0, bruttoCent: brutto, waehrung: "EUR", datum, faellig: plusTage(datum, 14), neu: !alt };
      },
    } },
  } as any) as ModulManifest;
  return { manifest, aufrufe, rechnungen };
}

export interface Umgebung {
  basis: string; k: Kernel; ctx: ModulKontext<any>; db: string; fake: ReturnType<typeof fakeRechnungen>; trocken: Trockenlauf;
  api(wer: string | null, pfad: string, method?: string, body?: unknown): Promise<Response>;
  csv(pfad: string, text: string, wer?: string): Promise<Response>;
  sql(q: string, p?: unknown[]): Promise<any[]>;
  job(name: string): Promise<void>;
  art(name?: string, cent?: number): Promise<string>;
  mitglied(o?: Partial<{ vorname: string; nachname: string; email: string | null; userId: string | null; artId: string; eintritt: string; austritt: string | null }>): Promise<string>;
  stop(): Promise<void>;
}

const RECHTE: Record<string, [string, string[]]> = {
  obmann: [OBMANN, ["mitglieder.lesen", "mitglieder.verwalten"]],
  kassier: [KASSIER, ["mitglieder.lesen", "mitglieder.kasse"]],
  anna: [ANNA, []],
  bert: [BERT, []],
  fremd: [FREMD, []],
};

export async function starte(db: string, config: Record<string, unknown>): Promise<Umgebung> {
  const fake = fakeRechnungen();
  const t: TestDb = await testDb(db, ["mitglieder", "rechnungen"]);
  const trocken = new Trockenlauf();
  const k = await ladeKernel({ manifeste: [mitglieder, fake.manifest], tenant: { module: { mitglieder: config, rechnungen: {} } }, env: {}, db: t.db, queue: false, mailTransport: trocken, log: () => {} });
  const ctx = k.module.find((m) => m.manifest.name === "mitglieder")!.kontext;
  const host: Host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => {
    const e = RECHTE[String(req.headers["x-test"])];
    return e ? { id: e[0], rechte: new Set(e[1]) } : null;
  } });
  const basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  const sql = async (q: string, p: unknown[] = []) => (await admin(q.replace(/\$(\d+)/g, (_, i) => lit(p[Number(i) - 1])), db)).rows;
  const u: Umgebung = {
    basis, k, ctx, db, fake, trocken, sql,
    api: (wer, pfad, method = "GET", body) => fetch(`${basis}/api/mitglieder${pfad}`, { method, headers: { ...(wer ? { "x-test": wer } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }),
    csv: (pfad, text, wer = "kassier") => fetch(`${basis}/api/mitglieder${pfad}`, { method: "POST", headers: { "x-test": wer, "content-type": "text/csv" }, body: text }),
    job: (name) => (mitglieder.jobs![name]!.handler as any)({}, ctx),
    art: async (name = "Ordentlich " + Math.random().toString(36).slice(2, 8), cent = 6000) =>
      String((await sql("INSERT INTO mitglieder.mitgliedsart (name, beitrag_cent, steuersatz) VALUES ($1, $2, 0) RETURNING id", [name, cent]))[0].id),
    mitglied: async (o = {}) => {
      const artId = o.artId ?? (await u.art());
      const nr = Math.random().toString(36).slice(2, 8);
      return String((await sql(
        "INSERT INTO mitglieder.mitglied (user_id, vorname, nachname, email, adresse, mitgliedsart_id, eintritt_am, austritt_am) VALUES ($1, $2, $3, $4, 'Gasse 1, 8010 Graz', $5, $6, $7) RETURNING id",
        [o.userId ?? null, o.vorname ?? "Vor" + nr, o.nachname ?? "Nach" + nr, o.email === undefined ? `m-${nr}@example.at` : o.email, artId, o.eintritt ?? "2020-01-01", o.austritt ?? null]))[0].id);
    },
    stop: async () => { await host.stoppen(); await k.stoppen(); await t.abraeumen(); },
  };
  return u;
}

/** Nur für feste, vom Test selbst erzeugte Werte (Zahlen, Datum, UUID, Text ohne Anführungszeichen-Angriff). */
function lit(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}
