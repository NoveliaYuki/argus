// Memory: the map's camera. It turns about the fixed centre of the table, always; where a point of the table is on the
// screen, and which point of a floor is under one of the screen.

const FOV = 1.05; // vertical field of view, radians
/** Nothing closer to the eye than this is seen. */
export const NEAR = 4;
/** The start view: 28 degrees above the floor, from the front-left. */
export const DEFAULT_VIEW = { yaw: -0.42, pitch: 0.489 };
// A map that is narrow and taller than wide: the table stands taller, sits where it and its dates have the most room
// (not on the map's middle line) and stays under the two buttons; a row name there first stands outside its left edge.
const NARROW_W = 600;
/** px: a map narrower than this is a phone's, with no room beside the box for names to go out. */
export const PHONE_W = 480;
/** The value v held between a and b. */
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
/** A camera at the start view. The target is the table's centre, always the origin. */
export const newCamera = () => ({ yaw: DEFAULT_VIEW.yaw, pitch: DEFAULT_VIEW.pitch, dist: 900, tx: 0, ty: 0, tz: 0 });
/** What of the camera every projection needs, filled by updateCam. */
export const newView = () => ({ px: 0, py: 0, pz: 0, fx: 0, fy: 0, fz: 0, rx: 0, rz: 0, ux: 0, uy: 0, uz: 0, F: 1 });

/** Is the map narrow and taller than wide, as on a phone? */
export const narrow = (S) => S.w < NARROW_W && S.h > S.w;
/** Works out the view of the camera as it stands, once before the points of a frame are projected. */
export function updateCam(S) {
  const { yaw, pitch, dist, tx, ty, tz } = S.cam;
  const cp = Math.cos(pitch),
    sp = Math.sin(pitch),
    sy = Math.sin(yaw),
    cy = Math.cos(yaw);
  S.V.px = tx + dist * cp * sy;
  S.V.py = ty + dist * sp;
  S.V.pz = tz + dist * cp * cy;
  S.V.fx = -cp * sy;
  S.V.fy = -sp;
  S.V.fz = -cp * cy;
  const rx = -S.V.fz,
    rz = S.V.fx;
  const rl = Math.hypot(rx, rz) || 1;
  S.V.rx = rx / rl;
  S.V.rz = rz / rl;
  S.V.ux = -S.V.rz * S.V.fy;
  S.V.uy = S.V.rz * S.V.fx - S.V.rx * S.V.fz;
  S.V.uz = S.V.rx * S.V.fy;
  S.V.F = (S.size * S.h) / 2 / Math.tan(FOV / 2);
}
/** Puts the point (x, y, z) in S.out: x and y on the screen, the scale, the depth. False for one behind the camera. */
export function project(S, x, y, z) {
  const dx = x - S.V.px,
    dy = y - S.V.py,
    dz = z - S.V.pz;
  const zc = dx * S.V.fx + dy * S.V.fy + dz * S.V.fz;
  if (zc < NEAR) return false;
  const k = S.V.F / zc;
  S.out[0] = S.w / 2 + S.ox + (dx * S.V.rx + dz * S.V.rz) * k;
  S.out[1] = S.h / 2 + S.oy - (dx * S.V.ux + dy * S.V.uy + dz * S.V.uz) * k;
  S.out[2] = k;
  S.out[3] = zc;
  return true;
}
const fog = (S, zc) => clamp((zc - (S.cam.dist - S.radius)) / (2 * S.radius), 0, 1);
/** How strongly something at this depth is drawn: less far off. */
export const depthAlpha = (S, zc) => 1 - 0.3 * fog(S, zc);
/**
 * The scale at the start view: the table is fitted into the map at the start view; kmin is the smallest px per
 * world unit of any corner of the table (its far side), ux and uz the screen step of one world unit along x and
 * along z, per unit of scale. Two marks one grid step apart on the floor are then about kmin * step * |u| px apart.
 */
export function startScale(S, G, d) {
  const save = { ...S.cam },
    ox = S.ox;
  S.ox = S.fitOx;
  Object.assign(S.cam, { yaw: DEFAULT_VIEW.yaw, pitch: DEFAULT_VIEW.pitch, dist: d, tx: 0, ty: 0, tz: 0 });
  updateCam(S);
  let kmin = Infinity,
    ux = [1, 0];
  for (const x of [G.x0, G.x1])
    for (const y of [G.yF, G.yTop]) for (const z of [G.zB, G.zF]) if (project(S, x, y, z)) kmin = Math.min(kmin, S.out[2]);
  if (project(S, 0, 0, 0)) {
    const x = S.out[0],
      y = S.out[1],
      k = S.out[2];
    if (project(S, 10, 0, 0)) ux = [(S.out[0] - x) / (10 * k), (S.out[1] - y) / (10 * k)];
  }
  Object.assign(S.cam, save);
  S.ox = ox;
  updateCam(S);
  return { kmin: Number.isFinite(kmin) ? kmin : 1, ux };
}
/**
 * The point of the horizontal plane at height y that the camera sees at the screen point (sx, sy): the inverse of
 * project(), in closed form (the view ray is f + a r + b u, and it meets the plane at one depth).
 */
export function floorPoint(S, sx, sy, y) {
  const a = (sx - S.w / 2 - S.ox) / S.V.F,
    b = -(sy - S.h / 2 - S.oy) / S.V.F;
  const zc = (y - S.V.py) / (S.V.fy + b * S.V.uy);
  return [S.V.px + zc * (S.V.fx + a * S.V.rx + b * S.V.ux), S.V.pz + zc * (S.V.fz + a * S.V.rz + b * S.V.uz)];
}
/** Where the point (x, y, z) is on the screen, null for one behind the camera. */
export const at = (S, x, y, z) => (project(S, x, y, z) ? [S.out[0], S.out[1]] : null);
