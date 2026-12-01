# Rubik's Cube solver — make.fun entry

Kociemba two-phase solver, written from scratch for the
`rubiks-cube-solver-01-run-20261129` bounty. Node 22, no dependencies,
nothing installed. All lookup tables are generated at runtime.

## How it works

- **Cubie model** — corners/edges as permutation + orientation arrays,
  with the standard 18 quarter-turn move tables.
- **Coordinates** — twist (3^7), flip (2^11), slice (C(12,4)), corner
  permutation (8!), UD-edge permutation (8!), middle-slice (4!).
- **Pruning** — BFS distance tables: flip×slice, twist×slice, and
  flip×twist (phase 1), corner×middle, UD-edge×middle (phase 2). Phase 1
  drives the cube into the G1 subgroup; phase 2 finishes it with only G1
  moves. The (flip,twist) table beats the max of the first two on ~31% of
  states and cuts search nodes ~2.2x on the hard cubes.
- **Search** — continue-after-first two-phase search: one call at T=22
  descends several levels (a single call can return a 16) instead of
  stopping at the first solution. Best-first move ordering (children
  sorted by pruning distance, deterministic tie-break). Node budgets only
  — no clock, no randomness — so two runs are byte-identical. A ticket
  stops early once its solution is good enough (≤17) and stalled 1M nodes.
- **Multi-axis + NISS** — the cube is solved from 3 views (new U face =
  U, R, F; the opposite views share the same solution set, verified on the
  practice set) and from the inverse scramble (NISS): solving the inverse
  cubie state and inverting the sequence back is an independent lottery
  ticket — it found i002 in 17 where the plain search failed at 10M
  nodes. A whole-cube rotation maps the solved state to a non-identity
  cubie state, so each view is searched in a shifted frame
  (`T^-1 . rotate(cube)`) with the target rotated back, and the moves are
  unmapped to the original frame.
- **Driver (`idastar.ts`)** — one global node budget (44M, v3 — was 80M
  in v2) shared across all 10 cubes: a cheap ≤22 probe per cube, then a
  650k-node screening round per (NISS/plain × axis) combo (catches the
  cheap wins outright: i005 17, i010 17), then 7M-node deep rounds in
  priority order, hardest cubes first, then targeted T=best−1 tickets
  for cubes still ≥19. Easy cubes cost ~nothing (i001 is optimal in
  287 nodes); v1's uniform 11M/cube wasted ~40M nodes on
  already-optimal cubes. v3's budget cut is measured, not guessed: the
  screening wins all land by 604k nodes and the deep wins at 5.5–6.2M,
  so the cut keeps every win the budget can still afford (43.65M spent
  through i006's deep ticket) and only drops the two wins that needed
  the last ~35M nodes (i003 deep, i004 plain-ax2 deep).
- **Not IDA*** — the brief asked for IDA* + a pattern database; probing
  killed it with numbers (a 6-corner PDB has 14.7M states and a heuristic
  of ~8–10, so the effective depth at 18 moves is ~8 and the node count
  ~1e9 — JS does ~1.7M nodes/s and the run has 60 s for 10 cubes). The
  portfolio driver above is what the probes actually supported.

## Run

```
node main.ts
```

Reads `/input/<id>/cube.txt` (54-letter Kociemba facelet string),
writes `/output/<id>/solution.txt` (space-separated move string).
`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the paths.

## Results (v3, practice set, kit checker)

Score **762,034** (177 moves, avg 17.7) — v2 was 805,378 (168 moves),
house baseline 564,967, top-10 live 843,270, rank-50 live 835,615.
Per instance: i001 16, i002 17, i003 18, i004 20, i005 17, i006 16,
i007 19, i008 19, i009 18, i010 17. Held-out fuzz (fresh seed
`62c0efce…`, 8× L=17 + 1× L=18) **721,694** (184 moves) — no overfit
collapse. Wall 26.6–31.3 s local for 10 cubes (grader limit 60 s).
Deterministic: two full runs produce byte-identical outputs. Target
not met (needs ≥835,615): the remaining gap is i004 at 20 and i007/i008
at 19 where the live top-10 has 15–17 — those lengths exist but this
search cannot reach them inside the node budget (probed to 50M
nodes); closing the gap needs ~5–10x node throughput (WASM) or a
stronger search. v3 is a timeout fix, not a score play: v2 (80M nodes,
46–55 s local) was REJECTED by the grader for exceeding the 60 s wall
budget on the slower 1-core server. v3 cuts the global node budget to
44M and the screening ticket to 650k (measured: every screening win
lands by 604k nodes; deep wins land at 5.5–6.2M, so the 7M deep ticket
is untouched) plus a 400k stall limit (zero further improvements landed
in the 400k–1M window after a ≤17 find in v2). That trades 9 moves
(i003 16→18, i004 15→20) for a run that fits the grader with margin.

## Files

- `main.ts` — entry: read cubes, solve the whole set, write solutions.
- `solver.ts` — cubie model, coordinates, pruning tables, two-phase search.
- `idastar.ts` — the v2 portfolio driver (NISS + axes, screening, deep
  rounds, targeted tickets, global node budget).
- `README.md`, `LICENSE` — this file, MIT.
