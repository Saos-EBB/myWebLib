import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { alarmText, hoereAlarme, verbindeEchtzeit, type Quelle } from "./echtzeit.js";

function fakeQuelle() {
  const q: Quelle & { url?: string; zu: boolean } = { onmessage: null, close() { q.zu = true; }, zu: false };
  return { q, quelle: (url: string) => { q.url = url; return q; }, sende: (data: string) => q.onmessage?.({ data }) };
}

describe("Echtzeit im Browser (k08)", () => {
  test("verteilt Nachrichten an Hörer, ignoriert Müll, Abmelden und Schließen", () => {
    const f = fakeQuelle();
    const e = verbindeEchtzeit({ quelle: f.quelle });
    assert.equal(f.q.url, "/api/kernel/echtzeit");
    const got: unknown[] = [];
    const ab = e.auf((ev, d) => got.push([ev, d]));
    f.sende('{"event":"chat.neu","daten":{"text":"hi"}}');
    f.sende("kaputt");
    f.sende('{"daten":1}');
    ab();
    f.sende('{"event":"chat.neu","daten":2}');
    assert.deepEqual(got, [["chat.neu", { text: "hi" }]]);
    e.schliessen();
    assert.equal(f.q.zu, true);
  });

  test("Admin-Alarm: nur <modul>.alarm mit Text wird Toast und bleibt stehen", () => {
    assert.deepEqual(alarmText("bestellung.alarm", { text: "Neue Reklamation zu Bestellung 17" }), { text: "bestellung: Neue Reklamation zu Bestellung 17", art: "info" });
    assert.deepEqual(alarmText("zahlung.alarm", { text: "Rückbuchung", art: "fehler" }), { text: "zahlung: Rückbuchung", art: "fehler" });
    for (const [ev, d] of [["bestellung.neu", { text: "x" }], ["bestellung.alarm", { text: " " }], ["bestellung.alarm", "x"], ["Boese.alarm", { text: "x" }]] as const) assert.equal(alarmText(ev, d), null);
    const f = fakeQuelle();
    const gezeigt: unknown[] = [];
    hoereAlarme(verbindeEchtzeit({ quelle: f.quelle }), ((t: string, o: unknown) => { gezeigt.push([t, o]); return 1; }) as never);
    f.sende('{"event":"bestellung.alarm","daten":{"text":"Fall eröffnet"}}');
    f.sende('{"event":"chat.neu","daten":{"text":"egal"}}');
    assert.deepEqual(gezeigt, [["bestellung: Fall eröffnet", { art: "info", dauerMs: 0 }]]);
  });
});
