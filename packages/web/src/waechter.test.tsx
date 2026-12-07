import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToString } from "react-dom/server";
import { Ansicht, RouterProvider } from "./react.js";
import { GAST, sichererZurueck, SpaRouter } from "./router.js";
import { ladeSeiten, type SeiteDef } from "./seiten.js";
import { fakeUmgebung } from "./testhilfe.js";

const A = () => <p>ok</p>;
const blog: SeiteDef[] = [
  { pfad: "/blog", ansicht: A, oeffentlich: true },
  { pfad: "/blog/entwuerfe", ansicht: A, angemeldet: true },
  { pfad: "/blog/neu", ansicht: A, recht: "blog.schreiben" },
];

const art = (r: SpaRouter): string => r.status.value.art;

async function router(start: string) {
  const { seiten, fehler } = await ladeSeiten({ module: [{ name: "blog", seiten: true }], quellen: { blog: async () => ({ seiten: blog }) } });
  assert.deepEqual(fehler, []);
  const u = fakeUmgebung(start);
  return { r: new SpaRouter(seiten, u, { anmeldePfad: "/anmelden" }), u };
}

describe("Wächter", () => {
  test("genau eine Angabe je Seite, Recht nur aus dem eigenen Modul", async () => {
    const { fehler } = await ladeSeiten({
      module: [{ name: "blog", seiten: true }],
      quellen: { blog: async () => ({ seiten: [
        { pfad: "/blog/a", ansicht: A } as unknown as SeiteDef,
        { pfad: "/blog/b", ansicht: A, oeffentlich: true, recht: "blog.x" } as unknown as SeiteDef,
        { pfad: "/blog/c", ansicht: A, recht: "shop.verwalten" },
      ] }) },
    });
    assert.deepEqual(fehler, [
      "Modul 'blog': Seite /blog/a braucht genau eins von recht, angemeldet, oeffentlich",
      "Modul 'blog': Seite /blog/b braucht genau eins von recht, angemeldet, oeffentlich",
      "Modul 'blog': Seite /blog/c nutzt fremdes Recht 'shop.verwalten'",
    ]);
  });

  test("Gast: öffentlich ja, geschützt → Anmeldung mit zurueck", async () => {
    const { r } = await router("/blog");
    assert.equal(art(r), "seite");
    r.navigiere("/blog/neu?x=1");
    assert.deepEqual(r.status.value, { art: "anmelden", ziel: "/anmelden?zurueck=%2Fblog%2Fneu%3Fx%3D1" });
    r.navigiere("/blog/entwuerfe");
    assert.equal(art(r), "anmelden");
  });

  test("angemeldet ohne Recht → verboten, mit Recht → Seite, Abmelden → wieder Anmeldung", async () => {
    const { r } = await router("/blog/neu");
    r.zugang.value = { angemeldet: true, rechte: [] };
    assert.equal(art(r), "verboten");
    r.navigiere("/blog/entwuerfe");
    assert.equal(art(r), "seite");
    r.navigiere("/blog/neu");
    r.zugang.value = { angemeldet: true, rechte: ["blog.schreiben"] };
    assert.equal(art(r), "seite");
    r.zugang.value = GAST;
    assert.equal(art(r), "anmelden");
  });

  test("Ansicht: verboten-Inhalt, Gast bekommt nichts gerendert", async () => {
    const { r } = await router("/blog/neu");
    const html = () => renderToString(<RouterProvider router={r}><Ansicht nichtGefunden={<p>404</p>} verboten={<p>403</p>} /></RouterProvider>);
    assert.equal(html(), "");
    r.zugang.value = { angemeldet: true, rechte: [] };
    assert.equal(html(), "<p>403</p>");
  });

  test("zurueck nur auf eigene Pfade", () => {
    assert.equal(sichererZurueck("/blog/neu?x=1#a"), "/blog/neu?x=1#a");
    for (const b of [null, "", "blog", "//boese.test/x", "/\\boese.test", "https://boese.test", "/%5C%5Cboese.test"]) {
      const z = sichererZurueck(b);
      assert.ok(z === "/" || z.startsWith("/") && !z.startsWith("//"), String(b));
    }
    assert.equal(sichererZurueck("//boese.test/x"), "/");
    assert.equal(sichererZurueck("/\\boese.test"), "/");
  });
});
