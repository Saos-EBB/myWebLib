import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiFehler, type Api } from "@mylib/web";
import { AboBereich, Agenda, feldFehler, formularZuBody, gruppiereNachTag, KalenderSeite, LEER, naechster, seiten, TerminSeite, terminZuForm, type Termin } from "./seiten";

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const WIEN = "Europe/Vienna";
const t = (id: string, titel: string, beginn: string, ende: string, extra: Partial<Termin> = {}): Termin =>
  ({ id, titel, ort: "", beschreibung: "", teilnehmer: [], erinnerungen: [{ minuten: 30 }], beginn, ende, ...extra });
const termine = [
  t("a", "Zahnarzt <b>", "2027-02-01T08:00:00.000Z", "2027-02-01T09:00:00.000Z", { ort: "Wien" }),
  t("b", "Spät", "2027-02-01T23:30:00.000Z", "2027-02-02T00:30:00.000Z"),
  t("c", "Mittag", "2027-02-03T11:00:00.000Z", "2027-02-03T12:00:00.000Z"),
];

describe("kalender: Seiten", () => {
  test("Pfade unter /kalender, alle mit Recht kalender.verwalten", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.recht]), [
      ["/kalender", "kalender.verwalten"], ["/kalender/neu", "kalender.verwalten"], ["/kalender/termin/:id", "kalender.verwalten"],
    ]);
  });

  test("Gruppierung nach Tag in der Mandanten-Zeitzone (23:30 UTC ist in Wien der nächste Tag)", () => {
    assert.deepEqual(gruppiereNachTag(termine, WIEN).map((g) => [g.tag, g.termine.map((x) => x.id)]), [["2027-02-01", ["a"]], ["2027-02-02", ["b"]], ["2027-02-03", ["c"]]]);
    assert.deepEqual(gruppiereNachTag(termine, "UTC").map((g) => g.tag), ["2027-02-01", "2027-02-03"]);
  });

  test("Monatsliste mit Startdaten: Zeiten in Wien, Titel escaped, Link zum Termin", () => {
    const h = renderToStaticMarkup(<KalenderSeite api={api} start={{ termine, zeitzone: WIEN, abo: { aktiv: false, erstellt: null } }} monat={{ jahr: 2027, monat: 2 }} />);
    assert.match(h, /Februar 2027/);
    assert.match(h, /09:00–10:00/);
    assert.match(h, /href="\/kalender\/termin\/a">Zahnarzt &lt;b&gt;<\/a>/);
    assert.match(h, /Wien/);
    assert.match(h, /href="\/kalender\/neu"/);
    assert.match(h, /Link erzeugen/);
  });

  test("leere Liste, Laden, Monatswechsel über Jahresgrenze", () => {
    assert.match(renderToStaticMarkup(<Agenda termine={[]} zeitzone={WIEN} />), /Keine Termine/);
    assert.match(renderToStaticMarkup(<KalenderSeite api={api} />), /aria-busy="true"/);
    assert.deepEqual(naechster({ jahr: 2027, monat: 12 }, 1), { jahr: 2028, monat: 1 });
    assert.deepEqual(naechster({ jahr: 2027, monat: 1 }, -1), { jahr: 2026, monat: 12 });
  });

  test("Abo-Link nur direkt nach dem Erzeugen sichtbar", () => {
    const nein = () => {};
    const mit = renderToStaticMarkup(<AboBereich abo={{ aktiv: true, erstellt: "2027-01-01T00:00:00Z" }} link="https://x.example/api/kalender/ics/TOKEN" onErzeugen={nein} onWiderrufen={nein} />);
    assert.match(mit, /value="https:\/\/x\.example\/api\/kalender\/ics\/TOKEN"/);
    assert.match(mit, /Link widerrufen/);
    const spaeter = renderToStaticMarkup(<AboBereich abo={{ aktiv: true, erstellt: "2027-01-01T00:00:00Z" }} link={null} onErzeugen={nein} onWiderrufen={nein} />);
    assert.doesNotMatch(spaeter, /TOKEN|value=/);
    assert.match(spaeter, /Ein Link ist aktiv/);
    assert.match(spaeter, /Neuen Link erzeugen/);
    const keiner = renderToStaticMarkup(<AboBereich abo={{ aktiv: false, erstellt: null }} link={null} onErzeugen={nein} onWiderrufen={nein} />);
    assert.doesNotMatch(keiner, /widerrufen|Ein Link ist aktiv/);
  });
});

