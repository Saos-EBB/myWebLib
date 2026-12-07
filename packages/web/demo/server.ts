// Kernel mit Demo-Modulen: blog und design aktiv, shop inaktiv. Start: node demo/server.ts
// Anmeldung nur für die Demo: Cookie demo=autor (blog.schreiben, blog.verwalten), demo=chef (dazu kernel.admin), demo=leser (ohne Recht).
// DEMO_LAYOUT=design.seitlich wählt ein Layout wie tenant.json `layout`.
import kernel from "@mylib/kernel";
const { defineModul, erstelleHost, ladeKernel } = kernel;
type Ui = Parameters<typeof defineModul>[0]["ui"];

const m = (name: string, rechte: string[], ui: Ui) => defineModul({
  name, version: "0.1.0", zweck: `Demo ${name}.`, braucht: [], rechte, routen: () => [], migrationen: [], ui, daten: "keine", smoke: async () => {},
});
const k = await ladeKernel({
  manifeste: [
    m("blog", ["blog.schreiben", "blog.verwalten"], {
      seiten: "./ui/seiten", admin: "./ui/admin", bloecke: "./ui/bloecke",
      navigation: [{ label: "Blog", pfad: "/blog" }, { label: "Schreiben", pfad: "/blog/neu", recht: "blog.schreiben" }],
    }),
    m("design", [], { layouts: "./ui/layouts" }),
    m("shop", [], { seiten: "./ui/seiten", navigation: [{ label: "Shop", pfad: "/shop" }] }),
  ],
  tenant: { module: { blog: {}, design: {} }, ...(process.env.DEMO_LAYOUT ? { layout: process.env.DEMO_LAYOUT } : {}) },
  log: () => {},
});
const host = erstelleHost({
  router: k.router, log: () => {},
  authentifiziere: async (req) => {
    const wer = /(?:^|;\s*)demo=(autor|chef|leser)/.exec(req.headers.cookie ?? "")?.[1];
    const rechte = { autor: ["blog.schreiben", "blog.verwalten"], chef: ["blog.schreiben", "blog.verwalten", "kernel.admin"], leser: [] };
    return wer ? { id: wer, rechte: new Set(rechte[wer as keyof typeof rechte]) } : null;
  },
});
const { port } = await host.starten(Number(process.env.KERNEL_PORT ?? 8790));
console.log(`kernel ${port}`);
