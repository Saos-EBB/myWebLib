// Führt die Selbsttests der Shell-Skripte in bin/ aus. Fehlt ein Werkzeug (restic, docker, …), wird der Test
// übersprungen und sagt, was fehlt: lokal grün heißt dann nicht geprüft.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const bin = join(__dirname, "..", "..", "..", "bin");
// "docker" heißt: Daemon erreichbar, nicht nur der Client installiert
const pruefung: Record<string, string> = { docker: "docker info" };
const hat = (cmd: string) =>
  spawnSync("sh", ["-c", `${pruefung[cmd] ?? `command -v ${cmd}`} >/dev/null 2>&1`]).status === 0;

const skripte: { datei: string; shell: string; braucht: string[] }[] = [
  { datei: "backup-offsite.test.sh", shell: "sh", braucht: ["restic"] },
  { datei: "backup-restore-test.test.sh", shell: "sh", braucht: ["docker", "gpg", "psql"] },
  { datei: "alarm.test.sh", shell: "sh", braucht: ["docker", "node"] },
  { datei: "image-signieren.test.sh", shell: "bash", braucht: ["docker", "cosign", "flock"] },
  { datei: "update-selbst.test.sh", shell: "bash", braucht: ["docker", "cosign", "node", "python3", "flock"] },
  { datei: "update-welle.test.sh", shell: "bash", braucht: ["docker", "cosign", "python3", "flock"] },
];

for (const s of skripte) {
  const fehlt = s.braucht.filter((c) => !hat(c));
  test(s.datei, { skip: fehlt.length ? `fehlt: ${fehlt.join(", ")}` : false }, () => {
    const r = spawnSync(s.shell, [join(bin, s.datei)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${s.datei}:\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /^ok$/m);
  });
}
