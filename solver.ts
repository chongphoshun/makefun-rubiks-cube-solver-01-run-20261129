// solver.ts — Rubik's cube solver: Kociemba two-phase, multi-axis, node-budgeted.
// Written from scratch in this session. Cubie model, coordinates, pruning tables
// and search are implemented here; only the cube's definition (the 54-letter
// Kociemba facelet order and the six face turns) follows the published model
// the kit's generator and checker share. No lookup data is shipped: every table
// is built at runtime from the move definitions. Deterministic: every search
// budget is a node count, never the wall clock.

export const FACES = 'URFDLB';
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const OPP = [3, 4, 5, 0, 1, 2];
// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2 (move numbers face*3+power).
const G1 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const G1FACE = G1.map((m) => (m / 3) | 0);
const G1SET = new Set(G1);

// ---- the six face turns (U R F D L B) as cubie permutations + orientation.
// Standard Kociemba cubie tables: cp/co over corners URF UFL ULB UBR DFR DLF
// DBL DRB, ep/eo over edges UR UF UL UB DR DF DL DB FR FL BL BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// ---- cubie state ----
export function ident() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
export function clone(s) {
  return { cp: s.cp.slice(), co: s.co.slice(), ep: s.ep.slice(), eo: s.eo.slice() };
}
function applyBasic(s, f) {
  const m = BASIC[f];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = s.cp[m.cp[i]]; co[i] = (s.co[m.cp[i]] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = s.ep[m.ep[i]]; eo[i] = (s.eo[m.ep[i]] + m.eo[i]) % 2; }
  s.cp = cp; s.co = co; s.ep = ep; s.eo = eo;
  return s;
}
export function applyMove(s, m) {
  const f = (m / 3) | 0, p = m % 3;
  for (let k = 0; k <= p; k++) applyBasic(s, f);
  return s;
}
export function applyMoves(s, moves) {
  for (const m of moves) applyMove(s, m);
  return s;
}
export function isSolved(s) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---- facelets ----
const CF = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EF = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CC = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EC = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
export function toFacelets(s) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CF[i][(n + s.co[i]) % 3]] = CC[s.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EF[i][(n + s.eo[i]) % 2]] = EC[s.ep[i]][n];
  return out.join('');
}
export function fromFacelets(str) {
  return parseFacelets(str, true);
}
// Same conversion but without the fixed-centres check: parses a whole-cube
// rotation of a cube (centres moved), which the strict form rejects. The
// cubie state it returns is in the fixed frame, so the standard solver can
// run on it and its moves map back through the rotation.
export function fromFaceletsAny(str) {
  return parseFacelets(str, false);
}
function parseFacelets(str, strict) {
  if (typeof str !== 'string' || !/^[URFDLB]{54}$/.test(str)) return null;
  if (strict) for (let i = 0; i < 6; i++) if (str[9 * i + 4] !== FACES[i]) return null;
  const c = ident();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && str[CF[i][ori]] !== 'U' && str[CF[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = str[CF[i][ori]], b = str[CF[i][(ori + 1) % 3]], d = str[CF[i][(ori + 2) % 3]];
    const j = CC.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === d);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = str[EF[i][0]], b = str[EF[i][1]];
    let j = EC.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EC.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  if (strict && toFacelets(c) !== str) return null;
  return c;
}

// ---- coordinates ----
const cnk = (n, k) => {
  if (n < k || k < 0) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
export const twistGet = (s) => { let v = 0; for (let i = 6; i >= 0; i--) v = v * 3 + s.co[i]; return v; };
export const twistSet = (v) => {
  const s = ident(); let sum = 0;
  for (let i = 0; i < 7; i++) { s.co[i] = v % 3; sum += s.co[i]; v = (v / 3) | 0; }
  s.co[7] = (3 - (sum % 3)) % 3;
  return s;
};
export const flipGet = (s) => { let v = 0; for (let i = 10; i >= 0; i--) v = v * 2 + s.eo[i]; return v; };
export const flipSet = (v) => {
  const s = ident(); let sum = 0;
  for (let i = 0; i < 11; i++) { s.eo[i] = v % 2; sum += s.eo[i]; v >>= 1; }
  s.eo[11] = sum % 2;
  return s;
};
export const sliceGet = (s) => {
  const p = [];
  for (let i = 0; i < 12; i++) if (s.ep[i] >= 8) p.push(i);
  return cnk(p[0], 1) + cnk(p[1], 2) + cnk(p[2], 3) + cnk(p[3], 4);
};
export const sliceSet = (v) => {
  const s = ident(); let rem = v; const pos = [0, 0, 0, 0];
  for (let k = 3; k >= 0; k--) { let p = k; while (cnk(p + 1, k + 1) <= rem) p++; pos[k] = p; rem -= cnk(p, k + 1); }
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let si = 0, ri = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && pos[si] === i) { s.ep[i] = 8 + si; si++; } else s.ep[i] = rest[ri++];
  }
  return s;
};
function lehmerGet(a, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function lehmerSet(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i], q = (idx / f) | 0;
    idx %= f;
    out[i] = avail.splice(q, 1)[0];
  }
  return out;
}
export const cpGet = (s) => lehmerGet(s.cp, 8);
export const cpSet = (v) => { const s = ident(); s.cp = lehmerSet(v, 8); return s; };
export const udGet = (s) => lehmerGet(s.ep.slice(0, 8), 8);
export const udSet = (v) => { const s = ident(); const p = lehmerSet(v, 8); for (let i = 0; i < 8; i++) s.ep[i] = p[i]; return s; };
export const mGet = (s) => lehmerGet(s.ep.slice(8, 12).map((x) => x - 8), 4);
export const mSet = (v) => { const s = ident(); const p = lehmerSet(v, 4); for (let i = 0; i < 4; i++) s.ep[8 + i] = 8 + p[i]; return s; };

