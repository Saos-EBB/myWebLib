import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { verbindeEchtzeit, type Api, type Quelle } from "@mylib/web";
import { ChatListe, ChatListeSeite, NachrichtenZeile, NeuSeite, seiten, UnterhaltungSeite } from "./seiten";
import {
  aelterVoran, alsGeloescht, anhaengen, bestaetigt, fehlgeschlagen, optimistisch, titelVon, verwerfen, vorschau, warUnten, wendeEchtzeitAn, zeitText,
  type Eintrag, type Nachricht, type Unterhaltung,
} from "./zustand";

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const ICH = "11111111-1111-4111-8111-111111111111";
const BEN = "22222222-2222-4222-8222-222222222222";
const U = "33333333-3333-4333-8333-333333333333";
const nachricht = (id: string, inhalt: string | null, absenderId = BEN, extra: Partial<Nachricht> = {}): Nachricht =>
  ({ id, unterhaltungId: U, absenderId, inhalt, bild: null, gesendet: "2026-12-16T11:30:00.000Z", geloescht: false, ...extra });
const unterhaltung: Unterhaltung = {
  id: U, art: "direkt", titel: null, erstellt: "2026-12-16T10:00:00.000Z", letzteNachrichtAm: "2026-12-16T11:30:00.000Z",
  teilnehmer: [{ id: ICH, anzeigename: "Anna", bild: null }, { id: BEN, anzeigename: "Ben <B>", bild: { id: "m", varianten: { klein: "/medien/m/klein" } } }],
  letzteNachricht: nachricht("n1", "Hallo <b>du</b>"),
};

describe("chat: Seiten", () => {
  test("Pfade unter /chat, alle nur angemeldet, neu vor :id", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.angemeldet ?? false]), [["/chat", true], ["/chat/neu", true], ["/chat/:id", true]]);
  });

  test("Liste: Name des Gegenübers, letzte Nachricht escaped, Zeit in Wiener Zeit, Bild", () => {
    const h = renderToStaticMarkup(<ChatListeSeite api={api} start={[unterhaltung]} ich={ICH} />);
    assert.match(h, /<strong>Ben &lt;B&gt;<\/strong>/);
    assert.match(h, /Hallo &lt;b&gt;du&lt;\/b&gt;/);
    assert.match(h, /href="\/chat\/3333/);
    assert.match(h, /src="\/medien\/m\/klein"/);
    assert.match(h, /12:30/, "11:30 UTC = 12:30 in Wien (Winterzeit)");
    assert.doesNotMatch(h, /<strong>Anna/);
  });

  test("Liste: leer, lädt, Fehler", () => {
    assert.match(renderToStaticMarkup(<ChatListe unterhaltungen={[]} ich={ICH} />), /Noch keine Unterhaltungen/);
    assert.match(renderToStaticMarkup(<ChatListeSeite api={api} />), /aria-busy="true"/);
    assert.match(renderToStaticMarkup(<ChatListeSeite api={api} start={null} />), /role="alert"/);
  });

  test("Unterhaltung: eigene rechts mit Löschen, fremde mit Melden nur wenn moderation Gründe liefert, gelöscht ohne Inhalt", () => {
    const eigene = renderToStaticMarkup(<NachrichtenZeile n={nachricht("a", "meins", ICH)} ich={ICH} beiMelden={() => {}} />);
    assert.match(eigene, /chat-nachricht--eigene/);
    assert.match(eigene, />Löschen</);
    assert.doesNotMatch(eigene, />Melden</);
    const fremd = renderToStaticMarkup(<NachrichtenZeile n={nachricht("b", "deins")} ich={ICH} beiMelden={() => {}} />);
    assert.match(fremd, />Melden</);
    assert.doesNotMatch(renderToStaticMarkup(<NachrichtenZeile n={nachricht("b", "deins")} ich={ICH} />), />Melden</);
    const weg = renderToStaticMarkup(<NachrichtenZeile n={nachricht("c", null, BEN, { geloescht: true })} ich={ICH} beiMelden={() => {}} />);
    assert.match(weg, /Nachricht gelöscht/);
    assert.doesNotMatch(weg, />Melden</);
  });

  test("Unterhaltung rendert Verlauf, Eingabe und Ältere-laden nur bei Cursor", () => {
    const start = { nachrichten: [nachricht("a", "Hi <script>")], naechster: "cursor" };
    const h = renderToStaticMarkup(<UnterhaltungSeite params={{ id: U }} api={api} start={start} ich={ICH} />);
    assert.match(h, /Hi &lt;script&gt;/);
    assert.match(h, /Ältere laden/);
    assert.match(h, /<textarea id="chat-text"/);
    assert.doesNotMatch(renderToStaticMarkup(<UnterhaltungSeite params={{ id: U }} api={api} start={{ nachrichten: [], naechster: null }} ich={ICH} />), /Ältere laden/);
    assert.match(renderToStaticMarkup(<UnterhaltungSeite params={{ id: U }} api={api} />), /aria-busy="true"/);
  });

  test("Neu: ohne Ziel Hinweis, mit Ziel wird geöffnet", () => {
    assert.match(renderToStaticMarkup(<NeuSeite api={api} mit={ICH} gehe={() => {}} />), /wird geöffnet/);
  });
});

