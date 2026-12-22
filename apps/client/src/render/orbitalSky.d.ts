import type { Camera } from "three";

export interface DrawSky {
  (t: number, right: number[], up: number[], forward: number[], fovy: number): void;
  fromCamera(seconds: number, camera: Camera): void;
  breakPlanet(id: 0 | 1, seconds: number): void;
  /** Per body (galaxy, planet 0, planet 1, small moon): its direction and its sideways axis. */
  bodies: [[number, number, number], [number, number, number]][];
  form(id: number, seconds: number, direction: [number, number, number], side: [number, number, number]): void;
  setGalaxy(show: boolean): void;
}
export function OrbitalSky(canvas: HTMLCanvasElement, opts?: { gallery?: boolean; preview?: boolean; auto?: boolean }): DrawSky;
