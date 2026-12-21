import type { Hole } from "./planet";

/**
 * The Ashfall planet model (apps/client/public/models/ashfall.glb), scaled ×850/19 so its crust sits
 * at OUTER_RADIUS and its basalt interior at INNER_RADIUS.
 *
 * Its openings as game holes, generated from the model's Openings.json: only the ones at least
 * 60 units across at their narrowest (smaller ones are decorative), each the largest circle that
 * fits inside both its outer and inner rim, shrunk 10% so worms never pass through rock.
 */
export const ASHFALL_SCALE = 850 / 19;

export const ASHFALL_HOLES: Hole[] = [
  { dir: { x: -0.29000, y: 0.16000, z: 0.94356 }, angle: 0.14449 }, // opening #0
  { dir: { x: 0.38000, y: 0.36000, z: 0.85206 }, angle: 0.10187 }, // opening #1
  { dir: { x: 0.23000, y: -0.40000, z: 0.88719 }, angle: 0.08988 }, // opening #2
  { dir: { x: -0.58000, y: -0.42000, z: 0.69800 }, angle: 0.07289 }, // opening #3
  { dir: { x: -0.13000, y: 0.72000, z: 0.68169 }, angle: 0.07710 }, // opening #4
  { dir: { x: 0.74000, y: -0.03000, z: 0.67194 }, angle: 0.08472 }, // opening #5
  { dir: { x: -0.25057, y: -0.26707, z: -0.93053 }, angle: 0.06820 }, // opening #9
  { dir: { x: 0.93820, y: -0.23636, z: 0.25281 }, angle: 0.06757 }, // opening #13
  { dir: { x: -0.92276, y: -0.07455, z: -0.37809 }, angle: 0.10913 }, // opening #14
  { dir: { x: 0.30926, y: -0.84365, z: -0.43887 }, angle: 0.08564 }, // opening #15
  { dir: { x: 0.13064, y: 0.93020, z: 0.34300 }, angle: 0.09882 }, // opening #16
  { dir: { x: -0.61360, y: 0.78881, z: 0.03571 }, angle: 0.10187 }, // opening #17
  { dir: { x: 0.92486, y: 0.36417, z: -0.10959 }, angle: 0.08486 }, // opening #18
  { dir: { x: -0.11928, y: -0.92091, z: 0.37107 }, angle: 0.08661 }, // opening #20
  { dir: { x: 0.72491, y: 0.21274, z: -0.65517 }, angle: 0.08961 }, // opening #21
  { dir: { x: 0.37883, y: 0.78195, z: -0.49501 }, angle: 0.09192 }, // opening #23
  { dir: { x: -0.85035, y: 0.48259, z: -0.20980 }, angle: 0.06987 }, // opening #26
  { dir: { x: 0.26612, y: 0.24202, z: -0.93306 }, angle: 0.10502 }, // opening #27
  { dir: { x: 0.53730, y: 0.84268, z: -0.03456 }, angle: 0.10739 }, // opening #28
  { dir: { x: -0.01472, y: 0.95406, z: -0.29924 }, angle: 0.08190 }, // opening #29
  { dir: { x: -0.10098, y: -0.97446, z: -0.20055 }, angle: 0.10201 }, // opening #30
  { dir: { x: -0.07468, y: 0.73098, z: -0.67830 }, angle: 0.09909 }, // opening #31
  { dir: { x: -0.73729, y: -0.65660, z: -0.15899 }, angle: 0.09732 }, // opening #32
  { dir: { x: -0.45879, y: 0.74608, z: -0.48258 }, angle: 0.06565 }, // opening #33
];
