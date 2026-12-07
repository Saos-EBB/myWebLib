import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderToString } from "react-dom/server";
import { AdminShell, AdminStart, kernelAdmin } from "./admin.js";
import { Ansicht, RouterProvider } from "./react.js";
import { SpaRouter } from "./router.js";
import { ladeSeiten, type AdminSeiteDef } from "./seiten.js";
import { fakeUmgebung } from "./testhilfe.js";

const A = () => <p>inhalt</p>;
const blogAdmin: AdminSeiteDef[] = [
  { pfad: "/admin/blog/beitraege", titel: "Beiträge", recht: "blog.verwalten", ansicht: A },
  { pfad: "/admin/blog/beitraege/:id", titel: "Beitrag", recht: "blog.verwalten", ansicht: A },
];
let shopGeladen = 0;

async function lade() {
  shopGeladen = 0;
  return ladeSeiten({
    module: [{ name: "blog", seiten: false, admin: true }, { name: "kalender", seiten: false, admin: true }, { name: "ohne", seiten: false, admin: false }],
    quellen: {},
    adminQuellen: {
      blog: async () => ({ admin: [...blogAdmin,
        { pfad: "/blog/verwalten", titel: "x", recht: "blog.verwalten", ansicht: A },
        { pfad: "/admin/blog/fremd", titel: "x", recht: "shop.verwalten", ansicht: A },
        { pfad: "/admin/blog/offen", titel: "x", ansicht: A } as unknown as AdminSeiteDef] }),
      shop: async () => { shopGeladen++; return { admin: [] }; },
    },
    festeAdmin: { kernel: kernelAdmin },
    eigene: [{ pfad: "/admin", angemeldet: true, ansicht: A }],
  });
}

describe("Admin-Shell", () => {
  test("Admin-Seiten nur aus aktiven Modulen, unter /admin/<modul>, immer mit eigenem Recht", async () => {
    const { seiten, admin, fehler } = await lade();
    assert.equal(shopGeladen, 0);
    assert.deepEqual(fehler.sort(), [
      "Modul 'blog': Admin-Seite /admin/blog/offen braucht ein Recht",
      "Modul 'blog': Seite /admin/blog/fremd nutzt fremdes Recht 'shop.verwalten'",
      "Modul 'blog': Seite /blog/verwalten liegt nicht unter /admin/blog",
      "Modul 'kalender': Admin-Datei fehlt im Build",
    ]);
    assert.deepEqual(seiten.map((s) => s.pfad).sort(), ["/admin", "/admin/blog/beitraege", "/admin/blog/beitraege/:id", "/admin/kernel/ablaufplan", "/admin/kernel/audit", "/admin/kernel/einstellungen"]);
    assert.deepEqual(admin.map((e) => `${e.modul}:${e.titel}`), ["kernel:Ablaufplan", "kernel:Einstellungen", "kernel:Audit-Log", "blog:Beiträge"], "Seiten mit Parameter nicht im Menü");
  });

  test("Menü nur mit Recht, Seite im Rahmen, Wächter greift weiter", async () => {
    const { seiten, admin } = await lade();
    const r = new SpaRouter(seiten, fakeUmgebung("/admin/blog/beitraege/7"), { zugang: { angemeldet: true, rechte: ["blog.verwalten"] } });
    const html = () => renderToString(
      <RouterProvider router={r}>
        <Ansicht nichtGefunden={<p>404</p>} verboten={<p>403</p>} admin={(i) => <AdminShell eintraege={admin}>{i}</AdminShell>} />
      </RouterProvider>,
    );
    const h = html();
    assert.match(h, /<nav class="mylib-admin-menue" aria-label="Verwaltung">/);
    assert.match(h, /<a href="\/admin\/blog\/beitraege" aria-current="page">Beiträge<\/a>/);
    assert.doesNotMatch(h, /Ablaufplan/, "ohne kernel.admin kein Menüpunkt");
    assert.match(h, /<div class="mylib-admin-inhalt"><p>inhalt<\/p><\/div>/);
    r.navigiere("/admin/kernel/ablaufplan");
    assert.equal(html(), "<p>403</p>");
    r.zugang.value = { angemeldet: true, rechte: ["blog.verwalten", "kernel.admin"] };
    assert.match(html(), /Ablaufplan<\/a>/);
  });

  test("Start /admin: Hinweis ohne Admin-Rechte", async () => {
    const { admin } = await lade();
    const r = new SpaRouter([], fakeUmgebung("/admin"), { zugang: { angemeldet: true, rechte: [] } });
    const html = () => renderToString(<RouterProvider router={r}><AdminStart eintraege={admin} /></RouterProvider>);
    assert.equal(html(), "<p>Keine Verwaltungsseiten für dieses Konto.</p>");
    r.zugang.value = { angemeldet: true, rechte: ["kernel.admin"] };
    assert.equal(html(), "<h1>Verwaltung</h1>");
  });
});
