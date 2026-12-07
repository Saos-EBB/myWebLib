import { z, type ZodType } from "zod";
import type { Pool } from "pg";
import type { Log } from "./http/host";
import { HttpFehler } from "./http/fehler";
import type { Route } from "./http/router";
import type { Einstellungen, ModulManifest } from "./manifest";

/**
 * Laufzeit-Einstellungen (Handoff k09): der Owner überschreibt einzelne Config-Felder eines Moduls, aber nur die,
 * die das Manifest unter `laufzeit` freigibt (Whitelist). tenant.json bleibt unverändert und Grundlage; gespeichert
 * wird nur die Abweichung in kernel.einstellungen. Die zusammengesetzte Config läuft wieder durch das config-Schema.
 * Vorbild: S3/S4 system-settings (Schlüssel/Wert mit Fallback), Reusable config-schreiben-per-whitelist.
 */
export const EINSTELLUNGEN_RECHT = "kernel.admin";
/** Andere Prozesse sehen eine Änderung spätestens nach so vielen ms. */
const CACHE_MS = 30_000;

type Werte = Record<string, unknown>;

interface Eintrag {
  readonly manifest: ModulManifest;
  readonly schema: ZodType;
  /** Felder der Whitelist. */
  readonly felder: readonly string[];
  /** Roh-Config aus tenant.json (vor dem Parsen, ohne Defaults). */
  readonly roh: Werte;
  /** Geparste Config aus tenant.json (= ctx.config). */
  readonly basis: unknown;
}

export class EinstellungsSpeicher {
  private readonly module = new Map<string, Eintrag>();
  private cache: { zeit: number; werte: Map<string, Werte> } | undefined;
  private laeuft: Promise<Map<string, Werte>> | undefined;

  constructor(private readonly pool: Pool | undefined, private readonly log: Log) {}

  anmelden(m: ModulManifest, roh: Werte, basis: unknown): void {
    if (!m.laufzeit?.length) return;
    this.module.set(m.name, { manifest: m, schema: m.config!, felder: m.laufzeit, roh, basis });
  }

  /** ctx.einstellungen eines Moduls. */
  fuer(name: string, basis: unknown): Einstellungen<any> {
    return { lesen: async () => (this.module.has(name) ? this.effektiv(name) : basis) };
  }

  private async ueberschreibungen(): Promise<Map<string, Werte>> {
    if (!this.pool) return new Map();
    if (this.cache && Date.now() - this.cache.zeit < CACHE_MS) return this.cache.werte;
    this.laeuft ??= this.pool.query<{ modul: string; feld: string; wert: unknown }>("SELECT modul, feld, wert FROM kernel.einstellungen")
      .then((r) => {
        const werte = new Map<string, Werte>();
        for (const z of r.rows) werte.set(z.modul, { ...werte.get(z.modul), [z.feld]: z.wert });
        this.cache = { zeit: Date.now(), werte };
        return werte;
      })
      .finally(() => { this.laeuft = undefined; });
    return this.laeuft;
  }

  private nurErlaubte(e: Eintrag, w: Werte | undefined): Werte {
    const raus: Werte = {};
    for (const f of e.felder) if (w && Object.hasOwn(w, f)) raus[f] = w[f];
    return raus;
  }

  /** tenant.json + Überschreibungen, durchs Schema. Passt es nicht (Schema nach Update strenger), gilt tenant.json. */
  async effektiv(name: string): Promise<unknown> {
    const e = this.module.get(name)!;
    const ueber = this.nurErlaubte(e, (await this.ueberschreibungen()).get(name));
    if (Object.keys(ueber).length === 0) return e.basis;
    const r = e.schema.safeParse({ ...e.roh, ...ueber });
    if (r.success) return r.data;
    this.log("warn", "Laufzeit-Einstellungen passen nicht mehr zum config-Schema, tenant.json gilt", { modul: name, fehler: r.error.issues.map((i) => i.message) });
    return e.basis;
  }

