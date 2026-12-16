import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { EREIGNISSE, LAUFEND, MIT_POT, naechster, STATUS, uebergang, UngueltigerUebergang, type Ereignis, type Status } from "./zustand";

const ERLAUBT: [Status, Ereignis, Status][] = [
  ["wartet_einsatz", "einsatz_ok", "freigabe"],
  ["freigabe", "freigeben", "wartet"],
  ["freigabe", "ablehnen", "abgelehnt"],
  ["wartet", "annehmen", "aktiv"],
  ["wartet", "kneifen", "gekniffen"],
  ["aktiv", "spielphase", "spiel_bereit"],
  ["spiel_bereit", "kampf", "im_spiel"],
  ["spiel_bereit", "schliessen", "beendet"],
  ["im_spiel", "schliessen", "beendet"],
];

describe("Zustandsmaschine", () => {
  test("alle erlaubten Übergänge", () => {
    for (const [von, e, nach] of ERLAUBT) {
      assert.equal(uebergang(von, e), nach, `${von} + ${e}`);
      assert.equal(naechster(von, e), nach);
    }
  });
  test("alle anderen Kombinationen sind verboten", () => {
    let n = 0;
    for (const von of STATUS) for (const e of EREIGNISSE) {
      if (ERLAUBT.some(([v, x]) => v === von && x === e)) continue;
      n++;
      assert.equal(uebergang(von, e), null, `${von} + ${e}`);
      assert.throws(() => naechster(von, e), UngueltigerUebergang);
    }
    assert.equal(n, STATUS.length * EREIGNISSE.length - ERLAUBT.length);
  });
  test("Endstatus haben keinen Ausgang; laufend/mit Pot sind Teilmengen", () => {
    for (const s of ["beendet", "gekniffen", "abgelehnt"] as const) for (const e of EREIGNISSE) assert.equal(uebergang(s, e), null);
    assert.ok(LAUFEND.every((s) => STATUS.includes(s)) && MIT_POT.every((s) => LAUFEND.includes(s)));
    assert.ok(!LAUFEND.includes("beendet") && !MIT_POT.includes("wartet_einsatz"));
  });
});