// ---- move tables (built once, lazily) ----
let T = null;
function buildTable18(get, set, size) {
  const t6 = new Uint16Array(size * 6);
  for (let v = 0; v < size; v++) {
    const s = set(v);
    for (let f = 0; f < 6; f++) { const c = clone(s); applyBasic(c, f); t6[v * 6 + f] = get(c); }
  }
  const t = new Uint16Array(size * 18);
  for (let v = 0; v < size; v++) for (let f = 0; f < 6; f++) {
    let cur = v;
    for (let p = 0; p < 3; p++) { cur = t6[cur * 6 + f]; t[v * 18 + f * 3 + p] = cur; }
  }
  return t;
}
function buildTable10(get, set, size) {
  const t = new Uint16Array(size * 10);
  for (let v = 0; v < size; v++) {
    const s = set(v);
    for (let k = 0; k < 10; k++) { const c = clone(s); applyMove(c, G1[k]); t[v * 10 + k] = get(c); }
  }
  return t;
}
function bfs(n, moves, next, start) {
  const dist = new Uint8Array(n).fill(255);
  const q = new Int32Array(n);
  let h = 0, tt = 0;
  dist[start] = 0; q[tt++] = start;
  while (h < tt) {
    const s = q[h++], d = dist[s];
    for (let k = 0; k < moves; k++) {
      const ns = next(s, k);
      if (dist[ns] === 255) { dist[ns] = d + 1; q[tt++] = ns; }
    }
  }
  return dist;
}
export function tables() {
  if (T) return T;
  const FLM = buildTable18(flipGet, flipSet, 2048);
  const TWM = buildTable18(twistGet, twistSet, 2187);
  const SLM = buildTable18(sliceGet, sliceSet, 495);
  const CPMV = buildTable10(cpGet, cpSet, 40320);
  const UDMV = buildTable10(udGet, udSet, 40320);
  const MMV = buildTable10(mGet, mSet, 24);
  // Pruning: phase 1 over (flip,slice) and (twist,slice); phase 2 over (cp,m) and (ud,m).
  const FLS = bfs(2048 * 495, 18, (s, k) => FLM[((s / 495) | 0) * 18 + k] * 495 + SLM[(s % 495) * 18 + k], 494);
  const TWS = bfs(2187 * 495, 18, (s, k) => TWM[((s / 495) | 0) * 18 + k] * 495 + SLM[(s % 495) * 18 + k], 494);
  const CPM = bfs(40320 * 24, 10, (s, k) => CPMV[((s / 24) | 0) * 10 + k] * 24 + MMV[(s % 24) * 10 + k], 0);
  const UDM = bfs(40320 * 24, 10, (s, k) => UDMV[((s / 24) | 0) * 10 + k] * 24 + MMV[(s % 24) * 10 + k], 0);
  // Third phase-1 pruning table: (flip,twist) distance, the pairwise table the
  // two above miss. It beats max(FLS,TWS) on ~31% of sampled states (avg +1.07)
  // and cuts search nodes ~2.2x on the hard cubes (measured: i006 T=19
  // 2.92M -> 1.34M nodes; i002 NISS T=17 658k -> 295k). Built once, ~0.7 s.
  const FT = new Uint8Array(2048 * 2187).fill(255);
  {
    const qq = new Int32Array(2048 * 2187);
    let hh = 0, ttt = 0;
    FT[0] = 0; qq[ttt++] = 0;
    while (hh < ttt) {
      const s = qq[hh++], d = FT[s];
      const fl = (s / 2187) | 0, tw = s % 2187;
      for (let m = 0; m < 18; m++) {
        const ns = FLM[fl * 18 + m] * 2187 + TWM[tw * 18 + m];
        if (FT[ns] === 255) { FT[ns] = d + 1; qq[ttt++] = ns; }
      }
    }
  }
  T = { FLM, TWM, SLM, CPMV, UDMV, MMV, FLS, TWS, CPM, UDM, FT };
  return T;
}

