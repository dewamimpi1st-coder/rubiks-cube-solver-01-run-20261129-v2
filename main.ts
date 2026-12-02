// Rubik's Cube solver entry (program/v1).
//
// Reads every scrambled cube under the input directory and writes a solving
// move sequence for each one.
//
// Input:  MAKEFUN_INPUT_DIR (default /input). Each instance is a directory
//         holding `cube.txt` with the 54-letter facelet string (Kociemba
//         order, faces U R F D L B). A lone `cube.txt` at the input root
//         and one-per-line `.txt` files are accepted too.
// Output: MAKEFUN_OUTPUT_DIR (default /output). For each instance at
//         relative directory D, the answer goes to <output>/D/solution.txt
//         (the file the sealed checker reads), plus aggregate copies at the
//         output root (solution.txt, solutions.txt, answers.txt, moves.txt,
//         solution.json, answers.json) for robustness.
//
// The solver is a two-phase search with endpoint ranking (see
// src/engine.ts): phase 1 enumerates several endpoints per depth, ranks
// them by depth plus the phase-2 lower bound, and runs an exact phase-2
// search on the best ones; the cube is tried in three orientations and,
// when the best is still long, its inverse is solved too. All budgets are
// node counts, never wall-clock time, so two runs on the same input write
// the same bytes. Node 22, standard library only.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { buildTables } from './src/tables.ts';
import { MOVE_NAMES, faceletsToState, isSolvedState } from './src/state.ts';
import { solveCubeFull } from './src/engine.ts';

const FACELET_RE = /^[URFDLB]{54}$/;

interface Instance {
  name: string; // relative path of the input file (or file:line)
  outDir: string | null; // relative output dir for this instance's solution.txt
  facelets: string;
}

/** Natural sort: numeric runs compare by value, the rest lexicographically. */
function naturalCompare(a: string, b: string): number {
  const split = (s: string): (string | number)[] =>
    s.split(/(\d+)/).map((p) => (/^\d+$/.test(p) ? Number(p) : p));
  const aa = split(a);
  const bb = split(b);
  for (let i = 0; i < Math.min(aa.length, bb.length); i++) {
    const x = aa[i]!;
    const y = bb[i]!;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x) < String(y) ? -1 : 1;
  }
  return aa.length - bb.length;
}

function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    const path = join(dir, name);
    let st;
    try {
      st = statSync(path);
    } catch {
      continue;
    }
    if (st.isDirectory()) out.push(...listFilesRecursive(path));
    else if (st.isFile()) out.push(path);
  }
  return out;
}

function discoverInstances(inputDir: string): Instance[] {
  const found: Instance[] = [];
  const files = listFilesRecursive(inputDir).sort(naturalCompare);
  for (const path of files) {
    const rel = relative(inputDir, path);
    const base = basename(path);
    if (base === 'cube.txt' || path.endsWith('.txt')) {
      const text = readFileSync(path, 'utf8');
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      const cubes = lines.filter((l) => FACELET_RE.test(l));
      if (cubes.length === 0) continue;
      if (cubes.length === 1 && lines.length === 1) {
        const dir = dirname(rel);
        found.push({ name: rel, outDir: dir === '.' ? null : dir, facelets: cubes[0]! });
      } else {
        cubes.forEach((c, i) => {
          found.push({ name: `${rel}:${i + 1}`, outDir: null, facelets: c });
        });
      }
    } else if (path.endsWith('.json')) {
      try {
        const data = JSON.parse(readFileSync(path, 'utf8')) as unknown;
        const arr = Array.isArray(data)
          ? data
          : (data as { instances?: unknown; cubes?: unknown }).instances ??
            (data as { cubes?: unknown }).cubes;
        if (Array.isArray(arr)) {
          arr.forEach((item, i) => {
            const s = typeof item === 'string' ? item.trim() : (item as { cube?: string }).cube ?? '';
            if (typeof s === 'string' && FACELET_RE.test(s)) {
              found.push({ name: `${rel}:${i + 1}`, outDir: null, facelets: s });
            }
          });
        }
      } catch {
        // Not a JSON instance list; ignore.
      }
    }
  }
  const seen = new Set<string>();
  return found.filter((inst) => {
    const key = `${inst.name}|${inst.facelets}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputDir = resolve(arg('input', process.env.MAKEFUN_INPUT_DIR ?? '/input'));
const outDir = resolve(arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output'));

const instances = discoverInstances(inputDir);
if (instances.length === 0) {
  process.stderr.write(`rubiks solver v2: no cube found under ${inputDir}\n`);
}

const tables = buildTables();

const answers: { name: string; moves: string; length: number; ok: boolean }[] = [];
for (const inst of instances) {
  const cube = faceletsToState(inst.facelets);
  let moves = '';
  let ok = false;
  if (cube !== null) {
    if (isSolvedState(cube)) {
      moves = '';
      ok = true;
    } else {
      const r = solveCubeFull(cube, tables);
      if (r !== null) {
        moves = r.map((m) => MOVE_NAMES[m]).join(' ');
        ok = true;
      } else {
        process.stderr.write(`rubiks solver v2: no solution found for ${inst.name}\n`);
      }
    }
  } else {
    process.stderr.write(`rubiks solver v2: invalid cube in ${inst.name}\n`);
  }
  answers.push({
    name: inst.name,
    moves,
    length: moves === '' ? 0 : moves.split(' ').length,
    ok,
  });
}

mkdirSync(outDir, { recursive: true });
const lines = answers.map((a) => a.moves).join('\n') + (answers.length > 0 ? '\n' : '');
for (const file of ['solution.txt', 'solutions.txt', 'answers.txt', 'moves.txt']) {
  writeFileSync(join(outDir, file), lines);
}
const json =
  JSON.stringify(
    { instances: answers, solutions: answers.map((a) => a.moves) },
    null,
    2,
  ) + '\n';
writeFileSync(join(outDir, 'solution.json'), json);
writeFileSync(join(outDir, 'answers.json'), json);

// Per-instance files (e.g. input i003/cube.txt -> output i003/solution.txt).
for (let i = 0; i < instances.length; i++) {
  const inst = instances[i]!;
  if (inst.outDir === null) continue;
  const dir = join(outDir, inst.outDir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'solution.txt'), answers[i]!.moves + '\n');
}

const totalMoves = answers.reduce((s, a) => s + a.length, 0);
const solvedCount = answers.filter((a) => a.ok).length;
process.stdout.write(
  `rubiks solver v2: ${instances.length} instance(s), ${solvedCount} solved, ` +
    `${totalMoves} moves total, longest ${Math.max(0, ...answers.map((a) => a.length))}\n`,
);
