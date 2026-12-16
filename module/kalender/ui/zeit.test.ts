import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isoZuWanduhr, tagSchluessel, wanduhrZuIso } from "./zeit";

const WIEN = "Europe/Vienna";

describe("kalender: Wanduhr ↔ Zeitpunkt in der Mandanten-Zeitzone", () => {
  test("Winter +01:00, Sommer +02:00", () => {
    assert.deepEqual(wanduhrZuIso("2027-01-15T10:00", WIEN), { iso: "2027-01-15T10:00:00+01:00" });
    assert.deepEqual(wanduhrZuIso("2027-07-15T10:00", WIEN), { iso: "2027-07-15T10:00:00+02:00" });
  });

  test("Lücke im Frühjahr (02:30 am 28.03.2027) → Fehler", () => {
    const r = wanduhrZuIso("2027-03-28T02:30", WIEN);
    assert.ok("fehler" in r);
    assert.match(r.fehler, /gibt es an diesem Tag nicht/);
    assert.deepEqual(wanduhrZuIso("2027-03-28T01:59", WIEN), { iso: "2027-03-28T01:59:00+01:00" });
    assert.deepEqual(wanduhrZuIso("2027-03-28T03:00", WIEN), { iso: "2027-03-28T03:00:00+02:00" });
  });

  test("doppelte Stunde im Herbst (31.10.2027) → die erste, also Sommerzeit", () => {
    assert.deepEqual(wanduhrZuIso("2027-10-31T02:30", WIEN), { iso: "2027-10-31T02:30:00+02:00" });
    assert.deepEqual(wanduhrZuIso("2027-10-31T03:00", WIEN), { iso: "2027-10-31T03:00:00+01:00" });
  });

  test("andere Zeitzone, unleserliche Eingabe", () => {
    assert.deepEqual(wanduhrZuIso("2027-01-15T10:00", "America/New_York"), { iso: "2027-01-15T10:00:00-05:00" });
    for (const s of ["", "morgen", "2027-13-01T10:00", "2027-02-30T10:00", "2027-01-15T25:00", "2027-01-15"]) assert.ok("fehler" in wanduhrZuIso(s, WIEN), s);
  });

  test("Zeitpunkt → Wanduhr für datetime-local, nicht die Zeit des Browsers", () => {
    assert.equal(isoZuWanduhr("2027-07-15T08:00:00.000Z", WIEN), "2027-07-15T10:00");
    assert.equal(isoZuWanduhr("2027-01-15T09:00:00Z", WIEN), "2027-01-15T10:00");
    assert.equal(isoZuWanduhr("2027-01-15T23:30:00Z", WIEN), "2027-01-16T00:30");
  });

  test("Tag nach Zeitzone: 23:30 UTC ist in Wien schon der nächste Tag", () => {
    assert.equal(tagSchluessel("2027-01-15T23:30:00Z", WIEN), "2027-01-16");
    assert.equal(tagSchluessel("2027-01-15T22:30:00Z", WIEN), "2027-01-15");
  });
});
