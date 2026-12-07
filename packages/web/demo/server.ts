// Kernel mit zwei Demo-Modulen, nur `blog` ist aktiv. Start: node demo/server.ts
import kernel from "@mylib/kernel";
const { defineModul, erstelleHost, ladeKernel } = kernel;

const m = (name: string, navigation: { label: string; pfad: string }[]) => defineModul({
  name, version: "0.1.0", zweck: `Demo ${name}.`, braucht: [], rechte: [], routen: () => [], migrationen: [],
  ui: { seiten: "./ui/seiten", navigation }, daten: "keine", smoke: async () => {},
});
const k = await ladeKernel({
  manifeste: [m("blog", [{ label: "Blog", pfad: "/blog" }]), m("shop", [{ label: "Shop", pfad: "/shop" }])],
  tenant: { module: { blog: {} } }, log: () => {},
});
const host = erstelleHost({ router: k.router, log: () => {} });
const { port } = await host.starten(Number(process.env.KERNEL_PORT ?? 8790));
console.log(`kernel ${port}`);
