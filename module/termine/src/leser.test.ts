import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { erstelleHost, ladeKernel, Trockenlauf, type Host, type Kernel } from "@mylib/kernel";
import { testDb, TEST_PG, type TestDb } from "@mylib/kernel/dist/testdb";
import termine from "./index";

/** Leserouten für die Oberfläche: `ressourcen` (öffentlich) und `verwaltung` (Recht termine.verwalten). */
const DB = "termine_leser_test";
const DIENST = "DTSTART;TZID=Europe/Vienna:20270301T090000\nRRULE:FREQ=DAILY;COUNT=300\nDURATION:PT4H";
const CONFIG = { slotMinuten: 60, ressourcen: [{ id: "arzt", name: "Praxis", oeffnung: [DIENST] }] };

describe("termine: Leserouten", { skip: !TEST_PG && "KERNEL_TEST_PG fehlt" }, () => {
  let t: TestDb;
  let k: Kernel;
  let host: Host;
  let basis: string;

  before(async () => {
    t = await testDb(DB, ["termine"]);
    k = await ladeKernel({ manifeste: [termine], tenant: { module: { termine: CONFIG } }, env: {}, db: t.db, queue: false, mailTransport: new Trockenlauf(), log: () => {} });
    host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async (req) => {
      const w = req.headers["x-test"];
      if (w === "verwalter") return { id: "9c8f5c1e-1111-4222-8333-444455556666", rechte: new Set(["termine.verwalten"]) };
      if (w === "gast") return { id: "3c8f5c1e-1111-4222-8333-444455556666", rechte: new Set<string>() };
      return null;
    } });
    basis = `http://127.0.0.1:${(await host.starten(0)).port}`;
  });
  after(async () => {
    await host?.stoppen();
    await k?.stoppen();
    await t?.abraeumen();
  });

  const api = (pfad: string, method = "GET", body?: unknown, wer?: string) =>
    fetch(`${basis}${pfad}`, { method, headers: { ...(wer ? { "x-test": wer } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const fenster = "ressource=arzt&von=2027-04-05T00:00:00Z&bis=2027-04-06T00:00:00Z";

  test("Manifest: live, Seiten und Admin gesetzt, Navigation unter /termine", () => {
    assert.equal(termine.status, "live");
    assert.equal(termine.ui.seiten, "./ui/seiten");
    assert.equal(termine.ui.admin, "./ui/admin");
    assert.ok(termine.ui.navigation?.every((n) => n.pfad.startsWith("/termine")));
  });

  test("ressourcen: öffentlich, nur id und name", async () => {
    const r = await api("/api/termine/ressourcen");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), [{ id: "arzt", name: "Praxis" }]);
  });

  test("verwaltung: 401 ohne Anmeldung, 403 ohne Recht", async () => {
    assert.equal((await api(`/api/termine/verwaltung?${fenster}`)).status, 401);
    assert.equal((await api(`/api/termine/verwaltung?${fenster}`, "GET", undefined, "gast")).status, 403);
  });

  test("verwaltung: Termin mit No-Show-Zähler, sortiert", async () => {
    const buche = (beginn: string, email: string) => api("/api/termine/buchung", "POST", { ressourceId: "arzt", beginn, name: "Test Person", email });
    const spaet = await (await buche("2027-04-05T09:00:00.000Z", "Zaehler@example.at")).json() as { id: string };
    const frueh = await (await buche("2027-04-05T07:00:00.000Z", "zaehler@example.at")).json() as { id: string };
    assert.equal((await api(`/api/termine/${frueh.id}/anwesenheit`, "POST", { erschienen: false }, "verwalter")).status < 300, true);
    const r = await api(`/api/termine/verwaltung?${fenster}`, "GET", undefined, "verwalter");
    assert.equal(r.status, 200);
    const l = await r.json() as Record<string, unknown>[];
    assert.deepEqual(l.map((x) => x.id), [frueh.id, spaet.id]);
    assert.deepEqual(l[0], {
      id: frueh.id, ressourceId: "arzt", beginn: "2027-04-05T07:00:00.000Z", ende: "2027-04-05T08:00:00.000Z",
      status: "nicht_erschienen", name: "Test Person", email: "zaehler@example.at", teilnahmeBestaetigt: false, noShow: 1,
    });
    assert.equal(l[1]!.status, "bestaetigt");
    assert.equal(l[1]!.noShow, 1, "Zähler gilt je Adresse");
  });

  test("verwaltung: Fenster über 62 Tage, unbekannter Parameter → 400; unbekannte Ressource → 404", async () => {
    const v = (q: string) => api(`/api/termine/verwaltung?${q}`, "GET", undefined, "verwalter");
    assert.equal((await v("ressource=arzt&von=2027-01-01T00:00:00Z&bis=2027-06-01T00:00:00Z")).status, 400);
    assert.equal((await v(`${fenster}&x=1`)).status, 400);
    assert.equal((await v("ressource=nix&von=2027-04-05T00:00:00Z&bis=2027-04-06T00:00:00Z")).status, 404);
  });
});
