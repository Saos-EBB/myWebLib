// Herkunft: alte Website (privat) api/_contributions.ts, api/_hours.ts.
// Liest den Contribution-Kalender aus dem öffentlichen GitHub-Profilfragment (dasselbe HTML, das
// github.com/<nutzer> in seinen Graphen lädt). Kein Token, keine API. Aber es ist HTML: ändert GitHub
// das Markup, kommt null zurück und die Seite blendet den Graphen aus.

export type ContributionDay = { date: string; level: number; count: number };
export type Contributions = { total: number; days: ContributionDay[] };

/** Zeitlimit je Abruf: ein hängender Fremdserver darf die Route nicht mit aufhängen. */
const TIMEOUT_MS = 5000;

export async function fetchContributions(user: string, userAgent = "contribution-graph"): Promise<Contributions | null> {
  const res = await fetch(`https://github.com/users/${encodeURIComponent(user)}/contributions`, {
    headers: { "user-agent": userAgent, accept: "text/html" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) return null;
  return parseContributions(await res.text());
}

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

export function parseContributions(html: string): Contributions | null {
  // Die Tooltips tragen die Zahlen („3 contributions on …“, „No contributions on …“), geschlüsselt über
  // die id der Tageszelle, die sie beschreiben.
  const counts = new Map<string, number>();
  for (const m of html.matchAll(/<tool-tip\b([^>]*)>([^<]*)<\/tool-tip>/g)) {
    const id = attr(m[1], "for");
    const n = m[2].trim().match(/^([\d,.]+)\s+contribution/);
    if (id) counts.set(id, n ? parseInt(n[1].replace(/[,.]/g, ""), 10) : 0);
  }

  const days: ContributionDay[] = [];
  for (const m of html.matchAll(/<td\b[^>]*\sdata-date="[^"]*"[^>]*>/g)) {
    const date = attr(m[0], "data-date")!;
    const level = Number(attr(m[0], "data-level") ?? 0);
    const id = attr(m[0], "id");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    days.push({ date, level: Math.min(4, Math.max(0, level)), count: (id && counts.get(id)) || 0 });
  }
  if (days.length === 0) return null;

  days.sort((a, b) => a.date.localeCompare(b.date));
  const total = days.reduce((sum, d) => sum + d.count, 0);
  return { total, days };
}

export type CommitHours = { hours: number[]; total: number; peak: number; span: string };

/**
 * „Wann committe ich“ aus einem Diagramm (SVG), das ein eigenes Skript stündlich neu zeichnet. Jeder Balken
 * trägt seine Zahl als <title> („21:00 · 294 commits“). `svgUrl` zeigt auf dieses SVG (z. B. raw.githubusercontent.com/…).
 * Ändert sich das Markup, kommt null zurück.
 */
export async function fetchHours(svgUrl: string, userAgent = "commit-hours"): Promise<CommitHours | null> {
  const res = await fetch(svgUrl, { headers: { "user-agent": userAgent }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return null;
  return parseHours(await res.text());
}

export function parseHours(svg: string): CommitHours | null {
  const hours = Array<number>(24).fill(0);
  let found = 0;
  for (const m of svg.matchAll(/<title>(\d{1,2}):00\s*·\s*([\d,.]+)\s+commits?<\/title>/g)) {
    hours[Number(m[1])] = Number(m[2].replace(/[,.]/g, ""));
    found++;
  }
  if (found < 20) return null;
  const total = hours.reduce((a, b) => a + b, 0);
  // „commits by hour · last 6 months · Europe/Vienna“ → „last 6 months“
  const span = svg.match(/commits by hour · ([^·<]+) ·/)?.[1]?.trim() ?? "";
  return { hours, total, peak: hours.indexOf(Math.max(...hours)), span };
}
