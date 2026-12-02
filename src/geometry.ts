// 3D geometry of the cube: facelet positions, face normals, and the six
// face turns as rotations in space.
//
// A facelet is identified by (face, row, col) with faces U R F D L B in
// that order, each face viewed from the outside with row 0 at its "up"
// edge: for U the top of the picture is the B edge, for D it is the F edge,
// for the side faces it is the U edge. Colours are the face letters
// themselves, so the solved facelet string is 9xU, 9xR, 9xF, 9xD, 9xL, 9xB.
//
// Coordinates: x to the right (R), y up (U), z toward the viewer (F).
// A face turn is a +90 degree rotation about the face's outward axis,
// clockwise as seen looking at that face from outside. Opposite faces turn
// in opposite senses in space, so each pair is inverse to the other.

export type Vec3 = [number, number, number];

export const FACE_LETTERS = 'URFDLB';

/** Position of facelet (face, row, col) in cube coordinates. */
export function faceletPosition(face: number, row: number, col: number): Vec3 {
  switch (face) {
    case 0: return [col - 1, 1, row - 1]; // U
    case 1: return [1, 1 - row, 1 - col]; // R
    case 2: return [col - 1, 1 - row, 1]; // F
    case 3: return [col - 1, -1, 1 - row]; // D
    case 4: return [-1, 1 - row, col - 1]; // L
    case 5: return [1 - col, 1 - row, -1]; // B
    default: throw new Error('faceletPosition: bad face ' + face);
  }
}

/** Outward normal of each face. */
export const FACE_NORMAL: Vec3[] = [
  [0, 1, 0], // U
  [1, 0, 0], // R
  [0, 0, 1], // F
  [0, -1, 0], // D
  [-1, 0, 0], // L
  [0, 0, -1], // B
];

/**
 * The +90 degree turn of face `face`, as a rotation of space.
 * Verified against the move cycles: U sends URF->UFL, R sends URF->UBR,
 * F sends URF->DFR, D sends DFR->DRB, L sends UFL->DLF, B sends ULB->DBL.
 */
export function turnRotation(face: number): (v: Vec3) => Vec3 {
  switch (face) {
    case 0: return ([x, y, z]) => [-z, y, x]; // U
    case 1: return ([x, y, z]) => [x, z, -y]; // R
    case 2: return ([x, y, z]) => [y, -x, z]; // F
    case 3: return ([x, y, z]) => [z, y, -x]; // D
    case 4: return ([x, y, z]) => [x, -z, y]; // L
    case 5: return ([x, y, z]) => [-y, x, z]; // B
    default: throw new Error('turnRotation: bad face ' + face);
  }
}

/** True when position `p` lies in the layer that face `face` turns. */
export function inTurnLayer(face: number, p: Vec3): boolean {
  switch (face) {
    case 0: return p[1] === 1;
    case 1: return p[0] === 1;
    case 2: return p[2] === 1;
    case 3: return p[1] === -1;
    case 4: return p[0] === -1;
    case 5: return p[2] === -1;
    default: throw new Error('inTurnLayer: bad face ' + face);
  }
}

const vkey = (v: Vec3): string => v[0] + ',' + v[1] + ',' + v[2];

/**
 * The facelet permutation of one clockwise quarter turn of `face`:
 * perm[dest] = source, i.e. after the turn the sticker at `dest` is the
 * one that was at `source`. Facelets outside the layer stay put.
 */
export function turnPermutation(face: number): number[] {
  const rot = turnRotation(face);
  const slotOf = new Map<string, number>();
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        slotOf.set(vkey(faceletPosition(f, r, c)) + '|' + vkey(FACE_NORMAL[f]!), f * 9 + r * 3 + c);
      }
    }
  }
  const perm = new Array<number>(54);
  for (let idx = 0; idx < 54; idx++) {
    const f = Math.floor(idx / 9);
    const r = Math.floor((idx % 9) / 3);
    const c = idx % 3;
    const p = faceletPosition(f, r, c);
    const n = FACE_NORMAL[f]!;
    if (!inTurnLayer(face, p)) {
      perm[idx] = idx;
      continue;
    }
    const dest = slotOf.get(vkey(rot(p)) + '|' + vkey(rot(n)));
    if (dest === undefined) throw new Error('turnPermutation: no destination for facelet ' + idx);
    perm[dest] = idx;
  }
  return perm;
}

/** Apply a facelet permutation to a facelet string. */
export function permuteFacelets(s: string, perm: number[]): string {
  const out = new Array<string>(54);
  for (let d = 0; d < 54; d++) out[d] = s[perm[d]!]!;
  return out.join('');
}

export const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

/** Whole-cube rotation about the x (R/L) axis: U -> F -> D -> B -> U. */
export const ROTATE_X: (v: Vec3) => Vec3 = ([x, y, z]) => [x, -z, y];
/** Whole-cube rotation about the z (F/B) axis: U -> L -> D -> R -> U. */
export const ROTATE_Z: (v: Vec3) => Vec3 = ([x, y, z]) => [-y, x, z];

/** Which face a face normal rotates to under `rot` (face indices). */
export function faceMapOf(rot: (v: Vec3) => Vec3): number[] {
  return FACE_NORMAL.map((n) => {
    const m = rot(n);
    const j = FACE_NORMAL.findIndex((q) => q[0] === m[0] && q[1] === m[1] && q[2] === m[2]);
    if (j < 0) throw new Error('faceMapOf: rotated normal matches no face');
    return j;
  });
}

/**
 * Rotate a whole facelet string in space by `rot` (every facelet moves),
 * returning the rotated string. Centres move too: this is a spatial
 * rotation, not a face turn.
 */
export function rotateFacelets(s: string, rot: (v: Vec3) => Vec3): string {
  const slotOf = new Map<string, number>();
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        slotOf.set(vkey(faceletPosition(f, r, c)) + '|' + vkey(FACE_NORMAL[f]!), f * 9 + r * 3 + c);
      }
    }
  }
  const chars = s.split('');
  const out = new Array<string>(54);
  for (let idx = 0; idx < 54; idx++) {
    const f = Math.floor(idx / 9);
    const r = Math.floor((idx % 9) / 3);
    const c = idx % 3;
    const dest = slotOf.get(
      vkey(rot(faceletPosition(f, r, c))) + '|' + vkey(rot(FACE_NORMAL[f]!)),
    );
    if (dest === undefined) throw new Error('rotateFacelets: no destination for facelet ' + idx);
    out[dest] = chars[idx]!;
  }
  return out.join('');
}
