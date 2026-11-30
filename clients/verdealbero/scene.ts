// Verde Albero: Pizza auf der Holzschaufel, dreht sich beim Scrollen, Kamera geht näher heran.
// Schnittstelle: buildScene(canvas) -> { renderer, scene, camera, update(sp, t, dt) }
import * as THREE from "three";
import { REDUCE, col, lerp, makeGround, makeStudio, shade, smooth } from "@studio";

export function buildScene(canvas: HTMLCanvasElement) {
  const { renderer, scene } = makeStudio(canvas, 2.4);
  const camera = new THREE.PerspectiveCamera(30, 1, .1, 40);
  const mat = (c: string, roughness = .8) => new THREE.MeshStandardMaterial({ color: col(c), roughness });
  const wood = mat("#b07a45", .75), dough = mat("#e2b878", .9), crust = mat("#c98c4a", .85);
  const sauce = mat("#b0341f", .6), cheese = mat("#f3e6c4", .55), basil = mat("#2f6b34", .5), salami = mat("#8e2a20", .6);

  // Schaufel: runde Platte mit Stiel
  const peel = new THREE.Group();
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, .05, 96), wood);
  const handle = new THREE.Mesh(new THREE.BoxGeometry(.18, .05, 1.3), wood);
  handle.position.z = 1.55;
  peel.add(plate, handle);

  // Pizza: Boden, Rand (Torus), Sauce, Käse-Tupfen, Salami, Basilikum
  const pizza = new THREE.Group();
  const base = new THREE.Mesh(new THREE.CylinderGeometry(.88, .88, .04, 96), dough);
  base.position.y = .045;
  const rim = new THREE.Mesh(new THREE.TorusGeometry(.86, .075, 20, 96), crust);
  rim.rotation.x = Math.PI / 2; rim.position.y = .075;
  const red = new THREE.Mesh(new THREE.CylinderGeometry(.79, .79, .012, 96), sauce);
  red.position.y = .07;
  pizza.add(base, rim, red);
  // fester Zufall, damit die Pizza bei jedem Laden gleich aussieht
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const spot = (r: number) => { const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * r; return [Math.cos(a) * d, Math.sin(a) * d] as const; };
  for (let i = 0; i < 14; i++) {
    const [x, z] = spot(.66);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(.09 + rnd() * .06, .11 + rnd() * .06, .025, 24), cheese);
    m.position.set(x, .085, z); m.scale.x = .8 + rnd() * .4; pizza.add(m);
  }
  for (let i = 0; i < 8; i++) {
    const [x, z] = spot(.62);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(.1, .1, .02, 32), salami);
    m.position.set(x, .1, z); pizza.add(m);
  }
  for (let i = 0; i < 7; i++) {
    const [x, z] = spot(.55);
    const leaf = new THREE.Mesh(new THREE.SphereGeometry(.07, 16, 8), basil);
    leaf.scale.set(1, .18, .55); leaf.position.set(x, .115, z); leaf.rotation.y = rnd() * Math.PI; pizza.add(leaf);
  }
  pizza.position.y = .025;
  peel.add(pizza);
  peel.position.y = .4;
  shade(peel);
  scene.add(peel, makeGround(2.6));

  return {
    renderer, scene, camera,
    update(sp: number, t: number) {
      // sp = Fortschritt der Scroll-Story (0 … Zahl der Schritte)
      peel.rotation.y = -.5 + sp * 1.1 + (REDUCE ? 0 : t * .05);
      peel.position.y = .4 + (REDUCE ? 0 : Math.sin(t * .8) * .02);
      const k = smooth(0, 2, sp);
      camera.position.set(0, lerp(4.2, 3.1, k), lerp(5.6, 4.1, k));
      camera.lookAt(0, .35, 0);
    },
  };
}
