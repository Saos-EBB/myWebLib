// Werkraum-Szene: ein Hocker aus Eiche, dreht sich beim Scrollen langsam.
// Schnittstelle: buildScene(canvas) -> { renderer, scene, camera, update(sp, t, dt) }
import * as THREE from "three";
import { REDUCE, col, lerp, makeGround, makeStudio, shade } from "@studio";

export function buildScene(canvas: HTMLCanvasElement) {
  const { renderer, scene } = makeStudio(canvas, 2.2);
  const camera = new THREE.PerspectiveCamera(30, 1, .1, 40);
  const oak = new THREE.MeshStandardMaterial({ color: col("#b88a57"), roughness: .7 });

  const stool = new THREE.Group();
  const seat = new THREE.Mesh(new THREE.CylinderGeometry(.62, .6, .09, 96), oak);
  seat.position.y = 1.2; stool.add(seat);
  // drei leicht gespreizte Beine, oben unter der Sitzfläche zusammengeführt
  for (let k = 0; k < 3; k++) {
    const a = k * Math.PI * 2 / 3;
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(.045, .035, 1.22, 24), oak);
    leg.position.set(Math.cos(a) * .44, .6, Math.sin(a) * .44);
    leg.rotation.set(Math.sin(a) * -.1, 0, Math.cos(a) * .1);
    stool.add(leg);
  }
  shade(stool);
  scene.add(stool, makeGround(2.2));

  return {
    renderer, scene, camera,
    update(sp: number, t: number) {
      // sp = Fortschritt der Scroll-Story (0 … Zahl der Schritte)
      stool.rotation.y = sp * 1.4 + (REDUCE ? 0 : t * .08);
      const d = lerp(5.2, 4.2, Math.min(1, sp / 2));
      camera.position.set(0, 1.9, d);
      camera.lookAt(0, .7, 0);
    },
  };
}