describe("kalender: Termin-Formular", () => {
  const w = { ...LEER, titel: " Treffen ", beginn: "2027-07-15T10:00", ende: "2027-07-15T11:00", teilnehmer: "Anna\n\n Bert " };

  test("sendet ISO mit Offset der Mandanten-Zeitzone", () => {
    assert.deepEqual(formularZuBody(w, WIEN), { body: { titel: "Treffen", beginn: "2027-07-15T10:00:00+02:00", ende: "2027-07-15T11:00:00+02:00", ort: "", beschreibung: "", teilnehmer: ["Anna", "Bert"] } });
    const winter = formularZuBody({ ...w, beginn: "2027-01-15T10:00", ende: "2027-01-15T11:00" }, WIEN);
    assert.ok("body" in winter && winter.body.beginn === "2027-01-15T10:00:00+01:00");
  });

  test("Erinnerungen: Standard = Feld fehlt, keine = [], eigene = Minuten", () => {
    assert.ok(!("erinnerungen" in (formularZuBody(w, WIEN) as { body: object }).body));
    assert.deepEqual((formularZuBody({ ...w, erinnerung: "keine" }, WIEN) as { body: { erinnerungen: unknown } }).body.erinnerungen, []);
    assert.deepEqual((formularZuBody({ ...w, erinnerung: "eigene", eigene: "10, 1440" }, WIEN) as { body: { erinnerungen: unknown } }).body.erinnerungen, [{ minuten: 10 }, { minuten: 1440 }]);
    for (const e of ["", "abc", "-5", "1441", "1,2,3,4,5,6"]) assert.ok("fehler" in formularZuBody({ ...w, erinnerung: "eigene", eigene: e }, WIEN), e);
  });

  test("Feldfehler vor dem Senden: Lücke bei der Umstellung, Ende vor Beginn, Titel leer", () => {
    const luecke = formularZuBody({ ...w, beginn: "2027-03-28T02:30", ende: "2027-03-28T03:30" }, WIEN) as { fehler: Record<string, string> };
    assert.match(luecke.fehler.beginn!, /gibt es an diesem Tag nicht/);
    const rueck = formularZuBody({ ...w, ende: "2027-07-15T09:00" }, WIEN) as { fehler: Record<string, string> };
    assert.deepEqual(Object.keys(rueck.fehler), ["ende"]);
    assert.deepEqual(Object.keys((formularZuBody({ ...LEER, beginn: w.beginn, ende: w.ende }, WIEN) as { fehler: object }).fehler), ["titel"]);
  });

  test("Termin → Formular: Wanduhr in Wien, Erinnerungsart erkannt", () => {
    const f = terminZuForm(t("a", "X", "2027-07-15T08:00:00.000Z", "2027-07-15T09:30:00.000Z", { erinnerungen: [] }), WIEN);
    assert.deepEqual([f.beginn, f.ende, f.erinnerung], ["2027-07-15T10:00", "2027-07-15T11:30", "keine"]);
    assert.equal(terminZuForm(t("a", "X", "2027-07-15T08:00:00.000Z", "2027-07-15T09:00:00.000Z"), WIEN, [{ minuten: 30 }]).erinnerung, "standard");
    const e = terminZuForm(t("a", "X", "2027-07-15T08:00:00.000Z", "2027-07-15T09:00:00.000Z", { erinnerungen: [{ tage: 1 }] }), WIEN, [{ minuten: 30 }]);
    assert.deepEqual([e.erinnerung, e.eigene], ["eigene", "1440"]);
  });

  test("Feldfehler aus der 400-Antwort (details[].pfad) landen am Feld", () => {
    const e = new ApiFehler("ungueltig", 400, "Eingabe ungültig", [{ pfad: "ende", nachricht: "ende liegt vor beginn" }, { pfad: "erinnerungen.0.minuten", nachricht: "zu groß" }]);
    assert.deepEqual(feldFehler(e), { felder: { ende: "ende liegt vor beginn", eigene: "zu groß" }, allgemein: "" });
    const fremd = feldFehler(new ApiFehler("ungueltig", 400, "Eingabe ungültig", [{ pfad: "unbekannt", nachricht: "x" }]));
    assert.equal(fremd.allgemein, "Eingabe ungültig");
    assert.equal(feldFehler(new Error("x")).allgemein, "Speichern fehlgeschlagen");
  });

  test("Seite: Fehler am Feld sichtbar, Löschen nur bei bestehendem Termin, Dialog vorhanden", () => {
    const start = { zeitzone: WIEN, termin: t("a", "Alt", "2027-07-15T08:00:00.000Z", "2027-07-15T09:00:00.000Z") };
    const h = renderToStaticMarkup(<TerminSeite params={{ id: "a" }} api={api} start={start} />);
    assert.match(h, /value="Alt"/);
    assert.match(h, /type="datetime-local"[^>]*value="2027-07-15T10:00"|value="2027-07-15T10:00"[^>]*type="datetime-local"/);
    assert.match(h, />Löschen</);
    assert.match(h, /Termin löschen\?/);
    const neu = renderToStaticMarkup(<TerminSeite api={api} neu start={{ zeitzone: WIEN, termin: null }} />);
    assert.match(neu, /Neuer Termin/);
    assert.doesNotMatch(neu, />Löschen</);
    assert.match(renderToStaticMarkup(<TerminSeite params={{ id: "a" }} api={api} />), /aria-busy="true"/);
  });
});
