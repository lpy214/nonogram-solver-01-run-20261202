// Nonogram solver — fast exact solver for make.fun's nonogram-solver-01 bounty.
//
// Approach (written from scratch):
//   * Exact line solver: forward/backward dynamic programming over a line's
//     block placements, deriving every cell forced filled / forced empty.
//   * Propagation to a fixed point over dirty rows and columns, incremental:
//     a trial only re-solves the lines its change touches.
//   * Full probing at every search node (each unknown cell tried both ways
//     with propagation; a value that contradicts is ruled out, cells both
//     trials agree on are forced), the technique that cracks the random
//     planted puzzles of this competition.
//   * Depth-first search branching on whole line placements: the line with
//     the fewest consistent placements is fixed, one placement at a time.
//   * Deterministic: no clock, no randomness. Work is budgeted by counting
//     line solves, so two runs on the same set write the same bytes.
//
// Usage (kit's local run):
//   MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
// The grader runs `node /bot/main.ts` with /input and /output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Work budgets, counted in line solves. Calibrated on the practice set so
// the whole set of 10 finishes far inside the 60 s wall on one CPU: the six
// smaller puzzles take ~133k work / ~2 s together, and the four large ones
// share the rest as a bounded lottery ticket (they do not solve even at 5M
// work, so extra budget there buys nothing but wall risk).
const WORK_PER_PUZZLE = 300000;
const WORK_GLOBAL = 750000;
const MAX_PLACEMENTS = 64; // placement enumeration cap per line
const PROBE_UNKNOWN_MAX = 100000; // probe every node: on these puzzles a
// root probe collapses the search (i005: 76k work with it, 900k+ without)
const BRANCH_CANDIDATES = 8; // lines considered when picking the branch line

