import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { BetreuungSeite, OrgSeite, OrgsSeite, seiten, type Betreuung, type OrgDetail } from "./seiten";

const api = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const bet = (id: string, extra: Partial<Betreuung> = {}): Betreuung => ({
  id, betreuerId: "b1", betreuerName: "Anna <A>", betreutId: "b2", betreutName: null, orgId: null, angenommen: null, ablauf: null, erstellt: "2026-01-01T00:00:00Z", ...extra,
});
const detail = (rolle: "admin" | "mitglied", care = false): OrgDetail => ({
  id: "o1", name: "Verein <1>", beschreibung: "Für alle", rolle,
  mitglieder: [{ nutzerId: "u1", anzeigename: "Anna <A>", rolle: "admin", seit: "2026-01-01T00:00:00Z" }, { nutzerId: "u2", anzeigename: null, rolle: "mitglied", seit: "2026-01-02T00:00:00Z" }],
  ...(care ? { betreuungen: [bet("x1")] } : {}),
});

describe("orgs: Seiten", () => {
  test("Pfade: alle angemeldet, Betreuung vor :id", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.angemeldet ?? false]), [["/orgs", true], ["/orgs/betreuung", true], ["/orgs/:id", true]]);
  });

  test("Liste: Namen escaped, Formular nur mit Recht", () => {
    const orgs = [{ id: "o1", name: "Verein <1>", beschreibung: null, rolle: "admin" as const, mitglieder: 3 }];
    const mit = renderToStaticMarkup(<OrgsSeite api={api} start={{ orgs, darfAnlegen: true }} />);
    assert.match(mit, /Verein &lt;1&gt;/);
    assert.match(mit, /href="\/orgs\/o1"/);
    assert.match(mit, /Organisation anlegen/);
    const ohne = renderToStaticMarkup(<OrgsSeite api={api} start={{ orgs, darfAnlegen: false }} />);
    assert.doesNotMatch(ohne, /Organisation anlegen/);
    assert.match(renderToStaticMarkup(<OrgsSeite api={api} start={{ orgs: [], darfAnlegen: false }} />), /noch in keiner Organisation/);
    assert.match(renderToStaticMarkup(<OrgsSeite api={api} />), /aria-busy="true"/);
  });

  test("Org-Seite: Mitglieder mit Namen oder Platzhalter, Verwaltung nur für Admin", () => {
    const admin = renderToStaticMarkup(<OrgSeite params={{ id: "o1" }} api={api} start={detail("admin")} />);
    assert.match(admin, /<h1>Verein &lt;1&gt;<\/h1>/);
    assert.match(admin, /Anna &lt;A&gt;/);
    assert.match(admin, /Mitglied hinzufügen/);
    assert.match(admin, /Entfernen/);
    assert.doesNotMatch(admin, /Betreuungen/);
    const mitglied = renderToStaticMarkup(<OrgSeite params={{ id: "o1" }} api={api} start={detail("mitglied")} />);
    assert.doesNotMatch(mitglied, /Mitglied hinzufügen|Entfernen/);
    assert.match(renderToStaticMarkup(<OrgSeite params={{ id: "o1" }} api={api} start={detail("mitglied", true)} />), /Betreuungen/);
    assert.match(renderToStaticMarkup(<OrgSeite params={{ id: "o1" }} api={api} start={null} />), /nicht gefunden/);
  });

  test("Betreuung: eigene Listen mit Aktionen, Einladen, ohne care Hinweis", () => {
    const start = { alsBetreuer: [bet("a", { angenommen: "2026-01-02T00:00:00Z" })], alsBetreut: [bet("b")] };
    const h = renderToStaticMarkup(<BetreuungSeite api={api} start={start} />);
    assert.match(h, /Anna &lt;A&gt;/);
    assert.match(h, /Annehmen/, "offene Anfrage an mich");
    assert.equal((h.match(/Annehmen/g) ?? []).length, 1, "nur bei offener Betreuung als Betreute");
    assert.match(h, /Beenden/);
    assert.match(h, /Betreuung anbieten/);
    assert.match(renderToStaticMarkup(<BetreuungSeite api={api} start={null} />), /nicht aktiviert/);
  });
});
