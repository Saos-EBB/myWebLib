#!/usr/bin/env node
// HTTP-Smoke für Kernel-Kunden (U-s1), gegen den laufenden Stack. Aufruf (macht `mylib smoke`):
//   AUSLIEFERUNG=statisch|kernel|app MARKE="Name" node packages/betrieb/kernel/smoke.mjs <PUBLIC_URL>
// Prüft: / mit Namen und theme.css-Link, jedes eigene Asset 200, Sicherheits-Header, Rechtsseiten 200, Unbekanntes 404 mit
// Fehlerseite; statisch: keine API (/api/kernel/ui 404), kernel und app: /api/kernel/ui 200;
// app (U-app): zusätzlich liefert /konto/anmelden die App-Hülle (Caddy kennt die App-Pfade). Exit 0 grün, 1 rot.
const basis = (process.argv[2] ?? "").replace(/\/$/, "");
const art = process.env.AUSLIEFERUNG ?? "statisch";
const marke = process.env.MARKE ?? "";
if (!/^https?:\/\/[^/]+$/.test(basis)) { console.error("Aufruf: node smoke.mjs <PUBLIC_URL>"); process.exit(2); }

let rot = 0;
const ok = (b, text) => { console.log(`${b ? "ok  " : "FAIL"} ${text}`); if (!b) rot++; };
const hol = (pfad, opt) => fetch(basis + pfad, { redirect: "manual", ...opt });

const start = await hol("/");
const html = await start.text();
ok(start.status === 200, "/ liefert 200");
ok(marke === "" || html.includes(marke), `/ enthält den Namen '${marke}'`);
ok(/<link rel="stylesheet" href="\/api\/kernel\/theme\.css">/.test(html), "/ bindet /api/kernel/theme.css ein");
ok(/<html lang="[a-z]{2}">/.test(html) && /<title>[^<]+<\/title>/.test(html), "/ hat lang und title");

const refs = [...html.matchAll(/(?:src|href)="(\/[^"#?]*)"/g)].map((m) => m[1]);
for (const r of new Set(refs)) {
  if (r === "/") continue;
  const a = await hol(r);
  await a.arrayBuffer();
  // Produktseiten (/katalog/<slug>) gibt es erst, wenn das Produkt angelegt ist (Kaufen-Block zeigt vorher schon darauf, U-s2)
  if (r.startsWith("/katalog/") && a.status === 404) { ok(true, `Asset ${r}: Produkt noch nicht angelegt (404, erlaubt)`); continue; }
  // Die AGB liefert der Kernel aus der Datenbank (Fußlink `/dsgvo/agb`); bis sie dort veröffentlicht sind (Verwaltung oder Datenschritt), antwortet er 404
  if (r === "/dsgvo/agb" && a.status === 404) { ok(true, `Asset ${r}: AGB noch nicht in der Datenbank veröffentlicht (404, erlaubt)`); continue; }
  ok(a.status === 200, `Asset ${r} liefert 200`);
}

const h = start.headers;
const soll = {
  "x-content-type-options": /nosniff/, "referrer-policy": /strict-origin/, "x-frame-options": /DENY/, "content-security-policy": /default-src 'self'/,
  "permissions-policy": /camera=\(\)/, "cross-origin-opener-policy": /same-origin/, "cross-origin-resource-policy": /same-origin/,
  "origin-agent-cluster": /\?1/, "x-permitted-cross-domain-policies": /none/,
};
for (const [k, re] of Object.entries(soll)) ok(re.test(h.get(k) ?? ""), `Header ${k}`);
ok(!h.has("server"), "kein Server-Header");

for (const p of ["/dsgvo/impressum", "/dsgvo/datenschutz"]) {
  const r = await hol(p);
  await r.arrayBuffer();
  ok(r.status === 200, `${p} liefert 200`);
}
const nf = await hol("/gibt-es-nicht");
const nfText = await nf.text();
ok(nf.status === 404 && /<title>[^<]+<\/title>/.test(nfText) && nfText.includes('id="app"'), "/gibt-es-nicht: 404 mit Fehlerseite");
const versteckt = await hol("/.kernel-export");
await versteckt.arrayBuffer();
ok(versteckt.status === 404, "/.kernel-export (Marker) wird nicht ausgeliefert");

if (art === "app") {
  const k = await hol("/konto/anmelden");
  const kText = await k.text();
  ok(k.status === 200 && kText.includes('id="app"') && /<link rel="stylesheet" href="\/api\/kernel\/theme\.css">/.test(kText), "/konto/anmelden liefert die App-Hülle");
}
const ui = await hol("/api/kernel/ui");
await ui.arrayBuffer();
const mitApi = art !== "statisch";
ok(mitApi ? ui.status === 200 : ui.status === 404, `/api/kernel/ui liefert ${mitApi ? 200 : 404} (${art})`);

console.log(rot ? `Smoke ROT (${rot})` : "Smoke grün");
process.exit(rot ? 1 : 0);
