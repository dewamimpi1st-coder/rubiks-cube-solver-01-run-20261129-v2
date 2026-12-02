// Two-phase solver with endpoint ranking.
//
// Strategy (different from a plain first-arrival two-phase search):
//   * Phase 1 enumerates several endpoints at each depth (not just the
//     first one), because the shortest total solution rarely comes from
//     the first phase-1 path the depth-first search happens to find.
//   * Every endpoint is scored by d1 + h2 (its phase-1 depth plus the
//     admissible phase-2 lower bound of the G1 state it reaches), and
//     endpoints that reach the same G1 state are de-duplicated.
//   * Phase 2 is run only on the best-ranked endpoints, in order, with
//     an exact iterative-deepening search per endpoint, until the node
//     budget for the cube is spent or the best total equals the floor
//     (the smallest d1 + h2 over the pool, which no endpoint can beat).
//   * The cube is solved in three orientations (phase-1 axes U/D, F/B,
//     R/L) and, when the best is still long, its inverse is solved too:
//     the inverse of a solution for the inverse cube solves the cube,
//     and the two searches explore different trees.
//   * Every budget is a node count, never wall-clock time, so two runs
//     on the same input produce the same bytes.

import {
  N_EDGEMID,
  N_PARITY,
  N_SLICE,
  PHASE2_FACE,
  PHASE2_MOVES,
  corners6Of,
  edgeMidOf,
  edges6Of,
  flipOf,
  parityOf,
  sliceOf,
  twistOf,
  type Tables,
} from './tables.ts';
import {
  ROT_X,
  ROT_Z,
  applyMovesTo,
  invertSequence,
  invertState,
  isSolvedState,
  reorientState,
  unreorientMoves,
  type CubieState,
} from './state.ts';

export interface Budgets {
  /** Phase-1 endpoints collected per depth. */
  endpointsPerDepth: number;
  /** Phase-1 DFS nodes allowed for one oriented solve. */
  phase1Nodes: number;
  /** Phase-2 DFS nodes allowed for one oriented solve. */
  phase2Nodes: number;
  /** Phase-2 DFS nodes allowed for a single exact endpoint attempt. */
  phase2AttemptNodes: number;
  /** Phase-2 DFS nodes allowed for a single fast-probe attempt. */
  phase2FastCap: number;
  /** How far above the endpoint's lower bound the fast probe may dive. */
  phase2FastSlack: number;
  /** How many top-ranked endpoints get an exact phase-2 refinement. */
  phase2ExactTop: number;
  /** How far past the minimum phase-1 depth to enumerate. */
  extraDepth: number;
}

export const MAIN_BUDGETS: Budgets = {
  endpointsPerDepth: 1024,
  phase1Nodes: 32_000_000,
  phase2Nodes: 40_000_000,
  phase2AttemptNodes: 2_000_000,
  phase2FastCap: 100_000,
  phase2FastSlack: 2,
  phase2ExactTop: 256,
  extraDepth: 2,
};

export const EXTRA_BUDGETS: Budgets = {
  endpointsPerDepth: 512,
  phase1Nodes: 16_000_000,
  phase2Nodes: 16_000_000,
  phase2AttemptNodes: 1_000_000,
  phase2FastCap: 100_000,
  phase2FastSlack: 2,
  phase2ExactTop: 192,
  extraDepth: 2,
};

const OPPOSITE_FACE = [3, 4, 5, 0, 1, 2]; // U<->D, R<->L, F<->B

function moveAllowed(face: number, lastFace: number, prevFace: number): boolean {
  if (face === lastFace) return false; // same face twice in a row is redundant
  // F, opposite(F), F in a row commutes to a shorter sequence.
  if (prevFace >= 0 && face === prevFace && lastFace === OPPOSITE_FACE[face]!) return false;
  return true;
}

interface Endpoint {
  path: number[];
  d1: number;
  h2: number;
  c6: number;
  e6: number;
  em: number;
  pa: number;
  tried: boolean;
}

function compareEndpoints(a: Endpoint, b: Endpoint): number {
  const sa = a.d1 + a.h2;
  const sb = b.d1 + b.h2;
  if (sa !== sb) return sa - sb;
  if (a.d1 !== b.d1) return a.d1 - b.d1;
  for (let i = 0; i < Math.min(a.path.length, b.path.length); i++) {
    if (a.path[i] !== b.path[i]) return a.path[i]! - b.path[i]!;
  }
  return a.path.length - b.path.length;
}

