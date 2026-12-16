import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { meldeSmoothScroll, scrolleZu, zielHoehe } from "./scroll";

type Fake = { offsetTop: number; offsetParent: Fake | null };
const fake = (offsetTop: number, offsetParent: Fake | null = null): Fake => ({ offsetTop, offsetParent });
const mm = (reduce: boolean) => (q: string) => ({ matches: reduce && q.includes("prefers-reduced-motion") });

describe("web-kit: Scroll", () => {
  afterEach(() => meldeSmoothScroll(null));

  test("zielHoehe: Summe der offsetTop über die Eltern, minus Leiste (--bar-h) und 8", () => {
    const el = fake(100, fake(50, fake(10)));
    assert.equal(zielHoehe(el as unknown as HTMLElement, 64), 160 - 64 - 8);
    assert.equal(zielHoehe(fake(30) as unknown as HTMLElement, 0), 22);
  });

  test("ohne Smooth-Instanz: harter Sprung mit --bar-h aus dem Dokument", () => {
    const sprung: ScrollToOptions[] = [];
    scrolleZu(fake(200) as unknown as HTMLElement, {}, { config: {}, matchMedia: mm(false), barH: () => "60px", scrollTo: (o) => sprung.push(o) });
    assert.deepEqual(sprung, [{ top: 200 - 60 - 8, behavior: "auto" }]);
  });

  test("mit Smooth-Instanz: sie scrollt; bei verbotener Bewegung oder scroll:false harter Sprung", () => {
    const glatt: number[] = [];
    meldeSmoothScroll({ scrollTo: (y) => glatt.push(y) });
    const sprung: ScrollToOptions[] = [];
    const umg = (reduce: boolean, scroll = true) => ({ config: { scroll }, matchMedia: mm(reduce), barH: () => "0", scrollTo: (o: ScrollToOptions) => sprung.push(o) });
    scrolleZu(fake(300) as unknown as HTMLElement, {}, umg(false));
    assert.deepEqual(glatt, [292]);
    scrolleZu(fake(300) as unknown as HTMLElement, {}, umg(true));
    scrolleZu(fake(300) as unknown as HTMLElement, {}, umg(false, false));
    scrolleZu(fake(300) as unknown as HTMLElement, { smooth: false }, umg(false));
    assert.deepEqual(glatt, [292]);
    assert.equal(sprung.length, 3);
  });

  test("--bar-h fehlt oder ist Unsinn: 0", () => {
    const sprung: ScrollToOptions[] = [];
    scrolleZu(fake(100) as unknown as HTMLElement, {}, { config: {}, matchMedia: mm(false), barH: () => "", scrollTo: (o) => sprung.push(o) });
    assert.equal(sprung[0]!.top, 92);
  });
});
