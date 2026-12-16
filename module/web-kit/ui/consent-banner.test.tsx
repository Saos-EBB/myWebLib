import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { EinwilligungenVerwalten, EinwilligungsBanner, VorDemLaden } from "./consent-banner";

class Speicher {
  readonly m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}
const zwecke = [
  { zweck: "video", titel: "Videos", text: "Lädt Videos von einem Fremdanbieter.", version: "1" },
  { zweck: "karte", titel: "Karte", text: "Lädt eine Karte.", version: "1" },
];

describe("web-kit: Einwilligungs-Banner", () => {
  test("ohne Entscheidung sichtbar: beide Knöpfe gleiche Variante, Auswahl je Zweck, Datenschutz-Link", () => {
    const h = renderToStaticMarkup(<EinwilligungsBanner zwecke={zwecke} angemeldet={false} datenschutzHref="/datenschutz" umgebung={{ speicher: new Speicher() }} />);
    assert.match(h, /role="dialog"|role="region"/);
    assert.match(h, /Alle erlauben/);
    assert.match(h, /Nur Notwendige/);
    const alle = h.match(/<button[^>]*class="([^"]*)"[^>]*>Alle erlauben/)![1];
    const notw = h.match(/<button[^>]*class="([^"]*)"[^>]*>Nur Notwendige/)![1];
    assert.equal(alle, notw, "gleichwertige Knöpfe, keine Hervorhebung");
    assert.equal((h.match(/type="checkbox"/g) ?? []).length, 2);
    assert.doesNotMatch(h, /checked/, "nichts vorangekreuzt");
    assert.match(h, /href="\/datenschutz"/);
    assert.match(h, /Videos/);
  });

  test("mit Entscheidung für alle Zwecke (auch Ablehnung) bleibt der Banner leer; ein offener Zweck zeigt ihn", () => {
    const s = new Speicher();
    s.setItem("mylib-video-consent", "1");
    s.setItem("mylib-karte-consent", "0");
    assert.equal(renderToStaticMarkup(<EinwilligungsBanner zwecke={zwecke} angemeldet={false} datenschutzHref="/d" umgebung={{ speicher: s }} />), "");
    s.removeItem("mylib-karte-consent");
    const h = renderToStaticMarkup(<EinwilligungsBanner zwecke={zwecke} angemeldet={false} datenschutzHref="/d" umgebung={{ speicher: s }} />);
    assert.match(h, /Karte/);
    assert.doesNotMatch(h, /Videos/, "bereits entschiedener Zweck wird nicht erneut gefragt");
  });

  test("Config consent:false oder keine Zwecke: nichts", () => {
    assert.equal(renderToStaticMarkup(<EinwilligungsBanner zwecke={zwecke} angemeldet={false} datenschutzHref="/d" aktiv={false} umgebung={{ speicher: new Speicher() }} />), "");
    assert.equal(renderToStaticMarkup(<EinwilligungsBanner zwecke={[]} angemeldet={false} datenschutzHref="/d" umgebung={{ speicher: new Speicher() }} />), "");
  });

  test("Beschriftungen überschreibbar", () => {
    const h = renderToStaticMarkup(<EinwilligungsBanner zwecke={zwecke} angemeldet={false} datenschutzHref="/d" texte={{ alle: "Accept all", notwendige: "Necessary only" }} umgebung={{ speicher: new Speicher() }} />);
    assert.match(h, /Accept all/);
    assert.match(h, /Necessary only/);
  });
});

describe("web-kit: VorDemLaden und Verwalten", () => {
  test("ohne Einwilligung Platzhalter mit Text, die Kinder kommen nicht", () => {
    const h = renderToStaticMarkup(<VorDemLaden zweck="video" text="Video von Fremdanbieter laden?" version="1" angemeldet={false} umgebung={{ speicher: new Speicher() }}><iframe title="v" src="https://fremd.example/v" /></VorDemLaden>);
    assert.match(h, /Video von Fremdanbieter laden\?/);
    assert.doesNotMatch(h, /iframe/);
  });

  test("abgelehnt (0) zeigt weiter den Platzhalter; mit Einwilligung die Kinder", () => {
    const s = new Speicher();
    s.setItem("mylib-video-consent", "0");
    const mit = (sp: Speicher) => renderToStaticMarkup(<VorDemLaden zweck="video" text="T" version="1" angemeldet={false} umgebung={{ speicher: sp }}><p>Inhalt</p></VorDemLaden>);
    assert.doesNotMatch(mit(s), /Inhalt/);
    s.setItem("mylib-video-consent", "1");
    assert.match(mit(s), /<p>Inhalt<\/p>/);
  });

  test("EinwilligungenVerwalten: ein Schalter je Zweck, Stand aus dem Browser", () => {
    const s = new Speicher();
    s.setItem("mylib-video-consent", "1");
    const h = renderToStaticMarkup(<EinwilligungenVerwalten zwecke={zwecke} angemeldet={false} umgebung={{ speicher: s }} />);
    assert.equal((h.match(/type="checkbox"/g) ?? []).length, 2);
    assert.equal((h.match(/checked=""/g) ?? []).length, 1);
    assert.equal(renderToStaticMarkup(<EinwilligungenVerwalten zwecke={zwecke} angemeldet={false} aktiv={false} umgebung={{ speicher: s }} />), "");
  });
});
