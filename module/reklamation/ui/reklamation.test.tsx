import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiFehler, type Api } from "@mylib/web";
import { admin, adminFehler, DetailSeite, ListeSeite, zuCent, type Detail, type Liste } from "./admin";
import { fehlerText, ladeFotoHoch, meldeBody, nehmeToken, ReklamationSeite, seiten, type Ansicht } from "./seiten";

const ID = "33333333-3333-4333-8333-333333333333";
const FALL = "44444444-4444-4444-8444-444444444444";
const TOKEN = `${ID}.20000.${"A".repeat(43)}`;

function fake(wert: unknown | ApiFehler) {
  const aufrufe: { pfad: string; a: any }[] = [];
  const api = (async (pfad: string, a?: unknown) => {
    aufrufe.push({ pfad, a });
    if (wert instanceof ApiFehler) throw wert;
    return wert;
  }) as unknown as Api;
  return { api, aufrufe };
}
const fehler = (status: number, details?: unknown) => new ApiFehler("konflikt", status, "x", details);

const ansicht = (o: Partial<Ansicht> = {}): Ansicht => ({
  bestellung: { id: ID, status: "bezahlt", gesamtCent: 4990, erstattetCent: 0, waehrung: "EUR" },
  fristBis: "2027-06-01T10:00:00.000Z",
  faelle: [],
  ...o,
});
const fall = (o: Record<string, unknown> = {}) => ({
  id: FALL, grund: "beschaedigt", status: "offen", beschreibung: "Die Tasse <b>kam</b> kaputt an", fotos: [{ id: "m1", varianten: { klein: "/medien/m1/klein", gross: "/medien/m1/gross" } }],
  erstellt: "2027-04-05T07:00:00.000Z", ergebnis: null, erstattetCent: null,
  nachrichten: [{ von: "team", text: "Wir prüfen das.", erstellt: "2027-04-06T07:00:00.000Z" }, { von: "kundin", text: "Danke", erstellt: "2027-04-07T07:00:00.000Z" }], ...o,
}) as Ansicht["faelle"][number];

