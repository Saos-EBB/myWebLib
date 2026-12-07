import assert from "node:assert/strict";
import { createServer } from "node:http";
import { describe, test } from "node:test";
import { z } from "zod";
import { erstelleHost } from "./host";
import { Router } from "./router";
import { istGesperrteIp, sendeWebhook, signiereWebhook, standardWebhookPruefer } from "./webhook";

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
      assert.equal(await sendeWebhook(url, NEU, { a: 1 }, { erlaubePrivat: true }), 200);
      assert.deepEqual(ok, ['{"a":1}']);
      await assert.rejects(sendeWebhook(url, ALT, { a: 2 }, { erlaubePrivat: true }), /Status 400/);
      status = 500;
      await assert.rejects(sendeWebhook(url, NEU, { a: 3 }, { erlaubePrivat: true }), /Status 500/);
    } finally {
      empf.close();
    }
    assert.throws(() => new Router().add({ methode: "PUT", pfad: "/w", oeffentlich: true, webhook: () => {}, handler: () => 1 }), /nur mit POST/);
    assert.throws(() => standardWebhookPruefer(["kurz"]), /32 Zeichen/);
  });

  test("ausgehend SSRF: private/Loopback/Link-local, auch über DNS und IPv6-Verpackung, keine Weiterleitung, nur http(s)", async () => {
    let treffer = 0;
    let antwort = 200;
    const empf = createServer((req, res) => { treffer++; req.resume(); res.writeHead(antwort, { location: "http://169.254.169.254/" }).end(); });
    await new Promise<void>((r) => empf.listen(0, "127.0.0.1", r));
    const port = (empf.address() as { port: number }).port;
    try {
      for (const ziel of [`http://127.0.0.1:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, "http://169.254.169.254/latest/meta-data/", "http://10.0.0.1/", "http://[::1]/", "http://0.0.0.0/"])
        await assert.rejects(sendeWebhook(ziel, NEU, {}), /nicht öffentlich/, ziel);
      // Hostname → Prüfung im Lookup beim Verbinden (dieselbe Adresse wird verbunden, kein zweites Auflösen)
      await assert.rejects(sendeWebhook(`http://localhost:${port}/`, NEU, {}), /löst auf nicht-öffentliche Adresse/);
      assert.equal(treffer, 0, "keine Verbindung zu gesperrten Zielen");
      await assert.rejects(sendeWebhook(`file:///etc/passwd`, NEU, {}), /Schema file: nicht erlaubt/);
      await assert.rejects(sendeWebhook(`http://a:b@example.com/`, NEU, {}), /Zugangsdaten/);
      antwort = 302;
      await assert.rejects(sendeWebhook(`http://127.0.0.1:${port}/`, NEU, {}, { erlaubePrivat: true }), /Status 302 \(Weiterleitung nicht erlaubt\)/);
      assert.equal(treffer, 1, "Weiterleitung nicht gefolgt");
    } finally {
      empf.close();
    }
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
      "::1", "::", "fe80::1", "fd00::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::a9fe:a9fe", "2002:a00:1::", "kein-ip"])
      assert.equal(istGesperrteIp(ip), true, ip);
    for (const ip of ["8.8.8.8", "1.1.1.1", "::ffff:8.8.8.8", "2606:4700::1111", "2a00:1450::1"]) assert.equal(istGesperrteIp(ip), false, ip);
  });
});
