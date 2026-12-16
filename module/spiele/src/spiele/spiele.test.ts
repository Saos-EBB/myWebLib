import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { bewerte, CODE_LAENGE, erstelleMastermind, MAX_TIPPS, type MmZustand } from "./mastermind";
import { reaction, STREUUNG_MS, VORLAUF_MS } from "./reaction";
import { rps } from "./rps";
import { tictactoe, type TttZustand } from "./tictactoe";
import { SpielFehler, zugTimeoutSieger } from "./typen";

/** Übertragen aus S4 hidden/beef/games/*.handler.spec.ts und beef-game.timeout.spec.ts. */

const feste = (...w: number[]) => { let i = 0; return () => w[i++ % w.length]!; };

describe("rps", () => {
  test("Anfang leer, nicht fertig bis beide gewählt haben", () => {
    const s = rps.anfang(Math.random);
    assert.deepEqual(s, { initiator: null, ziel: null });
    const a = rps.zug(s, { wahl: "rock" }, "initiator", 0);
    assert.equal(a.fertig, false);
    const b = rps.zug(a.zustand, { wahl: "paper" }, "ziel", 0);
    assert.equal(b.fertig, true);
    assert.equal(rps.sieger(b.zustand), "ziel");
  });
  test("Wahl bleibt, ungültige Wahl wirft, Gleichstand = null", () => {
    const a = rps.zug(rps.anfang(Math.random), { wahl: "rock" }, "initiator", 0).zustand;
    assert.throws(() => rps.zug(a, { wahl: "paper" }, "initiator", 0), SpielFehler);
    assert.throws(() => rps.zug(a, { wahl: "__proto__" }, "ziel", 0), /Ungültige Wahl/);
    assert.throws(() => rps.zug(a, null, "ziel", 0), SpielFehler);
    const b = rps.zug(a, { wahl: "rock" }, "ziel", 0).zustand;
    assert.equal(rps.sieger(b), null);
  });
  test("Regeln: jedes Zeichen schlägt genau zwei", () => {
    const gewinnt = (x: string, y: string) => rps.sieger({ initiator: x as any, ziel: y as any }) === "initiator";
    assert.ok(gewinnt("rock", "scissors") && gewinnt("rock", "lizard") && gewinnt("spock", "rock") === true);
    assert.ok(!gewinnt("rock", "paper") && !gewinnt("rock", "spock"));
  });
  test("Sicht: Wahl des Gegners erst, wenn beide gewählt haben; Timeout: nur wer gewählt hat, gewinnt", () => {
    const a = rps.zug(rps.anfang(Math.random), { wahl: "rock" }, "initiator", 0).zustand;
    assert.deepEqual(rps.sicht(a, "ziel", false, 0), { initiatorGewaehlt: true, zielGewaehlt: false, eigene: null, initiator: null, ziel: null });
    assert.equal((rps.sicht(a, "initiator", false, 0) as any).eigene, "rock");
    assert.equal(zugTimeoutSieger(rps, a), "initiator");
    assert.equal(zugTimeoutSieger(rps, rps.anfang(Math.random)), null);
  });
});

