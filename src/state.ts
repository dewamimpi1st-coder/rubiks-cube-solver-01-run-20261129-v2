// Cubie state of the 3x3x3 cube, facelet parsing, and the 18 moves.
//
// A state is four arrays:
//   cp[i] = which cubie sits at corner position i (0..7)
//   co[i] = twist of that cubie (0..2)
//   ep[i] = which cubie sits at edge position i (0..11)
//   eo[i] = flip of that cubie (0..1)
//
// Positions (Kociemba order, the same as the kit's subject cube):
//   corners 0..7 = URF UFL ULB UBR DFR DLF DBL DRB
//   edges   0..11 = UR UF UL UB DR DF DL DB FR FL BL BR
//
// The six base moves are NOT transcribed from any table: each is derived
// from the 3D geometry (geometry.ts) by turning the solved cube's facelets
// and parsing the result back. The 18 moves are the bases composed with
// themselves. A move applied to a state: newCp[i] = cp[move.cp[i]] and
// newCo[i] = (co[move.cp[i]] + move.co[i]) mod 3, and likewise edges.

import {
  FACE_LETTERS,
  ROTATE_X,
  ROTATE_Z,
  SOLVED_FACELETS,
  faceMapOf,
  permuteFacelets,
  rotateFacelets,
  turnPermutation,
  type Vec3,
} from './geometry.ts';

