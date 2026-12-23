// Herkunft: alte Website (privat) vite.config.ts (Plugin "page-urls").
// Mehrseiten-Vite ohne Router: jede Seite liegt in ihrem Ordner (pages/<ordner>/index.html) und ist ein eigener Rollup-Einstieg.
// Vite schreibt dist/pages/<ordner>/index.html; dieses Plugin legt jede Seite unter ihrem URL-Namen ab
// (dist/me.html, dist/yourbrand/index.html, …), damit die URLs nie vom Ordner abhängen.
//   const PAGES = { me: "pages/me", "x/index": "pages/x" };
//   plugins: [pageUrls(PAGES)], build: { rollupOptions: { input: pageInputs(PAGES) } }
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Plugin } from "vite";

export const pageInputs = (pages: Record<string, string>, root = process.cwd()) =>
  Object.fromEntries(Object.entries(pages).map(([name, dir]) => [name.replace("/index", ""), resolve(root, dir, "index.html")]));

export function pageUrls(pages: Record<string, string>, root = process.cwd()): Plugin {
  return {
    name: "page-urls",
    apply: "build",
    writeBundle(options) {
      const out = options.dir ?? resolve(root, "dist");
      for (const [name, dir] of Object.entries(pages)) {
        const to = join(out, `${name}.html`);
        mkdirSync(dirname(to), { recursive: true });
        renameSync(join(out, dir, "index.html"), to);
      }
      rmSync(join(out, "pages"), { recursive: true, force: true });
    },
  };
}
