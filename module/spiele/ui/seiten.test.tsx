import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { admin, FreigabeSeite } from "./admin";
import { ArenaSeite, BeefSeite, MastermindFlaeche, name, ReaktionsFlaeche, RpsFlaeche, seiten, spielartText, SpielFlaeche, statusText, TrophaeenSeite, TttFlaeche, type BeefDetail, type BeefKurz } from "./seiten";

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const kurz = (o: Partial<BeefKurz> = {}): BeefKurz => ({
  id: "b1", initiatorId: "a", zielId: "z", initiatorName: "Anna <A>", zielName: "Ben", tldr: "Wer hat <b>Recht</b>?", status: "aktiv",
  siegerId: null, spielart: "rps", endet: null, einsatz: 0, pot: 0, ...o,
});
const detail = (o: Partial<BeefDetail> = {}): BeefDetail => ({ ...kurz(), du: null, wetten: false, summen: { initiator: 0, ziel: 0, anzahl: 0 }, eigeneStimme: null, ...o });
const nichts = () => undefined;

describe("spiele: Seiten", () => {
  test("Pfade unter /spiele, alle nur angemeldet", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.angemeldet ?? false]), [["/spiele/beef", true], ["/spiele/beef/:id", true], ["/spiele/trophaeen", true]]);
    assert.deepEqual(admin.map((a) => [a.pfad, a.recht]), [["/admin/spiele/freigabe", "spiele.moderieren"]]);
  });

  test("Texte: Status, Spielart, unbekannter Name", () => {
    assert.equal(statusText("spiel_bereit"), "Bereit machen");
    assert.equal(statusText("neu"), "neu");
    assert.equal(spielartText("mastermind"), "Mastermind");
    assert.equal(name(null), "Unbekannt");
  });

  test("Arena: Listen mit escaptem Namen und Text, Anfragen mit Knöpfen, Formular", () => {
    const h = renderToStaticMarkup(<ArenaSeite api={api} start={{ meine: [kurz()], eingang: [kurz({ id: "b2", status: "wartet" })], oeffentlich: [] }} />);
    assert.match(h, /Anna &lt;A&gt;/);
    assert.doesNotMatch(h, /<b>Recht<\/b>/);
    assert.match(h, /Wer hat &lt;b&gt;Recht&lt;\/b&gt;\?/);
    assert.match(h, /Kämpfen/);
    assert.match(h, /Kneifen/);
    assert.match(h, /Gerade läuft kein Beef/);
    assert.match(h, /href="\/spiele\/beef\/b1"/);
    assert.match(h, /Herausfordern/);
    assert.match(h, /maxLength="50"/);
    assert.match(renderToStaticMarkup(<ArenaSeite api={api} />), /aria-busy="true"/);
  });

  test("Detail: Wetten nur, wenn eingeschaltet, aktiv und Zuschauer; Beteiligte sehen keine Wette", () => {
    const zuschauer = renderToStaticMarkup(<BeefSeite params={{ id: "b1" }} api={api} start={{ beef: detail({ wetten: true, summen: { initiator: 30, ziel: 5, anzahl: 2 } }), kommentare: [], stand: { status: "aktiv" } }} />);
    assert.match(zuschauer, /Wetten/);
    assert.match(zuschauer, /Anna &lt;A&gt; 30/);
    assert.match(zuschauer, /Noch keine Kommentare/);
    for (const x of [detail({ wetten: true, du: "initiator" }), detail({ wetten: false }), detail({ wetten: true, status: "beendet" }), detail({ wetten: true, eigeneStimme: { seite: "ziel", einsatz: 5 } })]) {
      const h = renderToStaticMarkup(<BeefSeite params={{ id: "b1" }} api={api} start={{ beef: x, kommentare: [], stand: { status: x.status } }} />);
      assert.doesNotMatch(h, /name="seite"/);
    }
  });

  test("Detail: Kommentare escaped", () => {
    const h = renderToStaticMarkup(<BeefSeite params={{ id: "b1" }} api={api} start={{ beef: detail(), kommentare: [{ id: "k", userId: "u", name: null, inhalt: "<script>x</script>", erstellt: "2031-01-01" }], stand: { status: "aktiv" } }} />);
    assert.match(h, /Unbekannt<\/strong>: &lt;script&gt;/);
    assert.doesNotMatch(h, /<script>/);
  });

  test("Spielfläche: bereit machen, warten, Zuschauer", () => {
    const b = kurz({ status: "spiel_bereit" });
    const ich = renderToStaticMarkup(<SpielFlaeche stand={{ status: "spiel_bereit", du: "initiator", bereit: { initiator: false, ziel: false } }} beef={b} zieh={nichts} bereit={nichts} />);
    assert.match(ich, />Bereit<\/button>/);
    const warten = renderToStaticMarkup(<SpielFlaeche stand={{ status: "spiel_bereit", du: "initiator", bereit: { initiator: true, ziel: false } }} beef={b} zieh={nichts} bereit={nichts} />);
    assert.match(warten, /disabled="">Warte auf den Gegner/);
    const z = renderToStaticMarkup(<SpielFlaeche stand={{ status: "spiel_bereit", du: "zuschauer" }} beef={b} zieh={nichts} bereit={nichts} />);
    assert.match(z, /Du schaust zu/);
    assert.equal(renderToStaticMarkup(<SpielFlaeche stand={{ status: "aktiv" }} beef={b} zieh={nichts} bereit={nichts} />), "");
  });

  test("Flächen: rps, Tic-Tac-Toe, Mastermind (nur eigene Tipps), Reaktion", () => {
    const rps = renderToStaticMarkup(<RpsFlaeche brett={{ eigene: "rock", initiator: null, ziel: null }} zieh={nichts} aktiv />);
    assert.match(rps, /Du hast Stein gewählt/);
    assert.match(rps, /disabled="">Schere/);
    const ttt = renderToStaticMarkup(<TttFlaeche brett={{ brett: ["X", null, null, null, "O", null, null, null, null], dran: "initiator", siege: { initiator: 1, ziel: 0 }, runde: 2, letzteRunde: { gewinner: "ziel" } }} zieh={nichts} aktiv du="initiator" />);
    assert.match(ttt, /Du bist dran/);
    assert.equal((ttt.match(/class="spiele-feld"/g) ?? []).length, 9);
    assert.equal((ttt.match(/disabled=""/g) ?? []).length, 2, "nur belegte Felder gesperrt");
    const gegner = renderToStaticMarkup(<TttFlaeche brett={{ brett: Array(9).fill(null), dran: "ziel", siege: { initiator: 0, ziel: 0 }, runde: 1, letzteRunde: null }} zieh={nichts} aktiv du="initiator" />);
    assert.match(gegner, /Der Gegner ist dran/);
    assert.equal((gegner.match(/disabled=""/g) ?? []).length, 9);
    const mm = renderToStaticMarkup(<MastermindFlaeche brett={{ runde: 1, initiator: { tipps: [{ tipp: ["R", "G", "B", "Y"], exakt: 2, teilweise: 1 }], geloest: false, versuche: 1 }, ziel: { tipps: [], geloest: false, versuche: 3, verdeckt: true } }} zieh={nichts} aktiv du="initiator" />);
    assert.match(mm, /Rot Grün Blau Gelb · 2 richtig, 1 am falschen Platz/);
    assert.match(mm, /deine Versuche 1/);
    const re = renderToStaticMarkup(<ReaktionsFlaeche brett={{ go: false, goInMs: 5000, fehlstart: null }} zieh={nichts} aktiv />);
    assert.match(re, /Warte auf GO/);
    assert.match(renderToStaticMarkup(<ReaktionsFlaeche brett={{ go: true, goInMs: 0, fehlstart: null }} zieh={nichts} aktiv />), /JETZT!/);
    assert.match(renderToStaticMarkup(<ReaktionsFlaeche brett={{ go: true, fehlstart: "ziel" }} zieh={nichts} aktiv />), /Fehlstart/);
  });

  test("Ende: Sieger, Unentschieden", () => {
    const b = kurz({ status: "beendet" });
    const sieg = renderToStaticMarkup(<SpielFlaeche stand={{ status: "beendet", spielart: "rps", du: "initiator", fertig: true, siegerId: "a", brett: { eigene: "rock", initiator: "rock", ziel: "scissors" } }} beef={b} zieh={nichts} bereit={nichts} userId="a" />);
    assert.match(sieg, /Du hast gewonnen/);
    assert.match(sieg, /Initiator: Stein · Ziel: Schere/);
    const un = renderToStaticMarkup(<SpielFlaeche stand={{ status: "beendet", spielart: "rps", du: "ziel", fertig: true, siegerId: null, brett: {} }} beef={b} zieh={nichts} bereit={nichts} />);
    assert.match(un, /Unentschieden/);
  });

  test("Trophäen: Badges, Zähne, Ketten, Umwandeln", () => {
    const h = renderToStaticMarkup(<TrophaeenSeite api={api} start={{ badges: [{ id: "1", art: "sieger", laeuftAb: "2031-01-02T00:00:00Z" }], zaehne: [{ id: "z", vonName: "Ben <B>" }], ketten: [{ id: "k" }] }} />);
    assert.match(h, /Sieger · bis/);
    assert.match(h, /1 Zähne · 1 Ketten/);
    assert.match(h, /Zahn von Ben &lt;B&gt;/);
    assert.match(h, /Zu einer Kette umwandeln/);
    const leer = renderToStaticMarkup(<TrophaeenSeite api={api} start={{ badges: [], zaehne: [], ketten: [] }} />);
    assert.match(leer, /Keine aktiven Badges/);
  });

  test("Admin-Freigabe: Liste mit Knöpfen, leer, lädt", () => {
    const h = renderToStaticMarkup(<FreigabeSeite api={api} start={[kurz({ status: "freigabe" })]} />);
    assert.match(h, /Freigeben/);
    assert.match(h, /aria-label="Anna &lt;A&gt; gegen Ben ablehnen"/);
    assert.match(renderToStaticMarkup(<FreigabeSeite api={api} start={[]} />), /Nichts zu prüfen/);
    assert.match(renderToStaticMarkup(<FreigabeSeite api={api} />), /aria-busy="true"/);
  });
});
