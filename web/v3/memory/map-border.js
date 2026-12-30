// Memory: where the edge of a floor meets the left side of the map when its corner is out of it there. It is worked out in
// the camera's own space, where that side is one linear sum of a point: so an edge that runs past the eye is cut as exactly
// as any other.

import { NEAR } from './map-camera.js';

/** @typedef {{ y: number, at: [number, number] }} Met  a height on the screen, and the point of the floor (x, z) seen there */

/**
 * Where the floor at the height y meets the upright line at `x` on the screen: with its far side and with its near one,
 * the latter null where that is behind the eye. `out` is how far (px) the floor reaches past the line on the left, and `k` the
 * corner that reaches furthest, -1 for one behind the eye. Null for a floor that does not meet it.
 * @returns {{ far: Met, near: Met | null, out: number, k: number } | null}
 */
export function metAtLeft(S, G, y, x) {
  const { V } = S,
    corners = [
      [G.x0, G.zB],
      [G.x1, G.zB],
      [G.x1, G.zF],
      [G.x0, G.zF],
    ].map(([cx, cz]) => {
      const dx = cx - V.px,
        dy = y - V.py,
        dz = cz - V.pz,
        c = dx * V.fx + dy * V.fy + dz * V.fz,
        // under zero: left of the line
        side = (dx * V.rx + dz * V.rz) * V.F + (S.w / 2 + S.ox - x) * c;
      return { x: cx, z: cz, b: dx * V.ux + dy * V.uy + dz * V.uz, c, side, away: dz * V.rx - dx * V.rz };
    }),
    met = [];
  corners.forEach((p, i) => {
    const q = corners[(i + 1) % 4];
    if (p.side < 0 === q.side < 0) return;
    const t = p.side / (p.side - q.side),
      mix = (key) => p[key] + (q[key] - p[key]) * t,
      c = mix('c');
    if (c >= NEAR) met.push({ y: S.h / 2 + S.oy - (mix('b') * V.F) / c, at: [mix('x'), mix('z')], away: mix('away') });
  });
  if (!met.length) return null;
  met.sort((p, q) => p.away - q.away); // the way into the depth is the camera's right turned by a quarter
  let out = -Infinity,
    k = -1;
  corners.forEach((p, i) => {
    const past = p.c < NEAR ? -Infinity : -p.side / p.c;
    if (past > out) [out, k] = [past, i];
  });
  // with none of them left of the line in sight, the one that is lies behind the eye
  return { far: met[0], near: met[1] || null, out: out > 0 ? out : Infinity, k: out > 0 ? k : -1 };
}
