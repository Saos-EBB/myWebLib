import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { RouterProvider, SpaRouter, type Api, type Umgebung } from "@mylib/web";
import { nachEvent, NeuigkeitenSeite, seiten, textFuer, titelMitZaehler, zielFuer, type Benachrichtigung, type Liste } from "./seiten";

const umgebung: Umgebung = {
  location: { pathname: "/benachrichtigungen", search: "", hash: "", origin: "https://mandant.test", assign: () => {} },
  history: { pushState: () => {}, replaceState: () => {} },
  addEventListener: () => {}, removeEventListener: () => {},
};
const router = new SpaRouter([], umgebung);
const render = (el: ReactElement) => renderToStaticMarkup(<RouterProvider router={router}>{el}</RouterProvider>);
const keinApi = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const b = (id: string, typ: string, bezug: string, gelesen: string | null = null): Benachrichtigung =>
  ({ id, typ, bezug, daten: {}, erstellt: "2026-12-16T10:00:00Z", aktualisiert: "2026-12-16T10:00:00Z", gelesen });

describe("benachrichtigungen: Seite", () => {
  test("Seite nur angemeldet", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.angemeldet]), [["/benachrichtigungen", true]]);
  });

  test("Ziel je Typ; unbekannter Typ ohne Link", () => {
    assert.equal(zielFuer(b("1", "chat.nachricht_gesendet", "u1")), "/chat/u1");
    assert.equal(zielFuer(b("1", "board.antwort", "p1")), "/board/p1");
    assert.equal(zielFuer(b("1", "matching.treffer", "t1")), "/matching/treffer");
    assert.equal(zielFuer(b("1", "support.antwort", "k1")), "/support/tickets/k1");
    assert.equal(zielFuer(b("1", "irgendwas.neu", "x")), null);
    assert.equal(zielFuer(b("1", "chat.nachricht_gesendet", "a/b")), "/chat/a%2Fb");
    assert.equal(textFuer("irgendwas.neu"), "Neuigkeit");
  });

  test("Liste: Links, neu-Markierung, Zähler im Titel, „Alle gelesen“ nur mit Ungelesenen", () => {
    const l: Liste = { ungelesen: 2, benachrichtigungen: [b("1", "chat.nachricht_gesendet", "u1"), b("2", "x.y", "z"), b("3", "board.antwort", "p1", "2026-12-16T12:00:00Z")] };
    const h = render(<NeuigkeitenSeite api={keinApi} start={l} echtzeit={null} />);
    assert.match(h, /<h1>\(2\) Neuigkeiten<\/h1>/);
    assert.match(h, /href="\/chat\/u1"/);
    assert.match(h, /href="\/board\/p1"/);
    assert.match(h, /Alle gelesen/);
    assert.equal((h.match(/ · neu/g) ?? []).length, 2);
    assert.match(render(<NeuigkeitenSeite api={keinApi} start={{ ungelesen: 0, benachrichtigungen: [] }} echtzeit={null} />), /Noch nichts Neues/);
    assert.doesNotMatch(render(<NeuigkeitenSeite api={keinApi} start={{ ungelesen: 0, benachrichtigungen: [] }} echtzeit={null} />), /Alle gelesen/);
    assert.equal(titelMitZaehler(0), "Neuigkeiten");
  });

  test("Live-Event erhöht den Zähler und ersetzt zusammengeführte Zeilen; gelesen-Event setzt den Zähler", () => {
    const alt: Liste = { ungelesen: 1, benachrichtigungen: [b("1", "chat.nachricht_gesendet", "u1")] };
    const neu = nachEvent(alt, "benachrichtigungen.neu", { benachrichtigung: b("2", "board.antwort", "p1"), ungelesen: 2 });
    assert.equal(neu.ungelesen, 2);
    assert.deepEqual(neu.benachrichtigungen.map((x) => x.id), ["2", "1"]);
    const zusammen = nachEvent(neu, "benachrichtigungen.neu", { benachrichtigung: b("1", "chat.nachricht_gesendet", "u1"), ungelesen: 2 });
    assert.deepEqual(zusammen.benachrichtigungen.map((x) => x.id), ["1", "2"]);
    const gelesen = nachEvent(neu, "benachrichtigungen.gelesen", { ungelesen: 0 });
    assert.equal(gelesen.ungelesen, 0);
    assert.ok(gelesen.benachrichtigungen.every((x) => x.gelesen));
    assert.equal(nachEvent(alt, "anderes.event", { ungelesen: 9 }), alt);
    assert.equal(nachEvent(alt, "benachrichtigungen.neu", "kaputt"), alt);
  });
});