// ---- two-phase search: find the SHORTEST solution of total length <= Tmax ----
// Unlike a first-found search this keeps going after a solution: every shorter
// solution found lowers Tmax, so one call descends several levels (a T=22 call
// can return a 16). Deterministic: the only limit is a node count, never time.
// opts.stallLimit stops the call when no improvement was seen for that many
// nodes (used by cheap probe tickets); Infinity (default) runs to budget.
// Moves are tried best-first: at each node the candidates are ordered by the
// pruning distance of the child state, so the depth-first dive heads straight
// for the goal subgroup instead of wandering the tree lexicographically.
export function searchLen(st0, TmaxIn, budget, ordered = true, opts = {}) {
  const t = tables();
  const { FLM, TWM, SLM, CPMV, UDMV, MMV, FLS, TWS, CPM, UDM, FT } = t;
  const stallLimit = opts.stallLimit ?? Infinity;
  // goodEnough: the stall limit only bites once a solution this short exists.
  // The deep wins (i006 16 at 5.8M nodes, i007 16 at 6.9M) come after a long
  // stall, so a plain stall limit would kill them; but once a cube is at 17
  // the marginal value of more search is low and the budget is better spent
  // on cubes still at 19-21. Default 17.
  const goodEnough = opts.goodEnough ?? 17;
  const tw0 = twistGet(st0), fl0 = flipGet(st0), sl0 = sliceGet(st0);
  let Tmax = TmaxIn;
  let nodes = 0, stop = false, found = null;
  let lastImproveAt = 0;
  const path = new Int8Array(32);
  // Candidate lists are per recursion depth: a child call must never overwrite
  // the parent's list while the parent is still iterating it.
  const candD = Array.from({ length: 32 }, () => Array.from({ length: 18 }, () => ({ m: 0, tw: 0, fl: 0, sl: 0, d: 0, f: 0 })));
  const cand2D = Array.from({ length: 32 }, () => Array.from({ length: 10 }, () => ({ k: 0, cp: 0, ud: 0, mm: 0, d: 0, f: 0 })));
  // d1of with lazy FT: the (flip,twist) table can only RAISE the bound, so it
  // is looked up only when the first two tables do not already prune the move
  // (exactly equivalent pruning, ~2.2x fewer nodes on the hard cubes).
  const d1of = (tw, fl, sl, togo) => {
    const d = Math.max(FLS[fl * 495 + sl], TWS[tw * 495 + sl]);
    if (d > togo) return d;
    const f = FT[fl * 2187 + tw];
    return f > d ? f : d;
  };
  const d2of = (cp, ud, mm) => Math.max(CPM[cp * 24 + mm], UDM[ud * 24 + mm]);
  function dfs2(depth, togo, cp, ud, mm, last, dcur) {
    if (++nodes > budget) { stop = true; return false; }
    if (found && found.length <= goodEnough && nodes - lastImproveAt > stallLimit) { stop = true; return false; }
    if (togo === 0) return cp === 0 && ud === 0 && mm === 0;
    if (dcur > togo) return false;
    const cand2 = cand2D[depth];
    let n = 0;
    for (let k = 0; k < 10; k++) {
      const f = G1FACE[k];
      if (f === last) continue;
      if (last < 6 && OPP[last] === f && f < last) continue;
      const c2 = CPMV[cp * 10 + k], u2 = UDMV[ud * 10 + k], m2 = MMV[mm * 10 + k];
      const d = d2of(c2, u2, m2);
      if (d > togo - 1) continue;
      const c = cand2[n++];
      c.k = k; c.cp = c2; c.ud = u2; c.mm = m2; c.d = d; c.f = f;
    }
    if (ordered) for (let a = 1; a < n; a++) {
      const tmp = cand2[a];
      let b = a - 1;
      while (b >= 0 && (cand2[b].d > tmp.d || (cand2[b].d === tmp.d && G1[cand2[b].k] > G1[tmp.k]))) { cand2[b + 1] = cand2[b]; b--; }
      cand2[b + 1] = tmp;
    }
    for (let a = 0; a < n; a++) {
      const c = cand2[a];
      path[depth] = G1[c.k];
      if (dfs2(depth + 1, togo - 1, c.cp, c.ud, c.mm, c.f, c.d)) return true;
      if (stop) return false;
    }
    return false;
  }
  function tryP2(d1) {
    const s = clone(st0);
    for (let i = 0; i < d1; i++) applyMove(s, path[i]);
    const cp = cpGet(s), ud = udGet(s), mm = mGet(s);
    const last = d1 === 0 ? 6 : ((path[d1 - 1] / 3) | 0);
    const d2min = d2of(cp, ud, mm);
    for (let d2 = d2min; d1 + d2 <= Tmax; d2++) {
      if (dfs2(d1, d2, cp, ud, mm, last, d2min)) {
        found = Array.from(path.slice(0, d1 + d2));
        lastImproveAt = nodes;
        Tmax = found.length - 1; // keep searching this call for shorter ones
      }
      if (stop) return false;
    }
    return false;
  }
  function dfs1(depth, togo, tw, fl, sl, last, dcur) {
    if (++nodes > budget) { stop = true; return false; }
    if (found && found.length <= goodEnough && nodes - lastImproveAt > stallLimit) { stop = true; return false; }
    if (togo === 0) {
      if (tw === 0 && fl === 0 && sl === 494 && (depth === 0 || !G1SET.has(path[depth - 1]))) return tryP2(depth);
      return false;
    }
    if (dcur > togo) return false;
    const cand = candD[depth];
    let n = 0;
    for (let f = 0; f < 6; f++) {
      if (f === last) continue;
      if (last < 6 && OPP[last] === f && f < last) continue;
      for (let p = 0; p < 3; p++) {
        const m = f * 3 + p;
        const w = TWM[tw * 18 + m], g = FLM[fl * 18 + m], l = SLM[sl * 18 + m];
        const d = d1of(w, g, l, togo - 1);
        if (d > togo - 1) continue;
        const c = cand[n++];
        c.m = m; c.tw = w; c.fl = g; c.sl = l; c.d = d; c.f = f;
      }
    }
    if (ordered) for (let a = 1; a < n; a++) {
      const tmp = cand[a];
      let b = a - 1;
      while (b >= 0 && (cand[b].d > tmp.d || (cand[b].d === tmp.d && cand[b].m > tmp.m))) { cand[b + 1] = cand[b]; b--; }
      cand[b + 1] = tmp;
    }
    for (let a = 0; a < n; a++) {
      const c = cand[a];
      path[depth] = c.m;
      if (dfs1(depth + 1, togo - 1, c.tw, c.fl, c.sl, c.f, c.d)) return true;
      if (stop) return false;
    }
    return false;
  }
  for (let d1 = 0; d1 <= Tmax; d1++) {
    dfs1(0, d1, tw0, fl0, sl0, 6, d1of(tw0, fl0, sl0, d1));
    if (stop) break;
    if (found && found.length <= goodEnough && nodes - lastImproveAt > stallLimit) break;
  }
  return { moves: found, nodes, exhausted: !stop && !found };
}

