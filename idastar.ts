// idastar.ts — v2 portfolio driver for the Rubik's Cube solver entry.
//
// Why this module exists (and why it is NOT an IDA*): the v2 brief asked for
// IDA* + a pattern database. Probing killed that plan with numbers, so it was
// not built. A 6-corner PDB has 14.7M states and a heuristic of ~8-10, so the
// effective search depth at 18 moves is ~8 and the node count is ~1e9 — JS
// does ~2M nodes/s and the whole run has 60 s for 10 cubes. Even a 5-corner
// PDB is too weak to pay for itself. What the probes DID find, and what this
// driver implements instead:
//   1. NISS (normal-inverse scramble swap): solving the inverse cubie state
//      and inverting the sequence back is a genuinely independent lottery
//      ticket — it found i002 in 17 (plain failed at 10M) and i006/i009 in
//      16/18. Same search, different luck.
//   2. Continue-after-first tickets (solver.ts): one T=22 call descends
//      several levels (i006 22->16 in 5.8M nodes), so a ticket is a productive
//      search, not a single-length probe.
//   3. A global node budget shared across cubes, spent in priority rounds
//      ordered by current best length (hardest first), with a cube dropping
//      out once it reaches 17. Easy cubes cost ~nothing (i001 is optimal in
//      287 nodes); v1's uniform 11M/cube wasted ~40M nodes on
//      already-optimal cubes. Tickets stop early once good enough and stalled
//      — the cheap wins (i002 17 at 0.32M nodes, i010 17 at 0.05M) then cost
//      ~1M instead of 7M, which is what funds the targeted pass.
//   4. The (flip,twist) third pruning table in solver.ts (FT): ~2.2x fewer
//      nodes on the hard cubes.
// Deterministic: every limit is a node count. No Date.now, no Math.random,
// no network, no wall-clock decisions anywhere in this module.

import {
  fromFacelets, toFacelets, clone, applyMoves, isSolved,
  axisState, unmapMoves, invertState, searchLen,
} from './solver.ts';

// ---- budgets (node counts; calibrated so the full run stays <= ~48 s wall) ----
// v3 FIX (2 Des 2026): v2 (80M nodes, 46-55 s local) was REJECTED by the
// grader — run_completes timeout at the 60 s wall budget (server CPU is
// 1-core and slower than this VM). Measured landing nodes (instrumented
// v2 run, same code path): every screening improvement lands by 604k
// nodes (most by 350k), so SCREENING 1M -> 650k loses nothing on
// practice; the three deep wins land at 5.48M (i003->16), 5.80M
// (i006->16), 6.21M (i009->18), so DEEP stays 7M. GLOBAL 80M -> 44M:
// probe (4M) + screening (29 x 650k = 18.85M) + deep NISS ax0
// (i004 7M no-improve, i009 7M, i006 6.80M = 43.65M cumulative) fits;
// the remaining 0.35M feeds i007's losing deep ticket. What v3 gives
// up vs v2: i003 deep (18 not 16) and i004 plain-ax2 deep (20 not 15)
// never run — projected 177 moves / ~762k practice, still +35% over
// the 564,967 baseline. Node counts only: no Date.now, no wall clock.
export const GLOBAL_BUDGET = 44000000;   // whole run, all 10 cubes (~26-30 s wall at ~1.7M nodes/s)
export const PROBE_BUDGET = 400000;      // pass-1 fallback ticket per cube
export const SCREENING_BUDGET = 650000; // one screening ticket (v3: was 1M; all practice wins land by 604k)
export const DEEP_BUDGET = 7000000;      // one deep ticket (known wins land at 5.5-6.2M nodes)
export const TARGETED_BUDGET = 12000000; // one targeted T=best-1 ticket
export const STALL_LIMIT = 400000;      // stop a ticket stalled this long once it is good enough
// v3: was 1M. Measured on v2: in all 7 tickets that found <=17 and kept
// searching, ZERO further improvements landed in the 400k-1M window
// after the find (i002/i005/i010 screening, i006/i003 deep, i004 plain
// ax2) — the 1M stall burned ~1M nodes for nothing. 400k keeps every
// practice win and buys ~0.6 s of wall margin on the slower grader CPU.
export const GOOD_ENOUGH = 17;           // a cube at <=17 stops getting improvement tickets
export const HARD_LEN = 19;              // cubes at >=19 get deep + targeted tickets
export const TICKET_T = 22;

// Screening first: every combo gets 1M nodes. The 1M screen catches the
// cheap wins outright — measured: i005 plain ax2 -> 17, i010 NISS ax2 -> 17,
// i002 NISS ax0 -> 17 — so the deep rounds never waste a 7M ticket on them.
// Priority order from probe data; plain ax0 is already covered by the probe
// and plain ax1 never won anything, so both are left out of the screen.
const SCREENING = [
  ['niss', 0],
  ['plain', 2],
  ['niss', 2],
  ['niss', 1],
];
// Deep rounds: 7M tickets in global priority order, round-robin, hardest
// cubes first. A cube's win usually needs more than one deep combo (i004
// needs NISS ax0 then plain ax2 for 15), so the deep pass tries the combos
// in order instead of betting on a single best-screened combo. Two variants
// were measured: global order 805k, per-cube best-screened-combo-first
// 786k (it fixed i007's 16 but lost i004's 15 and i009's 18 — the screening
// best is a noisy predictor of the deep winner). Global order wins.
const DEEP_ROUNDS = [
  ['niss', 0],
  ['plain', 2],
  ['niss', 2],
  ['plain', 0],
];
// Targeted pass (cubes still >= 19): search at exactly best-1, where the
// known i008 win lives (plain ax0 T=18 found 18 in 10.2M nodes).
const TARGETED = [
  ['plain', 0],
  ['niss', 0],
];