describe("tictactoe", () => {
  const spiele = (s: TttZustand, zuege: [("initiator" | "ziel"), number][]) => {
    let fertig = false;
    for (const [seite, position] of zuege) { const r = tictactoe.zug(s, { position }, seite, 0); s = r.zustand; fertig = r.fertig; }
    return { s, fertig };
  };
  const gewinnRunde: [("initiator" | "ziel"), number][] = [["initiator", 0], ["ziel", 3], ["initiator", 1], ["ziel", 4], ["initiator", 2]];

  test("Initiator gewinnt eine Runde: Serie geht weiter, Brett neu", () => {
    const { s, fertig } = spiele(tictactoe.anfang(Math.random), gewinnRunde);
    assert.equal(fertig, false);
    assert.deepEqual(s.siege, { initiator: 1, ziel: 0 });
    assert.deepEqual(s.brett, Array(9).fill(null));
    assert.equal(s.runde, 2);
    assert.equal(s.letzteRunde?.gewinner, "initiator");
  });
  test("Serie 2:0 beendet das Spiel", () => {
    const { s, fertig } = spiele(tictactoe.anfang(Math.random), [...gewinnRunde, ...gewinnRunde]);
    assert.equal(fertig, true);
    assert.equal(tictactoe.sieger(s), "initiator");
    assert.equal(tictactoe.amZug(s), null);
  });
  test("belegtes Feld, falsches Feld, nicht am Zug → Fehler", () => {
    const s = spiele(tictactoe.anfang(Math.random), [["initiator", 4]]).s;
    assert.throws(() => tictactoe.zug(s, { position: 4 }, "ziel", 0), /Ungültiges Feld/);
    assert.throws(() => tictactoe.zug(s, { position: 9 }, "ziel", 0), /Ungültiges Feld/);
    assert.throws(() => tictactoe.zug(s, { position: 1.5 }, "ziel", 0), /Ungültiges Feld/);
    assert.throws(() => tictactoe.zug(s, { position: 0 }, "initiator", 0), /Nicht dein Zug/);
  });
  test("Unentschieden zählt nicht, Brett wird zurückgesetzt", () => {
    // X O X / X O O / O X X: Brett voll ohne Linie
    const folge: [("initiator" | "ziel"), number][] = [["initiator", 0], ["ziel", 1], ["initiator", 2], ["ziel", 4], ["initiator", 3], ["ziel", 5], ["initiator", 7], ["ziel", 6], ["initiator", 8]];
    const { s } = spiele(tictactoe.anfang(Math.random), folge);
    assert.deepEqual(s.siege, { initiator: 0, ziel: 0 });
    assert.equal(s.letzteRunde?.gewinner, "unentschieden");
    assert.equal(s.runde, 2);
  });
  test("Timeout: wer am Zug ist, verliert; Zufallszug nimmt ein freies Feld", () => {
    const s = tictactoe.anfang(Math.random);
    assert.equal(zugTimeoutSieger(tictactoe, s), "ziel");
    const s2 = spiele(s, [["initiator", 0], ["ziel", 1]]).s;
    const z = tictactoe.zufallszug!(s2, feste(0)) as { position: number };
    assert.equal(z.position, 2);
    assert.equal(tictactoe.zug(s2, z, "initiator", 0).zustand.brett[2], "X");
  });
});

describe("mastermind", () => {
  const mm = erstelleMastermind(feste(0, 0.2, 0.4, 0.6, 0, 0.2, 0.4, 0.6));
  const code = ["R", "G", "B", "Y"] as const;
  const start = (): MmZustand => ({ geheim: [...code], initiator: [], ziel: [], sieger: null, runde: 1 });
  const falsch = ["P", "P", "P", "P"];

  test("Anfang: Code mit 4 Farben", () => {
    const s = mm.anfang(feste(0, 0.2, 0.4, 0.6));
    assert.equal(s.geheim.length, CODE_LAENGE);
    assert.deepEqual(s.geheim, ["R", "G", "B", "Y"]);
  });
  test("Bewertung exakt und teilweise, ohne Doppelzählung", () => {
    assert.deepEqual(bewerte(["R", "G", "B", "Y"], ["R", "G", "B", "Y"]), { exakt: 4, teilweise: 0 });
    assert.deepEqual(bewerte(["R", "G", "B", "Y"], ["G", "R", "B", "Y"]), { exakt: 2, teilweise: 2 });
    assert.deepEqual(bewerte(["R", "R", "G", "G"], ["R", "G", "R", "R"]), { exakt: 1, teilweise: 2 });
  });
  test("schnellerer Löser gewinnt; Löser gegen Erschöpften gewinnt", () => {
    let s = start();
    s = mm.zug(s, { tipp: [...code] }, "initiator", 100).zustand;
    const r = mm.zug(s, { tipp: [...code] }, "ziel", 200);
    assert.equal(r.fertig, true);
    assert.equal(mm.sieger(r.zustand), "initiator");

    s = start();
    for (let i = 0; i < MAX_TIPPS; i++) s = mm.zug(s, { tipp: falsch }, "initiator", i).zustand;
    const r2 = mm.zug(s, { tipp: [...code] }, "ziel", 1);
    assert.equal(r2.fertig, true);
    assert.equal(mm.sieger(r2.zustand), "ziel");
  });
  test("nach MAX_TIPPS und nach Lösung keine Tipps mehr; ungültiger Tipp wirft", () => {
    let s = start();
    for (let i = 0; i < MAX_TIPPS; i++) s = mm.zug(s, { tipp: falsch }, "initiator", i).zustand;
    assert.throws(() => mm.zug(s, { tipp: falsch }, "initiator", 9), /Keine Versuche/);
    assert.throws(() => mm.zug(start(), { tipp: ["R", "G", "B"] }, "ziel", 0), /Ungültiger Tipp/);
    assert.throws(() => mm.zug(start(), { tipp: ["R", "G", "B", "X"] }, "ziel", 0), /Ungültiger Tipp/);
    assert.throws(() => mm.zug(start(), null, "ziel", 0), SpielFehler);
  });
  test("keiner löst: neue Runde mit neuem Code, nicht fertig", () => {
    let s = start();
    for (let i = 0; i < MAX_TIPPS; i++) s = mm.zug(s, { tipp: falsch }, "initiator", i).zustand;
    let r = { zustand: s, fertig: false };
    for (let i = 0; i < MAX_TIPPS; i++) r = mm.zug(r.zustand, { tipp: falsch }, "ziel", i);
    assert.equal(r.fertig, false);
    assert.equal(r.zustand.runde, 2);
    assert.deepEqual([r.zustand.initiator.length, r.zustand.ziel.length], [0, 0]);
  });
  test("Timeout: wer fertig ist, gewinnt", () => {
    let s = start();
    s = mm.zug(s, { tipp: [...code] }, "initiator", 1).zustand;
    assert.equal(zugTimeoutSieger(mm, s), "initiator");
    assert.equal(zugTimeoutSieger(mm, start()), null);
  });
  test("Sicht: Spieler sehen die Tipps des Gegners nicht, Zuschauer bis Ende nichts; der Code nie", () => {
    let s = start();
    s = mm.zug(s, { tipp: ["R", "G", "P", "P"] }, "initiator", 1).zustand;
    s = mm.zug(s, { tipp: ["Y", "Y", "Y", "Y"] }, "ziel", 2).zustand;
    const i = mm.sicht(s, "initiator", false, 0) as any;
    assert.equal(i.initiator.tipps.length, 1);
    assert.deepEqual(i.ziel, { tipps: [], geloest: false, versuche: 1, verdeckt: true });
    const z = mm.sicht(s, "zuschauer", false, 0) as any;
    assert.equal(z.initiator.tipps.length + z.ziel.tipps.length, 0);
    assert.equal((mm.sicht(s, "zuschauer", true, 0) as any).initiator.tipps.length, 1);
    for (const a of [i, z]) assert.doesNotMatch(JSON.stringify(a), /geheim/);
  });
});

