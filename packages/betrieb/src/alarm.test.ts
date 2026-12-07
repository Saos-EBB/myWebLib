import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { melde, nachricht, zielAusEnv } from "./alarm";

test("Nachricht enthält nur Mandant, Art und Zeit", () => {
  const { titel, text } = nachricht("missbrauch-verdacht", "kiez", new Date("2026-12-07T04:00:00Z"));
  assert.equal(titel, "kiez: Missbrauchsverdacht");
  assert.equal(text, "Missbrauchsverdacht bei kiez um 2026-12-07T04:00:00.000Z. Details im Log des Mandanten.");
});

test("freier Text als Mandant oder unbekannte Art wird abgelehnt", () => {
  const t = new Date();
  assert.throws(() => nachricht("smoke-rot", "Max Mustermann <max@x.at>", t), /Slug/);
  assert.throws(() => nachricht("smoke-rot", "kiez\nX-Evil: 1", t), /Slug/);
  assert.throws(() => nachricht("inhalt" as never, "kiez", t), /Art unbekannt/);
});

test("zielAusEnv: ohne NTFY_URL kein Ziel, Topic-Standard alarme", () => {
  assert.equal(zielAusEnv({}), undefined);
  assert.deepEqual(zielAusEnv({ NTFY_URL: "https://n.example", NTFY_TOKEN: "tk_x" }), { url: "https://n.example", topic: "alarme", token: "tk_x" });
});

test("melde: zustellen, Flut sperren, falscher Token und Server weg ergeben false", async () => {
  const empfangen: { pfad?: string; headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      empfangen.push({ pfad: req.url, headers: req.headers, body });
      res.writeHead(req.headers.authorization === "Bearer tk_test" ? 200 : 403).end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const ziel = { url: `http://127.0.0.1:${port}/`, topic: "alarme", token: "tk_test" };
  try {
    assert.equal(await melde(ziel, "update-zurueckgerollt", "halde"), true);
    assert.equal(await melde(ziel, "update-zurueckgerollt", "halde"), false); // Flut
    assert.equal(await melde({ ...ziel, token: "falsch" }, "backup-fehlt", "halde"), false);
    assert.equal(await melde({ ...ziel, url: "http://127.0.0.1:1" }, "smoke-rot", "kiez"), false);
  } finally {
    server.close();
  }
  assert.equal(empfangen.length, 2);
  const e = empfangen[0];
  assert.equal(e.pfad, "/alarme");
  assert.equal(e.headers["x-title"], "halde: Update zurueckgerollt");
  assert.equal(e.headers["x-priority"], "4");
  assert.match(e.body, /^Update zurueckgerollt bei halde um \d{4}-\d\d-\d\dT[\d:.]+Z\. Details im Log des Mandanten\.$/);
});