describe("reklamation: Seite für die Kundin", () => {
  test("Token aus der Adresse: nur die Form mit Signaturlänge zählt", () => {
    assert.equal(nehmeToken(`?token=${TOKEN}&x=1`), TOKEN);
    for (const s of ["", "?token=kurz", `?token=${TOKEN}x`, `?x=${TOKEN}`, "?token=%3Cscript%3E"]) assert.equal(nehmeToken(s), null, s);
  });

  test("ohne Token Hinweis, beim Laden Platzhalter, kein Request beim Rendern", () => {
    const { api, aufrufe } = fake({});
    assert.match(renderToStaticMarkup(<ReklamationSeite params={{}} api={api} suche="" angemeldet={false} />), /unvollständig/);
    assert.match(renderToStaticMarkup(<ReklamationSeite params={{}} api={api} suche={`?token=${TOKEN}`} angemeldet={false} />), /aria-busy="true"/);
    assert.equal(aufrufe.length, 0);
  });

  test("Formular bei bezahlter Bestellung ohne offenen Fall: Gründe, Beschreibung, Hinweis zur Frist; Fotos nur angemeldet", () => {
    const { api } = fake({});
    const h = renderToStaticMarkup(<ReklamationSeite params={{}} api={api} start={ansicht()} suche={`?token=${TOKEN}`} angemeldet={false} />);
    assert.match(h, /Problem melden/);
    for (const g of ["Nicht erhalten", "Falscher Artikel", "Beschädigt", "Falsche Größe", "Sonstiges"]) assert.match(h, new RegExp(`>${g}<`));
    assert.match(h, /<textarea[^>]*minLength="10"/);
    assert.match(h, /gesetzlichen Rechte/);
    assert.match(h, /49,90/);
    assert.doesNotMatch(h, /type="file"/);
    assert.match(h, /nur mit Anmeldung/);
    const angemeldet = renderToStaticMarkup(<ReklamationSeite params={{}} api={api} start={ansicht()} suche={`?token=${TOKEN}`} angemeldet />);
    assert.match(angemeldet, /type="file"/);
  });

  test("kein Formular bei offenem Fall oder nicht bezahlter Bestellung; Verlauf, Status und Fotos sichtbar, Text escapt", () => {
    const { api } = fake({});
    const h = renderToStaticMarkup(<ReklamationSeite params={{}} api={api} start={ansicht({ faelle: [fall()] })} suche={`?token=${TOKEN}`} angemeldet={false} />);
    assert.doesNotMatch(h, /Absenden/);
    assert.match(h, />Offen</);
    assert.match(h, /Wir prüfen das\./);
    assert.match(h, /<strong>Team<\/strong>/);
    assert.match(h, /<strong>Du<\/strong>/);
    assert.match(h, /Deine Nachricht/);
    assert.match(h, /src="\/medien\/m1\/klein"/);
    assert.match(h, /Die Tasse &lt;b&gt;kam&lt;\/b&gt; kaputt an/);
    assert.doesNotMatch(h, /<b>/);
    const unbezahlt = renderToStaticMarkup(<ReklamationSeite params={{}} api={api} start={ansicht({ bestellung: { ...ansicht().bestellung, status: "offen" } })} suche={`?token=${TOKEN}`} angemeldet={false} />);
    assert.doesNotMatch(unbezahlt, /Problem melden/);
  });

  test("abgeschlossener Fall: Ergebnis und Erstattung, kein Antwortfeld, neues Formular möglich", () => {
    const h = renderToStaticMarkup(<ReklamationSeite params={{}} api={fake({}).api} start={ansicht({ faelle: [fall({ status: "abgeschlossen", ergebnis: "Ersatz verschickt", erstattetCent: 1500 })] })} suche={`?token=${TOKEN}`} angemeldet={false} />);
    assert.match(h, /Ergebnis: Ersatz verschickt/);
    assert.match(h, /15,00/);
    assert.doesNotMatch(h, /Deine Nachricht/);
    assert.match(h, /Problem melden/);
  });

  test("Fehlertexte nennen keine Interna", () => {
    assert.match(fehlerText(fehler(404)), /Link ist abgelaufen/);
    assert.match(fehlerText(fehler(409, { grund: "frist_abgelaufen" })), /Frist/);
    assert.match(fehlerText(fehler(409, { grund: "nicht_eingerichtet" })), /nicht freigeschaltet/);
    assert.match(fehlerText(fehler(409, { grund: "nicht_reklamierbar" })), /kann keine Reklamation/);
    assert.match(fehlerText(fehler(409, { grund: "schon_offen" })), /schon eine offene/);
    assert.match(fehlerText(fehler(400)), /prüfe deine Angaben/);
    assert.match(fehlerText(fehler(429)), /Zu viele/);
    assert.match(fehlerText(new Error("SELECT * FROM geheim")), /später noch einmal/);
    assert.doesNotMatch(fehlerText(new Error("SELECT * FROM geheim")), /SELECT/);
  });

  test("Body: Token, Grund, gekürzte Beschreibung, höchstens 5 Fotos; Foto-Upload ohne Server wirft", async () => {
    const b = meldeBody(TOKEN, { grund: "beschaedigt", beschreibung: "  kaputt angekommen  ", fotos: ["a", "b", "c", "d", "e", "f"] });
    assert.deepEqual(b, { token: TOKEN, grund: "beschaedigt", beschreibung: "kaputt angekommen", fotos: ["a", "b", "c", "d", "e"] });
    const alt = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ id: "m9" }), { status: 201 })) as typeof fetch;
    try { assert.equal(await ladeFotoHoch(new File(["x"], "a.png", { type: "image/png" })), "m9"); } finally { globalThis.fetch = alt; }
    globalThis.fetch = (async () => new Response("{}", { status: 403 })) as typeof fetch;
    try { await assert.rejects(ladeFotoHoch(new File(["x"], "a.png"))); } finally { globalThis.fetch = alt; }
  });

  test("Seite ist öffentlich unter /reklamation", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.oeffentlich]), [["/reklamation", true]]);
  });
});

