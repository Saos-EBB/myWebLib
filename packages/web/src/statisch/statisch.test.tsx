import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { baueRegistry, rendereSeite, jsonImSkript } from "./index.js";
import type { BlockDef } from "../bloecke.js";

const text: BlockDef = { typ: "demo.text", titel: "Text", ansicht: ({ daten, anker }: { daten: { t: string }; anker?: string }) => <section id={anker}><p>{daten.t}</p></section> };
const registry = baueRegistry([{ name: "demo", bloecke: [text] }]);
const rahmen = { name: "Demo <Lokal>", logo: "/logo.svg", fusszeile: "© Demo", navigation: [{ label: "Karte", pfad: "#karte" }], rechtslinks: [{ label: "Impressum", pfad: "/dsgvo/impressum" }, { label: "Datenschutz", pfad: "/dsgvo/datenschutz" }] };
const optionen = {
  sprache: "de", urlPfad: "/", registry, rahmen, assets: { js: ["/assets/insel-abc.js"], css: ["/assets/insel-abc.css"] },
  seite: { pfad: "start", titel: "Demo \"Start\"", beschreibung: "Beschreibung & mehr", bloecke: [{ typ: "demo.text", anker: "karte", daten: { t: "Hallo </script><b>" } }] },
};

describe("Static Export: rendereSeite", () => {
  test("HTML mit lang, title, description, Theme-Link, Assets und Seitendaten", () => {
    const h = rendereSeite(optionen);
    assert.match(h, /^<!doctype html>\n<html lang="de">/);
    assert.match(h, /<title>Demo &quot;Start&quot;<\/title>/);
    assert.match(h, /<meta name="description" content="Beschreibung &amp; mehr">/);
    assert.match(h, /<link rel="stylesheet" href="\/api\/kernel\/theme\.css">/);
    assert.match(h, /<script type="module" src="\/assets\/insel-abc\.js">/);
    assert.match(h, /<link rel="stylesheet" href="\/assets\/insel-abc\.css">/);
    assert.match(h, /<section id="karte">/);
    assert.match(h, /<a href="#karte">Karte<\/a>/);
    assert.match(h, /<footer class="mylib-fuss">.*Impressum.*Datenschutz/s);
    assert.match(h, /<script id="seiten-daten" type="application\/json">/);
  });
  test("Inhalt kann das <script> nicht verlassen und wird escaped", () => {
    const h = rendereSeite(optionen);
    assert.doesNotMatch(h, /<\/script><b>/);
    assert.match(h, /Hallo &lt;\/script&gt;&lt;b&gt;/);
    const daten = /<script id="seiten-daten" type="application\/json">(.*?)<\/script>/s.exec(h)![1]!;
    assert.equal(JSON.parse(daten).seite.bloecke[0].daten.t, "Hallo </script><b>");
    assert.equal(jsonImSkript({ a: "<" }), '{"a":"\\u003c"}');
  });
  test("Canonical/og nur mit basisUrl; JSON-LD wenn gegeben", () => {
    assert.doesNotMatch(rendereSeite(optionen), /canonical|og:url|ld\+json/);
    const h = rendereSeite({ ...optionen, basisUrl: "https://demo.example", bild: "/buehne/1.webp", jsonLd: { "@type": "Restaurant" } });
    assert.match(h, /<link rel="canonical" href="https:\/\/demo\.example\/">/);
    assert.match(h, /og:image" content="https:\/\/demo\.example\/buehne\/1\.webp"/);
    assert.match(h, /<script type="application\/ld\+json">\{"@type":"Restaurant"\}<\/script>/);
  });
  test("unbekannter Block-Typ lässt den Export scheitern statt leer zu rendern", () => {
    assert.throws(() => rendereSeite({ ...optionen, seite: { ...optionen.seite, bloecke: [{ typ: "demo.weg", daten: {} }] } }), /unbekannt/);
  });
  test("Registry: Typ muss zum Modul gehören und eindeutig sein", () => {
    assert.throws(() => baueRegistry([{ name: "andere", bloecke: [text] }]), /gehört nicht zum Modul/);
    assert.throws(() => baueRegistry([{ name: "demo", bloecke: [text, text] }]), /doppelt/);
  });
});