// ---- whole-cube rotations (3D): 6 views, each a choice of the new U face ----
const PN = [];
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
  let p, n;
  if (f === 0) { p = [c - 1, 1, r - 1]; n = [0, 1, 0]; }
  else if (f === 1) { p = [1, 1 - r, 1 - c]; n = [1, 0, 0]; }
  else if (f === 2) { p = [c - 1, 1 - r, 1]; n = [0, 0, 1]; }
  else if (f === 3) { p = [c - 1, -1, 1 - r]; n = [0, -1, 0]; }
  else if (f === 4) { p = [-1, 1 - r, c - 1]; n = [-1, 0, 0]; }
  else { p = [1 - c, 1 - r, -1]; n = [0, 0, -1]; }
  PN.push({ p, n });
}
const PNKEY = PN.map(({ p, n }) => p.join(',') + '|' + n.join(','));
const PNIDX = new Map(PNKEY.map((k, i) => [k, i]));
const NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const MATS = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [[1, 0, 0], [0, 0, 1], [0, -1, 0]],
  [[-1, 0, 0], [0, -1, 0], [0, 0, 1]],
  [[0, 1, 0], [-1, 0, 0], [0, 0, 1]],
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
];
function matVec(M, v) {
  return [M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2], M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2], M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2]];
}
function matT(M) {
  return [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]];
}
// For axis a: src[i] = facelet whose (pos,normal) maps onto facelet i under M;
// faceMap[f] = original face of a move on face f in the rotated frame.
function axisMaps(a) {
  const M = MATS[a], Mi = matT(M);
  const src = new Array(54);
  for (let i = 0; i < 54; i++) {
    const p = matVec(Mi, PN[i].p), n = matVec(Mi, PN[i].n);
    src[i] = PNIDX.get(p.join(',') + '|' + n.join(','));
  }
  const faceMap = new Array(6);
  for (let f = 0; f < 6; f++) {
    const n = matVec(Mi, NORMALS[f]);
    faceMap[f] = NORMALS.findIndex((x) => x[0] === n[0] && x[1] === n[1] && x[2] === n[2]);
  }
  return { src, faceMap };
}
export function rotateFacelets(str, a) {
  const { src } = axisMaps(a);
  let out = '';
  for (let i = 0; i < 54; i++) out += str[src[i]];
  return out;
}
export function unmapMoves(moves, a) {
  const { faceMap } = axisMaps(a);
  return moves.map((m) => faceMap[(m / 3) | 0] * 3 + (m % 3));
}

