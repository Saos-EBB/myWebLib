import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "pg";
import { fkOhneIndex, modulImporte, pruefeManifest } from "@mylib/kernel";
import { TEST_PG } from "@mylib/kernel/dist/testdb";
import spiele from "./index";
import { anlegen, annahmeAbschliessen, antworten, bereit, einsatzAbschliessen, freigeben, schliesse, spielphaseStarten, stimmeAbschliessen } from "./beef";
import { personLoeschen } from "./dsgvo";
import { A, AUFTEILUNG, B, C, D, E, FREMD, MOD, NIEMAND, starte, type Umgebung } from "./spiele.test-hilfe";

const skip = TEST_PG ? false : "KERNEL_TEST_PG nicht gesetzt";
const VERGANGEN = "now() - interval '1 minute'";
const ZUKUNFT = "now() + interval '1 hour'";

describe("spiele ohne DB", () => {
  test("Manifest gültig; braucht profil und guthaben; Rechte, Events, Jobs wie geplant", () => {
    assert.deepEqual(pruefeManifest(spiele), []);
    assert.deepEqual(spiele.braucht, ["profil", "guthaben"]);
    assert.deepEqual(spiele.rechte, ["spiele.moderieren"]);
    assert.deepEqual(Object.keys(spiele.events!.sendet!).sort(), ["spiele.badge_verliehen", "spiele.beef_angefragt", "spiele.beef_angenommen", "spiele.beef_beendet"]);
    assert.deepEqual(Object.keys(spiele.events!.hoert!).sort(), ["konto.geloescht", "profil.geaendert"]);
    assert.deepEqual([spiele.jobs!["beef-fristen"]!.cron, spiele.jobs!["beef-fristen"]!.policy, spiele.jobs!["einsatz-abgleich"]!.cron, spiele.jobs!["einsatz-abgleich"]!.policy], ["* * * * *", "singleton", "*/5 * * * *", "singleton"]);
    assert.deepEqual(spiele.laufzeit, ["einsatz", "wetten", "kommentarBonus", "aufteilung"]);
  });
  test("Strukturtest: importiert kein anderes Modul", () => {
    assert.deepEqual(modulImporte(join(__dirname, "..", "..")), []);
  });
});