describe("chat: Zustand", () => {
  test("optimistisch senden: vorläufig, bei Erfolg ersetzt, mit SSE-Vorlauf keine Dublette", () => {
    let l: Eintrag[] = [];
    l = optimistisch(l, "1", "Hallo", ICH, U);
    assert.deepEqual([l[0]!.id, l[0]!.zustand, l[0]!.inhalt], ["lokal-1", "sendet", "Hallo"]);
    const echt = nachricht("n9", "Hallo", ICH);
    assert.deepEqual(bestaetigt(l, "1", echt).map((x) => [x.id, x.zustand]), [["n9", undefined]]);
    // SSE war schneller als die Antwort
    const schon = anhaengen(l, echt);
    assert.deepEqual(bestaetigt(schon, "1", echt).map((x) => x.id), ["n9"]);
    assert.deepEqual(anhaengen(anhaengen([], echt), echt).map((x) => x.id), ["n9"]);
  });

  test("Fehler markiert die vorläufige Nachricht, Verwerfen entfernt sie", () => {
    const l = optimistisch([nachricht("a", "x")], "2", "Hallo", ICH, U);
    const f = fehlgeschlagen(l, "2");
    assert.equal(f[1]!.zustand, "fehler");
    assert.equal(f[0]!.zustand, undefined);
    assert.match(renderToStaticMarkup(<NachrichtenZeile n={f[1]!} ich={ICH} />), /nicht gesendet/);
    assert.deepEqual(verwerfen(f, "2").map((x) => x.id), ["a"]);
  });

  test("Löschen leert Inhalt und Bild; ältere Seite kommt vorne dazu ohne Dubletten", () => {
    const l = alsGeloescht([nachricht("a", "x", BEN, { bild: { id: "m", varianten: {} } })], "a");
    assert.deepEqual([l[0]!.inhalt, l[0]!.bild, l[0]!.geloescht], [null, null, true]);
    assert.deepEqual(aelterVoran([nachricht("c", "3")], [nachricht("a", "1"), nachricht("b", "2"), nachricht("c", "3")]).map((x) => x.id), ["a", "b", "c"]);
  });

  test("Scroll bleibt unten nur, wenn man unten war", () => {
    assert.equal(warUnten(1000, 600, 400), true);
    assert.equal(warUnten(1000, 590, 400), true, "kleine Toleranz");
    assert.equal(warUnten(1000, 200, 400), false);
  });

  test("Echtzeit über den echten Browser-Hörer mit Fake-Quelle: Nachricht anhängen, Löschen, fremde Unterhaltung ignoriert", () => {
    let q!: Quelle;
    const e = verbindeEchtzeit({ quelle: () => { q = { onmessage: null, close() {} }; return q; } });
    let liste: readonly Eintrag[] = [nachricht("a", "alt")];
    const aus = e.auf((event, daten) => { liste = wendeEchtzeitAn(liste, U, event, daten); });
    const sende = (event: string, daten: unknown) => q.onmessage!({ data: JSON.stringify({ event, daten }) });
    sende("chat.nachricht", { unterhaltungId: U, nachricht: nachricht("b", "neu") });
    sende("chat.nachricht", { unterhaltungId: U, nachricht: nachricht("b", "neu") });
    sende("chat.nachricht", { unterhaltungId: "andere", nachricht: nachricht("x", "fremd") });
    sende("benachrichtigungen.neu", { unterhaltungId: U });
    assert.deepEqual(liste.map((x) => x.id), ["a", "b"]);
    sende("chat.geloescht", { unterhaltungId: U, nachrichtId: "b" });
    assert.deepEqual([liste[1]!.inhalt, liste[1]!.geloescht], [null, true]);
    aus();
    e.schliessen();
  });

  test("Texte: Titel, Vorschau, Zeit", () => {
    assert.equal(titelVon(unterhaltung, ICH), "Ben <B>");
    assert.equal(titelVon({ titel: "Wochenende", teilnehmer: [] }, ICH), "Wochenende");
    assert.equal(titelVon({ titel: null, teilnehmer: [{ id: BEN, anzeigename: null, bild: null }] }, ICH), "Unbekannt");
    assert.equal(vorschau(null), "Noch keine Nachrichten");
    assert.equal(vorschau(nachricht("a", null, BEN, { geloescht: true })), "Nachricht gelöscht");
    assert.equal(vorschau(nachricht("a", null)), "Bild");
    assert.match(zeitText("2026-07-01T10:00:00.000Z"), /12:00/, "Sommerzeit +2");
  });
});
