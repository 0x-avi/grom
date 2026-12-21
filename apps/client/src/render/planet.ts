import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { ASHFALL_SCALE } from "@worm/sim";

/**
 * The Ashfall hollow planet: one flat-shaded mesh with an oxidised crust (radius 19), a basalt
 * interior (~15.9) and eroded tunnel walls, scaled so the crust sits at the game's OUTER_RADIUS.
 * Its openings are the game's holes (see packages/sim/src/ashfall.ts).
 */
export function loadAshfall(): Promise<THREE.Group> {
  return new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/ashfall.glb`).then((gltf) => {
    const planet = gltf.scene;
    planet.scale.setScalar(ASHFALL_SCALE);
    planet.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      // Inside and outside are both played on, and the camera can see either face through openings.
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        (m as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
      }
    });
    return planet;
  });
}
