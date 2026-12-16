import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { admin, AuftraegeSeite, kategorieSetzen, nichtZuweisbar, qualifikationenAus, RegelnSeite, umhaengen, type Auftrag, type TeamDaten } from "./admin";
import { abschliessen, MeineSeite, seiten, zurueckgeben, type MeinAuftrag } from "./seiten";

const keinNetz = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
/** Merkt sich die Aufrufe und antwortet leer. */
function aufnahme() {
  const aufrufe: { pfad: string; opt: { methode?: string; body?: unknown } | undefined }[] = [];
  const api = (async (pfad: string, opt?: { methode?: string; body?: unknown }) => { aufrufe.push({ pfad, opt }); return {}; }) as unknown as Api;
  return { api, aufrufe };
}

const meine: MeinAuftrag[] = [
  { id: "a1", titel: "Sicherung <b>tauschen</b>", beschreibung: "Keller", kategorie: "elektro", von: null, bis: null, regel: "qualifikation", grund: "Qualifikation elektro: 1 von 3" },
];
const auftrag = (o: Partial<Auftrag>): Auftrag => ({ id: "x1", titel: "Dach", status: "zugewiesen", kategorie: "dach", verfahren: "modell", von: null, bis: null, erstellt: "2026-12-16T10:00:00Z",
  zuweisung: { person: "p1", name: "Anna", regel: "reihum", grund: "reihum (am längsten her): 1 von 3" }, ...o });
const team: TeamDaten = {
  personen: [{ person: "p1", name: "Anna", aktiv: true, qualifikationen: ["dach", "elektro"] }, { person: "p2", name: "Ben", aktiv: false, qualifikationen: [] }],
  reihenfolge: ["qualifikation", "verfuegbar", "wenigste_offene", "reihum"], anforderungen: { elektro: ["elektro", "pruefung"] },
};

describe("auftraege: Seiten", () => {
  test("Pfade und Rechte: Mitarbeitende bearbeiten, Verwaltung verwalten, Regeln regeln", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.recht]), [["/auftraege", "auftraege.bearbeiten"]]);
    assert.deepEqual(admin.map((s) => [s.pfad, s.titel, s.recht]), [
      ["/admin/auftraege", "Aufträge", "auftraege.verwalten"],
      ["/admin/auftraege/regeln", "Regeln", "auftraege.regeln"],
    ]);
  });

  test("Meine Aufträge: Grund der Zuweisung sichtbar, Text escaped, Zurückgeben und Abschließen vorhanden", () => {
    const h = renderToStaticMarkup(<MeineSeite api={keinNetz} start={meine} />);
    assert.match(h, /Qualifikation:<\/strong> Qualifikation elektro: 1 von 3/);
    assert.match(h, /Sicherung &lt;b&gt;tauschen&lt;\/b&gt;/);
    assert.doesNotMatch(h, /<b>tauschen/);
    assert.match(h, />Zurückgeben</);
    assert.match(h, />Abschließen</);
    assert.match(renderToStaticMarkup(<MeineSeite api={keinNetz} start={[]} />), /Keine offenen Aufträge/);
    assert.match(renderToStaticMarkup(<MeineSeite api={keinNetz} />), /aria-busy="true"/);
  });

  test("Zurückgeben schickt den Grund mit; ohne Grund geht nichts raus; Abschließen ohne Body", async () => {
    const { api, aufrufe } = aufnahme();
    await zurueckgeben(api, "a/1", "  Urlaub  ");
    assert.deepEqual(aufrufe, [{ pfad: "/api/auftraege/a%2F1/zurueckgeben", opt: { methode: "POST", body: { grund: "Urlaub" } } }]);
    await assert.rejects(zurueckgeben(api, "a1", "   "));
    assert.equal(aufrufe.length, 1);
    await abschliessen(api, "a1");
    assert.deepEqual(aufrufe[1], { pfad: "/api/auftraege/a1/abschliessen", opt: { methode: "POST" } });
  });

  test("Admin Aufträge: Begründung je Zuweisung, nicht zuweisbare markiert, Umhängen und Kategorie vorhanden", () => {
    const liste = { auftraege: [auftrag({}), auftrag({ id: "x2", titel: "Heizung", status: "offen", zuweisung: null }), auftrag({ id: "x3", titel: "Rätsel", status: "offen", kategorie: null, zuweisung: null })], weiter: null };
    const h = renderToStaticMarkup(<AuftraegeSeite api={keinNetz} start={liste} team={team.personen} />);
    assert.match(h, /<strong>Anna<\/strong> \(Reihum\): reihum \(am längsten her\): 1 von 3/);
    assert.match(h, /Niemand erfüllt alle Regeln/);
    assert.match(h, /Nicht eingestuft/);
    assert.equal((h.match(/auftraege-engpass/g) ?? []).length, 1);
    assert.match(h, />Umhängen</);
    assert.doesNotMatch(h, /Weitere laden/);
    assert.match(renderToStaticMarkup(<AuftraegeSeite api={keinNetz} start={{ auftraege: [], weiter: "2026-12-16T10:00:00.000000Z" }} />), /Weitere laden/);
    assert.equal(nichtZuweisbar(auftrag({ status: "offen" })), true);
    assert.equal(nichtZuweisbar(auftrag({ status: "offen", kategorie: null })), false);
  });

  test("Admin: keine Zahlen, Rangfolge oder Vergleich je Person", () => {
    const h = renderToStaticMarkup(<AuftraegeSeite api={keinNetz} start={{ auftraege: [auftrag({})], weiter: null }} team={team.personen} />)
      + renderToStaticMarkup(<RegelnSeite api={keinNetz} start={team} />);
    assert.doesNotMatch(h, /Rang|Quote|Statistik|Leistung|Ø|Durchschnitt/);
  });

  test("Umhängen schickt Person und Grund mit; Kategorie wird getrimmt; Qualifikationen aus Text", async () => {
    const { api, aufrufe } = aufnahme();
    await umhaengen(api, "x1", "p2", " Kennt den Kunden ");
    await kategorieSetzen(api, "x1", " dach ");
    assert.deepEqual(aufrufe, [
      { pfad: "/api/auftraege/x1/umhaengen", opt: { methode: "POST", body: { person: "p2", grund: "Kennt den Kunden" } } },
      { pfad: "/api/auftraege/x1/kategorie", opt: { methode: "PUT", body: { kategorie: "dach" } } },
    ]);
    assert.deepEqual(qualifikationenAus("dach, elektro  dach\npruefung"), ["dach", "elektro", "pruefung"]);
  });

  test("Regeln: Team, Reihenfolge und Anforderungen lesbar; Hinweis auf die Einstellungen; ohne Anforderungen ein Hinweis", () => {
    const h = renderToStaticMarkup(<RegelnSeite api={keinNetz} start={team} />);
    assert.match(h, /Qualifikation → Verfügbarkeit → Wenigste offene Aufträge → Reihum/);
    assert.match(h, /<strong>elektro<\/strong>: elektro, pruefung/);
    assert.match(h, /<td>Anna<\/td><td>dach, elektro<\/td><td>ja<\/td>/);
    assert.match(h, /<td>Ben<\/td><td>–<\/td><td>nein<\/td>/);
    assert.match(h, /href="\/admin\/kernel\/einstellungen"/);
    assert.match(renderToStaticMarkup(<RegelnSeite api={keinNetz} start={{ ...team, anforderungen: {} }} />), /Keine Anforderungen/);
    assert.match(renderToStaticMarkup(<RegelnSeite api={keinNetz} />), /aria-busy="true"/);
  });
});
