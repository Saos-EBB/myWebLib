import assert from "node:assert/strict";
import { createServer } from "node:http";
import { describe, test } from "node:test";
import { z } from "zod";
import { erstelleHost } from "./host";
import { Router } from "./router";
import { sendeWebhook, signiereWebhook, standardWebhookPruefer } from "./webhook";

const ALT = "a".repeat(32);
const NEU = "n".repeat(32);

describe("Webhooks (k13)", () => {
  test("eingehend: richtige Signatur 204, falsche/fehlende/alte/Replay 400 signatur, Handler läuft nur einmal", async () => {
    const angekommen: unknown[] = [];
    const router = new Router().add({
      methode: "POST", pfad: "/api/zahlung/webhook", oeffentlich: true, klasse: "webhook",
      webhook: standardWebhookPruefer([NEU, ALT]), body: z.object({ betrag: z.number() }),
      handler: (a) => { angekommen.push(a.body); return undefined; },
    });
    const host = erstelleHost({ router, log: () => {}, lastschutz: { schotten: { webhook: 10 } } });
    const { port } = await host.starten(0);
    const post = (body: string, headers: Record<string, string>) =>
      fetch(`http://127.0.0.1:${port}/api/zahlung/webhook`, { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
    try {
      const body = '{"betrag":12}';
      const h = signiereWebhook(NEU, body);
      assert.equal((await post(body, h)).status, 204);
      const replay = await post(body, h);
      assert.equal(replay.status, 400);
      assert.equal((await replay.json()).fehler.code, "signatur");
      assert.equal((await post(body, signiereWebhook(ALT, body))).status, 204, "altes Geheimnis beim Wechsel");
      assert.equal((await post('{"betrag":99}', signiereWebhook(NEU, body))).status, 400, "Body verändert");
      assert.equal((await post(body, signiereWebhook("f".repeat(32), body))).status, 400, "fremdes Geheimnis");
      assert.equal((await post(body, {})).status, 400, "ohne Header");
      assert.equal((await post(body, signiereWebhook(NEU, body, { zeit: Math.floor(Date.now() / 1000) - 301 }))).status, 400, "zu alt");
      const kaputt = signiereWebhook(NEU, "{kaputt");
      assert.equal((await post("{kaputt", kaputt)).status, 400, "erst Signatur, dann JSON");
      const mehrere = signiereWebhook(NEU, body);
      mehrere["webhook-signature"] = `v1,falsch ${mehrere["webhook-signature"]}`;
      assert.equal((await post(body, mehrere)).status, 204, "mehrere Signaturen, eine passt");
      assert.deepEqual(angekommen, [{ betrag: 12 }, { betrag: 12 }, { betrag: 12 }]);
    } finally {
      await host.stoppen();
    }
  });

  test("ausgehend: Empfänger prüft mit demselben Prüfer; Status ≠ 2xx wirft; Webhook-Route nur POST; kurzes Geheimnis abgelehnt", async () => {
    const pruefe = standardWebhookPruefer([NEU]);
    let status = 200;
    const ok: string[] = [];
    const empf = createServer(async (req, res) => {
      const teile: Buffer[] = [];
      for await (const t of req) teile.push(t as Buffer);
      try { pruefe(Buffer.concat(teile), req); ok.push(Buffer.concat(teile).toString()); res.writeHead(status).end(); } catch { res.writeHead(400).end(); }
    });
    await new Promise<void>((r) => empf.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(empf.address() as { port: number }).port}/hook`;
    try {
      assert.equal(await sendeWebhook(url, NEU, { a: 1 }), 200);
      assert.deepEqual(ok, ['{"a":1}']);
      await assert.rejects(sendeWebhook(url, ALT, { a: 2 }), /Status 400/);
      status = 500;
      await assert.rejects(sendeWebhook(url, NEU, { a: 3 }), /Status 500/);
    } finally {
      empf.close();
    }
    assert.throws(() => new Router().add({ methode: "PUT", pfad: "/w", oeffentlich: true, webhook: () => {}, handler: () => 1 }), /nur mit POST/);
    assert.throws(() => standardWebhookPruefer(["kurz"]), /32 Zeichen/);
  });
});