export interface CubieState {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

export interface CubieMove {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

export const MOVE_NAMES: string[] = [
  'U', 'U2', "U'",
  'R', 'R2', "R'",
  'F', 'F2', "F'",
  'D', 'D2', "D'",
  'L', 'L2', "L'",
  'B', 'B2', "B'",
];

export function solvedState(): CubieState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

export function cloneState(s: CubieState): CubieState {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}

export function isSolvedState(s: CubieState): boolean {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Facelets
// ---------------------------------------------------------------------------

// The three facelet indices of each corner position, in the order
// [U/D sticker, then the other two following the cubie's colour order].
const CORNER_SLOTS: number[][] = [
  [8, 9, 20], // URF: U9 R1 F3
  [6, 18, 38], // UFL: U7 F1 L3
  [0, 36, 47], // ULB: U1 L1 B3
  [2, 45, 11], // UBR: U3 B1 R3
  [29, 26, 15], // DFR: D3 F9 R7
  [27, 44, 24], // DLF: D1 L9 F7
  [33, 53, 42], // DBL: D7 B9 L7
  [35, 17, 51], // DRB: D9 R9 B7
];

// The two facelet indices of each edge position, [primary, secondary].
const EDGE_SLOTS: number[][] = [
  [5, 10], // UR: U6 R2
  [7, 19], // UF: U8 F2
  [3, 37], // UL: U4 L2
  [1, 46], // UB: U2 B2
  [32, 16], // DR: D6 R8
  [28, 25], // DF: D2 F8
  [30, 43], // DL: D4 L8
  [34, 52], // DB: D8 B8
  [23, 12], // FR: F6 R4
  [21, 41], // FL: F4 L6
  [50, 39], // BL: B6 L4
  [48, 14], // BR: B4 R6
];

// Colours of each cubie in home orientation, same order as its slots.
const CORNER_COLOURS: string[][] = [
  ['U', 'R', 'F'], // URF
  ['U', 'F', 'L'], // UFL
  ['U', 'L', 'B'], // ULB
  ['U', 'B', 'R'], // UBR
  ['D', 'F', 'R'], // DFR
  ['D', 'L', 'F'], // DLF
  ['D', 'B', 'L'], // DBL
  ['D', 'R', 'B'], // DRB
];
const EDGE_COLOURS: string[][] = [
  ['U', 'R'], // UR
  ['U', 'F'], // UF
  ['U', 'L'], // UL
  ['U', 'B'], // UB
  ['D', 'R'], // DR
  ['D', 'F'], // DF
  ['D', 'L'], // DL
  ['D', 'B'], // DB
  ['F', 'R'], // FR
  ['F', 'L'], // FL
  ['B', 'L'], // BL
  ['B', 'R'], // BR
];

function cubieByColours(colours: string[], table: string[][]): number {
  const key = colours.slice().sort().join('');
  for (let i = 0; i < table.length; i++) {
    if (table[i]!.slice().sort().join('') === key) return i;
  }
  return -1;
}

/** Serialise a state to its 54-letter facelet string (Kociemba order). */
export function stateToFacelets(s: CubieState): string {
  const out = new Array<string>(54);
  out[4] = 'U';
  out[13] = 'R';
  out[22] = 'F';
  out[31] = 'D';
  out[40] = 'L';
  out[49] = 'B';
  for (let i = 0; i < 8; i++) {
    const cubie = s.cp[i]!;
    const ori = s.co[i]!;
    const slots = CORNER_SLOTS[i]!;
    const cols = CORNER_COLOURS[cubie]!;
    for (let j = 0; j < 3; j++) out[slots[(j + ori) % 3]!] = cols[j]!;
  }
  for (let i = 0; i < 12; i++) {
    const cubie = s.ep[i]!;
    const ori = s.eo[i]!;
    const slots = EDGE_SLOTS[i]!;
    const cols = EDGE_COLOURS[cubie]!;
    for (let j = 0; j < 2; j++) out[slots[(j + ori) % 2]!] = cols[j]!;
  }
  return out.join('');
}

/**
 * Parse a 54-letter facelet string into a state, or null when it is not a
 * reachable cube (bad length, wrong colour counts, impossible permutation).
 */
export function faceletsToState(text: string): CubieState | null {
  if (text.length !== 54) return null;
  const chars = text.split('');
  for (const ch of chars) if (!FACE_LETTERS.includes(ch)) return null;
  const counts: Record<string, number> = { U: 0, R: 0, F: 0, D: 0, L: 0, B: 0 };
  for (const ch of chars) counts[ch]!++;
  for (const k of Object.keys(counts)) if (counts[k] !== 9) return null;

  const s = solvedState();
  for (let i = 0; i < 8; i++) {
    const slots = CORNER_SLOTS[i]!;
    const a = chars[slots[0]!]!;
    const b = chars[slots[1]!]!;
    const c = chars[slots[2]!]!;
    const cubie = cubieByColours([a, b, c], CORNER_COLOURS);
    if (cubie < 0) return null;
    s.cp[i] = cubie;
    const primary = CORNER_COLOURS[cubie]![0]!;
    if (a === primary) s.co[i] = 0;
    else if (b === primary) s.co[i] = 1;
    else if (c === primary) s.co[i] = 2;
    else return null;
  }
  for (let i = 0; i < 12; i++) {
    const slots = EDGE_SLOTS[i]!;
    const a = chars[slots[0]!]!;
    const b = chars[slots[1]!]!;
    const cubie = cubieByColours([a, b], EDGE_COLOURS);
    if (cubie < 0) return null;
    s.ep[i] = cubie;
    const primary = EDGE_COLOURS[cubie]![0]!;
    if (a === primary) s.eo[i] = 0;
    else if (b === primary) s.eo[i] = 1;
    else return null;
  }
  let twist = 0;
  for (let i = 0; i < 8; i++) twist += s.co[i]!;
  if (twist % 3 !== 0) return null;
  let flip = 0;
  for (let i = 0; i < 12; i++) flip += s.eo[i]!;
  if (flip % 2 !== 0) return null;
  if (permParity(s.cp) !== permParity(s.ep)) return null;
  return s;
}

export function permParity(perm: number[]): number {
  let inv = 0;
  for (let i = 0; i < perm.length; i++) {
    for (let j = i + 1; j < perm.length; j++) {
      if (perm[i]! > perm[j]!) inv++;
    }
  }
  return inv % 2;
}

// ---------------------------------------------------------------------------
// Moves (derived from geometry)
// ---------------------------------------------------------------------------

/** Compose two moves: `first` applied first, then `second`. */
export function composeMoves(first: CubieMove, second: CubieMove): CubieMove {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = first.cp[second.cp[i]!]!;
    co[i] = (first.co[second.cp[i]!]! + second.co[i]!) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = first.ep[second.ep[i]!]!;
    eo[i] = first.eo[second.ep[i]!]! ^ second.eo[i]!;
  }
  return { cp, co, ep, eo };
}

function deriveBaseMoves(): CubieMove[] {
  const bases: CubieMove[] = [];
  for (let f = 0; f < 6; f++) {
    const turned = permuteFacelets(SOLVED_FACELETS, turnPermutation(f));
    const st = faceletsToState(turned);
    if (st === null) throw new Error('deriveBaseMoves: geometry produced an unparseable cube for face ' + f);
    bases.push({ cp: st.cp, co: st.co, ep: st.ep, eo: st.eo });
  }
  return bases;
}

/** The 18 moves: index = face * 3 + power (0 quarter, 1 half, 2 counter). */
export const MOVES: CubieMove[] = (() => {
  const bases = deriveBaseMoves();
  const all: CubieMove[] = [];
  for (let f = 0; f < 6; f++) {
    const base = bases[f]!;
    let acc: CubieMove = { cp: base.cp.slice(), co: base.co.slice(), ep: base.ep.slice(), eo: base.eo.slice() };
    for (let p = 0; p < 3; p++) {
      all.push(acc);
      acc = composeMoves(acc, base);
    }
  }
  return all;
})();

/** Apply move `m` (0..17) to state `s` in place. */
export function applyMoveInPlace(s: CubieState, m: number): void {
  const M = MOVES[m]!;
  const ocp = s.cp.slice();
  const oco = s.co.slice();
  const oep = s.ep.slice();
  const oeo = s.eo.slice();
  for (let i = 0; i < 8; i++) {
    const src = M.cp[i]!;
    s.cp[i] = ocp[src]!;
    s.co[i] = (oco[src]! + M.co[i]!) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const src = M.ep[i]!;
    s.ep[i] = oep[src]!;
    s.eo[i] = oeo[src]! ^ M.eo[i]!;
  }
}

export function applyMovesTo(s: CubieState, moves: number[]): CubieState {
  const next = cloneState(s);
  for (const m of moves) applyMoveInPlace(next, m);
  return next;
}

/** The inverse of a move index (U <-> U', U2 stays U2). */
export function invertMove(m: number): number {
  const f = Math.floor(m / 3);
  const p = m % 3;
  return f * 3 + (p === 0 ? 2 : p === 2 ? 0 : 1);
}

/** The inverse of a move sequence (reversed, each move inverted). */
export function invertSequence(moves: number[]): number[] {
  return moves.map(invertMove).reverse();
}

/** The inverse cube: the state that undoes `s`. */
export function invertState(s: CubieState): CubieState {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    cp[s.cp[i]!] = i;
    co[s.cp[i]!] = (3 - s.co[i]!) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[s.ep[i]!] = i;
    eo[s.ep[i]!] = s.eo[i]!;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Whole-cube reorientation
// ---------------------------------------------------------------------------

/**
 * Reorient a state so a different axis plays the role of U/D in the
 * two-phase search: rotate the cube in space, then rename the colours by
 * the same face map so the centres match their faces again.
 * Returns the reoriented state and the face map sigma: a move on face f in
 * the original frame is the same turn as a move on face sigma[f] in the
 * reoriented frame (same power).
 */
export function reorientState(
  s: CubieState,
  rot: (v: Vec3) => Vec3,
): { state: CubieState; faceMap: number[] } {
  const faceMap = faceMapOf(rot);
  const rotated = rotateFacelets(stateToFacelets(s), rot);
  const renamed = rotated
    .split('')
    .map((ch) => FACE_LETTERS[faceMap[FACE_LETTERS.indexOf(ch)!]!]!)
    .join('');
  const reoriented = faceletsToState(renamed);
  if (reoriented === null) throw new Error('reorientState: unparseable cube');
  return { state: reoriented, faceMap };
}

/** Rotate 90 degrees about the x axis: U -> F -> D -> B -> U. */
export const ROT_X = ROTATE_X;
/** Rotate 90 degrees about the z axis: U -> L -> D -> R -> U. */
export const ROT_Z = ROTATE_Z;

/** Map a move sequence from a reoriented frame back to the original frame. */
export function unreorientMoves(moves: number[], faceMap: number[]): number[] {
  const inv = new Array<number>(6);
  for (let f = 0; f < 6; f++) inv[faceMap[f]!] = f;
  return moves.map((m) => inv[Math.floor(m / 3)]! * 3 + (m % 3));
}

/** Verify a move sequence solves the cube described by `facelets`. */
export function verifySequence(facelets: string, moves: number[]): boolean {
  const s = faceletsToState(facelets);
  if (s === null) return false;
  return isSolvedState(applyMovesTo(s, moves));
}
