/** Minimal 3D vector helpers (plain objects so state serialises cleanly for the server later). */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const v3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const clone = (a: Vec3): Vec3 => ({ x: a.x, y: a.y, z: a.z });
export const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
export const len = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
export const dist = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export const scale = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
export const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export function normalize(a: Vec3): Vec3 {
  const l = len(a) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
}
/** Scale `a` (in place) so it lies on the sphere of radius r around the origin. */
export function projectToSphere(a: Vec3, r: number): Vec3 {
  const l = len(a) || 1;
  a.x = (a.x / l) * r;
  a.y = (a.y / l) * r;
  a.z = (a.z / l) * r;
  return a;
}
/** Component of `a` tangent to the sphere at unit normal `n`, normalised. */
export function tangent(a: Vec3, n: Vec3): Vec3 {
  return normalize(sub(a, scale(n, dot(a, n))));
}
