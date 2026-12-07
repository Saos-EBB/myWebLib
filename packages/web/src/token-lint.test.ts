import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { pruefeTokens } from "./token-lint.js";

describe("Token-Lint", () => {
  test("CSS: feste Farbe, Abstand, Schrift → Fehler mit Zeile", () => {
    const css = [
      ".a { color: #ff0000; background: rgb(0 0 0); border: 1px solid red; }",
      ".b { padding: 12px; margin: 1rem auto; gap: 8px; }",
      ".c { font-size: 14px; font-family: Arial, sans-serif; }",
      ".ok { color: var(--text); background: var(--bg); padding: var(--s2) var(--s3); margin: 0 auto; gap: var(--s2); font-size: var(--fs-small); font-family: var(--font-body); border: 1px solid var(--line); }",
      ".ok2 { padding-bottom: env(safe-area-inset-bottom); background: transparent; color: inherit; font: inherit; }",
      ".aus { padding: 4px; } /* token-lint: erlaubt Grund */",
    ].join("\n");
    assert.deepEqual(pruefeTokens("x.css", css), [
      "x.css:1: feste Farbe in color: #ff0000",
      "x.css:1: feste Farbe in background: rgb(0 0 0)",
      "x.css:1: feste Farbe in border: 1px solid red",
      "x.css:2: fester Abstand in padding: 12px",
      "x.css:2: fester Abstand in margin: 1rem auto",
      "x.css:2: fester Abstand in gap: 8px",
      "x.css:3: feste Schriftgröße: 14px",
      "x.css:3: feste Schrift: Arial, sans-serif",
    ]);
  });

  test("TSX: fester Farbwert in einer Komponente → Fehler", () => {
    const tsx = [
      'export const A = () => <div style={{ color: "#333", padding: "12px", margin: 8, gap: 0 }} />;',
      'const B = () => <p style={{ fontSize: "14px", fontFamily: "Georgia" }} />;',
      'const farbe = "rgba(0,0,0,.5)";',
      'const C = () => <div style={{ color: "var(--text)", padding: "var(--s3)", gridTemplateColumns: "14rem 1fr" }} />;',
    ].join("\n");
    assert.deepEqual(pruefeTokens("a.tsx", tsx), [
      'a.tsx:1: feste Farbe im Text: "#333"',
      "a.tsx:1: fester Abstand in padding: 12px",
      "a.tsx:1: fester Wert in margin: 8",
      "a.tsx:2: feste Schriftgröße: 14px",
      "a.tsx:2: feste Schrift: Georgia",
      'a.tsx:3: feste Farbe im Text: "rgba(0,0,0,.5)"',
    ]);
  });

  test("CLI: Exit 1 bei Verstoß, 0 ohne; .test.tsx ausgenommen", () => {
    const dir = mkdtempSync(join(tmpdir(), "token-lint-"));
    const cli = new URL("./token-lint-cli.js", import.meta.url).pathname;
    writeFileSync(join(dir, "gut.tsx"), 'export const G = () => <b style={{ color: "var(--accent)" }} />;\n');
    writeFileSync(join(dir, "x.test.tsx"), 'const f = "#fff";\n');
    assert.match(execFileSync(process.execPath, [cli, dir], { encoding: "utf8" }), /1 Dateien, 0 Verstöße/);
    writeFileSync(join(dir, "boese.tsx"), 'export const B = () => <b style={{ color: "#c00" }} />;\n');
    assert.throws(() => execFileSync(process.execPath, [cli, dir], { stdio: "pipe" }), (e: { status: number; stderr: Buffer }) =>
      e.status === 1 && /boese\.tsx:1: feste Farbe im Text: "#c00"/.test(e.stderr.toString()));
  });
});