describe("spiele gegen Postgres, ohne Geld", { skip }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("modul_spiele_test", {}); await u.profile(A, B, C, D, E); });
  after(async () => { await u?.stop(); });

  test("Kernel startet mit profil und guthaben, smoke grün, Fremdschlüssel haben Indizes", async () => {
    const r = await u.k.smoke();
    assert.equal(r.ok, true, JSON.stringify(r));
    const url = new URL(TEST_PG!); url.pathname = `/${u.db}`;
    const c = new Client({ connectionString: url.toString() });
    await c.connect();
    try { assert.deepEqual(await fkOhneIndex(c, ["spiele"]), []); } finally { await c.end(); }
  });

  test("Profil-Snapshot: anlegen, ändern; privat löscht ihn; mehrfach zugestellt ändert nichts", async () => {
    const h = spiele.events!.hoert!["profil.geaendert"]!;
    await h({ id: FREMD, anzeigename: "Fritz", bildMedienId: null, sichtbarkeit: "oeffentlich" }, u.ctx);
    await h({ id: FREMD, anzeigename: "Fritz II", bildMedienId: null, sichtbarkeit: "oeffentlich" }, u.ctx);
    assert.deepEqual(await u.sql("SELECT anzeigename FROM spiele.profile WHERE user_id = $1", [FREMD]), [{ anzeigename: "Fritz II" }]);
    await h({ id: FREMD, anzeigename: "Fritz II", bildMedienId: null, sichtbarkeit: "privat" }, u.ctx);
    await h({ id: FREMD, anzeigename: "Fritz II", bildMedienId: null, sichtbarkeit: "privat" }, u.ctx);
    assert.deepEqual(await u.sql("SELECT 1 FROM spiele.profile WHERE user_id = $1", [FREMD]), []);
    await assert.rejects(h({ id: "kein-uuid", anzeigename: "x", sichtbarkeit: "privat" }, u.ctx));
  });

  test("anlegen: kein Self-Beef, unbekannte Person 404, Exil, ungültige Dauer/Spielart; ohne Einsatz sofort in der Freigabe", async () => {
    await assert.rejects(anlegen(u.ctx, A, { zielId: A, tldr: "x" }), (e: any) => e.status === 400);
    await assert.rejects(anlegen(u.ctx, A, { zielId: NIEMAND, tldr: "x" }), (e: any) => e.status === 404);
    await assert.rejects(anlegen(u.ctx, A, { zielId: B, tldr: "x", dauerSek: 10 }), (e: any) => e.status === 400);
    await assert.rejects(anlegen(u.ctx, A, { zielId: B, tldr: "x", spielart: "poker" as any }), (e: any) => e.status === 400);
    await u.sql("INSERT INTO spiele.exil (user_id, bis) VALUES ($1, now() + interval '1 hour')", [E]);
    await assert.rejects(anlegen(u.ctx, A, { zielId: E, tldr: "x" }), /Exil/);
    await u.sql("DELETE FROM spiele.exil");
    const b = await anlegen(u.ctx, A, { zielId: B, tldr: "Wer hat den Kuchen gegessen" });
    assert.deepEqual([b.status, b.einsatz, b.pot, b.spielart, b.dauer_sek], ["freigabe", 0, 0, "rps", 86400]);
    assert.equal(u.g.buchungen.size, 0, "ohne Einsatz wird nichts gebucht");
  });

  test("zweiter laufender Beef zwischen A und B (auch umgekehrt) → 409, parallel genau einer", async () => {
    await assert.rejects(anlegen(u.ctx, A, { zielId: B, tldr: "nochmal" }), (e: any) => e.status === 409);
    await assert.rejects(anlegen(u.ctx, B, { zielId: A, tldr: "umgekehrt" }), (e: any) => e.status === 409);
    const rs = await Promise.allSettled([1, 2, 3, 4, 5, 6].map((i) => anlegen(u.ctx, i % 2 ? C : D, { zielId: i % 2 ? D : C, tldr: `par ${i}` })));
    assert.equal(rs.filter((r) => r.status === "fulfilled").length, 1);
    assert.ok(rs.filter((r) => r.status === "rejected").every((r: any) => r.reason.status === 409));
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.beefs WHERE initiator_id IN ($1, $2)", [C, D]))[0].n, 1);
  });

  test("Sichtbarkeit: Beef in der Freigabe nur für Beteiligte und Moderation, sonst 404", async () => {
    const id = (await u.sql("SELECT id FROM spiele.beefs WHERE initiator_id = $1 AND ziel_id = $2", [A, B]))[0].id;
    assert.equal((await u.api("a", `/beef/${id}`)).status, 200);
    assert.equal((await u.api("b", `/beef/${id}`)).status, 200);
    assert.equal((await u.api("mod", `/beef/${id}`)).status, 200);
    assert.equal((await u.api("fremd", `/beef/${id}`)).status, 404);
    assert.equal((await u.api("fremd", `/beef/${id}/kommentare`)).status, 404);
    assert.equal((await u.api(null, `/beef/${id}`)).status, 401);
    assert.equal((await u.api("a", "/beef/kein-uuid")).status, 404);
    const liste = await (await u.api("fremd", "/beef/oeffentlich")).json();
    assert.deepEqual(liste, []);
  });

  test("Moderation: Freigabe nur mit Recht spiele.moderieren, Audit und Event, doppelt → 400; Ablehnen", async () => {
    const id = (await u.sql("SELECT id FROM spiele.beefs WHERE initiator_id = $1 AND ziel_id = $2", [A, B]))[0].id;
    assert.equal((await u.api("a", `/beef/${id}/freigeben`, "PATCH")).status, 403);
    assert.equal((await u.api("a", "/beef/freigabe")).status, 403);
    const l = await (await u.api("mod", "/beef/freigabe")).json();
    assert.ok(l.some((x: any) => x.id === id && x.initiatorName === "Name-01"));
    assert.equal((await u.api("mod", `/beef/${id}/freigeben`, "PATCH")).status, 200);
    assert.equal((await u.api("mod", `/beef/${id}/freigeben`, "PATCH")).status, 400);
    const row = (await u.sql("SELECT status, antwort_bis > now() AS ok FROM spiele.beefs WHERE id = $1", [id]))[0];
    assert.deepEqual(row, { status: "wartet", ok: true });
    assert.deepEqual((await u.events("spiele.beef_angefragt")).at(-1), { beefId: id, initiatorId: A, zielId: B });
    const au = await u.sql("SELECT akteur, aktion, ziel FROM kernel.audit WHERE modul = 'spiele' ORDER BY id");
    assert.deepEqual(au, [{ akteur: MOD, aktion: "beef_freigegeben", ziel: id }]);

    const x = await u.beef({ i: D, z: E, status: "freigabe" });
    assert.equal((await u.api("b", `/beef/${x}/ablehnen`, "DELETE")).status, 403);
    assert.equal((await u.api("mod", `/beef/${x}/ablehnen`, "DELETE")).status, 204);
    assert.equal((await u.api("mod", `/beef/${x}/ablehnen`, "DELETE")).status, 400);
    assert.equal((await u.sql("SELECT status FROM spiele.beefs WHERE id = $1", [x]))[0].status, "abgelehnt");
    assert.ok((await u.sql("SELECT aktion FROM kernel.audit WHERE modul = 'spiele' ORDER BY id")).some((r) => r.aktion === "beef_abgelehnt"));
    await u.sql("DELETE FROM spiele.beefs WHERE id = $1", [x]);
  });

  test("Antwort: nur das Ziel; kneifen gibt Feigling-Badge und Exil, danach ist nichts mehr zu antworten", async () => {
    const id = (await u.sql("SELECT id FROM spiele.beefs WHERE initiator_id = $1 AND ziel_id = $2", [A, B]))[0].id;
    assert.equal((await u.api("a", `/beef/${id}/antwort`, "POST", { antwort: "kneifen" })).status, 404, "der Initiator ist nicht das Ziel");
    assert.equal((await u.api("fremd", `/beef/${id}/antwort`, "POST", { antwort: "kneifen" })).status, 404);
    assert.equal((await u.api("b", `/beef/${id}/antwort`, "POST", { antwort: "vielleicht" })).status, 400);
    const eing = await (await u.api("b", "/beef/eingang")).json();
    assert.deepEqual(eing.map((x: any) => x.id), [id]);
    assert.equal((await u.api("b", `/beef/${id}/antwort`, "POST", { antwort: "kneifen" })).status, 200);
    assert.equal((await u.api("b", `/beef/${id}/antwort`, "POST", { antwort: "kneifen" })).status, 400);
    assert.equal((await u.sql("SELECT status FROM spiele.beefs WHERE id = $1", [id]))[0].status, "gekniffen");
    assert.deepEqual(await u.sql("SELECT user_id, art FROM spiele.badges WHERE beef_id = $1", [id]), [{ user_id: B, art: "feigling" }]);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.exil WHERE user_id IN ($1, $2) AND bis > now()", [A, B]))[0].n, 2);
    assert.deepEqual((await u.events("spiele.beef_beendet")).at(-1), { beefId: id, initiatorId: A, zielId: B, siegerId: null, ausgang: "gekniffen" });
    await u.sql("DELETE FROM spiele.exil");
  });

  test("Annehmen → aktiv mit Ende; Wetten sind aus (404); Kommentar im aktiven Beef; Zeit läuft ab → spiel_bereit", async () => {
    const b = await u.beef({ i: A, z: B, status: "wartet", antwortBis: ZUKUNFT, dauer: 900 });
    const r = await u.api("b", `/beef/${b}/antwort`, "POST", { antwort: "kaempfen" });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { id: b, status: "aktiv" });
    const row = (await u.sql("SELECT endet > now() AS ok FROM spiele.beefs WHERE id = $1", [b]))[0];
    assert.equal(row.ok, true);
    assert.equal((await u.events("spiele.beef_angenommen")).at(-1).beefId, b);
    assert.equal((await u.api("c", `/beef/${b}/stimme`, "POST", { seite: "initiator", einsatz: 5 })).status, 404);
    assert.equal((await u.api("c", `/beef/${b}/kommentar`, "POST", { inhalt: "Los!" })).status, 200);
    assert.equal((await u.api("c", `/beef/${b}/kommentar`, "POST", { inhalt: "" })).status, 400);
    const ks = await (await u.api("fremd", `/beef/${b}/kommentare`)).json();
    assert.deepEqual(ks.map((k: any) => [k.inhalt, k.userId]), [["Los!", C]]);
    assert.equal((await u.api("fremd", "/beef")).status, 200);
    assert.deepEqual((await (await u.api("fremd", "/beef/oeffentlich")).json()).map((x: any) => x.id), [b]);
    assert.deepEqual(await (await u.api("a", "/beef/oeffentlich")).json(), []);
    assert.deepEqual((await (await u.api("a", "/beef/meine")).json()).map((x: any) => x.id), [b]);
    // noch nicht abgelaufen: nichts passiert
    assert.equal((await u.job("beef-fristen")).spielphase, 0);
    await u.sql("UPDATE spiele.beefs SET endet = now() - interval '1 second' WHERE id = $1", [b]);
    const [x, y] = await Promise.all([spielphaseStarten(u.ctx, b), spielphaseStarten(u.ctx, b)]);
    assert.deepEqual([x, y].sort(), [false, true], "parallel genau einmal");
    assert.deepEqual(await u.sql("SELECT status FROM spiele.beefs WHERE id = $1", [b]), [{ status: "spiel_bereit" }]);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.beef_spiele WHERE beef_id = $1", [b]))[0].n, 1);
  });

  test("Spiel: bereit, Zug, Sieg → Badges, ein Zahn, Exil, Events; zweiter Abschluss parallel ändert nichts", async () => {
    const b = (await u.sql("SELECT id FROM spiele.beefs WHERE status = 'spiel_bereit'"))[0].id;
    assert.equal((await u.api("fremd", `/beef/${b}/spiel/bereit`, "POST")).status, 403);
    assert.equal((await u.api("a", `/beef/${b}/spiel/zug`, "POST", { zug: { wahl: "rock" } })).status, 400, "noch nicht im Spiel");
    assert.equal((await u.api("a", `/beef/${b}/spiel/bereit`, "POST")).status, 200);
    assert.equal((await u.sql("SELECT status FROM spiele.beefs WHERE id = $1", [b]))[0].status, "spiel_bereit");
    assert.equal((await u.api("b", `/beef/${b}/spiel/bereit`, "POST")).status, 200);
    assert.equal((await u.sql("SELECT status FROM spiele.beefs WHERE id = $1", [b]))[0].status, "im_spiel");
    assert.equal((await u.api("a", `/beef/${b}/spiel/zug`, "POST", { zug: { wahl: "banane" } })).status, 400);
    assert.equal((await u.api("a", `/beef/${b}/spiel/zug`, "POST", { zug: { wahl: "rock" } })).status, 200);
    assert.equal((await u.api("a", `/beef/${b}/spiel/zug`, "POST", { zug: { wahl: "paper" } })).status, 400, "Wahl bleibt");
    // Der Gegner sieht die Wahl noch nicht, Zuschauer auch nicht.
    const sb = await (await u.api("b", `/beef/${b}/spiel`)).json();
    assert.deepEqual([sb.du, sb.brett.initiator, sb.brett.eigene, sb.brett.initiatorGewaehlt], ["ziel", null, null, true]);
    assert.equal((await u.api("b", `/beef/${b}/spiel/zug`, "POST", { zug: { wahl: "scissors" } })).status, 200);
    assert.deepEqual(await u.sql("SELECT status, sieger_id FROM spiele.beefs WHERE id = $1", [b]), [{ status: "beendet", sieger_id: A }]);
    assert.deepEqual(await u.sql("SELECT user_id, art FROM spiele.badges WHERE beef_id = $1 ORDER BY art", [b]), [{ user_id: A, art: "sieger" }, { user_id: B, art: "verlierer" }]);
    assert.deepEqual(await u.sql("SELECT besitzer_id, von_user_id FROM spiele.zaehne WHERE beef_id = $1", [b]), [{ besitzer_id: A, von_user_id: B }]);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.exil WHERE bis > now()"))[0].n, 2);
    const ev = (await u.events("spiele.badge_verliehen")).filter((e) => e.beefId === b);
    assert.deepEqual(ev.map((e) => [e.userId, e.art]).sort(), [[A, "sieger"], [B, "verlierer"]]);
    assert.ok(ev.every((e) => Date.parse(e.laeuftAb) > Date.now()));
    assert.deepEqual((await u.events("spiele.beef_beendet")).at(-1), { beefId: b, initiatorId: A, zielId: B, siegerId: A, ausgang: "sieg" });
    // nach dem Ende gilt die Schwärzung nicht mehr
    const fertig = await (await u.api("fremd", `/beef/${b}/spiel`)).json();
    assert.deepEqual([fertig.fertig, fertig.siegerId, fertig.brett.initiator, fertig.brett.ziel], [true, A, "rock", "scissors"]);
    // zweiter Abschluss, auch parallel: nichts doppelt
    const rs = await Promise.all([schliesse(u.ctx, b, "ziel"), schliesse(u.ctx, b, "initiator"), schliesse(u.ctx, b, null)]);
    assert.deepEqual(rs, [false, false, false]);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.badges WHERE beef_id = $1", [b]))[0].n, 2);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.zaehne WHERE beef_id = $1", [b]))[0].n, 1);
    assert.equal((await u.events("spiele.badge_verliehen")).filter((e) => e.beefId === b).length, 2);
    // Zug nach dem Ende
    assert.equal((await u.api("a", `/beef/${b}/spiel/zug`, "POST", { zug: { wahl: "rock" } })).status, 400);
    assert.equal((await u.api("a", `/beef/rangliste`)).status, 200);
    assert.deepEqual((await (await u.api("a", "/beef/rangliste")).json()).map((x: any) => [x.userId, x.name, x.siege]), [[A, "Name-01", 1]]);
  });

  test("zwei parallele Abschlüsse aus der Spielphase: genau ein Ergebnis", async () => {
    await u.sql("DELETE FROM spiele.exil");
    const b = await u.beef({ i: C, z: D, status: "im_spiel" });
    await u.spiel(b, { initiator: null, ziel: null }, { zugFrist: ZUKUNFT, ibereit: true, zbereit: true });
    const rs = await Promise.all([schliesse(u.ctx, b, "initiator"), schliesse(u.ctx, b, "ziel"), schliesse(u.ctx, b, "initiator")]);
    assert.equal(rs.filter(Boolean).length, 1);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.badges WHERE beef_id = $1", [b]))[0].n, 2);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.zaehne WHERE beef_id = $1", [b]))[0].n, 1);
    assert.equal((await u.events("spiele.beef_beendet")).filter((e) => e.beefId === b).length, 1);
  });

  test("Unentschieden: zwei Verlierer-Badges, kein Zahn, kein Sieger", async () => {
    const b = await u.beef({ i: D, z: E, status: "im_spiel" });
    await u.spiel(b, { initiator: "rock", ziel: null }, { zugFrist: ZUKUNFT, ibereit: true, zbereit: true });
    assert.equal((await u.api("e", `/beef/${b}/spiel/zug`, "POST", { zug: { wahl: "rock" } })).status, 200);
    assert.deepEqual(await u.sql("SELECT status, sieger_id FROM spiele.beefs WHERE id = $1", [b]), [{ status: "beendet", sieger_id: null }]);
    assert.deepEqual(await u.sql("SELECT user_id, art FROM spiele.badges WHERE beef_id = $1 ORDER BY user_id", [b]), [{ user_id: D, art: "verlierer" }, { user_id: E, art: "verlierer" }]);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.zaehne WHERE beef_id = $1", [b]))[0].n, 0);
    assert.deepEqual((await u.events("spiele.beef_beendet")).at(-1), { beefId: b, initiatorId: D, zielId: E, siegerId: null, ausgang: "unentschieden" });
  });

  test("Fristen: Bereit-Timeout (wer bereit war gewinnt, keiner = Unentschieden), Zug-Timeout, Auto-Kneifen", async () => {
    await u.sql("DELETE FROM spiele.exil");
    // einer bereit
    const b1 = await u.beef({ i: A, z: C, status: "spiel_bereit", spielFrist: VERGANGEN });
    await u.spiel(b1, { initiator: null, ziel: null }, { ibereit: false, zbereit: true });
    // keiner bereit
    const b2 = await u.beef({ i: B, z: D, status: "spiel_bereit", spielFrist: VERGANGEN });
    await u.spiel(b2, { initiator: null, ziel: null });
    // noch nicht abgelaufen
    const b3 = await u.beef({ i: A, z: E, status: "spiel_bereit", spielFrist: ZUKUNFT });
    await u.spiel(b3, { initiator: null, ziel: null });
    // Zug-Timeout rps: nur das Ziel hat gewählt
    const b4 = await u.beef({ i: B, z: E, status: "im_spiel" });
    await u.spiel(b4, { initiator: null, ziel: "spock" }, { zugFrist: VERGANGEN, ibereit: true, zbereit: true });
    // Auto-Kneifen
    const b5 = await u.beef({ i: C, z: E, status: "wartet", antwortBis: VERGANGEN });
    // Annahme läuft: nicht automatisch kneifen
    const b6 = await u.beef({ i: C, z: D, status: "wartet", antwortBis: VERGANGEN, annahme: true });
    const r = await u.job("beef-fristen");
    assert.deepEqual(r, { spielphase: 0, bereit: 2, zug: 1, kneifen: 1 });
    const s = async (id: string) => (await u.sql("SELECT status, sieger_id FROM spiele.beefs WHERE id = $1", [id]))[0];
    assert.deepEqual(await s(b1), { status: "beendet", sieger_id: C });
    assert.deepEqual(await s(b2), { status: "beendet", sieger_id: null });
    assert.equal((await s(b3)).status, "spiel_bereit");
    assert.deepEqual(await s(b4), { status: "beendet", sieger_id: E });
    assert.equal((await s(b5)).status, "gekniffen");
    assert.equal((await s(b6)).status, "wartet");
    assert.deepEqual(await u.sql("SELECT user_id, art FROM spiele.badges WHERE beef_id = $1", [b5]), [{ user_id: E, art: "feigling" }]);
    assert.deepEqual(await u.job("beef-fristen"), { spielphase: 0, bereit: 0, zug: 0, kneifen: 0 }, "zweiter Lauf: nichts mehr");
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.badges WHERE beef_id = $1", [b1]))[0].n, 2);
    // Bereit-Klick nach Ablauf zählt nicht
    await u.sql("UPDATE spiele.beefs SET spiel_frist = now() - interval '1 second' WHERE id = $1", [b3]);
    await assert.rejects(bereit(u.ctx, A, b3), (e: any) => e.status === 400 && /Frist/.test(e.message));
    await u.sql("UPDATE spiele.beefs SET status = 'beendet' WHERE id IN ($1, $2, $3)", [b3, b6, b5]);
  });

  test("Tic-Tac-Toe: Zug-Timeout setzt einen Zufallszug und das Spiel läuft weiter; Reihenfolge wird geprüft", async () => {
    const b = await u.beef({ i: A, z: D, status: "im_spiel", spielart: "tictactoe" });
    await u.spiel(b, { brett: Array(9).fill(null), dran: "initiator", siege: { initiator: 0, ziel: 0 }, runde: 1, letzteRunde: null }, { zugFrist: ZUKUNFT, ibereit: true, zbereit: true });
    assert.equal((await u.api("d", `/beef/${b}/spiel/zug`, "POST", { zug: { position: 0 } })).status, 400, "nicht dein Zug");
    assert.equal((await u.api("a", `/beef/${b}/spiel/zug`, "POST", { zug: { position: 4 } })).status, 200);
    assert.equal((await u.api("d", `/beef/${b}/spiel/zug`, "POST", { zug: { position: 4 } })).status, 400, "belegt");
    await u.sql("UPDATE spiele.beef_spiele SET zug_frist = now() - interval '1 second' WHERE beef_id = $1", [b]);
    assert.equal((await u.job("beef-fristen")).zug, 1);
    const st = (await u.sql("SELECT state, zug_frist > now() AS neu FROM spiele.beef_spiele WHERE beef_id = $1", [b]))[0];
    assert.equal(st.state.brett.filter((x: any) => x !== null).length, 2, "ein Zufallszug dazu");
    assert.equal(st.neu, true);
    assert.equal((await u.sql("SELECT status FROM spiele.beefs WHERE id = $1", [b]))[0].status, "im_spiel");
    await u.sql("UPDATE spiele.beefs SET status = 'beendet' WHERE id = $1", [b]);
  });

  test("Reaktion: Klick vor GO ist Fehlstart und verliert; die Sicht verrät GO erst zur Zeit", async () => {
    await u.sql("DELETE FROM spiele.exil");
    const b = await u.beef({ i: A, z: E, status: "im_spiel", spielart: "reaction" });
    await u.spiel(b, { goAm: Date.now() + 60_000, initiatorMs: null, zielMs: null, fehlstart: null }, { zugFrist: ZUKUNFT, ibereit: true, zbereit: true });
    const v = await (await u.api("a", `/beef/${b}/spiel`)).json();
    assert.equal(v.brett.go, false);
    assert.ok(v.brett.goInMs > 50_000);
    assert.doesNotMatch(JSON.stringify(v), /goAm/);
    assert.equal((await u.api("e", `/beef/${b}/spiel/zug`, "POST", { zug: {} })).status, 200);
    assert.deepEqual(await u.sql("SELECT status, sieger_id FROM spiele.beefs WHERE id = $1", [b]), [{ status: "beendet", sieger_id: A }]);
    // Klick nach GO: schnellere Reaktion gewinnt; die Zeit nimmt der Server
    const b2 = await u.beef({ i: B, z: C, status: "im_spiel", spielart: "reaction" });
    await u.spiel(b2, { goAm: Date.now() - 100, initiatorMs: null, zielMs: null, fehlstart: null }, { zugFrist: ZUKUNFT, ibereit: true, zbereit: true });
    assert.equal((await u.api("c", `/beef/${b2}/spiel/zug`, "POST", { zug: { received_at_ms: 0 } })).status, 200);
    assert.equal((await u.sql("SELECT status FROM spiele.beefs WHERE id = $1", [b2]))[0].status, "im_spiel");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal((await u.api("b", `/beef/${b2}/spiel/zug`, "POST", { zug: {} })).status, 200);
    assert.deepEqual(await u.sql("SELECT status, sieger_id FROM spiele.beefs WHERE id = $1", [b2]), [{ status: "beendet", sieger_id: C }]);
  });

  test("Mastermind: der geheime Code steht in keiner Antwort, Tipps des Gegners sind verdeckt", async () => {
    await u.sql("DELETE FROM spiele.exil");
    const b = await u.beef({ i: A, z: B, status: "spiel_bereit", spielart: "mastermind", spielFrist: ZUKUNFT });
    await u.sql("DELETE FROM spiele.beef_spiele WHERE beef_id = $1", [b]);
    await u.sql("INSERT INTO spiele.beef_spiele (beef_id, spielart, state) VALUES ($1, 'mastermind', $2)", [b, JSON.stringify({ geheim: ["R", "G", "B", "Y"], initiator: [], ziel: [], sieger: null, runde: 1 })]);
    await bereit(u.ctx, A, b); await bereit(u.ctx, B, b);
    assert.equal((await u.api("a", `/beef/${b}/spiel/zug`, "POST", { zug: { tipp: ["R", "G", "P", "P"] } })).status, 200);
    assert.equal((await u.api("b", `/beef/${b}/spiel/zug`, "POST", { zug: { tipp: ["R", "R", "R"] } })).status, 400);
    assert.equal((await u.api("b", `/beef/${b}/spiel/zug`, "POST", { zug: { tipp: ["Y", "Y", "Y", "Y"] } })).status, 200);
    const sa = await (await u.api("a", `/beef/${b}/spiel`)).json();
    assert.equal(sa.brett.initiator.tipps.length, 1);
    assert.equal(sa.brett.initiator.tipps[0].exakt, 2);
    assert.deepEqual(sa.brett.ziel, { tipps: [], geloest: false, versuche: 1, verdeckt: true });
    const sz = await (await u.api("fremd", `/beef/${b}/spiel`)).json();
    assert.equal(sz.brett.initiator.tipps.length + sz.brett.ziel.tipps.length, 0);
    for (const x of [sa, sz]) assert.doesNotMatch(JSON.stringify(x), /geheim|"R","G","B","Y"/);
    await u.sql("UPDATE spiele.beefs SET status = 'beendet' WHERE id = $1", [b]);
  });

  test("Kommentare nach dem Ende nur im Fenster; ohne Bonus-Wert keine Auszahlung", async () => {
    const b = await u.beef({ i: A, z: B, status: "beendet" });
    assert.equal((await u.api("c", `/beef/${b}/kommentar`, "POST", { inhalt: "zu spät" })).status, 400);
    await u.sql("UPDATE spiele.beefs SET kommentar_bis = now() + interval '1 minute' WHERE id = $1", [b]);
    assert.equal((await u.api("c", `/beef/${b}/kommentar`, "POST", { inhalt: "gerade noch" })).status, 200);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.auszahlungen"))[0].n, 0);
    assert.equal((await u.api("c", `/beef/${b}/kommentar`, "POST", { inhalt: "x".repeat(501) })).status, 400);
    const fr = await u.beef({ i: C, z: D, status: "freigabe" });
    assert.equal((await u.api("c", `/beef/${fr}/kommentar`, "POST", { inhalt: "nein" })).status, 400);
    await u.sql("DELETE FROM spiele.beefs WHERE id IN ($1, $2)", [b, fr]);
  });

  test("Teeth: unter 15 → 400; mit 30 Zähnen und zwei parallelen Umwandlungen genau 2 Ketten, kein Zahn doppelt", async () => {
    await u.sql("DELETE FROM spiele.zaehne");
    const b = await u.beef({ i: B, z: C, status: "beendet" });
    const zahn = (n: number) => u.sql(`INSERT INTO spiele.zaehne (besitzer_id, von_user_id, beef_id) SELECT $1, $2, $3 FROM generate_series(1, ${n})`, [A, C, b]);
    await zahn(14);
    assert.equal((await u.api("a", "/teeth/umwandeln", "POST")).status, 400);
    assert.equal((await (await u.api("a", "/teeth")).json()).length, 14);
    await zahn(16);
    const rs = await Promise.all([u.api("a", "/teeth/umwandeln", "POST"), u.api("a", "/teeth/umwandeln", "POST"), u.api("a", "/teeth/umwandeln", "POST")]);
    const st = rs.map((r) => r.status).sort();
    assert.deepEqual(st, [200, 200, 400]);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.ketten WHERE user_id = $1", [A]))[0].n, 2);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.zaehne WHERE besitzer_id = $1 AND in_kette", [A]))[0].n, 30);
    assert.equal((await (await u.api("a", "/teeth/ketten")).json()).length, 2);
    assert.deepEqual(await (await u.api("a", "/teeth")).json(), []);
    assert.equal((await u.api("b", "/teeth/umwandeln", "POST")).status, 400, "fremde Zähne zählen nicht");
    await u.sql("DELETE FROM spiele.beefs WHERE id = $1", [b]);
  });

  test("Badges: nur aktive, eigene und die anderer; Exil: Status und freiwillig verlassen", async () => {
    await u.sql("DELETE FROM spiele.badges");
    const b = await u.beef({ i: A, z: B, status: "beendet" });
    await u.sql("INSERT INTO spiele.badges (user_id, beef_id, art, laeuft_ab) VALUES ($1, $2, 'sieger', now() + interval '1 day'), ($1, $2, 'verlierer', now() - interval '1 day')", [A, b]);
    const eig = await (await u.api("a", "/badges")).json();
    assert.deepEqual(eig.map((x: any) => x.art), ["sieger"]);
    assert.deepEqual((await (await u.api("fremd", `/badges/${A}`)).json()).map((x: any) => x.art), ["sieger"]);
    assert.deepEqual(await (await u.api("fremd", `/badges/${B}`)).json(), []);
    assert.equal((await u.api(null, "/badges")).status, 401);
    assert.deepEqual(await (await u.api("fremd", "/badges/kein-uuid")).json(), []);
    await u.sql("INSERT INTO spiele.exil (user_id, bis) VALUES ($1, now() + interval '1 hour')", [A]);
    assert.equal((await (await u.api("a", "/exil")).json()).imExil, true);
    assert.equal((await u.api("a", "/exil/verlassen", "POST")).status, 204);
    assert.equal((await (await u.api("a", "/exil")).json()).imExil, false);
    await u.sql("DELETE FROM spiele.beefs WHERE id = $1", [b]);
  });

  test("DSGVO: Export vollständig; konto.geloescht zweimal: idempotent, nichts mehr von der Person, Beefs weg", async () => {
    await u.sql("DELETE FROM spiele.beefs"); await u.sql("DELETE FROM spiele.badges"); await u.sql("DELETE FROM spiele.zaehne");
    const b = await u.beef({ i: C, z: D, status: "beendet" });
    const aktiv = await u.beef({ i: C, z: E, status: "aktiv", endet: ZUKUNFT });
    await u.sql("INSERT INTO spiele.badges (user_id, beef_id, art, laeuft_ab) VALUES ($1, $3, 'sieger', now() + interval '1 day'), ($2, $3, 'verlierer', now() + interval '1 day')", [C, D, b]);
    await u.sql("INSERT INTO spiele.zaehne (besitzer_id, von_user_id, beef_id) VALUES ($1, $2, $3)", [C, D, b]);
    await u.sql("INSERT INTO spiele.ketten (user_id) VALUES ($1)", [C]);
    await u.sql("INSERT INTO spiele.beef_kommentare (beef_id, user_id, inhalt) VALUES ($1, $2, 'Hallo'), ($1, $3, 'fremd')", [b, C, D]);
    await u.sql("INSERT INTO spiele.beef_stimmen (beef_id, waehler_id, seite, einsatz, gebucht) VALUES ($1, $2, 'ziel', 5, true)", [aktiv, D]);
    await u.sql("INSERT INTO spiele.exil (user_id, bis) VALUES ($1, now() + interval '1 hour')", [C]);
    const ex: any = await spiele.export!(C, u.ctx);
    assert.deepEqual([ex.badges.length, ex.zaehne.length, ex.ketten.length, ex.beefs.length, ex.kommentare.length, ex.exil.length], [1, 1, 1, 2, 1, 1]);
    assert.equal(ex.stimmen.length, 0);
    const exd: any = await spiele.export!(D, u.ctx);
    assert.deepEqual([exd.stimmen.length, exd.kommentare.length, exd.zaehne.length], [1, 1, 1]);

    const h = spiele.events!.hoert!["konto.geloescht"]!;
    await h({ id: C }, u.ctx);
    await h({ id: C }, u.ctx);
    await spiele.loeschen!(C, u.ctx);
    for (const [t, spalte] of [["beefs", "initiator_id"], ["beefs", "ziel_id"], ["badges", "user_id"], ["zaehne", "besitzer_id"], ["zaehne", "von_user_id"], ["ketten", "user_id"], ["beef_kommentare", "user_id"], ["exil", "user_id"], ["profile", "user_id"], ["beef_stimmen", "waehler_id"], ["auszahlungen", "user_id"]]) {
      assert.equal((await u.sql(`SELECT count(*)::int AS n FROM spiele.${t} WHERE ${spalte} = $1`, [C]))[0].n, 0, `${t}.${spalte}`);
    }
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.beef_stimmen"))[0].n, 0, "die Wette auf den gelöschten Beef ist mit weg");
    assert.deepEqual(await u.sql("SELECT user_id FROM spiele.badges WHERE beef_id = $1", [b]), [], "auch Badges anderer aus diesem Beef (CASCADE, wie in der Quelle)");
    const ex2: any = await spiele.export!(C, u.ctx);
    assert.deepEqual(Object.values(ex2).map((x: any) => x.length), Object.values(ex2).map(() => 0));
    await assert.rejects(personLoeschen(u.ctx, "kein-uuid"));
  });
});

