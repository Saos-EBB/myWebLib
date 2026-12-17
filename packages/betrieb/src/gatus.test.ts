import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { envWert, gatusConfig, mandantenAusOrdner } from "./gatus";

const ntfy = { url: "https://ntfy.example.com", topic: "alarme" };

test("envWert liest KEY=wert, mit und ohne Anführungszeichen", () => {
  assert.equal(envWert("A=1\nSITE_ADDRESS=halde.at\n", "SITE_ADDRESS"), "halde.at");
  assert.equal(envWert('SITE_ADDRESS="halde.at"', "SITE_ADDRESS"), "halde.at");
  assert.equal(envWert("# SITE_ADDRESS=x.at", "SITE_ADDRESS"), undefined);
});

test("Ordner: Domain aus .env, Titel = marke.name der tenant.json, ohne Domain übersprungen, alte client.json ist kein Mandant", () => {
  const d = mkdtempSync(join(tmpdir(), "gatus-"));
  const kunde = (slug: string, dateien: Record<string, string>) => {
    mkdirSync(join(d, slug));
    for (const [f, inhalt] of Object.entries(dateien)) writeFileSync(join(d, slug, f), inhalt);
  };
  kunde("laden", { "tenant.json": '{"marke":{"name":"Laden & Co"},"module":{}}', ".env": "SITE_ADDRESS=laden.example.at\n" });
  kunde("kiez", { "tenant.json": '{"marke":{"name":"Treff"},"module":{}}', ".env": "SITE_ADDRESS=Kiez.Example.com" });
  kunde("ohne-name", { "tenant.json": '{"module":{}}', ".env": "SITE_ADDRESS=x.example.org" });
  kunde("lokal", { "tenant.json": '{"marke":{"name":"Lokal"},"module":{}}', ".env": "SITE_ADDRESS=:80" });
  kunde("ohne-env", { "tenant.json": '{"marke":{"name":"X"},"module":{}}' });
  kunde("alt", { "client.json": '{"name":"Alt"}', ".env": "SITE_ADDRESS=alt.example.at" });
  mkdirSync(join(d, "kein-mandant"));
  const { mandanten, uebersprungen } = mandantenAusOrdner(d);
  assert.deepEqual(mandanten, [
    { slug: "kiez", domain: "kiez.example.com", titel: "Treff" },
    { slug: "laden", domain: "laden.example.at", titel: "Laden & Co" },
    { slug: "ohne-name", domain: "x.example.org", titel: undefined },
  ]);
  assert.equal(uebersprungen.length, 2);
  assert.match(uebersprungen.join("\n"), /lokal: keine Domain.*:80/);
});

test("Config: ein Endpoint je Mandant, HTML-Zeichen als Platzhalter, $ verdoppelt, * entfernt, Token nur als Variable", () => {
  const y = gatusConfig([
    { slug: "halde", domain: "halde.example.at", titel: 'Halde & "Co" 5$*' },
    { slug: "ohne-titel", domain: "x.example.com" },
  ], ntfy);
  assert.match(y, /- name: "halde"\n {4}group: "kunden"\n {4}url: "https:\/\/halde.example.at\/"/);
  assert.ok(y.includes('[BODY] == pat(*<title>*Halde * *Co* 5$$*)'), y);
  assert.ok(y.includes('token: "${NTFY_TOKEN}"'));
  assert.equal((y.match(/- type: ntfy/g) ?? []).length, 2);
  const ohne = y.slice(y.indexOf('"ohne-titel"'));
  assert.ok(!ohne.includes("[BODY]"));
});

test("Config: ungültige oder doppelte Angaben und leere Liste brechen ab", () => {
  assert.throws(() => gatusConfig([{ slug: "A B", domain: "x.at" }], ntfy), /Slug ungültig/);
  assert.throws(() => gatusConfig([{ slug: "x", domain: "x.at/../evil" }], ntfy), /Domain ungültig/);
  assert.throws(() => gatusConfig([{ slug: "x", domain: "x.at" }, { slug: "x", domain: "y.at" }], ntfy), /doppelt/);
  assert.throws(() => gatusConfig([], ntfy), /keine Mandanten/);
});
