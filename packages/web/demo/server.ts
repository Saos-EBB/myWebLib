// Kernel mit zwei Demo-Modulen, nur `blog` ist aktiv. Start: node demo/server.ts
// Anmeldung nur für die Demo: Cookie demo=autor (blog.schreiben, blog.verwalten), demo=chef (dazu kernel.admin), demo=leser (ohne Recht).
import kernel from "@mylib/kernel";
const { defineModul, erstelleHost, ladeKernel } = kernel;

const m = (name: string, rechte: string[], navigation: { label: string; pfad: string; recht?: string }[], admin?: string, bloecke?: string) => defineModul({
  name, version: "0.1.0", zweck: `Demo ${name}.`, braucht: [], rechte, routen: () => [], migrationen: [],
  ui: { seiten: "./ui/seiten", navigation, ...(admin ? { admin } : {}), ...(bloecke ? { bloecke } : {}) }, daten: "keine", smoke: async () => {},
});
const k = await ladeKernel({
  manifeste: [
    m("blog", ["blog.schreiben", "blog.verwalten"], [{ label: "Blog", pfad: "/blog" }, { label: "Schreiben", pfad: "/blog/neu", recht: "blog.schreiben" }], "./ui/admin", "./ui/bloecke"),
    m("shop", [], [{ label: "Shop", pfad: "/shop" }]),
  ],
  tenant: { module: { blog: {} } }, log: () => {},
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
