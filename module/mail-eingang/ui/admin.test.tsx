import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Api } from "@mylib/web";
import { admin, FreigabeSeite, freigeben, idAusSuche, korrigiereKategorie, PosteingangSeite, type ListeDaten, type MailDetail, type MailZeile } from "./admin";

const keinNetz = (() => Promise.reject(new Error("kein Netz im Test"))) as unknown as Api;
const zeile = (o: Partial<MailZeile> = {}): MailZeile => ({
  id: "m1", absender: "a@beispiel.test", betreff: "Hallo <b>Welt</b>", kategorie: "anfrage", eingegangen: "2026-12-16T10:00:00Z", status: "eingestuft", aktion: null,
  entwurf: { id: "d1", status: "offen" }, ...o,
});
const liste = (o: Partial<ListeDaten> = {}): ListeDaten => ({ mails: [zeile()], weiter: null, autoSend: false, ...o });
const detail = (o: Partial<MailDetail> = {}): MailDetail => ({
  id: "m1", absender: "a@beispiel.test", betreff: "Betreff <i>", text: "Mailtext <script>alert(1)</script>", kategorie: "anfrage", eingegangen: "2026-12-16T10:00:00Z",
  status: "eingestuft", aktion: null, autoAntwort: false, autoSend: false,
  entwurf: { id: "d1", status: "offen", empfaenger: "a@beispiel.test", betreff: "Re: Betreff", text: "Guten Tag <b>fett</b>" }, ...o,
});

describe("mail-eingang: Admin-Seiten", () => {
  test("Seiten: Posteingang mit Recht lesen, Freigabe mit Recht freigeben", () => {
    assert.deepEqual(admin.map((s) => [s.pfad, s.titel, s.recht]), [
      ["/admin/mail-eingang", "Posteingang", "mail-eingang.lesen"],
      ["/admin/mail-eingang/freigabe", "Freigabe", "mail-eingang.freigeben"],
    ]);
  });

  test("Posteingang: Spalten, Status, Entwurf ja/nein, Mailtext nie als HTML, Weitere laden nur mit Zeiger", () => {
    const h = renderToStaticMarkup(<PosteingangSeite api={keinNetz} start={liste({ mails: [zeile(), zeile({ id: "m2", entwurf: null, kategorie: null, status: "neu" })], weiter: "zeiger" })} />);
    for (const t of ["Absender", "Betreff", "Kategorie", "Eingegangen", "Status", "Entwurf"]) assert.match(h, new RegExp(`<th>${t}</th>`));
    assert.match(h, /Hallo &lt;b&gt;Welt&lt;\/b&gt;/);
    assert.doesNotMatch(h, /<b>Welt/);
    assert.match(h, /ja, offen/);
    assert.match(h, /<td>nein<\/td>/);
    assert.match(h, /<td>Neu<\/td>/);
    assert.match(h, /href="\/admin\/mail-eingang\/freigabe\?id=m1"/);
    assert.match(h, /Weitere laden/);
    assert.doesNotMatch(renderToStaticMarkup(<PosteingangSeite api={keinNetz} start={liste()} />), /Weitere laden/);
    assert.match(renderToStaticMarkup(<PosteingangSeite api={keinNetz} start={liste({ mails: [] })} />), /Keine Mails/);
    assert.match(renderToStaticMarkup(<PosteingangSeite api={keinNetz} />), /aria-busy="true"/);
  });

  test("Hinweis nur, wenn auto_send an ist", () => {
    assert.match(renderToStaticMarkup(<PosteingangSeite api={keinNetz} start={liste({ autoSend: true })} />), /Automatisches Senden ist an/);
    assert.doesNotMatch(renderToStaticMarkup(<PosteingangSeite api={keinNetz} start={liste()} />), /Automatisches Senden/);
    assert.match(renderToStaticMarkup(<FreigabeSeite api={keinNetz} id="m1" start={detail({ autoSend: true })} />), /Automatisches Senden ist an/);
    assert.doesNotMatch(renderToStaticMarkup(<FreigabeSeite api={keinNetz} id="m1" start={detail()} />), /Automatisches Senden/);
  });

  test("Freigabe: Mail und Entwurf nebeneinander, Texte escaped (kein HTML), Knopf nur bei offenem Entwurf", () => {
    const h = renderToStaticMarkup(<FreigabeSeite api={keinNetz} id="m1" start={detail()} />);
    assert.match(h, /Mailtext &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(h, /<script>|<i>|<b>fett/);
    assert.match(h, /Guten Tag &lt;b&gt;fett&lt;\/b&gt;/);
    assert.match(h, /<textarea[^>]*>Guten Tag/);
    assert.match(h, /Freigeben und senden/);
    assert.doesNotMatch(h, /<button[^>]*disabled=""[^>]*>Freigeben und senden/);
    assert.match(h, /Kategorie korrigieren/);
    assert.match(h, />Mail löschen</);

    const gesendet = renderToStaticMarkup(<FreigabeSeite api={keinNetz} id="m1" start={detail({ entwurf: { id: "d1", status: "gesendet", empfaenger: "a@b.test", betreff: "Re", text: "x" } })} />);
    assert.match(gesendet, /<button[^>]*disabled=""[^>]*>Gesendet/);
    assert.match(renderToStaticMarkup(<FreigabeSeite api={keinNetz} id="m1" start={detail({ entwurf: null, text: null })} />), /keinen Entwurf/);
    assert.match(renderToStaticMarkup(<FreigabeSeite api={keinNetz} id="m1" />), /aria-busy="true"/);
  });

  test("Freigabe ohne ?id: Auswahl der Mails mit offenem Entwurf", () => {
    const h = renderToStaticMarkup(<FreigabeSeite api={keinNetz} startOffen={liste({ mails: [zeile(), zeile({ id: "m2", entwurf: null }), zeile({ id: "m3", entwurf: { id: "d3", status: "gesendet" } })] })} />);
    assert.match(h, /href="\/admin\/mail-eingang\/freigabe\?id=m1"/);
    assert.doesNotMatch(h, /id=m2|id=m3/);
    assert.match(renderToStaticMarkup(<FreigabeSeite api={keinNetz} startOffen={liste({ mails: [] })} />), /Keine Entwürfe/);
    assert.equal(idAusSuche("?id=abc-1"), "abc-1");
    assert.equal(idAusSuche(""), "");
  });

  test("Freigabe schickt { text }, Korrektur schickt { kategorie }", async () => {
    const gesendet: unknown[] = [];
    const api = (async (pfad: string, a: unknown) => { gesendet.push([pfad, a]); return {}; }) as unknown as Api;
    await freigeben(api, "d/1", "Bearbeitet");
    await korrigiereKategorie(api, "m1", "rechnung");
    assert.deepEqual(gesendet, [
      ["/api/mail-eingang/entwuerfe/d%2F1/freigeben", { methode: "POST", body: { text: "Bearbeitet" } }],
      ["/api/mail-eingang/m1/kategorie", { methode: "POST", body: { kategorie: "rechnung" } }],
    ]);
  });
});