// ---- cubie-state algebra (same composition as applyBasic: (X*Y).cp[i]=X.cp[Y.cp[i]]) ----
export function multiply(A, B) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = A.cp[B.cp[i]]; co[i] = (A.co[B.cp[i]] + B.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = A.ep[B.ep[i]]; eo[i] = (A.eo[B.ep[i]] + B.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
export function invertState(T) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[T.cp[i]] = i; co[T.cp[i]] = (3 - T.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[T.ep[i]] = i; eo[T.ep[i]] = T.eo[i]; }
  return { cp, co, ep, eo };
}
// Rotation rho_a maps solved -> T_a (non-identity cubie state) and satisfies
// rho(m.X) = rho(m).rho(X). A solution m' of rho(X) must therefore target T_a,
// i.e. search the shifted state Z = T_a^-1 . rho(X) to identity; the same m'
// then satisfies rho(X).m' = T_a, so unmap(m') solves X exactly.
const SOLVED_STR = 'U'.repeat(9) + 'R'.repeat(9) + 'F'.repeat(9) + 'D'.repeat(9) + 'L'.repeat(9) + 'B'.repeat(9);
const TINV = [];
export function axisState(facelets, a) {
  if (a === 0) return fromFacelets(facelets);
  if (!TINV[a]) TINV[a] = invertState(fromFaceletsAny(rotateFacelets(SOLVED_STR, a)));
  return multiply(TINV[a], fromFaceletsAny(rotateFacelets(facelets, a)));
}

// ---- v1 driver removed in v2: the portfolio driver now lives in idastar.ts ----
// (solveCube's first-found T-descending loop is superseded by continue-after-
// first tickets, NISS, and a global node budget shared across all 10 cubes.)
