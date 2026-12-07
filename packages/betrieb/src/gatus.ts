/*
 * Gatus-Konfiguration aus allen Mandanten erzeugen: ein Monitor pro Kundenseite, nichts von Hand pflegen.
 *
 * Handoff:  docs/kernel/betrieb/monitoring.md, Schritt 1.
 * Quelle:   clients/<slug>/ auf dem App-Server: Domain aus .env (SITE_ADDRESS, wie `mylib deploy`), Titel der Startseite
 *           aus client.json (`meta.title`, sonst `name`) oder tenant.json (`brand.name`). Ordner ohne Domain (lokal, :80) werden übersprungen
 *           und auf stderr genannt. Neuer Kunde mit Domain = automatisch überwacht.
 * Monitor:  Status 200, Name im <title>, Antwort < 3 s, Zertifikat noch > 10 Tage. Alarm über ntfy nach 3 Fehlern,
 *           Entwarnung nach 2 Erfolgen. Token kommt als ${NTFY_TOKEN} aus der Umgebung von Gatus, nicht in die Datei.
 * Herkunft: Reusable devops/betrieb-monitoring/statusseite-gatus-aus-mandantenliste (eigener Code, Stand
 *           main). Gatus (TwiN/gatus, Apache-2.0) wird nur betrieben, nicht ausgeliefert.
 * Aufruf:   node packages/betrieb/dist/gatus.js <clients-ordner> > config/config.yaml
 *           Env: NTFY_URL (Standard https://ntfy.example.com), NTFY_TOPIC (Standard alarme)
 *
 * Fallstricke:
 *   - `$` im Titel muss als `$$` stehen, sonst ersetzt Gatus es als Umgebungsvariable. `*` ist in pat() ein
 *     Platzhalter und wird entfernt.
 *   - & < > " ' stehen im HTML escaped, S2 anders als React (S3/S4): sie werden zum Platzhalter `*`.
 *   - Gatus auf einem ANDEREN Server als die Kundenseiten betreiben, sonst fällt der Wächter mit aus.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Mandant { slug: string; domain: string; titel?: string }
export interface Ntfy { url: string; topic: string }

const q = (s: string) => '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
// & < > " ' stehen im HTML escaped, aber je nach Seite verschieden (S2: &#38;, React: &amp;): dort Platzhalter
const fuerPat = (s: string) => s.replace(/\*/g, "").replace(/[&<>"']+/g, "*").replace(/\$/g, "$$$$").trim();
const SLUG = /^[a-z0-9-]+$/;
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/;

/** Wert einer Zeile KEY=wert aus einer .env (ohne Anführungszeichen, ohne Kommentar). */
export function envWert(text: string, key: string): string | undefined {
  for (const zeile of text.split(/\r?\n/)) {
    const m = zeile.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && m[1] === key) return m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return undefined;
}

/** Mandanten aus clients/<slug>/ lesen. Gibt Liste und übersprungene Ordner mit Grund zurück. */
export function mandantenAusOrdner(ordner: string): { mandanten: Mandant[]; uebersprungen: string[] } {
  const mandanten: Mandant[] = [];
  const uebersprungen: string[] = [];
  for (const slug of readdirSync(ordner).sort()) {
    const dir = join(ordner, slug);
    const json = (f: string) => (existsSync(join(dir, f)) ? JSON.parse(readFileSync(join(dir, f), "utf8")) : undefined);
    if (!existsSync(join(dir, "client.json")) && !existsSync(join(dir, "tenant.json"))) continue; // kein Mandant
    const env = existsSync(join(dir, ".env")) ? readFileSync(join(dir, ".env"), "utf8") : "";
    const domain = (envWert(env, "SITE_ADDRESS") ?? "").toLowerCase();
    if (!DOMAIN.test(domain)) { uebersprungen.push(`${slug}: keine Domain in .env (SITE_ADDRESS=${domain || "leer"})`); continue; }
    const c = json("client.json");
    // Startseite: S1/S2 nehmen meta.title als <title>, S3/S4 den Markennamen (= client.json name)
    const titel: unknown = c?.meta?.title ?? c?.name ?? json("tenant.json")?.brand?.name;
    mandanten.push({ slug, domain, titel: typeof titel === "string" && titel.trim() ? titel : undefined });
  }
  return { mandanten, uebersprungen };
}

export function gatusConfig(mandanten: Mandant[], ntfy: Ntfy): string {
  const zeilen = [
    "# Erzeugt von packages/betrieb/src/gatus.ts. Nicht von Hand ändern.",
    "storage:",
    "  type: sqlite",
    "  path: /data/gatus.db",
    "alerting:",
    "  ntfy:",
    `    url: ${q(ntfy.url)}`,
    `    topic: ${q(ntfy.topic)}`,
    '    token: "${NTFY_TOKEN}"',
    "    priority: 4",
    "    default-alert:",
    "      failure-threshold: 3",
    "      success-threshold: 2",
    "      send-on-resolved: true",
    "endpoints:",
  ];
  if (!mandanten.length) throw new Error("keine Mandanten mit Domain gefunden");
  const gesehen = new Set<string>();
  for (const m of mandanten) {
    if (!SLUG.test(m.slug)) throw new Error(`Slug ungültig: ${m.slug}`);
    if (!DOMAIN.test(m.domain)) throw new Error(`Domain ungültig: ${m.domain}`);
    if (gesehen.has(m.slug)) throw new Error(`Slug doppelt: ${m.slug}`);
    gesehen.add(m.slug);
    zeilen.push(
      `  - name: ${q(m.slug)}`,
      '    group: "kunden"',
      `    url: ${q(`https://${m.domain}/`)}`,
      "    interval: 2m",
      "    conditions:",
      '      - "[STATUS] == 200"',
    );
    const titel = m.titel && fuerPat(m.titel);
    if (titel) zeilen.push(`      - ${q(`[BODY] == pat(*<title>*${titel}*)`)}`);
    zeilen.push(
      '      - "[RESPONSE_TIME] < 3000"',
      '      - "[CERTIFICATE_EXPIRATION] > 240h"',
      "    alerts:",
      "      - type: ntfy",
    );
  }
  return zeilen.join("\n") + "\n";
}

if (require.main === module) {
  const ordner = process.argv[2];
  if (!ordner) { console.error("Aufruf: node gatus.js <clients-ordner> > config.yaml"); process.exit(2); }
  const { mandanten, uebersprungen } = mandantenAusOrdner(ordner);
  for (const u of uebersprungen) console.error(`übersprungen: ${u}`);
  process.stdout.write(gatusConfig(mandanten, {
    url: process.env.NTFY_URL ?? "https://ntfy.example.com",
    topic: process.env.NTFY_TOPIC ?? "alarme",
  }));
}
