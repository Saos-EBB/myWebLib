import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToString } from "react-dom/server";
import { zerlegePfad } from "./pfad.js";
import { Ansicht, Link, RouterProvider } from "./react.js";
import { SpaRouter } from "./router.js";
import { ladeSeiten, quellenAusGlob, type SeiteDef, type SeitenProps } from "./seiten.js";
import { fakeUmgebung } from "./testhilfe.js";

const ansicht = (text: string) => ({ params }: SeitenProps) => <p>{`${text} ${JSON.stringify(params)}`}</p>;
const def = (pfad: string, text = pfad): SeiteDef => ({ pfad, ansicht: ansicht(text), oeffentlich: true });

const blogSeiten = [def("/blog", "Liste"), def("/blog/:slug", "Beitrag"), def("/blog/neu", "Neu")];
const shopSeiten = [def("/shop", "Shop")];
let shopGeladen = 0;
const quellen = {
  blog: async () => ({ seiten: blogSeiten }),
  shop: async () => { shopGeladen++; return { seiten: shopSeiten }; },
};

describe("Pfade", () => {
  test("wie im Kernel: feste Segmente und :name, sonst Fehler", () => {
    assert.deepEqual(zerlegePfad("/blog/:slug"), [{ fest: "blog" }, { param: "slug" }]);
    for (const p of ["blog", "/blog/", "/Blog", "/blog/(.*)", "/a/:x/:x", "/a//b"]) assert.throws(() => zerlegePfad(p), /Pfad/, p);
  });
});

describe("Seiten aus Manifesten", () => {
  test("nur aktive Module werden geladen, ihre Seiten sind erreichbar", async () => {
    shopGeladen = 0;
    const { seiten, fehler } = await ladeSeiten({ module: [{ name: "blog", seiten: true }], quellen, eigene: [def("/", "Start")] });
    assert.deepEqual(fehler, []);
    assert.equal(shopGeladen, 0, "inaktives Modul wird nicht einmal geladen");
    const r = new SpaRouter(seiten, fakeUmgebung("/blog"));
    assert.equal(r.finde("/blog")?.seite.modul, "blog");
    assert.equal(r.finde("/")?.seite.modul, null);
    assert.equal(r.finde("/shop"), null, "Seite eines inaktiven Moduls ist nicht erreichbar");
  });

  test("Regeln: unter /<modul>, kein Pfad doppelt, fehlende oder kaputte Datei", async () => {
    const { seiten, fehler } = await ladeSeiten({
      module: [{ name: "blog", seiten: true }, { name: "shop", seiten: true }, { name: "kalender", seiten: true }, { name: "kaputt", seiten: true }, { name: "ohne", seiten: false }],
      quellen: {
        blog: async () => ({ seiten: [...blogSeiten, def("/blog/:id"), def("/BLOG")] }),
        shop: async () => ({ seiten: [def("/shop"), def("/blog/fremd"), def("/")] }),
        kaputt: async () => { throw new Error("Syntaxfehler"); },
      },
      eigene: [def("/")],
    });
    assert.deepEqual(fehler.sort(), [
      "Modul 'blog': Pfad '/BLOG': Segment 'BLOG' ungültig",
      "Modul 'blog': Seite /blog/:id gibt es schon (Modul 'blog')",
      "Modul 'kalender': Seiten-Datei fehlt im Build",
      "Modul 'kaputt': Seiten-Datei lädt nicht (Syntaxfehler)",
      "Modul 'shop': Seite / liegt nicht unter /shop",
      "Modul 'shop': Seite /blog/fremd liegt nicht unter /shop",
    ]);
    assert.deepEqual(seiten.map((s) => s.pfad), ["/", "/blog", "/blog/:slug", "/blog/neu", "/shop"]);
  });

  test("Modul-Name aus dem Glob-Pfad", () => {
    const lade = async () => ({});
    assert.deepEqual(Object.keys(quellenAusGlob({ "/module/mail-eingang/ui/seiten.tsx": lade, "../module/blog/ui/seiten.ts": lade })), ["mail-eingang", "blog"]);
    assert.throws(() => quellenAusGlob({ "/module/x.tsx": lade }), /nicht erkennbar/);
  });
});

describe("Router", () => {
  const router = async (start: string) => {
    const { seiten } = await ladeSeiten({ module: [{ name: "blog", seiten: true }], quellen, eigene: [def("/", "Start")] });
    const u = fakeUmgebung(start);
    return { r: new SpaRouter(seiten, u), u };
  };

  test("feste Segmente gewinnen, Parameter dekodiert", async () => {
    const { r } = await router("/");
    assert.equal(r.finde("/blog/neu")?.seite.pfad, "/blog/neu");
    assert.deepEqual(r.finde("/blog/gr%C3%BC%C3%9F")?.params, { slug: "grüß" });
    assert.equal(r.finde("/blog/%E0"), null);
    assert.equal(r.finde("/blog/a/b"), null);
  });

  test("navigiere: SPA-Seite per pushState, sonst normale Navigation (Backend-Seite, fremder Origin)", async () => {
    const { r, u } = await router("/");
    r.navigiere("/blog/hallo?x=1");
    assert.deepEqual(r.ort.value, { pfad: "/blog/hallo", suche: "?x=1" });
    assert.equal(r.treffer.value?.params.slug, "hallo");
    r.navigiere("/inhalte/impressum");
    r.navigiere("https://andere.test/blog");
    r.navigiere("/blog", { ersetzen: true });
    assert.deepEqual(u.log, ["push /blog/hallo?x=1", "assign https://mandant.test/inhalte/impressum", "assign https://andere.test/blog", "replace /blog"]);
  });

  test("Zurück des Browsers ändert den Ort, nach stopp nicht mehr", async () => {
    const { r, u } = await router("/blog");
    const stopp = r.start();
    u.zurueck("/");
    assert.equal(r.treffer.value?.seite.pfad, "/");
    stopp();
    u.zurueck("/blog");
    assert.equal(r.ort.value.pfad, "/");
  });

  test("React: Ansicht rendert Seite oder 404, Link hat echtes href", async () => {
    const { r } = await router("/blog/abc");
    const html = (n: React.ReactNode) => renderToString(<RouterProvider router={r}>{n}</RouterProvider>);
    assert.equal(html(<Ansicht nichtGefunden={<p>404</p>} verboten={<p>403</p>} />), "<p>Beitrag {&quot;slug&quot;:&quot;abc&quot;}</p>");
    assert.equal(html(<Link href="/blog">Blog</Link>), '<a href="/blog">Blog</a>');
    const { r: leer } = await router("/shop");
    assert.equal(renderToString(<RouterProvider router={leer}><Ansicht nichtGefunden={<p>404</p>} verboten={<p>403</p>} /></RouterProvider>), "<p>404</p>");
  });
});