describe("reaction", () => {
  const los = () => reaction.beginn!(reaction.anfang(Math.random), 10_000, feste(0));
  test("GO liegt Vorlauf + 200 ms (+ Streuung) nach dem Beginn, im Zustand", () => {
    assert.equal(los().goAm, 10_000 + VORLAUF_MS + 200);
    assert.equal(reaction.beginn!(reaction.anfang(Math.random), 0, feste(0.999)).goAm! <= VORLAUF_MS + 200 + STREUUNG_MS, true);
  });
  test("Klick vor GO ist Fehlstart: Spiel vorbei, Klickender verliert", () => {
    const r = reaction.zug(los(), {}, "initiator", 10_500);
    assert.equal(r.fertig, true);
    assert.equal(reaction.sieger(r.zustand), "ziel");
    assert.equal(reaction.zug(los(), {}, "ziel", 10_500).zustand.fehlstart, "ziel");
  });
  test("schnellere Reaktion gewinnt, nur der erste Klick zählt", () => {
    const go = los().goAm!;
    let r = reaction.zug(los(), {}, "initiator", go + 300);
    r = reaction.zug(r.zustand, {}, "initiator", go + 10);
    assert.equal(r.zustand.initiatorMs, 300);
    r = reaction.zug(r.zustand, {}, "ziel", go + 250);
    assert.equal(r.fertig, true);
    assert.equal(reaction.sieger(r.zustand), "ziel");
  });
  test("vor dem Kampf kein Zug; Timeout: nur wer geklickt hat, gewinnt; Sicht verrät GO erst zur Zeit", () => {
    assert.throws(() => reaction.zug(reaction.anfang(Math.random), {}, "ziel", 0), /noch nicht begonnen/);
    const s = los();
    const r = reaction.zug(s, {}, "ziel", s.goAm! + 5).zustand;
    assert.equal(zugTimeoutSieger(reaction, r), "ziel");
    assert.equal((reaction.sicht(s, "initiator", false, s.goAm! - 1) as any).go, false);
    assert.equal((reaction.sicht(s, "initiator", false, s.goAm!) as any).go, true);
    assert.equal((reaction.sicht(r, "initiator", false, s.goAm!) as any).zielMs, null);
  });
});
