// Herkunft: alte Website (privat) vite.config.ts (Plugin "me-font-faces", "holo-markup" nur der Preload-Teil).
// Zwei Helfer für Schriften:
//  - trimFontFaces: Fontsource liefert pro CJK-Schrift ca. 120 unicode-range-Schnitte (~200 KB CSS), die das
//    Stylesheet blockierend laden. Der Build behält nur die Schnitte, deren Bereich ein Zeichen aus den
//    eigenen Quellen enthält (Latein immer). Es rendert nichts anders: ein Schnitt, dessen Zeichen nie
//    vorkommen, würde ohnehin nie geladen.
//  - fontPreload: Preload-Tags für die Schriften der ersten Ansicht, aus dem Bundle gefunden.
//
//   plugins: [
//     trimFontFaces({ cssFile: /src\/base\.css$/, families: ["Noto Sans JP"], scan: ["src", "index.html"] }),
//     fontPreload({ page: /index\.html$/, fonts: [/^assets\/noto-sans-jp-101-700-normal-[\w-]+\.woff2$/] }),
//   ]
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

export interface TrimFontFacesOptions {
  /** Die CSS-Datei, in die Fontsource-Stylesheets importiert werden (Pfad-Muster). */
  cssFile: RegExp;
  /** Schriftfamilien, deren Schnitte gekürzt werden (andere bleiben unberührt). */
  families: string[];
  /** Ordner oder Dateien, in denen nach verwendeten Zeichen gesucht wird. */
  scan: string[];
  /** Zusatztext, der nicht in Dateien steht (z. B. Git-Log, Datenbank-Texte). */
  extraText?: string;
  /** Welche Dateiendungen gescannt werden. */
  extensions?: RegExp;
  root?: string;
}

function collect(path: string, ext: RegExp, out: string[]) {
  if (statSync(path).isDirectory()) {
    for (const e of readdirSync(path, { withFileTypes: true })) collect(join(path, e.name), ext, out);
  } else if (ext.test(path)) {
    out.push(path);
  }
}

/** Behält pro Familie nur die Schnitte, deren unicode-range ein verwendetes Zeichen trifft. */
export function trimFontFaces(o: TrimFontFacesOptions): Plugin {
  const root = o.root ?? process.cwd();
  const ext = o.extensions ?? /\.(ts|html|css|json|md)$/;
  const familyRe = new RegExp(`font-family:\\s*["']?(${o.families.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`);
  return {
    name: "trim-font-faces",
    apply: "build",
    // auf der CSS-Datei selbst, nach Vites CSS-Schritt: der Datei-Hash deckt das gekürzte Ergebnis ab
    transform(code, id) {
      if (!o.cssFile.test(id.replace(/\\/g, "/").split("?")[0])) return null;
      const files: string[] = [];
      for (const p of o.scan) collect(resolve(root, p), ext, files);
      const text = files.map((f) => readFileSync(f, "utf8")).join("") + (o.extraText ?? "");
      const used = new Set([...text].map((c) => c.codePointAt(0)!));
      for (let c = 0x20; c < 0x250; c++) used.add(c); // Latein, Latein-1, Latein Erweitert A/B
      const hit = (range: string) => range.split(",").some((r) => {
        const [a, b] = r.trim().replace(/^U\+/i, "").split("-");
        if (a.includes("?")) return true; // Wildcard-Bereiche: behalten
        const lo = parseInt(a, 16), hi = b ? parseInt(b, 16) : lo;
        for (const c of used) if (c >= lo && c <= hi) return true;
        return false;
      });
      const out = code.replace(/@font-face\s*\{[^}]*\}/g, (face) => {
        if (!familyRe.test(face)) return face;
        const range = /unicode-range:([^;}]+)/.exec(face);
        return !range || hit(range[1]) ? face : "";
      });
      return { code: out, map: null };
    },
  };
}

export interface FontPreloadOptions {
  /** Welche HTML-Seiten (Dateipfad-Muster) die Preloads bekommen. */
  page: RegExp;
  /** Muster der Bundle-Dateinamen (z. B. /^assets\/inter-latin-400-normal-[\w-]+\.woff2$/). Nur Schriften der ersten Ansicht. */
  fonts: RegExp[];
}

/** Schreibt `<link rel="preload" as="font">` für die gefundenen Dateien hinter </title>. Nur im Build. */
export function fontPreload(o: FontPreloadOptions): Plugin {
  return {
    name: "font-preload",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (!ctx.bundle || !o.page.test((ctx.filename ?? "").replace(/\\/g, "/"))) return html;
        const names = Object.keys(ctx.bundle);
        const tags = o.fonts
          .map((re) => names.find((n) => re.test(n)))
          .filter((n): n is string => !!n)
          .map((n) => `<link rel="preload" href="/${n}" as="font" type="font/woff2" crossorigin>`);
        return tags.length ? html.replace("</title>", () => `</title>\n    ${tags.join("\n    ")}`) : html;
      },
    },
  };
}