// ---------------------------------------------------------------------------
// Line solver
//
// solveLine(line, clue, out, s) writes into `out` every cell the clue forces
// (FILLED / EMPTY / UNKNOWN) and returns false when no placement fits.
// `s` is scratch space reused across calls: forward/backward DP tables and
// prefix counts, sized for the longest line / most blocks of the puzzle.
// ---------------------------------------------------------------------------
function solveLine(line, clue, out, s) {
  const L = line.length;
  const k = clue.length;
  const W = L + 1; // stride of the forward table
  const { fw, bw, pf, pe } = s;

  // Prefix counts of FILLED / EMPTY cells.
  pf[0] = 0;
  pe[0] = 0;
  for (let i = 0; i < L; i++) {
    pf[i + 1] = pf[i] + (line[i] === FILLED ? 1 : 0);
    pe[i + 1] = pe[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noFilled = (a, b) => pf[b] - pf[a] === 0;
  const noEmpty = (a, b) => pe[b] - pe[a] === 0;

  // Boundary cells the DP never writes: no block fits in zero cells, and
  // blocks remain only when none are left. The scratch tables are reused
  // across lines of different lengths, so stale values must be cleared.
  for (let j = 1; j <= k; j++) fw[j * W] = 0;
  for (let j = 0; j < k; j++) bw[j * (L + 2) + L] = 0;

  // fw[j*W + i]: blocks 0..j-1 fit inside cells [0, i).
  for (let i = 0; i <= L; i++) fw[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= L; i++) {
      let ok = fw[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const st = i - len;
      if (!ok && st >= 0 && noEmpty(st, i)) {
        if (j === 1) ok = fw[st] === 1;
        else ok = st >= 1 && line[st - 1] !== FILLED && fw[prev + st - 1] === 1;
      }
      fw[base + i] = ok ? 1 : 0;
    }
  }
  if (fw[k * W + L] !== 1) return false;

  // bw[j*(L+2) + i]: blocks j..k-1 fit inside cells [i, L).
  const W2 = L + 2;
  for (let i = 0; i <= L; i++) bw[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bw[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        if (j === k - 1) ok = bw[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bw[next + e + 1] === 1;
      }
      bw[base + i] = ok ? 1 : 0;
    }
  }

  // For each cell: can it be empty (some split j with fw/bw around it)?
  // Can it be filled (some block covers it with fw/bw around the block)?
  const canEmpty = s.ce;
  const fillMark = s.fm;
  canEmpty.fill(0);
  fillMark.fill(0);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fw[j * W + c] === 1 && bw[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let st = 0; st + len <= L; st++) {
      if (!noEmpty(st, st + len)) continue;
      const left = j === 0 ? fw[st] === 1 : st >= 1 && line[st - 1] !== FILLED && fw[j * W + st - 1] === 1;
      if (!left) continue;
      const e = st + len;
      const right = j === k - 1 ? bw[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bw[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[st]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const canFill = run > 0 && line[c] !== EMPTY;
    const canE = canEmpty[c] === 1;
    if (!canFill && !canE) return false;
    out[c] = canFill && canE ? UNKNOWN : canFill ? FILLED : EMPTY;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Puzzle context: clues, reusable scratch, work accounting.
// ---------------------------------------------------------------------------
function makeCtx(width, height, rows, cols) {
  const maxL = Math.max(width, height);
  let maxK = 0;
  for (const c of rows) maxK = Math.max(maxK, c.length);
  for (const c of cols) maxK = Math.max(maxK, c.length);
  return {
    W: width,
    H: height,
    rows,
    cols,
    work: 0,
    budget: WORK_PER_PUZZLE,
    aborted: false,
    // scratch, sized for the longest line / most blocks
    s: {
      fw: new Uint8Array((maxK + 1) * (maxL + 1)),
      bw: new Uint8Array((maxK + 1) * (maxL + 2)),
      pf: new Int32Array(maxL + 1),
      pe: new Int32Array(maxL + 1),
      ce: new Uint8Array(maxL),
      fm: new Int32Array(maxL + 1),
    },
    rowBuf: new Int8Array(width),
    rowOut: new Int8Array(width),
    colBuf: new Int8Array(height),
    colOut: new Int8Array(height),
    rowDirty: new Uint8Array(height),
    colDirty: new Uint8Array(width),
    trialRow: new Uint8Array(height),
    trialCol: new Uint8Array(width),
  };
}

// Propagate line solving to a fixed point, starting from the lines marked in
// rowDirty / colDirty (the caller owns those arrays; they are consumed).
// Returns 1 solved, 0 stuck, 2 contradiction. `grid` is changed in place.
// A grid with no unknown cell left is solved: every line was checked
// consistent on its last solve, and no change followed it.
function propagate(ctx, grid, rowDirty, colDirty) {
  const { W, H, rows, cols, s } = ctx;
  const { rowBuf, rowOut, colBuf, colOut } = ctx;
  for (;;) {
    let moved = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++ctx.work > ctx.budget) {
        ctx.aborted = true;
        return 0;
      }
      if (!solveLine(rowBuf, rows[y], rowOut, s)) return 2;
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          moved = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++ctx.work > ctx.budget) {
        ctx.aborted = true;
        return 0;
      }
      if (!solveLine(colBuf, cols[x], colOut, s)) return 2;
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 0;
  return 1;
}

function fullPropagate(ctx, grid) {
  ctx.rowDirty.fill(1);
  ctx.colDirty.fill(1);
  return propagate(ctx, grid, ctx.rowDirty, ctx.colDirty);
}

// One trial: `grid` (a copy) with one cell set, propagated from that cell's
// row and column only. Returns the propagation status.
function trial(ctx, grid, cell) {
  const { W, H } = ctx;
  ctx.trialRow.fill(0);
  ctx.trialCol.fill(0);
  ctx.trialRow[(cell / W) | 0] = 1;
  ctx.trialCol[cell % W] = 1;
  return propagate(ctx, grid, ctx.trialRow, ctx.trialCol);
}

// ---------------------------------------------------------------------------
// Probing: line solving, then every unknown cell tried both ways. A value
// that contradicts is ruled out (the other is set, with its propagation);
// cells both trials agree on are forced. Repeats until a full pass moves
// nothing. Returns 1 solved, 0 stuck, 2 contradiction.
// ---------------------------------------------------------------------------
function probe(ctx, grid) {
  const { W } = ctx;
  let st = fullPropagate(ctx, grid);
  if (st !== 0 || ctx.aborted) return st;
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (ctx.aborted) return 0;
      const gF = grid.slice();
      gF[cell] = FILLED;
      const rF = trial(ctx, gF, cell);
      if (ctx.aborted) return 0;
      if (rF === 1) {
        grid.set(gF);
        return 1;
      }
      const gE = grid.slice();
      gE[cell] = EMPTY;
      const rE = trial(ctx, gE, cell);
      if (ctx.aborted) return 0;
      if (rF === 2 && rE === 2) return 2;
      if (rE === 1 && rF === 2) {
        grid.set(gE);
        return 1;
      }
      if (rF === 2) {
        grid.set(gE);
        moved = true;
      } else if (rE === 2) {
        grid.set(gF);
        moved = true;
      } else {
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && gF[i] !== UNKNOWN && gF[i] === gE[i]) {
            grid[i] = gF[i];
            changed = true;
          }
        }
        if (changed) {
          const r = fullPropagate(ctx, grid);
          if (ctx.aborted) return 0;
          if (r !== 0) return r;
          moved = true;
        }
      }
    }
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Placements of one line: every way to lay its blocks on the known cells.
// A placement is the list of block start positions. Enumeration stops after
// `cap` placements and reports whether it hit the cap.
// ---------------------------------------------------------------------------
function enumPlacements(line, clue, cap, s) {
  const L = line.length;
  const k = clue.length;
  const W = L + 1;
  const { fw, bw, pf, pe } = s;
  pf[0] = 0;
  pe[0] = 0;
  for (let i = 0; i < L; i++) {
    pf[i + 1] = pf[i] + (line[i] === FILLED ? 1 : 0);
    pe[i + 1] = pe[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const noFilled = (a, b) => pf[b] - pf[a] === 0;
  const noEmpty = (a, b) => pe[b] - pe[a] === 0;
  for (let j = 1; j <= k; j++) fw[j * W] = 0;
  for (let j = 0; j < k; j++) bw[j * (L + 2) + L] = 0;
  for (let i = 0; i <= L; i++) fw[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    for (let i = 1; i <= L; i++) {
      let ok = fw[j * W + i - 1] === 1 && line[i - 1] !== FILLED;
      const st = i - len;
      if (!ok && st >= 0 && noEmpty(st, i)) {
        if (j === 1) ok = fw[st] === 1;
        else ok = st >= 1 && line[st - 1] !== FILLED && fw[(j - 1) * W + st - 1] === 1;
      }
      fw[j * W + i] = ok ? 1 : 0;
    }
  }
  if (fw[k * W + L] !== 1) return { placements: [], capped: false, feasible: false };
  const W2 = L + 2;
  for (let i = 0; i <= L; i++) bw[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bw[j * W2 + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        if (j === k - 1) ok = bw[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bw[(j + 1) * W2 + e + 1] === 1;
      }
      bw[j * W2 + i] = ok ? 1 : 0;
    }
  }
  const placements = [];
  const starts = new Int32Array(k);
  let capped = false;
  const rec = (j, from) => {
    if (placements.length >= cap) {
      capped = true;
      return;
    }
    if (j === k) {
      // The tail past the last block holds no FILLED cell; from can be
      // L+1 when the last block ends flush at L, an empty tail.
      if (from > L || noFilled(from, L)) placements.push(starts.slice());
      return;
    }
    const len = clue[j];
    for (let st = from; st + len <= L; st++) {
      if (placements.length >= cap) {
        capped = true;
        return;
      }
      if (!noEmpty(st, st + len)) continue;
      if (j === 0) {
        if (!noFilled(0, st)) {
          if (line[st] === FILLED) break;
          continue;
        }
      } else {
        // Gap cells [from-1, st) (separator included) must hold no FILLED.
        if (!noFilled(from - 1, st)) {
          if (line[st] === FILLED) break;
          continue;
        }
      }
      const e = st + len;
      const tailOk = j === k - 1 ? noFilled(e, L) : e < L && line[e] !== FILLED && bw[(j + 1) * W2 + e + 1] === 1;
      if (!tailOk) continue;
      starts[j] = st;
      rec(j + 1, e + 1);
      if (capped) return;
    }
  };
  rec(0, 0);
  return { placements, capped, feasible: true };
}

// Write a placement into a grid line (row or column).
function applyPlacement(ctx, grid, isRow, idx, clue, starts) {
  const { W, H } = ctx;
  if (isRow) {
    const base = idx * W;
    for (let x = 0; x < W; x++) grid[base + x] = EMPTY;
    for (let j = 0; j < clue.length; j++) {
      for (let t = 0; t < clue[j]; t++) grid[base + starts[j] + t] = FILLED;
    }
  } else {
    for (let y = 0; y < H; y++) grid[y * W + idx] = EMPTY;
    for (let j = 0; j < clue.length; j++) {
      for (let t = 0; t < clue[j]; t++) grid[(starts[j] + t) * W + idx] = FILLED;
    }
  }
}

// Read one line's cells out of the grid.
function readLine(ctx, grid, isRow, idx, buf) {
  const { W, H } = ctx;
  if (isRow) {
    for (let x = 0; x < W; x++) buf[x] = grid[idx * W + x];
  } else {
    for (let y = 0; y < H; y++) buf[y] = grid[y * W + idx];
  }
  return buf;
}

// Pick the branch line: among the lines with the fewest unknown cells,
// the one with the fewest consistent placements. Returns null when the
// grid is already decided.
function chooseBranch(ctx, grid) {
  const { W, H, rows, cols, s } = ctx;
  const lineBuf = new Int8Array(Math.max(W, H));
  const cands = [];
  const scan = (isRow, idx, clue) => {
    let unknown = 0;
    let first = -1;
    readLine(ctx, grid, isRow, idx, lineBuf);
    const L = isRow ? W : H;
    for (let i = 0; i < L; i++) {
      if (lineBuf[i] === UNKNOWN) {
        unknown++;
        if (first < 0) first = i;
      }
    }
    if (unknown > 0) cands.push({ isRow, idx, clue, unknown, first });
  };
  for (let y = 0; y < H; y++) scan(true, y, rows[y]);
  for (let x = 0; x < W; x++) scan(false, x, cols[x]);
  if (cands.length === 0) return null;
  cands.sort((a, b) => a.unknown - b.unknown || (a.isRow === b.isRow ? a.idx - b.idx : a.isRow ? -1 : 1));
  let best = null;
  const limit = Math.min(BRANCH_CANDIDATES, cands.length);
  for (let n = 0; n < limit; n++) {
    const c = cands[n];
    readLine(ctx, grid, c.isRow, c.idx, lineBuf);
    const L = c.isRow ? W : H;
    const { placements, capped } = enumPlacements(lineBuf.slice(0, L), c.clue, MAX_PLACEMENTS, s);
    if (placements.length <= 1) continue; // propagation would have fixed it
    if (!best || placements.length < best.placements.length) {
      best = { ...c, placements, capped };
      if (placements.length === 2) break; // cannot do better than 2
    }
  }
  if (!best) {
    // Every candidate line has at most one placement: fall back to the
    // line with the fewest unknowns and branch on one of its cells.
    const c = cands[0];
    return { ...c, placements: [], capped: false, cellBranch: true };
  }
  return best;
}

// Whether a complete grid satisfies every clue (safety net: propagation
// claims "solved" when no cell is unknown, so check it for real).
function verifyGrid(ctx, grid) {
  const { W, H, rows, cols } = ctx;
  for (let y = 0; y < H; y++) {
    const clue = rows[y];
    let run = 0;
    let b = 0;
    for (let x = 0; x <= W; x++) {
      const f = x < W && grid[y * W + x] === FILLED;
      if (f) run++;
      else if (run > 0) {
        if (b >= clue.length || clue[b] !== run) return false;
        b++;
        run = 0;
      }
    }
    if (b !== clue.length) return false;
  }
  for (let x = 0; x < W; x++) {
    const clue = cols[x];
    let run = 0;
    let b = 0;
    for (let y = 0; y <= H; y++) {
      const f = y < H && grid[y * W + x] === FILLED;
      if (f) run++;
      else if (run > 0) {
        if (b >= clue.length || clue[b] !== run) return false;
        b++;
        run = 0;
      }
    }
    if (b !== clue.length) return false;
  }
  return true;
}

// Depth-first search with probing. Returns a solved grid or null.
function dfs(ctx, grid, depth) {
  let unknown = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknown++;
  const st = unknown <= PROBE_UNKNOWN_MAX ? probe(ctx, grid) : fullPropagate(ctx, grid);
  if (st === 2) return null;
  if (st === 1) return verifyGrid(ctx, grid) ? grid : null;
  if (ctx.aborted) return null;
  const br = chooseBranch(ctx, grid);
  if (!br) return null; // no unknown cells but not solved: cannot happen
  if (ctx.aborted) return null;

  if (br.cellBranch) {
    const cell = br.isRow ? br.idx * ctx.W + br.first : br.first * ctx.W + br.idx;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      const r = dfs(ctx, g, depth + 1);
      if (r) return r;
      if (ctx.aborted) return null;
    }
    return null;
  }
  // Branch over the placements, in enumeration order.
  for (const p of br.placements) {
    const g = grid.slice();
    applyPlacement(ctx, g, br.isRow, br.idx, br.clue, p);
    const r = dfs(ctx, g, depth + 1);
    if (r) return r;
    if (ctx.aborted) return null;
  }
  // Capped enumeration: fall back to branching on one unknown cell of the
  // branch line, filled first then empty.
  if (br.capped) {
    const cell = br.isRow ? br.idx * ctx.W + br.first : br.first * ctx.W + br.idx;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      const r = dfs(ctx, g, depth + 1);
      if (r) return r;
      if (ctx.aborted) return null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Puzzle I/O
// ---------------------------------------------------------------------------
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function solvePuzzle(puzzle, budget) {
  const ctx = makeCtx(puzzle.width, puzzle.height, puzzle.rows, puzzle.cols);
  ctx.budget = budget ?? WORK_PER_PUZZLE;
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const solved = dfs(ctx, grid, 0);
  return { grid: solved ?? grid, solved: solved !== null, work: ctx.work, aborted: ctx.aborted };
}

function gridText(puzzle, grid) {
  const { width, height } = puzzle;
  const out = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) row += grid[y * width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// One wall budget shared by the whole set, spent by work, never by the
// clock (the run must be deterministic): each puzzle gets its own budget,
// and the set stops spending once the global budget is gone.
let spent = 0;
for (const id of readdirSync(INPUT).sort()) {
  const puzzle = readPuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
  const budget = Math.max(0, Math.min(WORK_PER_PUZZLE, WORK_GLOBAL - spent));
  const { grid, work } = solvePuzzle(puzzle, budget);
  spent += work;
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(puzzle, grid));
}
