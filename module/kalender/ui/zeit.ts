/**
 * Wanduhr in einer Zeitzone ↔ Zeitpunkt mit Offset, nur mit `Intl` (kein Paket). Die UI rechnet in der Zeitzone des
 * Mandanten (kommt von `GET /api/kalender/termine`), nicht in der des Browsers.
 */

const formate = new Map<string, Intl.DateTimeFormat>();
function format(zone: string): Intl.DateTimeFormat {
  let f = formate.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formate.set(zone, f);
  }
  return f;
}

/** Wanduhr dieses Zeitpunkts in `zone`, als „Wanduhr, als wäre sie UTC“ in Millisekunden. */
function wandAlsUtc(ms: number, zone: string): number {
  const t: Record<string, number> = {};
  for (const p of format(zone).formatToParts(new Date(ms))) if (p.type !== "literal") t[p.type] = Number(p.value);
  return Date.UTC(t.year!, t.month! - 1, t.day!, t.hour!, t.minute!, t.second!);
}

/** Versatz der Zone zu UTC in Minuten (Wien im Sommer +120). */
function versatzMin(ms: number, zone: string): number {
  return Math.round((wandAlsUtc(ms, zone) - Math.floor(ms / 1000) * 1000) / 60_000);
}

const zwei = (n: number) => String(Math.abs(n)).padStart(2, "0");
const offsetText = (min: number) => `${min < 0 ? "-" : "+"}${zwei(Math.trunc(min / 60))}:${zwei(min % 60)}`;

const WAND = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * `datetime-local`-Wert (`2027-03-28T02:30`) → ISO mit Offset. Gibt es die Uhrzeit nicht (Lücke bei der Umstellung auf
 * Sommerzeit), kommt ein Fehlertext fürs Feld. Gibt es sie zweimal (Herbst), gilt die erste (Sommerzeit).
 */
export function wanduhrZuIso(wand: string, zone: string): { iso: string } | { fehler: string } {
  const m = WAND.exec(wand);
  if (!m) return { fehler: "Datum und Uhrzeit angeben" };
  const [j, mo, t, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const alsUtc = Date.UTC(j, mo - 1, t, h, mi);
  const d = new Date(alsUtc);
  // Date.UTC rollt ungültige Tage (30. Februar) weiter: dann stimmt die Rückrechnung nicht.
  if (d.getUTCFullYear() !== j || d.getUTCMonth() !== mo - 1 || d.getUTCDate() !== t || h > 23 || mi > 59) return { fehler: "Datum oder Uhrzeit ungültig" };
  const kandidaten = new Set([versatzMin(alsUtc - 86_400_000, zone), versatzMin(alsUtc + 86_400_000, zone)]);
  const treffer = [...kandidaten]
    .filter((o) => wandAlsUtc(alsUtc - o * 60_000, zone) === alsUtc)
    .sort((a, b) => b - a); // größerer Versatz = früherer Zeitpunkt = Sommerzeit
  if (!treffer.length) return { fehler: "Diese Uhrzeit gibt es an diesem Tag nicht (Umstellung auf Sommerzeit)" };
  return { iso: `${wand}:00${offsetText(treffer[0]!)}` };
}

/** ISO → Wert fürs `datetime-local`-Feld in `zone`. */
export function isoZuWanduhr(iso: string, zone: string): string {
  return new Date(wandAlsUtc(Date.parse(iso), zone)).toISOString().slice(0, 16);
}

/** `YYYY-MM-DD` des Tages in `zone`, zum Gruppieren der Liste. */
export function tagSchluessel(iso: string, zone: string): string {
  return isoZuWanduhr(iso, zone).slice(0, 10);
}
