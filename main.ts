// main.ts — entry: solve every cube in /input, write /output/<id>/solution.txt.
// Node 22, no dependencies, nothing installed. Deterministic: budgets are node
// counts, so two runs write identical bytes. The v2 driver (idastar.ts) solves
// the whole set under ONE global node budget: cheap probes first, then
// improvement rounds (NISS + axes, hardest cubes first), then targeted
// T=best-1 tickets for cubes still >= 19 moves.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { moveName } from './solver.ts';
import { solveSet } from './idastar.ts';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
const entries = ids.map((id) => ({
  id,
  facelets: readFileSync(join(I, id, 'cube.txt'), 'utf8').trim(),
}));
const results = solveSet(entries);
for (const r of results) {
  console.error(`${r.id}: ${r.moves.length} moves (${r.nodes} nodes)`);
  mkdirSync(join(O, r.id), { recursive: true });
  writeFileSync(join(O, r.id, 'solution.txt'), r.moves.map(moveName).join(' ') + '\n');
}
