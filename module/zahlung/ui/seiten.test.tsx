import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiFehler, type Api } from "@mylib/web";
import { schliesse, seiten, TestkassenSeite } from "./seiten";

const ID = "11111111-1111-4111-8111-111111111111";
describe("zahlung: Testkasse", () => {
  test("Seite /zahlung/fake/:id ist öffentlich und zeigt Bezahlen und Ablehnen", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.oeffentlich]), [["/zahlung/fake/:id", true]]);
    const h = renderToStaticMarkup(<TestkassenSeite params={{ id: ID }} />);
    assert.match(h, />Bezahlen</);
    assert.match(h, />Ablehnen</);
    assert.match(h, /nicht wirklich bezahlt/);
  });
  test("schliesse: POST auf die Fake-Route, ungültige ID gar nicht, 404 ohne Interna", async () => {
    const aufrufe: unknown[] = [];
    const ok = (async (pfad: string, a: unknown) => { aufrufe.push([pfad, a]); return {}; }) as unknown as Api;
    assert.deepEqual(await schliesse(ok, ID, "bezahlen"), { ok: true });
    assert.deepEqual(aufrufe, [[`/api/zahlung/fake/${ID}/bezahlen`, { methode: "POST" }]]);
    assert.equal((await schliesse(ok, "../../x", "bezahlen")).ok, false);
    assert.equal(aufrufe.length, 1);
    const aus = (async () => { throw new ApiFehler("nicht_gefunden", 404, "SELECT geheim"); }) as unknown as Api;
    const r = await schliesse(aus, ID, "ablehnen");
    assert.equal(r.ok, false);
    assert.doesNotMatch(JSON.stringify(r), /SELECT|geheim/);
  });
});
