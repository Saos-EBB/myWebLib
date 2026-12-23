// Herkunft: alte Website (privat) vite.config.ts (Plugin "git-log").
// `import commits from "virtual:git-log"`: die letzten Commits des Repos, einmal pro Build gelesen.
// HTML in Betreffzeilen ist escaped, die Zeit in `timeZone` formatiert (nicht in der Zone der Build-Maschine).
// Vercel baut mit `git clone --depth=10`: mehr als 10 Commits gibt es dort nicht.
import { execSync } from "node:child_process";
import type { Plugin } from "vite";

export function gitLog({ count = 10, timeZone = "Europe/Vienna" } = {}): Plugin {
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  // dd.mm.yyyy HH:MM aus den Teilen zusammengesetzt, damit keine Locale-Satzzeichen hineinrutschen
  const when = (iso: string) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
    return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
  };
  return {
    name: "git-log",
    resolveId: (id) => (id === "virtual:git-log" ? "\0virtual:git-log" : null),
    load(id) {
      if (id !== "\0virtual:git-log") return null;
      let out = "";
      try { out = execSync(`git log -n ${count} --no-merges --format=%h%x09%cI%x09%s`, { encoding: "utf8" }); } catch { /* kein git: leeres Log */ }
      const commits = out.trim().split("\n").filter(Boolean).map((l) => {
        const [hash, iso, ...rest] = l.split("\t");
        return { hash, when: when(iso), subject: esc(rest.join("\t")) };
      });
      return `export default ${JSON.stringify(commits)};`;
    },
  };
}