export interface SolveStats {
  p1Nodes: number;
  p2Nodes: number;
  endpoints: number;
  phase2Tried: number;
  phase2Capped: number;
}

/**
 * Solve one oriented cube (the cube as given; its U/D axis is the phase-1
 * axis). Returns the shortest move list found within the budgets, or null.
 * `incumbentLen` is a total length to beat (solutions of that length or
 * longer are not accepted). `stats`, when given, is filled with counters.
 */
export function solveOriented(
  cube: CubieState,
  tables: Tables,
  budgets: Budgets,
  incumbentLen: number,
  stats?: SolveStats,
): number[] | null {
  if (isSolvedState(cube)) return [];
  const INF = 1 << 30;
  let best: number[] | null = null;
  let bestLen = incumbentLen === 0 ? INF : incumbentLen;

  const h1 = (tw: number, fl: number, sl: number): number => {
    const a = tables.flipSlicePrun[fl * N_SLICE + sl]!;
    const b = tables.twistSlicePrun[tw * N_SLICE + sl]!;
    return a > b ? a : b;
  };
  const h2of = (c6: number, e6: number, em: number, pa: number): number => {
    const a = tables.cornerPrun[(c6 * N_EDGEMID + em) * N_PARITY + pa]!;
    const b = tables.edgePrun[(e6 * N_EDGEMID + em) * N_PARITY + pa]!;
    return a > b ? a : b;
  };

  let p1Nodes = 0;
  let p2Nodes = 0;
  let budgetOut = false;
  let nEndpoints = 0;
  let nP2Tried = 0;
  let nP2Capped = 0;

  // -- Phase 2: depth-first search on (c6, e6, em, pa). -------------------
  const p2Path: number[] = [];
  let p2AttemptStart = 0;
  let p2AttemptCapped = false;
  let p2AttemptCap = 0; // set per attempt (fast probe vs exact refinement)
  // Scratch space for move ordering, indexed by depth (10 phase-2 moves).
  const ordK = new Array<number>(32 * 10);
  const ordH = new Array<number>(32 * 10);
  const ordC6 = new Array<number>(32 * 10);
  const ordE6 = new Array<number>(32 * 10);
  const ordEm = new Array<number>(32 * 10);
  const ordPa = new Array<number>(32 * 10);
  function swapOrd(depth: number, a: number, b: number): void {
    const base = depth * 10;
    let t = ordK[base + a]!;
    ordK[base + a] = ordK[base + b]!;
    ordK[base + b] = t;
    t = ordH[base + a]!;
    ordH[base + a] = ordH[base + b]!;
    ordH[base + b] = t;
    t = ordC6[base + a]!;
    ordC6[base + a] = ordC6[base + b]!;
    ordC6[base + b] = t;
    t = ordE6[base + a]!;
    ordE6[base + a] = ordE6[base + b]!;
    ordE6[base + b] = t;
    t = ordEm[base + a]!;
    ordEm[base + a] = ordEm[base + b]!;
    ordEm[base + b] = t;
    t = ordPa[base + a]!;
    ordPa[base + a] = ordPa[base + b]!;
    ordPa[base + b] = t;
  }

  function dfsPhase2(
    c6: number,
    e6: number,
    em: number,
    pa: number,
    depth: number,
    limit: number,
    lastFace: number,
    prevFace: number,
  ): boolean {
    p2Nodes++;
    if (p2Nodes > budgets.phase2Nodes) {
      budgetOut = true;
      return false;
    }
    if (p2Nodes - p2AttemptStart > p2AttemptCap) {
      p2AttemptCapped = true;
      return false;
    }
    const h = h2of(c6, e6, em, pa);
    if (h === 0) return true;
    if (depth + h > limit) return false;
    if (depth === limit) return false;
    const base = depth * 10;
    let n = 0;
    for (let k = 0; k < 10; k++) {
      const face = PHASE2_FACE[k]!;
      if (!moveAllowed(face, lastFace, prevFace)) continue;
      const nc6 = tables.corners6Move[c6 * 10 + k]!;
      const ne6 = tables.edges6Move[e6 * 10 + k]!;
      const nem = tables.edgeMidMove[em * 10 + k]!;
      const npa = pa ^ tables.moveParity[PHASE2_MOVES[k]!]!;
      ordK[base + n] = k;
      ordH[base + n] = h2of(nc6, ne6, nem, npa);
      ordC6[base + n] = nc6;
      ordE6[base + n] = ne6;
      ordEm[base + n] = nem;
      ordPa[base + n] = npa;
      n++;
    }
    for (let i = 1; i < n; i++) {
      for (let j = i; j > 0; j--) {
        const hj = ordH[base + j]!;
        const hj1 = ordH[base + j - 1]!;
        if (hj < hj1 || (hj === hj1 && ordK[base + j]! < ordK[base + j - 1]!)) {
          swapOrd(depth, j, j - 1);
        } else break;
      }
    }
    for (let i = 0; i < n; i++) {
      const k = ordK[base + i]!;
      p2Path.push(k);
      if (
        dfsPhase2(
          ordC6[base + i]!,
          ordE6[base + i]!,
          ordEm[base + i]!,
          ordPa[base + i]!,
          depth + 1,
          limit,
          PHASE2_FACE[k]!,
          lastFace,
        )
      ) {
        return true;
      }
      p2Path.pop();
      if (budgetOut) return false;
    }
    return false;
  }

  /**
   * Fast probe: one depth-first dive at the deepest useful limit. The
   * first solution found is usually at or near the endpoint's minimal
   * phase-2 depth (the move ordering dives toward low-heuristic children),
   * and it costs a small fraction of an exact search, so many more
   * endpoints can be tried. Returns the phase-2 moves, or null.
   */
  function tryPhase2Fast(ep: Endpoint, maxTotal: number): number[] | null {
    const maxD2 = maxTotal - ep.d1 - 1;
    // The dive limit is capped at h2 + slack: the heuristic is usually
    // within 0-2 of the true phase-2 depth, and a deeper limit would let
    // the depth-first dive wander (when maxTotal is still unbounded this
    // cap is what keeps the search finite at all). Endpoints whose true
    // depth is further out are handled by the exact pass on the
    // top-ranked ones.
    const limit = Math.min(maxD2, ep.h2 + budgets.phase2FastSlack);
    if (!Number.isFinite(limit) || limit < 0 || limit > 40) return null;
    if (ep.h2 > limit) return null;
    p2AttemptStart = p2Nodes;
    p2AttemptCapped = false;
    p2AttemptCap = budgets.phase2FastCap;
    p2Path.length = 0;
    if (dfsPhase2(ep.c6, ep.e6, ep.em, ep.pa, 0, limit, -1, -1)) {
      return p2Path.slice().map((k) => PHASE2_MOVES[k]!);
    }
    return null;
  }

  /**
   * Exact search: iterative deepening from the lower bound, so the first
   * solution found is the endpoint's shortest phase-2. Used as a
   * refinement on the best-ranked endpoints only.
   */
  function tryPhase2Exact(ep: Endpoint, maxTotal: number): number[] | null {
    const maxD2 = maxTotal - ep.d1 - 1;
    if (ep.h2 > maxD2) return null;
    p2AttemptStart = p2Nodes;
    p2AttemptCapped = false;
    p2AttemptCap = budgets.phase2AttemptNodes;
    for (let d2 = ep.h2; d2 <= maxD2; d2++) {
      p2Path.length = 0;
      if (dfsPhase2(ep.c6, ep.e6, ep.em, ep.pa, 0, d2, -1, -1)) {
        return p2Path.slice().map((k) => PHASE2_MOVES[k]!);
      }
      if (budgetOut || p2AttemptCapped) return null;
    }
    return null;
  }

  // -- Phase 1: enumerate endpoints at exactly `limit` depth. -------------
  const p1Path: number[] = [];
  // Scratch space for move ordering, indexed by depth (18 moves).
  const ord1M = new Array<number>(32 * 18);
  const ord1H = new Array<number>(32 * 18);
  const ord1Tw = new Array<number>(32 * 18);
  const ord1Fl = new Array<number>(32 * 18);
  const ord1Sl = new Array<number>(32 * 18);
  const ord1Face = new Array<number>(32 * 18);
  function swapOrd1(depth: number, a: number, b: number): void {
    const base = depth * 18;
    let t = ord1M[base + a]!;
    ord1M[base + a] = ord1M[base + b]!;
    ord1M[base + b] = t;
    t = ord1H[base + a]!;
    ord1H[base + a] = ord1H[base + b]!;
    ord1H[base + b] = t;
    t = ord1Tw[base + a]!;
    ord1Tw[base + a] = ord1Tw[base + b]!;
    ord1Tw[base + b] = t;
    t = ord1Fl[base + a]!;
    ord1Fl[base + a] = ord1Fl[base + b]!;
    ord1Fl[base + b] = t;
    t = ord1Sl[base + a]!;
    ord1Sl[base + a] = ord1Sl[base + b]!;
    ord1Sl[base + b] = t;
    t = ord1Face[base + a]!;
    ord1Face[base + a] = ord1Face[base + b]!;
    ord1Face[base + b] = t;
  }

  function dfsPhase1(
    tw: number,
    fl: number,
    sl: number,
    depth: number,
    limit: number,
    lastFace: number,
    prevFace: number,
    onEndpoint: (path: number[]) => boolean,
  ): boolean {
    p1Nodes++;
    if (p1Nodes > budgets.phase1Nodes) {
      budgetOut = true;
      return true;
    }
    const h = h1(tw, fl, sl);
    if (h === 0) {
      if (depth === limit) return onEndpoint(p1Path.slice());
      return false;
    }
    if (depth + h > limit) return false;
    if (depth === limit) return false;
    const base = depth * 18;
    let n = 0;
    for (let m = 0; m < 18; m++) {
      const face = Math.floor(m / 3);
      if (!moveAllowed(face, lastFace, prevFace)) continue;
      const ntw = tables.twistMove[tw * 18 + m]!;
      const nfl = tables.flipMove[fl * 18 + m]!;
      const nsl = tables.sliceMove[sl * 18 + m]!;
      ord1M[base + n] = m;
      ord1H[base + n] = h1(ntw, nfl, nsl);
      ord1Tw[base + n] = ntw;
      ord1Fl[base + n] = nfl;
      ord1Sl[base + n] = nsl;
      ord1Face[base + n] = face;
      n++;
    }
    for (let i = 1; i < n; i++) {
      for (let j = i; j > 0; j--) {
        const hj = ord1H[base + j]!;
        const hj1 = ord1H[base + j - 1]!;
        if (hj < hj1 || (hj === hj1 && ord1M[base + j]! < ord1M[base + j - 1]!)) {
          swapOrd1(depth, j, j - 1);
        } else break;
      }
    }
    for (let i = 0; i < n; i++) {
      const m = ord1M[base + i]!;
      p1Path.push(m);
      const stop = dfsPhase1(
        ord1Tw[base + i]!,
        ord1Fl[base + i]!,
        ord1Sl[base + i]!,
        depth + 1,
        limit,
        ord1Face[base + i]!,
        lastFace,
        onEndpoint,
      );
      // Pop BEFORE returning: the same p1Path array is reused by the next
      // depth's search, and a leftover move would corrupt every path it
      // records (the recorded path must be exactly the moves taken).
      p1Path.pop();
      if (stop) return true;
      if (budgetOut) return true;
    }
    return false;
  }

  // -- Driver ---------------------------------------------------------------
  // Phase A: enumerate endpoints at every phase-1 depth up to minDepth +
  // extraDepth (phase 1 is cheap), ranking them only afterwards, so a
  // deeper depth's endpoints compete on equal footing with the shallow
  // ones instead of being starved by the phase-2 budget.
  const startTw = twistOf(cube);
  const startFl = flipOf(cube);
  const startSl = sliceOf(cube);

  const pool: Endpoint[] = [];
  const seen = new Set<string>();
  let minDepth: number | null = null;

  for (let d1 = 0; d1 <= 12; d1++) {
    if (d1 >= bestLen) break;
    if (budgetOut) break;
    if (minDepth !== null && d1 > minDepth + budgets.extraDepth) break;
    let foundAtDepth = 0;
    dfsPhase1(startTw, startFl, startSl, 0, d1, -1, -1, (path) => {
      if (foundAtDepth >= budgets.endpointsPerDepth) return true;
      foundAtDepth++;
      if (minDepth === null) minDepth = d1;
      const g1 = applyMovesTo(cube, path);
      // Defensive: an endpoint must be in G1; skip it if it is not (this
      // should not happen, but a bad endpoint would corrupt the ranking).
      if (twistOf(g1) !== 0 || flipOf(g1) !== 0 || sliceOf(g1) !== 494) {
        return foundAtDepth >= budgets.endpointsPerDepth;
      }
      const c6 = corners6Of(g1);
      const e6 = edges6Of(g1);
      const em = edgeMidOf(g1);
      const pa = parityOf(g1);
      const h2 = h2of(c6, e6, em, pa);
      if (d1 + h2 >= bestLen) return foundAtDepth >= budgets.endpointsPerDepth;
      const key = c6 + ',' + e6 + ',' + em + ',' + pa;
      if (seen.has(key)) return foundAtDepth >= budgets.endpointsPerDepth;
      seen.add(key);
      nEndpoints++;
      pool.push({ path, d1, h2, c6, e6, em, pa, tried: false });
      return foundAtDepth >= budgets.endpointsPerDepth;
    });
    if (budgetOut) break;
  }

  // Phase B: run phase 2 on the best-ranked endpoints, in two passes.
  // The pool is sorted by (d1 + h2), so once an entry cannot beat the
  // best, none after it can either.
  //   Pass 1 (fast probe): one dive per endpoint over the whole ranked
  //   pool -- cheap, so every promising endpoint gets a chance.
  //   Pass 2 (exact refinement): iterative deepening on the top-ranked
  //   endpoints, to shave a move where the probe found a longer finish.
  pool.sort(compareEndpoints);
  const floor = pool.length > 0 ? pool[0]!.d1 + pool[0]!.h2 : INF;
  if (bestLen > floor) {
    for (const cand of pool) {
      if (cand.d1 + cand.h2 >= bestLen) break;
      if (p2Nodes > budgets.phase2Nodes) break;
      cand.tried = true;
      nP2Tried++;
      const p2 = tryPhase2Fast(cand, bestLen);
      if (p2AttemptCapped) nP2Capped++;
      if (p2 !== null) {
        const total = [...cand.path, ...p2];
        if (total.length < bestLen) {
          best = total;
          bestLen = total.length;
        }
      }
      if (budgetOut) break;
      if (bestLen <= floor) break;
    }
    let refined = 0;
    for (const cand of pool) {
      if (refined >= budgets.phase2ExactTop) break;
      if (cand.d1 + cand.h2 >= bestLen) break;
      if (p2Nodes > budgets.phase2Nodes) break;
      refined++;
      const p2 = tryPhase2Exact(cand, bestLen);
      if (p2AttemptCapped) nP2Capped++;
      if (p2 !== null) {
        const total = [...cand.path, ...p2];
        if (total.length < bestLen) {
          best = total;
          bestLen = total.length;
        }
      }
      if (budgetOut) break;
      if (bestLen <= floor) break;
    }
  }
  if (stats !== undefined) {
    stats.p1Nodes = p1Nodes;
    stats.p2Nodes = p2Nodes;
    stats.endpoints = nEndpoints;
    stats.phase2Tried = nP2Tried;
    stats.phase2Capped = nP2Capped;
  }
  return best;
}

