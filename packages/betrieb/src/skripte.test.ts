// Führt die Selbsttests der Shell-Skripte in bin/ aus. Fehlt ein Werkzeug (restic, docker, …), wird der Test
// übersprungen und sagt, was fehlt: lokal grün heißt dann nicht geprüft.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const bin = join(__dirname, "..", "..", "..", "bin");
const hat = (cmd: string) => spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;

const skripte: { datei: string; shell: string; braucht: string[] }[] = [
  { datei: "backup-offsite.test.sh", shell: "sh", braucht: ["restic"] },
];

for (const s of skripte) {
  const fehlt = s.braucht.filter((c) => !hat(c));
  test(s.datei, { skip: fehlt.length ? `fehlt: ${fehlt.join(", ")}` : false }, () => {
    const r = spawnSync(s.shell, [join(bin, s.datei)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${s.datei}:\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /^ok$/m);
  });
}
