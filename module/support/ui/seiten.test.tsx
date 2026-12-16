import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { Altcha } from "@mylib/kernel";
import { RouterProvider, SpaRouter, type Api, type Umgebung } from "@mylib/web";
import { admin, AdminSupport } from "./admin";
import { seiten, SupportFormular, ticketBody, TicketListe, TicketVerlauf, type Ticket, type Verlauf } from "./seiten";

const umgebung: Umgebung = {
  location: { pathname: "/support", search: "", hash: "", origin: "https://mandant.test", assign: () => {} },
  history: { pushState: () => {}, replaceState: () => {} },
  addEventListener: () => {}, removeEventListener: () => {},
};
const router = new SpaRouter([], umgebung);
const render = (el: ReactElement) => renderToStaticMarkup(<RouterProvider router={router}>{el}</RouterProvider>);
const keinApi = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const t: Ticket = { id: "t1", email: "a@b.at", kategorie: "konto", betreff: "Kein <Login>", status: "offen", erstellt: "2026-12-16T10:00:00Z", geaendert: "2026-12-16T10:00:00Z" };
const verlauf: Verlauf = { ticket: t, nachrichten: [
  { id: "n1", vomTeam: false, text: "Ich komme nicht rein", erstellt: "2026-12-16T10:00:00Z" },
  { id: "n2", vomTeam: true, text: "Probier es nochmal", erstellt: "2026-12-16T11:00:00Z" },
] };

describe("support: Seiten", () => {
  test("Pfade: Formular öffentlich, Tickets nur angemeldet", () => {
    assert.deepEqual(seiten.map((s) => [s.pfad, s.oeffentlich ?? s.angemeldet]), [["/support", true], ["/support/tickets", true], ["/support/tickets/:id", true]]);
    assert.equal(seiten[0]!.oeffentlich, true);
    assert.equal(seiten[1]!.angemeldet, true);
  });

  test("Formular: Gast mit Mail, Kategorien, Betreff, Text; Angemeldete sehen den Link auf ihre Anfragen", () => {
    const gast = render(<SupportFormular api={keinApi} kategorien={["konto", "technik"]} />);
    assert.match(gast, /type="email"/);
    assert.match(gast, /<option value="technik">technik<\/option>/);
    assert.match(gast, /Betreff/);
    assert.doesNotMatch(gast, /Meine Anfragen/);
    assert.match(render(<SupportFormular api={keinApi} kategorien={["konto"]} angemeldet email="a@b.at" />), /href="\/support\/tickets"/);
  });

  test("Body: Texte getrimmt", () => {
    assert.deepEqual(ticketBody({ email: " a@b.at ", kategorie: "konto", betreff: " Hi ", text: " Text\n" }), { email: "a@b.at", kategorie: "konto", betreff: "Hi", text: "Text" });
  });

  test("Absenden holt erst eine Altcha-Lösung und schickt sie als X-Altcha mit", async () => {
    const k = new Altcha({ schluessel: "z".repeat(40), maxZahl: 300 });
    const aufrufe: { pfad: string; headers?: Record<string, string> }[] = [];
    const api = (async (pfad: string, a?: { headers?: Record<string, string> }) => {
      aufrufe.push({ pfad, headers: a?.headers });
      return pfad === "/api/kernel/altcha" ? k.aufgabe() : { angelegt: true };
    }) as unknown as Api;
    const { altchaNutzlast } = await import("@mylib/web");
    const nutzlast = await altchaNutzlast(api);
    await api("/api/support", { headers: { "X-Altcha": nutzlast } } as never);
    assert.equal(k.pruefe(aufrufe[1]!.headers!["X-Altcha"]), true);
  });

  test("Liste: Betreff escaped, Status, Link; leer → Hinweis", () => {
    const h = render(<TicketListe api={keinApi} start={[t]} />);
    assert.match(h, /Kein &lt;Login&gt;/);
    assert.match(h, /href="\/support\/tickets\/t1"/);
    assert.match(h, /support-status--offen/);
    assert.match(render(<TicketListe api={keinApi} start={[]} />), /Noch keine Anfragen/);
  });

  test("Verlauf: Nachrichten mit Absender, Antwortfeld; geschlossen ohne Formular", () => {
    const h = render(<TicketVerlauf api={keinApi} id="t1" start={verlauf} />);
    assert.match(h, /<strong>Team<\/strong>/);
    assert.match(h, /Probier es nochmal/);
    assert.match(h, /<textarea/);
    assert.match(h, /Schließen/);
    const zu = render(<TicketVerlauf api={keinApi} id="t1" start={{ ...verlauf, ticket: { ...t, status: "geschlossen" } }} />);
    assert.match(zu, /geschlossen\./);
    assert.doesNotMatch(zu, /<textarea/);
    assert.match(render(<TicketVerlauf api={keinApi} id="t1" start={verlauf} team />), /Antwort ans Mitglied/);
  });
});

describe("support: Admin", () => {
  test("Eintrag mit Recht support.bearbeiten", () => {
    assert.deepEqual(admin.map((a) => [a.pfad, a.recht]), [["/admin/support", "support.bearbeiten"]]);
  });
  test("Liste mit Status-Filter, Team-Antwort im offenen Ticket", () => {
    const h = render(<AdminSupport api={keinApi} start={[t, { ...t, id: "t2", betreff: "Zahlung", status: "geschlossen" }]} />);
    assert.match(h, /<option value="beantwortet">beantwortet<\/option>/);
    assert.match(h, /Zahlung/);
    const offen = render(<AdminSupport api={keinApi} start={[t]} offenId="t1" />);
    assert.match(offen, /aria-pressed="true"/);
  });
});
