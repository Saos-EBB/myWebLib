import assert from "node:assert/strict";
import { z } from "zod";
import { describe, test } from "node:test";
import { erstelleHost } from "./http/host";
import { KernelStartFehler, ladeKernel } from "./kernel";
import { defineModul } from "./manifest";
import type { ModulKontext } from "./manifest";
import { baueTheme, kontrast, kontrastWarnungen, ThemeSchema } from "./theme";

describe("Theme (k12)", () => {
  test("Standard: alle Tokens, hell als :root, dunkel per prefers-color-scheme und data-look", () => {
    const t = baueTheme();
    assert.match(t.css, /^:root\{--font-display:system-ui, sans-serif;.*--line:color-mix/m);
    assert.match(t.css, /^:root,:root\[data-look="hell"\]\{--bg:#f7f7f5;--text:#1a1a1a;/m);
    assert.match(t.css, /^@media \(prefers-color-scheme:dark\)\{:root:not\(\[data-look="hell"\]\)\{--bg:#121212;/m);
    assert.match(t.css, /^:root\[data-look="dunkel"\]\{--bg:#121212;/m);
    assert.equal(t.dunkel.s3, "16px");
  });

  test("U-s2: tint, muted, line-strong, eyebrow, radius, display-weight, display-tracking mit Standard aus color-mix", () => {
    const t = baueTheme();
    for (const n of ["tint", "muted", "line-strong", "eyebrow"]) assert.match(t.css, new RegExp(`--${n}:(color-mix|var\\()`), n);
    assert.match(t.css, /^:root\{.*--radius:0;--display-weight:600;--display-tracking:0/m);
    const e = baueTheme({ tokens: { tint: "#d7e0cd", radius: "999px", "display-weight": "800" } });
    assert.match(e.css, /--tint:#d7e0cd/);
    assert.equal(e.dunkel.tint, "#d7e0cd");
    assert.match(e.css, /--radius:999px/);
    assert.throws(() => ThemeSchema.parse({ tokens: { "display-tracking": "url(x)" } }));
    assert.throws(() => ThemeSchema.parse({ tokens: { fg: "#000" } }));
  });

  test("U-s2: Kontrast-Warnung für muted auf bg und tint", () => {
    const w = kontrastWarnungen(baueTheme({ tokens: { bg: "#ffffff", muted: "#cccccc", tint: "#eeeeee" } }));
    assert.ok(w.some((x) => /muted .* auf bg/.test(x)), w.join("\n"));
    assert.ok(w.some((x) => /muted .* auf tint/.test(x)), w.join("\n"));
    assert.deepEqual(kontrastWarnungen(baueTheme({ tokens: { bg: "#ffffff", muted: "#444444", tint: "#eeeeee" } })).filter((x) => /muted/.test(x)), []);
  });

  test("standardLook dunkel: :root dunkel (auch bei hellem System), nur data-look hell schaltet um; ohne Feld unverändert", () => {
    const d = baueTheme({ standardLook: "dunkel" });
    assert.match(d.css, /^:root,:root\[data-look="dunkel"\]\{--bg:#121212;/m);
    assert.doesNotMatch(d.css, /prefers-color-scheme/);
    assert.match(d.css, /^:root\[data-look="hell"\]\{--bg:#f7f7f5;/m);
    assert.equal(baueTheme({ standardLook: "hell" }).css, baueTheme().css);
    assert.equal(baueTheme({}).etag, baueTheme().etag);
  });

  test("standardLook ungültig → Startfehler", async () => {
    await assert.rejects(ladeKernel({ manifeste: [], log: () => {}, tenant: { module: {}, theme: { standardLook: "bunt" } } }),
      (e: unknown) => e instanceof KernelStartFehler && /theme\.standardLook/.test(e.fehler.join("\n")));
  });

  test("Mandant überschreibt; ohne dunkel bleibt seine Marke auch im Dunkel-Look; Schrift selbst gehostet", () => {
    const t = baueTheme({ tokens: { accent: "#c0392b", s3: "18px" }, schriften: [{ familie: "Inter", datei: "/fonts/inter.woff2", gewicht: "100 900" }] });
    assert.equal(t.hell.accent, "#c0392b");
    assert.equal(t.dunkel.accent, "#c0392b");
    assert.equal(t.dunkel.bg, "#121212");
    assert.match(t.css, /--s3:18px/);
    assert.match(t.css, /^@font-face\{font-family:"Inter";src:url\("\/fonts\/inter.woff2"\) format\("woff2"\);font-weight:100 900;font-style:normal;font-display:swap\}/m);
    assert.equal(baueTheme({ tokens: { accent: "#c0392b" }, dunkel: { bg: "#000000" } }).dunkel.accent, "#6aa8ff");
  });

  test("tenant.json: Tippfehler, CSS-Ausbruch, url(), fremde Schrift-URL → Startfehler mit allen Zeilen", async () => {
    await assert.rejects(ladeKernel({
      manifeste: [], log: () => {},
      tenant: { module: {}, theme: { tokens: { akzent: "#fff", bg: "red;}body{x:y", text: "url(https://x)" }, dunkel: { s3: "1px" }, schriften: [{ familie: "X", datei: "https://fonts.googleapis.com/x.woff2" }] } },
    }), (e: unknown) => {
      assert.ok(e instanceof KernelStartFehler);
      const z = e.fehler.join("\n");
      assert.match(z, /theme\.tokens\.akzent: unbekanntes Token 'akzent'/);
      assert.match(z, /theme\.tokens\.bg: Zeichen/);
      assert.match(z, /theme\.tokens\.text: url\(\)/);
      assert.match(z, /theme\.dunkel\.s3: unbekanntes Token 's3'/);
      assert.match(z, /theme\.schriften\.0\.datei: nur \/fonts/);
      return true;
    });
  });

  test("GET /api/kernel/theme.css: text/css, cachebar, ETag → 304", async () => {
    const k = await ladeKernel({ manifeste: [], tenant: { module: {}, theme: { tokens: { accent: "#123456" } } }, log: () => {} });
    const host = erstelleHost({ router: k.router, log: () => {}, authentifiziere: (r) => k.authentifiziere(r) });
    const { port } = await host.starten(0);
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/kernel/theme.css`);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("content-type"), "text/css; charset=utf-8");
      assert.equal(r.headers.get("cache-control"), "public, max-age=300");
      assert.equal(await r.text(), k.theme.css);
      assert.match(k.theme.css, /--accent:#123456/);
      const etag = r.headers.get("etag")!;
      const nochmal = await fetch(`http://127.0.0.1:${port}/api/kernel/theme.css`, { headers: { "if-none-match": etag } });
      assert.equal(nochmal.status, 304);
      assert.equal(await nochmal.text(), "");
    } finally {
      await host.stoppen();
      await k.stoppen();
    }
  });
});

describe("ctx.theme (k12)", () => {
  test("Module sehen die wirksamen Werte nur lesend", async () => {
    let ctx: ModulKontext | undefined;
    const m = defineModul({
      name: "themeprobe", version: "0.1.0", zweck: "Test", braucht: [], config: z.object({}).strict(), rechte: [],
      routen: (c) => { ctx = c; return []; }, migrationen: [], ui: {}, daten: "keine", smoke: async () => {},
    });
    const k = await ladeKernel({ manifeste: [m], tenant: { module: { themeprobe: {} }, theme: { tokens: { accent: "#123456" } } }, log: () => {} });
    try {
      assert.equal(ctx!.theme.hell.accent, "#123456");
      assert.equal(ctx!.theme.dunkel.bg, "#121212");
      assert.throws(() => { (ctx!.theme as { hell: unknown }).hell = {}; }, TypeError);
    } finally { await k.stoppen(); }
  });
});

describe("Kontrast (k12)", () => {
  test("Standard-Theme hat keine Warnung; schwacher Akzent und on-accent → Startwarnung je Look, Start läuft weiter", async () => {
    assert.deepEqual(kontrastWarnungen(baueTheme()), []);
    assert.equal(kontrast("#000000", "#ffffff").toFixed(1), "21.0");
    assert.equal(kontrast("#777777", "#ffffff").toFixed(2), "4.48");
    const log: { stufe: string; nachricht: string; daten?: Record<string, unknown> }[] = [];
    const k = await ladeKernel({
      manifeste: [], tenant: { module: {}, theme: { tokens: { accent: "#ffd23f", "on-accent": "#ffffff" }, dunkel: { accent: "#ffd23f", "on-accent": "#fff" } } },
      log: (stufe, nachricht, daten) => log.push({ stufe, nachricht, daten }),
    });
    const w = log.filter((l) => l.stufe === "warn").map((l) => String(l.daten?.theme));
    assert.deepEqual(w, [
      "theme hell: accent (#ffd23f) auf bg (#f7f7f5) hat Kontrast 1.35:1, nötig 4.5:1",
      "theme hell: on-accent (#ffffff) auf accent (#ffd23f) hat Kontrast 1.44:1, nötig 4.5:1",
      "theme dunkel: on-accent (#fff) auf accent (#ffd23f) hat Kontrast 1.44:1, nötig 4.5:1",
    ]);
    assert.ok(k.theme.css.includes("--accent:#ffd23f"));
    await k.stoppen();
  });
});