/**
 * Solve a cube in all three orientations, then (when the best is still
 * long) the inverse cube. Returns the shortest move list found, or null.
 */
export function solveAllAxes(
  cube: CubieState,
  tables: Tables,
  mainBudgets: Budgets,
  extraBudgets: Budgets,
): number[] | null {
  if (isSolvedState(cube)) return [];
  let best = solveOriented(cube, tables, mainBudgets, 0);
  for (const rot of [ROT_X, ROT_Z]) {
    if (best !== null && best.length <= 16) break;
    const { state, faceMap } = reorientState(cube, rot);
    const r = solveOriented(state, tables, extraBudgets, best === null ? 0 : best.length);
    if (r !== null && (best === null || r.length < best.length)) {
      best = unreorientMoves(r, faceMap);
    }
  }
  return best;
}

/**
 * Full solve: all axes, then the inverse cube when the best is still
 * longer than 19 moves (its search explores a different tree and often
 * finds a shorter total).
 */
export function solveCubeFull(cube: CubieState, tables: Tables): number[] | null {
  if (isSolvedState(cube)) return [];
  let best = solveAllAxes(cube, tables, MAIN_BUDGETS, EXTRA_BUDGETS);
  if (best === null || best.length > 19) {
    const inv = invertState(cube);
    const r = solveAllAxes(inv, tables, EXTRA_BUDGETS, EXTRA_BUDGETS);
    if (r !== null) {
      const cand = invertSequence(r);
      if (best === null || cand.length < best.length) best = cand;
    }
  }
  return best;
}
