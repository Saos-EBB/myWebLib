import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { bewegungErlaubt, reveal } from "./motion";

const mm = (reduce: boolean) => (q: string) => ({ matches: reduce && q.includes("prefers-reduced-motion") });

class Klassen {
  readonly s = new Set<string>();
  add(k: string) { this.s.add(k); }
}
const el = () => ({ classList: new Klassen() }) as unknown as Element & { classList: Klassen };

/** Fake-IntersectionObserver: merkt Beobachtete, löst von Hand aus. */
function fakeIo() {
  const gebaut: { cb: IntersectionObserverCallback; opt: IntersectionObserverInit | undefined; beobachtet: Element[]; entfernt: Element[] }[] = [];
  class IO {
    readonly rec: (typeof gebaut)[number];
    constructor(cb: IntersectionObserverCallback, opt?: IntersectionObserverInit) { this.rec = { cb, opt, beobachtet: [], entfernt: [] }; gebaut.push(this.rec); }
    observe(e: Element) { this.rec.beobachtet.push(e); }
    unobserve(e: Element) { this.rec.entfernt.push(e); }
  }
  return { gebaut, IO: IO as unknown as typeof IntersectionObserver };
}

describe("web-kit: Motion", () => {
  test("bewegungErlaubt: nur wenn Config an und der Besucher nicht weniger Bewegung wünscht", () => {
    assert.equal(bewegungErlaubt({ motion: true }, mm(false)), true);
    assert.equal(bewegungErlaubt({ motion: true }, mm(true)), false);
    assert.equal(bewegungErlaubt({ motion: false }, mm(false)), false);
    assert.equal(bewegungErlaubt({ motion: false }, mm(true)), false);
    assert.equal(bewegungErlaubt({}, mm(false)), true, "Standard: an");
    assert.equal(bewegungErlaubt({ motion: true }, undefined), false, "ohne matchMedia (Server) keine Bewegung");
  });

  test("reveal bei verbotener Bewegung: kein Beobachter, keine Klasse reveal-on", () => {
    const { gebaut, IO } = fakeIo();
    const wurzel = el();
    reveal([el()], {}, { config: { motion: true }, matchMedia: mm(true), IntersectionObserver: IO, wurzel });
    reveal([el()], {}, { config: { motion: false }, matchMedia: mm(false), IntersectionObserver: IO, wurzel });
    assert.equal(gebaut.length, 0);
    assert.equal(wurzel.classList.s.size, 0);
  });

  test("reveal erlaubt: reveal-on erst durch das Skript, is-in bei Sichtbarkeit, danach nicht mehr beobachtet", () => {
    const { gebaut, IO } = fakeIo();
    const wurzel = el();
    const a = el(), b = el();
    reveal([a, b], { schwelle: 0.5 }, { config: {}, matchMedia: mm(false), IntersectionObserver: IO, wurzel });
    assert.equal(wurzel.classList.s.has("reveal-on"), true);
    assert.equal(gebaut.length, 1);
    assert.deepEqual(gebaut[0]!.opt, { threshold: 0.5 });
    assert.deepEqual(gebaut[0]!.beobachtet, [a, b]);
    gebaut[0]!.cb([{ isIntersecting: false, target: a }, { isIntersecting: true, target: b }] as unknown as IntersectionObserverEntry[], undefined as never);
    assert.equal(a.classList.s.has("is-in"), false);
    assert.equal(b.classList.s.has("is-in"), true);
    assert.deepEqual(gebaut[0]!.entfernt, [b]);
  });

  test("reveal ohne IntersectionObserver (alter Browser): nichts versteckt", () => {
    const wurzel = el();
    reveal([el()], {}, { config: {}, matchMedia: mm(false), IntersectionObserver: undefined, wurzel });
    assert.equal(wurzel.classList.s.size, 0);
  });
});