  routen(): Route<any, any>[] {
    const pool = this.pool;
    if (!pool) return [];
    const eintrag = (name: string) => {
      const e = this.module.get(name);
      if (!e) throw new HttpFehler("nicht_gefunden", `Modul '${name}' hat keine Laufzeit-Einstellungen`);
      return e;
    };
    const aendern = async (e: Eintrag, nutzer: string, setzen: Werte, entfernen: string[], grund: string | undefined) => {
      const vorher = this.nurErlaubte(e, (await this.ueberschreibungen()).get(e.manifest.name));
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.user_id', $1, true)", [nutzer]);
        for (const [feld, wert] of Object.entries(setzen)) {
          await c.query(
            `INSERT INTO kernel.einstellungen (modul, feld, wert, geaendert_von) VALUES ($1, $2, $3::jsonb, $4)
             ON CONFLICT (modul, feld) DO UPDATE SET wert = excluded.wert, geaendert = now(), geaendert_von = excluded.geaendert_von`,
            [e.manifest.name, feld, JSON.stringify(wert), nutzer]);
        }
        for (const feld of entfernen) await c.query("DELETE FROM kernel.einstellungen WHERE modul = $1 AND feld = $2", [e.manifest.name, feld]);
        const details: Werte = {};
        for (const f of [...Object.keys(setzen), ...entfernen]) details[f] = { alt: vorher[f] ?? null, neu: Object.hasOwn(setzen, f) ? setzen[f] : null };
        await c.query("SELECT kernel.audit_log($1, $2, $3, $4::jsonb)", ["einstellung_geaendert", e.manifest.name, grund ?? null, JSON.stringify(details)]);
        await c.query("COMMIT");
      } catch (err) {
        await c.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        c.release();
      }
      this.cache = undefined;
    };

    return [
      {
        methode: "GET", pfad: "/api/kernel/einstellungen", recht: EINSTELLUNGEN_RECHT,
        handler: async () => {
          const ueber = await this.ueberschreibungen();
          const module = [];
          for (const [name, e] of this.module) {
            const wirksam = (await this.effektiv(name)) as Werte;
            const gesetzt = this.nurErlaubte(e, ueber.get(name));
            const form = schemaFelder(e.schema);
            module.push({
              modul: name,
              felder: e.felder.map((feld) => ({ feld, wert: wirksam[feld] ?? null, ueberschrieben: Object.hasOwn(gesetzt, feld), schema: form[feld] ?? {} })),
            });
          }
          return { module };
        },
      },
      {
        methode: "PUT", pfad: "/api/kernel/einstellungen/:modul", recht: EINSTELLUNGEN_RECHT,
        body: z.object({ werte: z.record(z.string(), z.unknown()), grund: z.string().trim().max(500).optional() }).strict(),
        handler: async ({ nutzer, params, body }) => {
          const e = eintrag(params.modul);
          const werte = body.werte as Werte;
          const fremd = Object.keys(werte).filter((k) => !e.felder.includes(k));
          if (fremd.length) throw new HttpFehler("ungueltig", `Nicht zur Laufzeit änderbar: ${fremd.join(", ")}`, { erlaubt: e.felder });
          if (Object.keys(werte).length === 0) throw new HttpFehler("ungueltig", "Keine Werte");
          const bisher = this.nurErlaubte(e, (await this.ueberschreibungen()).get(e.manifest.name));
          const r = e.schema.safeParse({ ...e.roh, ...bisher, ...werte });
          if (!r.success) throw new HttpFehler("ungueltig", "Werte passen nicht zum config-Schema", r.error.issues.map((i) => ({ pfad: i.path.join("."), nachricht: i.message })));
          // Gespeichert wird der geparste Wert (Defaults, Trim, Coercion wie beim Start).
          const geparst = r.data as Werte;
          const setzen: Werte = {};
          for (const k of Object.keys(werte)) setzen[k] = geparst[k];
          await aendern(e, nutzer!.id, setzen, [], body.grund);
          return undefined;
        },
      },
      {
        methode: "DELETE", pfad: "/api/kernel/einstellungen/:modul/:feld", recht: EINSTELLUNGEN_RECHT,
        handler: async ({ nutzer, params }) => {
          const e = eintrag(params.modul);
          if (!e.felder.includes(params.feld)) throw new HttpFehler("ungueltig", `Nicht zur Laufzeit änderbar: ${params.feld}`);
          await aendern(e, nutzer!.id, {}, [params.feld], undefined);
          return undefined;
        },
      },
    ];
  }
}

/** JSON-Schema je Feld (für das Formular der Admin-Seite). Felder, die zod nicht abbilden kann, bekommen {}. */
function schemaFelder(s: ZodType): Record<string, unknown> {
  try {
    const j = z.toJSONSchema(s, { io: "input", unrepresentable: "any" }) as { properties?: Record<string, unknown> };
    return j.properties ?? {};
  } catch {
    return {};
  }
}