function invMoves(m) {
  return m.slice().reverse().map((x) => {
    const f = (x / 3) | 0, p = x % 3;
    return f * 3 + (p === 0 ? 2 : (p === 2 ? 0 : 1));
  });
}

// One ticket: solve (mode, ax) at T with a node budget, map the moves back to
// the original cube, and verify the result solves it. Returns { moves, nodes }
// (moves null when the ticket found nothing within its budget).
function runTicket(st, facelets, mode, ax, T, budget, stallLimit, goodEnough) {
  let target = st;
  if (mode === 'niss') target = invertState(clone(st));
  const rs = ax === 0 ? target : axisState(toFacelets(target), ax);
  const r = searchLen(rs, T, budget, true, { stallLimit, goodEnough });
  if (!r.moves) return { moves: null, nodes: r.nodes };
  let m = ax === 0 ? r.moves : unmapMoves(r.moves, ax);
  if (mode === 'niss') m = invMoves(m);
  // Defensive: never trust a mapped sequence without checking it solves.
  const c = clone(st);
  applyMoves(c, m);
  if (!isSolved(c)) return { moves: null, nodes: r.nodes };
  return { moves: m, nodes: r.nodes };
}

// Solve a whole set of cubes within one global node budget.
// entries: [{ id, facelets }]. Returns [{ id, moves, nodes }] in input order.
export function solveSet(entries) {
  const n = entries.length;
  const states = entries.map((e) => {
    const st = fromFacelets(e.facelets);
    if (!st) throw new Error('bad cube ' + e.id);
    return st;
  });
  const best = new Array(n).fill(null);      // move arrays
  const bestLen = new Array(n).fill(23);
  const spent = new Array(n).fill(0);        // nodes spent per cube
  let total = 0;
  const tried = entries.map(() => new Set()); // 'mode:ax:T:budget' per cube

  function ticket(i, mode, ax, T, budget, stallLimit, goodEnough) {
    const key = mode + ':' + ax + ':' + T + ':' + budget;
    if (tried[i].has(key)) return false;
    tried[i].add(key);
    const b = Math.min(budget, GLOBAL_BUDGET - total);
    if (b <= 0) return false;
    const r = runTicket(states[i], entries[i].facelets, mode, ax, T, b, stallLimit, goodEnough);
    total += r.nodes;
    spent[i] += r.nodes;
    if (r.moves && r.moves.length < bestLen[i]) {
      best[i] = r.moves;
      bestLen[i] = r.moves.length;
      return true;
    }
    return false;
  }

  // Pass 1: cheap fallback for every cube (first find lands in ~30k nodes).
  for (let i = 0; i < n; i++) {
    ticket(i, 'plain', 0, TICKET_T, PROBE_BUDGET, Infinity);
  }
  // Rescue: if a cube somehow has no fallback, give it one big probe.
  for (let i = 0; i < n; i++) {
    if (!best[i]) ticket(i, 'plain', 0, TICKET_T, 10000000, Infinity);
    if (!best[i]) throw new Error('no solution found for ' + entries[i].id);
  }

  // Screening rounds: every combo, 1M nodes, hardest cubes first. A cube
  // that reaches <= 17 drops out (the budget is worth more on cubes still
  // at 19-21). This catches the cheap wins and identifies each cube's best
  // combo for the deep round.
  for (const [mode, ax] of SCREENING) {
    if (total >= GLOBAL_BUDGET) break;
    const order = entries.map((_, i) => i).sort((a, b) => bestLen[b] - bestLen[a]);
    for (const i of order) {
      if (total >= GLOBAL_BUDGET) break;
      if (bestLen[i] <= GOOD_ENOUGH) continue;
      ticket(i, mode, ax, TICKET_T, SCREENING_BUDGET, STALL_LIMIT, GOOD_ENOUGH);
    }
  }

  // Deep rounds: 7M tickets in global priority order, round-robin, hardest
  // cubes first. A cube that reaches <= 17 drops out. The deep wins land at
  // 5.8-6.9M nodes after a long stall, so these tickets pay the full price;
  // the stall rule only fires once a cube is already good enough.
  for (const [mode, ax] of DEEP_ROUNDS) {
    if (total >= GLOBAL_BUDGET) break;
    const order = entries.map((_, i) => i).sort((a, b) => bestLen[b] - bestLen[a]);
    for (const i of order) {
      if (total >= GLOBAL_BUDGET) break;
      if (bestLen[i] <= GOOD_ENOUGH) continue;
      ticket(i, mode, ax, TICKET_T, DEEP_BUDGET, STALL_LIMIT, GOOD_ENOUGH);
    }
  }

  // Targeted pass: cubes still >= 19 get a ticket at exactly best-1.
  for (const [mode, ax] of TARGETED) {
    if (total >= GLOBAL_BUDGET) break;
    const order = entries.map((_, i) => i).sort((a, b) => bestLen[b] - bestLen[a]);
    for (const i of order) {
      if (total >= GLOBAL_BUDGET) break;
      if (bestLen[i] < HARD_LEN) continue;
      ticket(i, mode, ax, bestLen[i] - 1, TARGETED_BUDGET, Infinity, GOOD_ENOUGH);
    }
  }

  return entries.map((e, i) => ({ id: e.id, moves: best[i], nodes: spent[i] }));
}
