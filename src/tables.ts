// Two-phase coordinates, move tables and pruning tables.
//
// All tables are generated at run time from the cube model (nothing is
// committed as data): each coordinate has a function from a cubie state to
// an integer, a representative state for every coordinate value, a move
// table built by applying every move to every representative, and a
// pruning table built by breadth-first search over the projected space.
//
// Phase 1 (goal: twist = flip = 0 and the middle edges in the slice):
//   twist  corner orientation, base 3 over 7 corners              (2187)
//   flip   edge orientation, base 2 over 11 edges                 (2048)
//   slice  colex rank of the 4 middle-edge slots among 12         (495)
// Phase 2 (inside G1, moves U U2 U' D D2 D' R2 L2 F2 B2):
//   corners6  positions of corners 0..5 among the 8 corner slots  (20160)
//   edges6    positions of edges 0..5 among the 8 U/D edge slots  (20160)
//   edgeMid   permutation of the 4 middle edges in the slice      (24)
//   parity    parity of the corner permutation                    (2)
//
// Table layouts (chosen to differ from the usual slice-major order):
//   flipSlice[flip * 495 + slice], twistSlice[twist * 495 + slice]
//   cornerPrun[(corners6 * 24 + edgeMid) * 2 + parity]
//   edgePrun[(edges6 * 24 + edgeMid) * 2 + parity]

import { MOVES, permParity, solvedState, type CubieState } from './state.ts';

export const N_TWIST = 2187;
export const N_FLIP = 2048;
export const N_SLICE = 495;
export const N_CORNERS6 = 20160;
export const N_EDGES6 = 20160;
export const N_EDGEMID = 24;
export const N_PARITY = 2;

/** Phase-2 move indices into MOVES (U U2 U' D D2 D' R2 L2 F2 B2). */
export const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

/** Face of each phase-2 move (for the no-repeat pruning). */
export const PHASE2_FACE = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];

// ---------------------------------------------------------------------------
// Combinatorics
// ---------------------------------------------------------------------------

export function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return Math.round(r);
}

/** Rank of a partial permutation: `slots[i]` is the slot holding item i. */
export function partialPermRank(slots: number[], nSlots: number): number {
  const free: number[] = [];
  for (let i = 0; i < nSlots; i++) free.push(i);
  let rank = 0;
  for (let i = 0; i < slots.length; i++) {
    const d = free.indexOf(slots[i]!);
    rank = rank * (nSlots - i) + d;
    free.splice(d, 1);
  }
  return rank;
}

/** Inverse of partialPermRank: the slots holding items 0..k-1. */
export function partialPermUnrank(rank: number, nSlots: number, k: number): number[] {
  const digits = new Array<number>(k);
  let r = rank;
  for (let i = k - 1; i >= 0; i--) {
    const radix = nSlots - i;
    digits[i] = r % radix;
    r = Math.floor(r / radix);
  }
  const free: number[] = [];
  for (let i = 0; i < nSlots; i++) free.push(i);
  const slots = new Array<number>(k);
  for (let i = 0; i < k; i++) slots[i] = free.splice(digits[i]!, 1)[0]!;
  return slots;
}

// ---------------------------------------------------------------------------
// Coordinate extraction
// ---------------------------------------------------------------------------

export function twistOf(s: CubieState): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + s.co[i]!;
  return t;
}

export function flipOf(s: CubieState): number {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + s.eo[i]!;
  return f;
}

/** Colex rank of the four slots holding the middle-slice edges (8..11). */
export function sliceOf(s: CubieState): number {
  const p: number[] = [];
  for (let j = 0; j < 12; j++) if (s.ep[j]! >= 8) p.push(j);
  return binom(p[0]!, 1) + binom(p[1]!, 2) + binom(p[2]!, 3) + binom(p[3]!, 4);
}

/** Positions of corners 0..5 among the 8 corner slots. */
export function corners6Of(s: CubieState): number {
  const slots = new Array<number>(6);
  for (let j = 0; j < 8; j++) {
    const cubie = s.cp[j]!;
    if (cubie < 6) slots[cubie] = j;
  }
  return partialPermRank(slots, 8);
}

/** Positions of edges 0..5 among the 8 U/D edge slots. */
export function edges6Of(s: CubieState): number {
  const slots = new Array<number>(6);
  for (let j = 0; j < 8; j++) {
    const cubie = s.ep[j]!;
    if (cubie < 6) slots[cubie] = j;
  }
  return partialPermRank(slots, 8);
}

