import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { DeckSeite, TrefferSeite, ortSetzen, seiten, swipen, type Deck, type TrefferEintrag } from "./seiten";

const kein = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const deck: Deck = {
  ortId: null,
  karten: [
    { id: "a", anzeigename: "Anna <A>", bildMedienId: "11111111-1111-4111-8111-111111111111", entfernung: "<10" },
    { id: "b", anzeigename: "Ben", bildMedienId: null, entfernung: null },
  ],
};
const treffer: TrefferEintrag[] = [{ id: "t", mitId: "m1", anzeigename: "Mia", bildMedienId: null, erstellt: "2026-12-16T10:00:00Z" }];

describe("matching: Seiten", () => {
  test("Pfade: beide nur angemeldet", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.angemeldet ?? false]), [["/matching", true], ["/matching/treffer", true]]);
  });

  test("Deck: Karte mit Name (escaped), Stufe, Knöpfe; Karte ohne Stufe zeigt keine", () => {
    const h = renderToStaticMarkup(<DeckSeite params={{}} api={kein} start={deck} orteAktiv={false} />);
    assert.match(h, /Anna &lt;A&gt;/);
    assert.match(h, /&lt;10 km/);
    assert.match(h, /Gefällt mir/);
    assert.match(h, /Weiter/);
    assert.match(h, /href="\/profil\/a"/);
    assert.equal((h.match(/matching-karte"/g) ?? []).length, 1, "nur die oberste Karte");
  });

  test("leeres Deck und Lädt-Zustand", () => {
    assert.match(renderToStaticMarkup(<DeckSeite params={{}} api={kein} start={{ ortId: null, karten: [] }} orteAktiv={false} />), /Keine weiteren Profile/);
    assert.match(renderToStaticMarkup(<DeckSeite params={{}} api={kein} />), /aria-busy="true"/);
  });

  test("Ortsfeld nur mit orte", () => {
    assert.doesNotMatch(renderToStaticMarkup(<DeckSeite params={{}} api={kein} start={deck} orteAktiv={false} />), /Ort suchen/);
    assert.match(renderToStaticMarkup(<DeckSeite params={{}} api={kein} start={deck} orteAktiv />), /Ort suchen/);
  });

  test("Trefferliste: Name, Link aufs Profil, leer", () => {
    const h = renderToStaticMarkup(<TrefferSeite params={{}} api={kein} start={treffer} />);
    assert.match(h, /Mia/);
    assert.match(h, /href="\/profil\/m1"/);
    assert.match(renderToStaticMarkup(<TrefferSeite params={{}} api={kein} start={[]} />), /Noch keine Treffer/);
  });

  test("Gefällt mir ruft POST /api/matching/swipe; Treffer-Antwort wird weitergereicht", async () => {
    const aufrufe: unknown[] = [];
    const api = (async (pfad: string, a: unknown) => { aufrufe.push([pfad, a]); return { treffer: true, trefferId: "t" }; }) as unknown as Api;
    const r = await swipen(api, "a", "like");
    assert.deepEqual(r, { treffer: true, trefferId: "t" });
    assert.deepEqual(aufrufe, [["/api/matching/swipe", { methode: "POST", body: { zielId: "a", aktion: "like" } }]]);
  });

  test("Ort setzen ruft PUT /api/matching/ort", async () => {
    const aufrufe: unknown[] = [];
    const api = (async (pfad: string, a: unknown) => { aufrufe.push([pfad, a]); }) as unknown as Api;
    await ortSetzen(api, 7);
    assert.deepEqual(aufrufe, [["/api/matching/ort", { methode: "PUT", body: { ortId: 7 } }]]);
  });
});
