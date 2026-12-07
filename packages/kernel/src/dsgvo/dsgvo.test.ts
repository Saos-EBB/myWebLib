import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { erstelleHost, type Host } from "../http/host";
import { ladeKernel, type Kernel } from "../kernel";
import { testDb, TEST_PG, type TestDb } from "../testdb";

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";

describe("DSGVO: Einwilligungen gegen Postgres", { skip }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let url = "";
  let cookie = "";

  before(async () => {
    t = await testDb("kernel_dsgvo_test", []);
    k = await ladeKernel({ manifeste: [], log: () => {}, db: t.db,
      tenant: { module: { konto: { registrierung: true, hibp: false, cookieUnsicher: true, anmeldungenProViertelstunde: 1000 } } } });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: k.authentifiziere });
    url = `http://127.0.0.1:${(await host.starten(0)).port}`;
    const json = { "content-type": "application/json" };
    await fetch(`${url}/api/konto/registrieren`, { method: "POST", headers: json, body: JSON.stringify({ email: "e@x.at", passwort: "einwilligung-pw-1" }) });
    const r = await fetch(`${url}/api/konto/anmelden`, { method: "POST", headers: json, body: JSON.stringify({ email: "e@x.at", passwort: "einwilligung-pw-1" }) });
    cookie = r.headers.get("set-cookie")!.split(";")[0]!;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const post = (body: unknown, c = cookie) => fetch(`${url}/api/dsgvo/einwilligungen`, {
    method: "POST", headers: { "content-type": "application/json", ...(c ? { cookie: c } : {}) }, body: JSON.stringify(body),
  });

  test("erteilen und widerrufen: neueste Zeile zählt, alle bleiben als Nachweis", async () => {
    assert.equal((await post({ zweck: "newsletter", version: "1", erteilt: true }, "")).status, 401);
    assert.equal((await post({ zweck: "Newsletter!", version: "1", erteilt: true })).status, 400);
    assert.equal((await post({ zweck: "newsletter", version: "1", erteilt: true })).status, 201);
    assert.equal((await post({ zweck: "statistik", version: "2026-12", erteilt: true })).status, 201);
    assert.equal((await post({ zweck: "newsletter", version: "1", erteilt: false })).status, 201);
    const stand = await (await fetch(`${url}/api/dsgvo/einwilligungen`, { headers: { cookie } })).json();
    assert.deepEqual(stand.map((e: { zweck: string; version: string; erteilt: boolean }) => [e.zweck, e.version, e.erteilt]),
      [["newsletter", "1", false], ["statistik", "2026-12", true]]);
    const dsgvo = k.module.find((m) => m.manifest.name === "dsgvo")!;
    const id = (await (await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).json()).nutzer.id;
    const daten = await dsgvo.manifest.export!(id, dsgvo.kontext) as { einwilligungen: unknown[] };
    assert.equal(daten.einwilligungen.length, 3);
  });

  test("nur anhängen: die Modul-Rolle darf nicht ändern; Löschen entfernt alles des Nutzers", async () => {
    const dsgvo = k.module.find((m) => m.manifest.name === "dsgvo")!;
    await assert.rejects(dsgvo.kontext.db!.tx(null, (c) => c.query("UPDATE einwilligungen SET erteilt = true")), /permission denied/);
    const id = (await (await fetch(`${url}/api/konto/ich`, { headers: { cookie } })).json()).nutzer.id;
    await dsgvo.manifest.loeschen!(id, dsgvo.kontext);
    assert.deepEqual(await (await fetch(`${url}/api/dsgvo/einwilligungen`, { headers: { cookie } })).json(), []);
  });
});