/** Permutation of the 4 middle edges inside the middle slice. */
export function edgeMidOf(s: CubieState): number {
  const slots = new Array<number>(4);
  for (let j = 8; j < 12; j++) {
    const cubie = s.ep[j]!;
    slots[cubie - 8] = j - 8;
  }
  return partialPermRank(slots, 4);
}

export function parityOf(s: CubieState): number {
  return permParity(s.cp);
}

// ---------------------------------------------------------------------------
// Representative states
// ---------------------------------------------------------------------------

function twistRep(t: number): CubieState {
  const s = solvedState();
  let sum = 0;
  let v = t;
  for (let i = 0; i < 7; i++) {
    s.co[i] = v % 3;
    sum += s.co[i]!;
    v = Math.floor(v / 3);
  }
  s.co[7] = (3 - (sum % 3)) % 3;
  return s;
}

function flipRep(f: number): CubieState {
  const s = solvedState();
  let sum = 0;
  let v = f;
  for (let i = 0; i < 11; i++) {
    s.eo[i] = v % 2;
    sum += s.eo[i]!;
    v = Math.floor(v / 2);
  }
  s.eo[11] = sum % 2;
  return s;
}

function sliceRep(rank: number): CubieState {
  // Unrank the colex combination: largest p3 with C(p3,4) <= rank, etc.
  const p = new Array<number>(4);
  let rest = rank;
  for (let k = 4; k >= 1; k--) {
    let v = k - 1;
    while (binom(v + 1, k) <= rest) v++;
    p[k - 1] = v;
    rest -= binom(v, k);
  }
  const s = solvedState();
  const others: number[] = [];
  for (let j = 0; j < 12; j++) if (!p.includes(j)) others.push(j);
  for (let i = 0; i < 4; i++) s.ep[p[i]!] = 8 + i;
  for (let i = 0; i < 8; i++) s.ep[others[i]!] = i;
  return s;
}

function corners6Rep(v: number): CubieState {
  const slots = partialPermUnrank(v, 8, 6);
  const s = solvedState();
  const rest: number[] = [];
  for (let j = 0; j < 8; j++) if (!slots.includes(j)) rest.push(j);
  for (let i = 0; i < 6; i++) s.cp[slots[i]!] = i;
  s.cp[rest[0]!] = 6;
  s.cp[rest[1]!] = 7;
  return s;
}

function edges6Rep(v: number): CubieState {
  const slots = partialPermUnrank(v, 8, 6);
  const s = solvedState();
  const rest: number[] = [];
  for (let j = 0; j < 8; j++) if (!slots.includes(j)) rest.push(j);
  for (let i = 0; i < 6; i++) s.ep[slots[i]!] = i;
  s.ep[rest[0]!] = 6;
  s.ep[rest[1]!] = 7;
  return s;
}

function edgeMidRep(v: number): CubieState {
  const slots = partialPermUnrank(v, 4, 4);
  const s = solvedState();
  for (let i = 0; i < 4; i++) s.ep[8 + slots[i]!] = 8 + i;
  return s;
}

// ---------------------------------------------------------------------------
// Move tables (by applying moves to representatives)
// ---------------------------------------------------------------------------

function applyMoveToState(s: CubieState, m: number): CubieState {
  const M = MOVES[m]!;
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = s.cp[M.cp[i]!]!;
    co[i] = (s.co[M.cp[i]!]! + M.co[i]!) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = s.ep[M.ep[i]!]!;
    eo[i] = s.eo[M.ep[i]!]! ^ M.eo[i]!;
  }
  return { cp, co, ep, eo };
}

export interface Tables {
  twistMove: Uint16Array; // [2187 * 18]
  flipMove: Uint16Array; // [2048 * 18]
  sliceMove: Uint16Array; // [495 * 18]
  corners6Move: Uint16Array; // [20160 * 10]
  edges6Move: Uint16Array; // [20160 * 10]
  edgeMidMove: Uint16Array; // [24 * 10]
  moveParity: Uint8Array; // [18]
  flipSlicePrun: Uint8Array; // [2048 * 495]
  twistSlicePrun: Uint8Array; // [2187 * 495]
  cornerPrun: Uint8Array; // [20160 * 24 * 2]
  edgePrun: Uint8Array; // [20160 * 24 * 2]
}