describe("reklamation: Verwaltung", () => {
  const liste: Liste = {
    faelle: [{ id: FALL, bestellungId: ID, status: "offen", grund: "beschaedigt", erstellt: "2027-04-05T07:00:00.000Z", name: "Anna <b>", anzahlNachrichten: 2 }],
    weiter: "abc1234567",
  };
  const detail = (o: Partial<Detail> = {}): Detail => ({
    id: FALL, bestellungId: ID, status: "offen", grund: "beschaedigt", beschreibung: "Kaputt angekommen", name: "Anna <b>", email: "anna@example.at", waehrung: "EUR", fotos: [],
    erstellt: "2027-04-05T07:00:00.000Z", gesperrt: false, erstattungCent: null, erstattungNotiz: null, erstattetCent: null, ergebnis: null,
    nachrichten: [{ von: "team", text: "Offen für Nachfragen", intern: false, erstellt: "2027-04-06T07:00:00.000Z" }, { von: "team", text: "Lieferant fragen", intern: true, erstellt: "2027-04-06T08:00:00.000Z" }], ...o,
  });

  test("Liste: Zeilen mit Link, Statusfilter, Blättern; Name escapt; leer", () => {
    const h = renderToStaticMarkup(<ListeSeite params={{}} api={fake({}).api} start={liste} />);
    assert.match(h, new RegExp(`href="/admin/reklamation/${FALL}"`));
    assert.match(h, /Anna &lt;b&gt;/);
    assert.doesNotMatch(h, /<b>/);
    assert.match(h, />Weiter</);
    assert.match(h, /<option value="erstattung_angefordert">/);
    assert.match(h, /Beschädigt/);
    const leer = renderToStaticMarkup(<ListeSeite params={{}} api={fake({}).api} start={{ faelle: [], weiter: null }} />);
    assert.match(leer, /Keine Fälle/);
    assert.doesNotMatch(leer, />Weiter</);
  });

  test("Detail offen: Verlauf mit interner Notiz, Antwortfeld, Erstatten mit Hinweis, Abschließen; Name escapt", () => {
    const h = renderToStaticMarkup(<DetailSeite params={{ id: FALL }} api={fake({}).api} start={detail()} />);
    assert.match(h, /Lieferant fragen/);
    assert.match(h, /\(intern\)/);
    assert.match(h, /Nur intern/);
    assert.match(h, />Erstatten</);
    assert.match(h, /nicht übersteigen/);
    assert.match(h, /Abschließen/);
    assert.match(h, /anna@example\.at/);
    assert.match(h, /Anna &lt;b&gt;/);
    assert.doesNotMatch(h, /<b>/);
  });

  test("Detail: nach angeforderter Erstattung kein Erstatten-Formular, Betrag sichtbar; abgeschlossen ohne Formulare", () => {
    const h = renderToStaticMarkup(<DetailSeite params={{ id: FALL }} api={fake({}).api} start={detail({ status: "erstattung_angefordert", erstattungCent: 1500, erstattungNotiz: "Tasse" })} />);
    assert.match(h, /Erstattung angefordert/);
    assert.match(h, /15,00/);
    assert.doesNotMatch(h, /<h2>Erstatten<\/h2>/);
    assert.match(h, /Abschließen/);
    const zu = renderToStaticMarkup(<DetailSeite params={{ id: FALL }} api={fake({}).api} start={detail({ status: "abgeschlossen", ergebnis: "Erledigt", erstattetCent: 1500 })} />);
    assert.doesNotMatch(zu, /<form/);
    assert.match(zu, /Ergebnis: Erledigt/);
  });

  test("Beträge und Fehlertexte: Euro → Cent, Höchstbetrag aus der Antwort, 409 als Hinweis", () => {
    assert.equal(zuCent("15,5"), 1550);
    assert.equal(zuCent(" 12.34 "), 1234);
    assert.equal(zuCent("7"), 700);
    for (const s of ["", "0", "0,00", "-3", "1,234", "abc", "1e3"]) assert.equal(zuCent(s), null, s);
    assert.match(adminFehler(fehler(400, { hoechstens: 4000 })), /Höchstens .{1,3}40,00/);
    assert.match(adminFehler(fehler(409, { grund: "schon_erstattet" })), /schon eine Erstattung/);
    assert.match(adminFehler(fehler(409, { grund: "abgeschlossen" })), /abgeschlossen/);
    assert.match(adminFehler(new Error("kaputt")), /fehlgeschlagen/);
  });

  test("Admin-Seiten mit Recht, feste Pfade vor dem Parameter", () => {
    assert.deepEqual(admin.map((a) => [a.pfad, a.recht]), [["/admin/reklamation", "reklamation.bearbeiten"], ["/admin/reklamation/:id", "reklamation.bearbeiten"]]);
  });
});
