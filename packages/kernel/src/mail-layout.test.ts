import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { z } from "zod";
import { ladeKernel } from "./kernel";
import { alsText, bausteine, mailFarben, mailLayout } from "./mail-layout";
import type { ModulManifest } from "./manifest";

describe("Mail-Layout (k10)", () => {
  test("Farben aus den hellen Tokens, Nicht-Hex fällt auf Standard; Bausteine escapen; Knopf nur https", () => {
    const f = mailFarben({ bg: "#efede8", text: "#1b1f1d", "text-soft": "color-mix(in srgb, red 50%, blue)", accent: "#2f5d62", "on-accent": "#fff" });
    assert.deepEqual([f.bg, f.text, f.leise, f.akzent, f.aufAkzent], ["#efede8", "#1b1f1d", "#555555", "#2f5d62", "#fff"]);
    const b = bausteine(f);
    assert.match(b.absatz("<script>x</script> & so").html, /&lt;script&gt;x&lt;\/script&gt; &amp; so/);
    assert.match(b.knopf("https://a.example/?a=1&b=2", "Los").html, /href="https:\/\/a.example\/\?a=1&amp;b=2".*background:#2f5d62|background:#2f5d62.*href="https:\/\/a.example\/\?a=1&amp;b=2"/s);
    for (const boese of ["javascript:alert(1)", "http://evil.example", "data:text/html,x"]) assert.throws(() => b.knopf(boese, "x"), /nur mit https/);
  });

  test("Rahmen: Titel escaped, Fußzeile aus Marke; Textfassung mit Link und Fakten, ohne Vorschau", () => {
    const f = mailFarben({});
    const b = bausteine(f);
    const html = mailLayout({ name: "Halde", rechtlicherName: "Halde GmbH", adresse: "Weg 1\n1010 Wien", email: "hallo@halde.example" }, f, "de",
      { titel: "<b>Hi</b>", vorschau: "geheime vorschau", grund: "Du hast bestellt.", inhalt: [b.absatz("Hallo & so"), b.fakten([["Summe", "53,90 €"]]), b.knopf("https://x.example/y", "Ansehen")] });
    assert.match(html, /<html lang="de">/);
    assert.match(html, /&lt;b&gt;Hi&lt;\/b&gt;/);
    assert.match(html, /Halde GmbH · Weg 1, 1010 Wien · hallo@halde.example/);
    const t = alsText(html);
    assert.match(t, /Hallo & so/);
    assert.match(t, /Summe {2}53,90 €/);
    assert.match(t, /Ansehen: https:\/\/x.example\/y/);
    assert.doesNotMatch(t, /geheime vorschau/);
  });

  test("Vorlage aus dem Modul mit ctx.mail.layout: Marke und Akzent des Mandanten, Text aus dem Wörterbuch", async () => {
    const laden: ModulManifest<any> = {
      name: "laden", version: "0.1.0", zweck: "Laden.", braucht: [], rechte: [], routen: () => [], migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
      texte: { de: { danke: "Danke für Bestellung {nr}." } },
      mails: { bestaetigung: { daten: z.object({ nr: z.number() }), erstelle: (d: { nr: number }, ctx) => ({
        betreff: `Bestellung ${d.nr}`,
        ...ctx.mail.layout({ titel: "Danke!", vorschau: "Bestellung", grund: "Du hast bei uns bestellt.", inhalt: [ctx.mail.bausteine.absatz(ctx.text("danke", { nr: d.nr }))] }),
      }) } },
    };
    const k = await ladeKernel({
      manifeste: [laden], log: () => {},
      tenant: { slug: "halde", module: { laden: {} }, marke: { name: "Halde", email: "hallo@halde.example" }, theme: { tokens: { accent: "#2f5d62" } } },
    });
    const g = k.module.find((m) => m.manifest.name === "laden")!;
    const m = await g.manifest.mails!.bestaetigung!.erstelle({ nr: 7 }, g.kontext);
    assert.equal(m.betreff, "Bestellung 7");
    assert.match(m.html!, /Halde<\/td>/);
    assert.match(m.html!, /Danke für Bestellung 7\./);
    assert.match(m.text, /^Halde\n+Danke!\n+Danke für Bestellung 7\.\n+Halde · hallo@halde.example\nDu hast bei uns bestellt\.$/);
    await k.stoppen();
  });
});