function buildMoveTable(
  n: number,
  nMoves: number,
  moveIdx: (k: number) => number,
  rep: (v: number) => CubieState,
  coord: (s: CubieState) => number,
): Uint16Array {
  const table = new Uint16Array(n * nMoves);
  for (let v = 0; v < n; v++) {
    const c = rep(v);
    for (let k = 0; k < nMoves; k++) {
      table[v * nMoves + k] = coord(applyMoveToState(c, moveIdx(k)));
    }
  }
  return table;
}

/** Breadth-first distances over a projected state space. */
function bfs(
  nStates: number,
  nMoves: number,
  start: number,
  next: (state: number, move: number) => number,
): Uint8Array {
  const dist = new Uint8Array(nStates);
  dist.fill(255);
  const queue = new Int32Array(nStates);
  let head = 0;
  let tail = 0;
  dist[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++]!;
    const d = dist[s]!;
    const nd = d + 1;
    for (let m = 0; m < nMoves; m++) {
      const t = next(s, m);
      if (dist[t] === 255) {
        dist[t] = nd;
        queue[tail++] = t;
      }
    }
  }
  return dist;
}

/** The solved slice coordinate under the colex ranking (slots 8,9,10,11). */
export const SLICE_SOLVED = binom(8, 1) + binom(9, 2) + binom(10, 3) + binom(11, 4); // 494

export function buildTables(): Tables {
  const moveParity = new Uint8Array(18);
  for (let m = 0; m < 18; m++) moveParity[m] = permParity(MOVES[m]!.cp);

  const twistMove = buildMoveTable(N_TWIST, 18, (k) => k, twistRep, twistOf);
  const flipMove = buildMoveTable(N_FLIP, 18, (k) => k, flipRep, flipOf);
  const sliceMove = buildMoveTable(N_SLICE, 18, (k) => k, sliceRep, sliceOf);

  const corners6Move = buildMoveTable(N_CORNERS6, 10, (k) => PHASE2_MOVES[k]!, corners6Rep, corners6Of);
  const edges6Move = buildMoveTable(N_EDGES6, 10, (k) => PHASE2_MOVES[k]!, edges6Rep, edges6Of);
  const edgeMidMove = buildMoveTable(N_EDGEMID, 10, (k) => PHASE2_MOVES[k]!, edgeMidRep, edgeMidOf);

  // Phase-1 pruning: BFS on (flip, slice) and (twist, slice), flip/twist-major.
  const flipSlicePrun = bfs(N_FLIP * N_SLICE, 18, 0 * N_SLICE + SLICE_SOLVED, (s, m) => {
    const flip = Math.floor(s / N_SLICE);
    const slice = s % N_SLICE;
    return flipMove[flip * 18 + m]! * N_SLICE + sliceMove[slice * 18 + m]!;
  });
  const twistSlicePrun = bfs(N_TWIST * N_SLICE, 18, 0 * N_SLICE + SLICE_SOLVED, (s, m) => {
    const twist = Math.floor(s / N_SLICE);
    const slice = s % N_SLICE;
    return twistMove[twist * 18 + m]! * N_SLICE + sliceMove[slice * 18 + m]!;
  });

  // Phase-2 pruning: BFS on (corners6, edgeMid, parity) and (edges6, edgeMid, parity).
  const cornerPrun = bfs(N_CORNERS6 * N_EDGEMID * N_PARITY, 10, 0, (s, k) => {
    const parity = s % N_PARITY;
    const rest = Math.floor(s / N_PARITY);
    const edgeMid = rest % N_EDGEMID;
    const corners6 = Math.floor(rest / N_EDGEMID);
    const m = PHASE2_MOVES[k]!;
    const np = parity ^ moveParity[m]!;
    return (corners6Move[corners6 * 10 + k]! * N_EDGEMID + edgeMidMove[edgeMid * 10 + k]!) * N_PARITY + np;
  });
  const edgePrun = bfs(N_EDGES6 * N_EDGEMID * N_PARITY, 10, 0, (s, k) => {
    const parity = s % N_PARITY;
    const rest = Math.floor(s / N_PARITY);
    const edgeMid = rest % N_EDGEMID;
    const edges6 = Math.floor(rest / N_EDGEMID);
    const m = PHASE2_MOVES[k]!;
    const np = parity ^ moveParity[m]!;
    return (edges6Move[edges6 * 10 + k]! * N_EDGEMID + edgeMidMove[edgeMid * 10 + k]!) * N_PARITY + np;
  });

  return {
    twistMove,
    flipMove,
    sliceMove,
    corners6Move,
    edges6Move,
    edgeMidMove,
    moveParity,
    flipSlicePrun,
    twistSlicePrun,
    cornerPrun,
    edgePrun,
  };
}
