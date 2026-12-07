import type { Route } from "./http/router";
import type { ModulManifest } from "./manifest";

/**
 * Ablaufplan (Handoff k03, Idee von Saos): aus den geladenen Modulen ein lesbarer Plan, was in welcher
 * Reihenfolge startet und warum, welche Events fließen, welche Jobs laufen, wo Personendaten liegen.
 * Passt sich an die Module des Mandanten an, weil er nur aus dem Ergebnis von ladeKernel entsteht.
 */

export interface PlanModul {
  readonly manifest: ModulManifest<any>;
  readonly nach: readonly string[];
  readonly routen: readonly Route<any, any>[];
}

const code = (xs: readonly string[]) => (xs.length ? xs.map((x) => `\`${x}\``).join(", ") : "–");
const knoten = (n: string) => n.replace(/-/g, "_");

function aufbewahrung(a: unknown): string {
  if (a === "gesetzlich") return "gesetzliche Aufbewahrung";
  if (a === "bis-loeschung") return "bis zur Löschung";
  if (typeof a === "object" && a && "tage" in a) return `${(a as { tage: number }).tage} Tage`;
  return String(a);
}

export interface Ablaufplan {
  readonly markdown: string;
  readonly mermaid: string;
}

export function erstelleAblaufplan(module: readonly PlanModul[], titel = "Ablaufplan"): Ablaufplan {
  const aktiv = new Set(module.map((m) => m.manifest.name));
  const sender = new Map<string, string>();
  const hoerer = new Map<string, string[]>();
  for (const { manifest: m } of module) {
    for (const e of Object.keys(m.events?.sendet ?? {})) sender.set(e, m.name);
    for (const e of Object.keys(m.events?.hoert ?? {})) hoerer.set(e, [...(hoerer.get(e) ?? []), m.name]);
  }

  const z: string[] = [`# ${titel}`, "", `${module.length} Module, in dieser Reihenfolge gestartet.`, "", "## Startreihenfolge", ""];
  module.forEach(({ manifest: m, nach }, i) => {
    const braucht = m.braucht.filter((b) => nach.includes(b));
    const nutzt = (m.nutzt ?? []).filter((b) => nach.includes(b));
    const grund = [braucht.length ? `braucht ${code(braucht)}` : "", nutzt.length ? `nutzt ${code(nutzt)}` : ""].filter(Boolean).join("; ");
    z.push(`${i + 1}. **${m.name}**: ${m.zweck}${grund ? ` (${grund})` : " (wartet auf nichts)"}`);
  });
  const fehltNutzt = module.flatMap(({ manifest: m }) => (m.nutzt ?? []).filter((n) => !aktiv.has(n)).map((n) => `\`${m.name}\` → \`${n}\``));
  if (fehltNutzt.length) z.push("", `Nicht aktiv, aber optional nutzbar: ${fehltNutzt.join(", ")}.`);

  z.push("", "## Module", "");
  for (const { manifest: m, routen } of module) {
    z.push(`### ${m.name} ${m.version}`, "", m.zweck, "");
    z.push(`- Rechte: ${code(m.rechte)}`);
    z.push(routen.length ? "- Routen:" : "- Routen: –");
    for (const r of routen) z.push(`  - \`${r.methode} ${r.pfad}\` ${r.oeffentlich ? "(öffentlich)" : `(Recht \`${r.recht}\`)`}`);
    const jobs = Object.entries(m.jobs ?? {}).map(([n, j]) => `\`${n}\`${j.cron ? ` (Cron \`${j.cron}\`)` : ""}`);
    z.push(`- Jobs: ${jobs.length ? jobs.join(", ") : "–"}`);
    if (m.secrets?.length) z.push(`- Secrets: ${code(m.secrets)}`);
    z.push("");
  }

  z.push("## Event-Fluss", "");
  const flussZeilen: string[] = [];
  const ohneHoerer: string[] = [];
  for (const { manifest: m } of module) {
    for (const e of Object.keys(m.events?.sendet ?? {})) {
      const h = hoerer.get(e) ?? [];
      if (h.length) flussZeilen.push(`- \`${e}\`: ${m.name} → ${h.join(", ")}`);
      else ohneHoerer.push(e);
    }
  }
  z.push(...(flussZeilen.length ? flussZeilen : ["- keine Events zwischen den aktiven Modulen"]));
  if (ohneHoerer.length) z.push(`- ohne Hörer in diesem Mandanten: ${code(ohneHoerer)}`);
  const ohneSender = [...hoerer.keys()].filter((e) => !sender.has(e));
  if (ohneSender.length) z.push(`- wird gehört, aber kein aktives Modul sendet es: ${code(ohneSender)}`);

  z.push("", "## Personendaten (Auszug Verarbeitungsverzeichnis)", "");
  const pd = module.flatMap(({ manifest: m }) => (m.daten === "keine" ? [] : m.daten.map((d) =>
    `- \`${m.name}.${d.tabelle}\`: ${d.personenbezug.join(", ")}. Zweck: ${d.zweck}. Aufbewahrung: ${aufbewahrung(d.aufbewahrung)}`)));
  z.push(...(pd.length ? pd : ["- keine"]));

  const g = ["graph LR"];
  for (const { manifest: m, nach } of module) {
    g.push(`  ${knoten(m.name)}["${m.name}"]`);
    for (const n of nach) g.push(`  ${knoten(n)} --> ${knoten(m.name)}`);
  }
  for (const [e, s] of sender) for (const h of hoerer.get(e) ?? []) g.push(`  ${knoten(s)} -. ${e.split(".")[1]} .-> ${knoten(h)}`);
  const mermaid = g.join("\n");

  z.push("", "## Graph", "", "Durchgezogen: startet vorher. Gestrichelt: Event.", "", "```mermaid", mermaid, "```", "");
  return { markdown: z.join("\n"), mermaid };
}

/** Route für den Admin: GET /api/kernel/ablaufplan, Recht kernel.admin. */
export function ablaufplanRoute(plan: Ablaufplan): Route {
  return { methode: "GET", pfad: "/api/kernel/ablaufplan", recht: "kernel.admin", handler: () => plan };
}
