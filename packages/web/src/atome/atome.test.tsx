import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";
import { renderToString } from "react-dom/server";
import { Button, Card, Input, MAX_TOASTS, Toasts, toasts, zeigeToast } from "./index.js";

describe("Atome", () => {
  test("Button: type=button als Standard, Variante als Klasse", () => {
    assert.equal(renderToString(<Button>Ok</Button>), '<button type="button" class="mylib-btn mylib-btn--primaer">Ok</button>');
    assert.match(renderToString(<Button variante="leise" type="submit" className="x">Ok</Button>), /type="submit" class="mylib-btn mylib-btn--leise x"/);
  });

  test("Input: Label, Hinweis, Fehler verknüpft", () => {
    const h = renderToString(<Input id="mail" label="E-Mail" hinweis="Wir schreiben nie Werbung." fehler="Pflichtfeld" />);
    assert.match(h, /<label for="mail">E-Mail<\/label>/);
    assert.match(h, /<input id="mail" aria-invalid="true" aria-describedby="mail-hinweis mail-fehler"\/>/);
    assert.match(h, /<p id="mail-fehler" class="mylib-feld-fehler" role="alert">Pflichtfeld<\/p>/);
    assert.doesNotMatch(renderToString(<Input label="Name" />), /aria-invalid|aria-describedby/);
  });

  test("Card", () => {
    assert.equal(renderToString(<Card>x</Card>), '<div class="mylib-card">x</div>');
  });

  test("Toast: Warteschlange begrenzt, verschwindet nach Dauer, Fehler bleiben", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      toasts.value = [];
      zeigeToast("eins");
      const fehler = zeigeToast("kaputt", { art: "fehler" });
      for (let i = 0; i < MAX_TOASTS; i++) zeigeToast(`n${i}`, { dauerMs: 1000 });
      assert.equal(toasts.value.length, MAX_TOASTS);
      assert.ok(!toasts.value.some((t) => t.id === fehler), "ältester fällt raus");
      mock.timers.tick(1000);
      assert.equal(toasts.value.length, 0);
      zeigeToast("bleibt", { art: "fehler" });
      mock.timers.tick(60_000);
      assert.equal(toasts.value.length, 1);
      const h = renderToString(<Toasts />);
      assert.match(h, /aria-live="polite"/);
      assert.match(h, /role="alert"><span>bleibt<\/span><button type="button" aria-label="Schließen">/);
    } finally {
      mock.timers.reset();
      toasts.value = [];
    }
  });
});
