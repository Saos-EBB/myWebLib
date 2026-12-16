import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { baueToken, pruefeToken, tagVon, tokenFuer } from "./link";
import { fasseZusammen, normalisiereCode, pruefeRabatt, pruefeWarenkorb, rabattCent, RechenFehler, rechnungsZeilen, summen, verteile, type Rabattcode } from "./rechnen";

const P = "11111111-1111-4111-8111-111111111111";
const V = "22222222-2222-4222-8222-222222222222";
const ID = "33333333-3333-4333-8333-333333333333";

/** Fester Seed, damit der Eigenschaftstest reproduzierbar bleibt (mulberry32). */
function zufall(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("bestellung: Warenkorb", () => {
  test("gleiches Produkt und gleiche Variante werden zusammengefasst, Reihenfolge der ersten Nennung bleibt", () => {
    const r = fasseZusammen([
      { produktId: P, variantenId: null, menge: 1 }, { produktId: P, variantenId: V, menge: 2 }, { produktId: P, variantenId: null, menge: 3 },
    ]);
    assert.deepEqual(r, [{ produktId: P, variantenId: null, menge: 4 }, { produktId: P, variantenId: V, menge: 2 }]);
  });

  test("Menge 1–99 je Position, höchstens 50 Positionen", () => {
    pruefeWarenkorb([{ produktId: P, variantenId: null, menge: 99 }]);
    for (const menge of [0, 100, 1.5, -1]) assert.throws(() => pruefeWarenkorb([{ produktId: P, variantenId: null, menge }]), RechenFehler);
    const viele = Array.from({ length: 51 }, (_, i) => ({ produktId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, variantenId: null, menge: 1 }));
    assert.throws(() => pruefeWarenkorb(viele), RechenFehler);
    pruefeWarenkorb(viele.slice(0, 50));
  });
});

describe("bestellung: Rabatt", () => {
  const code = (o: Partial<Rabattcode> = {}): Rabattcode => ({ prozent: 10, betragCent: null, mindestwertCent: 0, maxNutzungen: null, gueltigBis: null, aktiv: true, ...o });
  const jetzt = new Date("2027-03-01T12:00:00Z");

  test("Code normalisieren: Leerzeichen raus, groß", () => {
    assert.equal(normalisiereCode(" sommer 10\t"), "SOMMER10");
  });

  test("unbekannt und inaktiv geben dieselbe Meldung", () => {
    assert.equal(pruefeRabatt(null, 1000, 0, jetzt), "unbekannt");
    assert.equal(pruefeRabatt(code({ aktiv: false }), 1000, 0, jetzt), "unbekannt");
  });

  test("abgelaufen, aufgebraucht, Mindestwert", () => {
    assert.equal(pruefeRabatt(code({ gueltigBis: new Date("2027-03-01T12:00:00Z") }), 1000, 0, jetzt), "abgelaufen");
    assert.equal(pruefeRabatt(code({ gueltigBis: new Date("2027-03-01T12:00:01Z") }), 1000, 0, jetzt), null);
    assert.equal(pruefeRabatt(code({ maxNutzungen: 2 }), 1000, 2, jetzt), "aufgebraucht");
    assert.equal(pruefeRabatt(code({ maxNutzungen: 2 }), 1000, 1, jetzt), null);
    assert.equal(pruefeRabatt(code({ mindestwertCent: 5000 }), 4999, 0, jetzt), "mindestwert");
    assert.equal(pruefeRabatt(code({ mindestwertCent: 5000 }), 5000, 0, jetzt), null);
  });

  test("Prozent abgerundet, fester Betrag höchstens Warenwert", () => {
    assert.equal(rabattCent({ prozent: 10, betragCent: null }, 999), 99);
    assert.equal(rabattCent({ prozent: 100, betragCent: null }, 999), 999);
    assert.equal(rabattCent({ prozent: 33, betragCent: null }, 100), 33);
    assert.equal(rabattCent({ prozent: null, betragCent: 500 }, 300), 300);
    assert.equal(rabattCent({ prozent: null, betragCent: 500 }, 3000), 500);
    // große Werte rechnen ohne Gleitkomma-Verlust
    assert.equal(rabattCent({ prozent: 99, betragCent: null }, 2_000_000_000), 1_980_000_000);
  });

  test("Rabatt gilt nie für den Versand: Gesamt = Warenwert − Rabatt + Versand", () => {
    const s = summen([{ preisCent: 1000, menge: 2 }], rabattCent({ prozent: 100, betragCent: null }, 2000), 490);
    assert.deepEqual(s, { warenwertCent: 2000, rabattCent: 2000, versandCent: 490, gesamtCent: 490 });
  });
});

describe("bestellung: Cent-Verteilung ohne Verlust", () => {
  test("Beispiele: Summe stimmt, Reste nach größtem Rest, Gleichstand früherer Index", () => {
    assert.deepEqual(verteile([100, 100, 100], 100), [34, 33, 33]);
    assert.deepEqual(verteile([1, 1, 1], 2), [1, 1, 0]);
    assert.deepEqual(verteile([500, 300, 200], 0), [0, 0, 0]);
    assert.deepEqual(verteile([700, 300], 1000), [700, 300]);
    assert.deepEqual(verteile([], 0), []);
  });

  test("Rechnungszeilen: nicht teilbarer Anteil wird in zwei Zeilen geteilt", () => {
    // 3 × 10,00 € = 3000, Rabatt 100 → 2900 / 3 = 966 Rest 2 → 1 × 966 und 2 × 967
    const z = rechnungsZeilen([{ bezeichnung: "A", menge: 3, einzelpreisCent: 1000, rabattCent: 100, steuersatz: 20 }]);
    assert.deepEqual(z, [
      { bezeichnung: "A", menge: 1, einzelBruttoCent: 966, steuersatz: 20 },
      { bezeichnung: "A", menge: 2, einzelBruttoCent: 967, steuersatz: 20 },
    ]);
    assert.deepEqual(rechnungsZeilen([{ bezeichnung: "B", menge: 2, einzelpreisCent: 500, rabattCent: 100, steuersatz: 10 }]),
      [{ bezeichnung: "B", menge: 2, einzelBruttoCent: 450, steuersatz: 10 }]);
  });

  test("Eigenschaftstest (fester Seed): 1–50 Positionen, gemischte Steuersätze, Mengen > 1 → kein Cent geht verloren", () => {
    const rnd = zufall(20261216);
    const ganz = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    for (let lauf = 0; lauf < 400; lauf++) {
      const n = ganz(1, 50);
      const pos = Array.from({ length: n }, (_, i) => ({ preisCent: ganz(1, 250_000), menge: ganz(1, 99), steuersatz: [0, 10, 13, 20][ganz(0, 3)]!, bezeichnung: `P${i}` }));
      const warenwert = pos.reduce((a, p) => a + p.preisCent * p.menge, 0);
      const code = rnd() < 0.5 ? { prozent: ganz(1, 100), betragCent: null } : { prozent: null, betragCent: ganz(1, warenwert * 2) };
      const rabatt = rabattCent(code, warenwert);
      const anteile = verteile(pos.map((p) => p.preisCent * p.menge), rabatt);
      assert.equal(anteile.reduce((a, b) => a + b, 0), rabatt, `Lauf ${lauf}: Summe der Anteile`);
      anteile.forEach((a, i) => assert.ok(a >= 0 && a <= pos[i]!.preisCent * pos[i]!.menge, `Lauf ${lauf}: Anteil ${i} im Rahmen`));
      const versand = ganz(0, 2000);
      const zeilen = rechnungsZeilen(pos.map((p, i) => ({ bezeichnung: p.bezeichnung, menge: p.menge, einzelpreisCent: p.preisCent, rabattCent: anteile[i]!, steuersatz: p.steuersatz })));
      const summeZeilen = zeilen.reduce((a, z) => a + z.menge * z.einzelBruttoCent, 0);
      assert.equal(summeZeilen + versand, warenwert - rabatt + versand, `Lauf ${lauf}: Rechnung = Gesamt`);
      for (const z of zeilen) assert.ok(z.einzelBruttoCent >= 0 && z.menge >= 1);
      assert.equal(zeilen.reduce((a, z) => a + z.menge, 0), pos.reduce((a, p) => a + p.menge, 0));
    }
  });
});

describe("bestellung: Bestell-Link", () => {
  const K = "k".repeat(40);
  const heute = new Date("2027-05-10T10:00:00Z");

  test("richtiges Token → ID; deterministisch", () => {
    const t = tokenFuer(K, ID, heute, 30);
    assert.equal(t, tokenFuer(K, ID, heute, 30));
    assert.equal(pruefeToken(K, t, heute), ID);
    assert.equal(pruefeToken(K, t, new Date(heute.getTime() + 30 * 86_400_000)), ID, "am letzten Tag noch gültig");
  });

  test("abgelaufen, manipuliert, fremde ID, falscher Schlüssel, kaputte Form → null", () => {
    const t = tokenFuer(K, ID, heute, 30);
    assert.equal(pruefeToken(K, t, new Date(heute.getTime() + 31 * 86_400_000)), null);
    const [id, tag, mac] = t.split(".") as [string, string, string];
    assert.equal(pruefeToken(K, `${id}.${Number(tag) + 1000}.${mac}`, heute), null, "längerer Ablauf ohne Signatur");
    assert.equal(pruefeToken(K, `44444444-4444-4444-8444-444444444444.${tag}.${mac}`, heute), null);
    assert.equal(pruefeToken("x".repeat(40), t, heute), null);
    for (const k of ["", "abc", `${id}.${tag}.${mac}x`, `${id}.${tag}`, `${id}.-1.${mac}`]) assert.equal(pruefeToken(K, k, heute), null, k);
    assert.equal(pruefeToken("kurz", t, heute), null);
  });

  test("Token läuft mit dem Tag ab, den es trägt", () => {
    const t = baueToken(K, ID, tagVon(heute) - 1);
    assert.equal(pruefeToken(K, t, heute), null);
    assert.throws(() => baueToken("kurz", ID, 1));
  });
});
