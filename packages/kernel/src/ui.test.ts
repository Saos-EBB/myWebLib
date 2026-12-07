import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { erstelleHost, type Nutzer } from "./http/host";
import { ladeKernel } from "./kernel";
import type { ModulManifest } from "./manifest";

const m = (name: string, extra: Partial<ModulManifest<any>> = {}): ModulManifest<any> => ({
  name, version: "0.1.0", zweck: `Zweck von ${name}.`, braucht: [], rechte: [], routen: () => [],
  migrationen: [], ui: {}, daten: "keine", smoke: async () => {}, ...extra,
});

const blog = m("blog", { rechte: ["blog.schreiben"], ui: { seiten: "./ui/seiten", admin: "./ui/admin",
  navigation: [{ label: "Blog", pfad: "/blog" }, { label: "Neuer Beitrag", pfad: "/blog/neu", recht: "blog.schreiben" }] } });
const shop = m("shop", { ui: { seiten: "./ui/seiten", navigation: [{ label: "Shop", pfad: "/shop" }] } });

describe("GET /api/kernel/ui", () => {
  test("nur aktive Module, Navigation nach Recht, Rechte des Nutzers", async () => {
    const k = await ladeKernel({ manifeste: [blog, shop], tenant: { module: { blog: {} } }, log: () => {} });
    let nutzer: Nutzer | null = null;
    const host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: async () => nutzer });
    const { port } = await host.starten(0);
    const hole = async () => (await fetch(`http://127.0.0.1:${port}/api/kernel/ui`)).json();
    try {
      const gast = await hole();
      assert.deepEqual(gast.module, [
        { name: "konto", seiten: false, admin: false, bloecke: false, layouts: false },
        { name: "dsgvo", seiten: false, admin: false, bloecke: false, layouts: false },
        { name: "blog", seiten: true, admin: true, bloecke: false, layouts: false },
      ]);
      assert.deepEqual(gast.navigation, [{ modul: "blog", label: "Blog", pfad: "/blog" }]);
      assert.equal(gast.angemeldet, false);
      assert.deepEqual(gast.rechte, []);

      nutzer = { id: "u", rechte: new Set(["blog.schreiben"]) };
      const autor = await hole();
      assert.deepEqual(autor.navigation.map((n: { pfad: string }) => n.pfad), ["/blog", "/blog/neu"]);
      assert.equal(autor.navigation[1].recht, "blog.schreiben");
      assert.equal(autor.angemeldet, true);
      assert.deepEqual(autor.rechte, ["blog.schreiben"]);
    } finally {
      await host.stoppen();
    }
  });
});
