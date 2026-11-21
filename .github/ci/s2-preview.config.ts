// CI: gebautes S2-Frontend per `vite preview` ausliefern und /api wie nginx an die API weiterreichen,
// damit smoke.mjs Seite und API unter einer URL findet. Build-Einstellungen kommen aus dem Skelett.
import { resolve } from "node:path";
import { mergeConfig } from "vite";
import base from "../../skeletons/s2-product/web/vite.config";

const api = process.env.API_PORT ?? "3000";

export default mergeConfig(base, {
  root: resolve(import.meta.dirname, "../../skeletons/s2-product/web"),
  preview: { port: Number(process.env.WEB_PORT ?? 8080), strictPort: true, proxy: { "/api": `http://localhost:${api}` } },
});
