import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve, type ModulKopf } from "./index";

const m = (name: string, requires: string[] = [], uses: string[] = []): ModulKopf => ({ name, zweck: `Modul ${name}`, braucht: requires, nutzt: uses });
const names = (r: { module: ModulKopf }[]) => r.map((x) => x.module.name);

// Graph wie yb-java (Module.java der Module, requires/uses abgeschrieben).
const all = [
  m("legal"), m("auth", ["legal"]), m("security", ["auth"]), m("media", ["auth"], ["security"]),
  m("profile", ["auth", "media", "legal"], ["security"]), m("connections", ["auth"], ["security", "profile"]),
  m("discover", ["profile", "connections"], ["security"]), m("chat", ["connections", "profile", "media"], ["security"]),
];

test("Reihenfolge folgt requires und aktiven uses", () => {
  const r = resolve(["chat", "discover", "connections", "profile", "media", "security", "auth", "legal"], all);
  assert.deepEqual(names(r), ["legal", "auth", "security", "media", "profile", "connections", "chat", "discover"]);
  assert.deepEqual(r.find((x) => x.module.name === "connections")!.after, ["auth", "profile", "security"]);
});

test("inaktives uses wird übersprungen", () => {
  const r = resolve(["legal", "auth", "media"], all);
  assert.deepEqual(names(r), ["legal", "auth", "media"]);
  assert.deepEqual(r[2].after, ["auth"]);
});

test("Gleichstand alphabetisch, unabhängig von der Eingabereihenfolge", () => {
  const mods = [m("zeta"), m("alpha"), m("mid")];
  assert.deepEqual(names(resolve(["zeta", "mid", "alpha"], mods)), ["alpha", "mid", "zeta"]);
  assert.deepEqual(names(resolve(["alpha", "zeta", "mid"], [...mods].reverse())), ["alpha", "mid", "zeta"]);
});

test("Zyklus nennt nur die Module im Kreis", () => {
  const mods = [m("aa", ["bb"]), m("bb", ["aa"]), m("cc", ["aa"]), m("dd", ["cc"])];
  assert.throws(() => resolve(["aa", "bb", "cc", "dd"], mods), /Zyklus zwischen Modulen: aa, bb$/);
});

test("Fehler bei falschen Angaben", () => {
  assert.throws(() => resolve(["legal"], [m("Legal")]), /ungültig/);
  assert.throws(() => resolve(["kernel"], [m("kernel")]), /reserviert/);
  assert.throws(() => resolve(["pg-x"], [m("pg-x")]), /reserviert/);
  assert.throws(() => resolve([], [m("aa"), m("aa")]), /doppelt gefunden/);
  assert.throws(() => resolve(["aa", "aa"], [m("aa")]), /doppelt in der Modulliste/);
  assert.throws(() => resolve(["xx"], [m("aa")]), /nicht vorhanden/);
  assert.throws(() => resolve(["aa"], [m("aa", ["zz"])]), /unbekanntes Modul 'zz'/);
  // nutzt ist optional: ein unbekanntes Modul zählt als nicht aktiv, ein ungültiger Name bleibt ein Fehler.
  assert.deepEqual(resolve(["aa"], [m("aa", [], ["zz"])]).map((r) => [r.module.name, r.after]), [["aa", []]]);
  assert.throws(() => resolve(["aa"], [m("aa", [], ["Zz"])]), /nutzt ungültigen Namen/);
  assert.throws(() => resolve(["aa"], [m("aa", ["bb"]), m("bb")]), /braucht 'bb', das ist nicht aktiv/);
  assert.throws(() => resolve(["aa"], [m("aa", ["aa"])]), /braucht sich selbst/);
  assert.throws(() => resolve(["aa"], [{ name: "aa", zweck: " " }]), /zweck fehlt/);
});