describe("spiele: nicht aktive Teile", { skip }, () => {
  let u: Umgebung;
  before(async () => { u = await starte("modul_spiele_test", { aktiv: ["badges"] }); await u.profile(A, B); });
  after(async () => { await u?.stop(); });

  test("ist `beef` nicht in `aktiv`, sind die Beef- und Teeth-Routen 404, Badges laufen", async () => {
    for (const [m, p, body] of [["GET", "/beef", undefined], ["GET", "/beef/rangliste", undefined], ["POST", "/beef", { zielId: B, tldr: "x" }], ["GET", "/teeth", undefined], ["POST", "/teeth/umwandeln", undefined], ["GET", "/exil", undefined]] as const) {
      assert.equal((await u.api("a", p, m, body)).status, 404, `${m} ${p}`);
    }
    assert.equal((await u.api("a", "/badges")).status, 200);
    assert.deepEqual(await u.job("beef-fristen"), { spielphase: 0, bereit: 0, zug: 0, kneifen: 0 });
  });
});

describe("spiele gegen Postgres, mit Einsatz, Wetten und Bonus", { skip }, () => {
  let u: Umgebung;
  const config = { einsatz: 10, wetten: true, aufteilung: AUFTEILUNG, kommentarBonus: 5 };
  before(async () => { u = await starte("modul_spiele_test", config); await u.profile(A, B, C, D, E); });
  after(async () => { await u?.stop(); });

  test("Einsatz nur über den Port: genau eine Abbuchung mit Referenz spiele:…; zu wenig Guthaben → 400 ohne Beef; Wiederholung bucht nichts", async () => {
    await assert.rejects(anlegen(u.ctx, A, { zielId: B, tldr: "arm" }), /Guthaben/);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.beefs"))[0].n, 0, "kein Beef ohne Einsatz");
    assert.equal(u.g.buchungen.size, 0);
    u.g.gib(A, 100); u.g.gib(B, 100); u.g.gib(C, 100); u.g.gib(D, 100);
    const b = await anlegen(u.ctx, A, { zielId: B, tldr: "Mit Einsatz" });
    assert.deepEqual([b.status, b.pot, b.einsatz, b.initiator_zahlte], ["freigabe", 10, 10, true]);
    const bu = [...u.g.buchungen.values()];
    assert.deepEqual(bu, [{ userId: A, betrag: -10, art: "abbuchung", referenz: `spiele:beef:${b.id}:eroeffnen:${A}` }]);
    assert.equal(u.g.stand(A), 90);
    // doppelter Aufruf und Job: keine zweite Buchung, Zustand bleibt
    assert.equal(await einsatzAbschliessen(u.ctx, b.id), "nichts");
    await u.sql("UPDATE spiele.beefs SET geaendert = now() - interval '5 minutes'");
    await u.job("einsatz-abgleich");
    assert.equal(u.g.buchungen.size, 1);
    assert.equal(u.g.stand(A), 90);
  });

  test("Absturz zwischen Absicht und Buchung: der Job macht weiter oder räumt auf (gleiche Referenz, nie doppelt)", async () => {
    // Absturz vor der Abbuchung, Geld da
    const b1 = await u.beef({ i: C, z: E, status: "wartet_einsatz", einsatz: 10, geaendert: "now() - interval '5 minutes'" });
    // Absturz nach der Abbuchung (Buchung ist schon da)
    u.g.gib(D, 50);
    const b2 = await u.beef({ i: D, z: E, status: "wartet_einsatz", einsatz: 10, geaendert: "now() - interval '5 minutes'" });
    await u.sql("DELETE FROM spiele.beefs WHERE id = $1", [b2]);
    const b3 = await u.beef({ i: D, z: E, status: "wartet_einsatz", einsatz: 10, geaendert: "now() - interval '5 minutes'" });
    u.g.buchungen.set(`spiele:beef:${b3}:eroeffnen:${D}`, { userId: D, betrag: -10, art: "abbuchung", referenz: `spiele:beef:${b3}:eroeffnen:${D}` });
    // Absturz vor der Abbuchung, kein Geld
    const b4 = await u.beef({ i: FREMD, z: E, status: "wartet_einsatz", einsatz: 10, geaendert: "now() - interval '5 minutes'" });
    // jung: noch nicht anfassen
    const b5 = await u.beef({ i: NIEMAND, z: E, status: "wartet_einsatz", einsatz: 10 });
    const vor = u.g.stand(C);
    const r = await u.job("einsatz-abgleich");
    assert.equal(r.einsatz, 3);
    const s = async (id: string) => (await u.sql("SELECT status, pot, initiator_zahlte FROM spiele.beefs WHERE id = $1", [id]))[0];
    assert.deepEqual(await s(b1), { status: "freigabe", pot: 10, initiator_zahlte: true });
    assert.deepEqual(await s(b3), { status: "freigabe", pot: 10, initiator_zahlte: true });
    assert.equal(await s(b4), undefined, "ohne Guthaben gelöscht");
    assert.equal((await s(b5)).status, "wartet_einsatz");
    assert.equal(u.g.stand(C), vor - 10);
    assert.equal(u.g.mit(`spiele:beef:${b3}:eroeffnen`).length, 1, "b3 wurde nicht noch einmal abgebucht");
    await u.job("einsatz-abgleich");
    assert.equal(u.g.stand(C), vor - 10);
    await u.sql("DELETE FROM spiele.beefs WHERE id IN ($1, $2, $3, $4)", [b1, b3, b4, b5]);
    u.g.buchungen.clear();
  });

  test("Anfrage und Job gleichzeitig: Einsatz, Annahme und Wette werden genau einmal gebucht, nichts wird fälschlich erstattet", async () => {
    u.g.gib(C, 50); u.g.gib(E, 50);
    const e = await u.beef({ i: C, z: E, status: "wartet_einsatz", einsatz: 10 });
    await Promise.all([einsatzAbschliessen(u.ctx, e), einsatzAbschliessen(u.ctx, e), einsatzAbschliessen(u.ctx, e)]);
    assert.equal(u.g.mit(`spiele:beef:${e}:`).length, 1);
    assert.deepEqual(await u.sql("SELECT status, pot FROM spiele.beefs WHERE id = $1", [e]), [{ status: "freigabe", pot: 10 }]);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.auszahlungen"))[0].n, 0);

    const a = await u.beef({ i: C, z: E, status: "wartet", einsatz: 10, pot: 10, izahlte: true, antwortBis: ZUKUNFT, annahme: true });
    await Promise.all([annahmeAbschliessen(u.ctx, a), annahmeAbschliessen(u.ctx, a), annahmeAbschliessen(u.ctx, a)]);
    assert.equal(u.g.mit(`spiele:beef:${a}:annehmen`).length, 1);
    assert.deepEqual(await u.sql("SELECT status, pot FROM spiele.beefs WHERE id = $1", [a]), [{ status: "aktiv", pot: 20 }]);

    await u.sql("UPDATE spiele.beefs SET endet = now() + interval '1 hour' WHERE id = $1", [a]);
    u.g.gib(D, 100);
    await u.sql("INSERT INTO spiele.beef_stimmen (beef_id, waehler_id, seite, einsatz) VALUES ($1, $2, 'ziel', 7)", [a, D]);
    await Promise.allSettled([stimmeAbschliessen(u.ctx, a, D), stimmeAbschliessen(u.ctx, a, D), stimmeAbschliessen(u.ctx, a, D)]);
    assert.equal(u.g.mit(`spiele:beef:${a}:stimme`).length, 1);
    assert.deepEqual(await u.sql("SELECT gebucht FROM spiele.beef_stimmen WHERE beef_id = $1", [a]), [{ gebucht: true }]);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.auszahlungen"))[0].n, 0);
    await u.sql("DELETE FROM spiele.beefs"); u.g.buchungen.clear();
  });

  test("Annehmen bucht den Einsatz des Ziels; zu wenig Guthaben → 400 und der Beef wartet weiter; Absturz in der Annahme holt der Job nach", async () => {
    await u.sql("DELETE FROM spiele.beefs");
    const b = await u.beef({ i: A, z: FREMD, status: "wartet", einsatz: 10, pot: 10, izahlte: true, antwortBis: ZUKUNFT });
    await assert.rejects(antworten(u.ctx, FREMD, b, "kaempfen"), /Guthaben/);
    assert.deepEqual(await u.sql("SELECT status, annahme_laeuft, pot FROM spiele.beefs WHERE id = $1", [b]), [{ status: "wartet", annahme_laeuft: false, pot: 10 }]);
    u.g.gib(FREMD, 30);
    const r = await antworten(u.ctx, FREMD, b, "kaempfen");
    assert.deepEqual([r.status, r.pot, r.ziel_zahlte], ["aktiv", 20, true]);
    assert.equal(u.g.mit(`spiele:beef:${b}:annehmen:${FREMD}`).length, 1);
    assert.equal(u.g.stand(FREMD), 20);
    // Absturz mitten in der Annahme: Absicht gesetzt, Buchung da, Status noch `wartet`
    const x = await u.beef({ i: C, z: D, status: "wartet", einsatz: 10, pot: 10, izahlte: true, antwortBis: ZUKUNFT, annahme: true, geaendert: "now() - interval '5 minutes'" });
    u.g.buchungen.set(`spiele:beef:${x}:annehmen:${D}`, { userId: D, betrag: -10, art: "abbuchung", referenz: `spiele:beef:${x}:annehmen:${D}` });
    const vorD = u.g.stand(D);
    assert.equal((await u.job("einsatz-abgleich")).annahme, 1);
    assert.deepEqual(await u.sql("SELECT status, pot, ziel_zahlte, annahme_laeuft FROM spiele.beefs WHERE id = $1", [x]), [{ status: "aktiv", pot: 20, ziel_zahlte: true, annahme_laeuft: false }]);
    assert.equal(u.g.stand(D), vorD, "nicht ein zweites Mal abgebucht");
    await u.sql("DELETE FROM spiele.beefs");
    u.g.buchungen.clear();
  });

  test("Wetten: nicht auf das eigene Beef, nur auf aktive, einmal je Person; Stimmen vor dem Ende nur Summen, danach die Liste", async () => {
    u.g.gib(C, 100); u.g.gib(D, 100); u.g.gib(E, 100);
    const vorC = u.g.stand(C);
    const b = await u.beef({ i: A, z: B, status: "aktiv", einsatz: 10, pot: 20, izahlte: true, zzahlte: true, endet: ZUKUNFT });
    assert.equal((await u.api("a", `/beef/${b}/stimme`, "POST", { seite: "initiator", einsatz: 5 })).status, 400, "eigenes Beef");
    assert.equal((await u.api("b", `/beef/${b}/stimme`, "POST", { seite: "ziel", einsatz: 5 })).status, 400);
    assert.equal((await u.api("c", `/beef/${b}/stimme`, "POST", { seite: "mitte", einsatz: 5 })).status, 400);
    assert.equal((await u.api("c", `/beef/${b}/stimme`, "POST", { seite: "initiator", einsatz: 0 })).status, 400);
    assert.equal((await u.api("c", `/beef/${b}/stimme`, "POST", { seite: "initiator", einsatz: 40 })).status, 200);
    assert.equal((await u.api("c", `/beef/${b}/stimme`, "POST", { seite: "ziel", einsatz: 5 })).status, 409);
    assert.equal((await u.api("d", `/beef/${b}/stimme`, "POST", { seite: "initiator", einsatz: 20 })).status, 200);
    assert.equal((await u.api("e", `/beef/${b}/stimme`, "POST", { seite: "ziel", einsatz: 10 })).status, 200);
    assert.equal((await u.api("fremd", `/beef/${b}/stimme`, "POST", { seite: "ziel", einsatz: 500 })).status, 400, "kein Guthaben");
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.beef_stimmen WHERE waehler_id = $1", [FREMD]))[0].n, 0);
    assert.equal(u.g.stand(C), vorC - 40);
    assert.equal(u.g.mit(`spiele:beef:${b}:stimme:`).length, 3);
    const vor = await (await u.api("fremd", `/beef/${b}/stimmen`)).json();
    assert.deepEqual(vor, { summen: { initiator: 60, ziel: 10, anzahl: 3 } });
    assert.doesNotMatch(JSON.stringify(vor), new RegExp(C));
    const det = await (await u.api("c", `/beef/${b}`)).json();
    assert.deepEqual([det.summen.initiator, det.eigeneStimme, det.wetten, det.du], [60, { seite: "initiator", einsatz: 40 }, true, null]);
    await u.sql("UPDATE spiele.beefs SET status = 'spiel_bereit', spiel_frist = now() + interval '1 hour' WHERE id = $1", [b]);
    assert.equal((await u.api("fremd", `/beef/${b}/stimme`, "POST", { seite: "ziel", einsatz: 1 })).status, 400, "nicht mehr aktiv");
    await u.spiel(b, { initiator: null, ziel: null }, { zugFrist: ZUKUNFT, ibereit: true, zbereit: true });
    await u.sql("UPDATE spiele.beefs SET status = 'im_spiel' WHERE id = $1", [b]);

    // Auflösung: A gewinnt. Gesamt = Pot 20 + Wetten 70 = 90. Sieger 30 % = 27; Wetter-Topf 60 % = 54, Stück 5 % = 4, höchstens 20 % = 18.
    assert.equal(await schliesse(u.ctx, b, "initiator"), true);
    const g = (ref: string) => u.g.buchungen.get(ref);
    assert.deepEqual(g(`spiele:beef:${b}:sieger`), { userId: A, betrag: 27, art: "gutschrift", referenz: `spiele:beef:${b}:sieger` });
    const wc = g(`spiele:beef:${b}:wette:${C}`)!, wd = g(`spiele:beef:${b}:wette:${D}`)!;
    assert.equal(wc.betrag + wd.betrag <= 54, true);
    assert.ok(wc.betrag > 0 && wd.betrag > 0 && wc.betrag <= 18 && wd.betrag <= 18);
    assert.equal(g(`spiele:beef:${b}:wette:${E}`), undefined, "falsche Seite bekommt nichts");
    assert.equal(u.g.mit(`spiele:beef:${b}:`).filter((x) => x.art === "gutschrift").length, 3);
    assert.deepEqual(await u.sql("SELECT count(*)::int AS n FROM spiele.auszahlungen WHERE beef_id = $1 AND erledigt IS NOT NULL", [b]), [{ n: 3 }]);
    const nach = await (await u.api("fremd", `/beef/${b}/stimmen`)).json();
    assert.equal(nach.stimmen.length, 3);
    // Wiederholen bucht nichts doppelt
    const vorA = u.g.stand(A);
    await u.job("einsatz-abgleich");
    assert.equal(u.g.stand(A), vorA);
    await u.sql("DELETE FROM spiele.beefs"); u.g.buchungen.clear();
  });

  test("Port fällt aus: die Gutschrift bleibt offen und der Job holt sie genau einmal nach", async () => {
    const b = await u.beef({ i: A, z: B, status: "im_spiel", einsatz: 10, pot: 20, izahlte: true, zzahlte: true });
    await u.spiel(b, { initiator: null, ziel: null }, { zugFrist: ZUKUNFT, ibereit: true, zbereit: true });
    u.g.ausfall(1);
    const vor = u.g.stand(B);
    assert.equal(await schliesse(u.ctx, b, "ziel"), true);
    assert.deepEqual(await u.sql("SELECT count(*)::int AS n FROM spiele.auszahlungen WHERE erledigt IS NULL"), [{ n: 1 }]);
    assert.equal(u.g.stand(B), vor);
    assert.equal((await u.job("einsatz-abgleich")).auszahlungen, 1);
    assert.equal(u.g.stand(B), vor + 6, "30 % von 20");
    assert.equal((await u.job("einsatz-abgleich")).auszahlungen, 0);
    assert.equal(u.g.stand(B), vor + 6);
    await u.sql("DELETE FROM spiele.beefs"); u.g.buchungen.clear();
  });

  test("Unentschieden und Kneifen erstatten Einsätze und Wetten; Ablehnen erstattet den Einsatz des Initiators (mit Audit)", async () => {
    // Unentschieden
    const t = await u.beef({ i: A, z: B, status: "im_spiel", einsatz: 10, pot: 20, izahlte: true, zzahlte: true });
    await u.sql("INSERT INTO spiele.beef_stimmen (beef_id, waehler_id, seite, einsatz, gebucht) VALUES ($1, $2, 'ziel', 7, true), ($1, $3, 'initiator', 9, false)", [t, C, D]);
    await u.spiel(t, { initiator: null, ziel: null }, { zugFrist: ZUKUNFT, ibereit: true, zbereit: true });
    const vor = ["A", "B", "C", "D"].map((_, i) => u.g.stand([A, B, C, D][i]!));
    await schliesse(u.ctx, t, null);
    assert.deepEqual([A, B, C, D].map((x, i) => u.g.stand(x) - vor[i]!), [10, 10, 7, 0], "die nicht gebuchte Wette zählt nicht");
    assert.deepEqual(u.g.mit(`spiele:beef:${t}:sieger`), []);
    await schliesse(u.ctx, t, null);
    assert.equal(u.g.stand(A) - vor[0]!, 10);
    // Kneifen: der Initiator bekommt seinen Einsatz zurück
    const k = await u.beef({ i: C, z: E, status: "wartet", einsatz: 10, pot: 10, izahlte: true, antwortBis: ZUKUNFT });
    const vc = u.g.stand(C);
    await antworten(u.ctx, E, k, "kneifen");
    assert.equal(u.g.stand(C), vc + 10);
    // Ablehnen
    const x = await u.beef({ i: D, z: E, status: "freigabe", einsatz: 10, pot: 10, izahlte: true });
    const vd = u.g.stand(D);
    assert.equal((await u.api("b", `/beef/${x}/ablehnen`, "DELETE")).status, 403);
    assert.equal(u.g.stand(D), vd);
    assert.equal((await u.api("mod", `/beef/${x}/ablehnen`, "DELETE")).status, 204);
    assert.equal(u.g.stand(D), vd + 10);
    assert.equal((await u.api("mod", `/beef/${x}/ablehnen`, "DELETE")).status, 400);
    assert.equal(u.g.stand(D), vd + 10);
    assert.ok((await u.sql("SELECT aktion, ziel FROM kernel.audit WHERE modul = 'spiele'")).some((r) => r.aktion === "beef_abgelehnt" && r.ziel === x));
    await u.sql("DELETE FROM spiele.beefs"); u.g.buchungen.clear();
  });

  test("Kommentar-Bonus: die ersten drei je Person und Beef, parallel nicht mehr; nach der Config richtig hoch", async () => {
    const b = await u.beef({ i: A, z: B, status: "aktiv", endet: ZUKUNFT });
    const vor = u.g.stand(E);
    await Promise.all(Array.from({ length: 5 }, (_, i) => u.api("e", `/beef/${b}/kommentar`, "POST", { inhalt: `Kommentar ${i}` })));
    assert.equal(u.g.stand(E) - vor, 15);
    assert.equal(u.g.mit(`spiele:beef:${b}:kommentar:${E}:`).length, 3);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.beef_kommentare WHERE beef_id = $1", [b]))[0].n, 5);
    await u.sql("DELETE FROM spiele.beefs"); u.g.buchungen.clear();
  });

  test("Löschen mit laufendem Beef: die Gegenseite und Wetter bekommen ihr Geld zurück, die Person nicht (Konto weg); wiederholbar", async () => {
    const b = await u.beef({ i: A, z: B, status: "aktiv", einsatz: 10, pot: 20, izahlte: true, zzahlte: true, endet: ZUKUNFT });
    await u.sql("INSERT INTO spiele.beef_stimmen (beef_id, waehler_id, seite, einsatz, gebucht) VALUES ($1, $2, 'ziel', 7, true)", [b, C]);
    const v = [A, B, C].map((x) => u.g.stand(x));
    await personLoeschen(u.ctx, A);
    await personLoeschen(u.ctx, A);
    assert.deepEqual([A, B, C].map((x, i) => u.g.stand(x) - v[i]!), [0, 10, 7]);
    assert.equal((await u.sql("SELECT count(*)::int AS n FROM spiele.beefs"))[0].n, 0);
  });

  test("freigeben und Einsatz-Modul-Funktionen direkt: ein Beef in der Freigabe wird nicht zweimal freigegeben (parallel)", async () => {
    const b = await u.beef({ i: C, z: D, status: "freigabe" });
    const rs = await Promise.allSettled([freigeben(u.ctx, MOD, b), freigeben(u.ctx, MOD, b), freigeben(u.ctx, MOD, b)]);
    assert.equal(rs.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await u.events("spiele.beef_angefragt")).filter((e) => e.beefId === b).length, 1);
    await u.sql("DELETE FROM spiele.beefs");
  });

  test("Einstellungen: ctx.einstellungen liefert die Config mit den Geldwerten", async () => {
    const c = await u.ctx.einstellungen.lesen();
    assert.deepEqual([c.einsatz, c.wetten, c.kommentarBonus], [10, true, 5]);
  });
});
