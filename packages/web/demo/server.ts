// Kernel mit zwei Demo-Modulen, nur `blog` ist aktiv. Start: node demo/server.ts
// Anmeldung nur für die Demo: Cookie demo=autor (Recht blog.schreiben) oder demo=leser (ohne Recht).
import kernel from "@mylib/kernel";
const { defineModul, erstelleHost, ladeKernel } = kernel;

const m = (name: string, rechte: string[], navigation: { label: string; pfad: string; recht?: string }[]) => defineModul({
  name, version: "0.1.0", zweck: `Demo ${name}.`, braucht: [], rechte, routen: () => [], migrationen: [],
  ui: { seiten: "./ui/seiten", navigation }, daten: "keine", smoke: async () => {},
});
const k = await ladeKernel({
  manifeste: [
    m("blog", ["blog.schreiben"], [{ label: "Blog", pfad: "/blog" }, { label: "Schreiben", pfad: "/blog/neu", recht: "blog.schreiben" }]),
    m("shop", [], [{ label: "Shop", pfad: "/shop" }]),
  ],
  tenant: { module: { blog: {} } }, log: () => {},
});
const host = erstelleHost({
  router: k.router, log: () => {},
  authentifiziere: async (req) => {
    const wer = /(?:^|;\s*)demo=(autor|leser)/.exec(req.headers.cookie ?? "")?.[1];
    return wer ? { id: wer, rechte: new Set(wer === "autor" ? ["blog.schreiben"] : []) } : null;
  },
});
const { port } = await host.starten(Number(process.env.KERNEL_PORT ?? 8790));
console.log(`kernel ${port}`);
