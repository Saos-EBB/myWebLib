import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { admin, AdminMeldungen, AdminSperren, inhaltsLink, sperrBody, type Meldung } from "./admin";

const keinApi = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const m: Meldung = { id: "m1", melderId: "u1", gemeldetId: "u2", quelle: "board", inhaltId: "b1", grund: "spam", text: "Werbung <b>", status: "offen", erstellt: "2026-12-16T10:00:00Z", offenGegenPerson: 2 };

describe("moderation: Admin", () => {
  test("Seiten brauchen moderation.bearbeiten", () => {
    assert.deepEqual(admin.map((a) => [a.pfad, a.recht]), [["/admin/moderation", "moderation.bearbeiten"], ["/admin/moderation/sperren", "moderation.bearbeiten"]]);
  });
  test("Meldungen: Grund, Text escaped, Link ins Brett, Zahl offener Meldungen, Abschließen; leer → Hinweis", () => {
    const h = renderToStaticMarkup(<AdminMeldungen api={keinApi} start={[m, { ...m, id: "m2", quelle: "chat", offenGegenPerson: 1 }]} />);
    assert.match(h, /<strong>spam<\/strong>/);
    assert.match(h, /Werbung &lt;b&gt;/);
    assert.match(h, /href="\/board\/b1"/);
    assert.match(h, /2 offene Meldungen gegen diese Person/);
    assert.match(h, /Erledigt/);
    assert.match(h, /Verwerfen/);
    assert.equal((h.match(/Inhalt ansehen/g) ?? []).length, 1);
    assert.match(renderToStaticMarkup(<AdminMeldungen api={keinApi} start={[]} />), /Keine offenen Meldungen/);
    assert.equal(inhaltsLink({ quelle: "chat", inhaltId: "x" }), null);
  });
  test("Sperren: Liste mit Aufheben, Formular; Body mit und ohne Stunden", () => {
    const h = renderToStaticMarkup(<AdminSperren api={keinApi} start={[
      { id: "s1", userId: "u2", von: "u9", grund: "Spam", bis: null, erstellt: "2026-12-16T10:00:00Z" },
      { id: "s2", userId: "u3", von: "u9", grund: "Streit", bis: "2026-12-20T10:00:00Z", erstellt: "2026-12-16T10:00:00Z" },
    ]} />);
    assert.match(h, /bis zur Aufhebung/);
    assert.match(h, /bis 20\.12\.2026/);
    assert.equal((h.match(/Aufheben<\/button>/g) ?? []).length, 2);
    assert.match(h, /Person sperren/);
    assert.deepEqual(sperrBody({ userId: " u1 ", grund: " Spam ", stunden: "72" }), { userId: "u1", grund: "Spam", stunden: 72 });
    assert.deepEqual(sperrBody({ userId: "u1", grund: "x", stunden: "" }), { userId: "u1", grund: "x" });
    assert.deepEqual(sperrBody({ userId: "u1", grund: "x", stunden: "-3" }), { userId: "u1", grund: "x" });
  });
});
