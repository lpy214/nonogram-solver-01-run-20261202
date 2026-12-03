# Nonogram solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/lpy214/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/lpy214/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A fast, exact nonogram (paint-by-numbers) solver in a single file, written
for make.fun's "Build the best nonogram solver, 2 December 2026" bounty
($150 in USDC). One run of `node main.ts` answers a whole set of 10 puzzles.

## How it works

- **Exact line solver.** For each row/column, forward/backward dynamic
  programming over the clue's block placements derives every cell that is
  forced filled or forced empty — the standard exact line solve, with no
  per-call allocation (scratch tables are reused).
- **Propagation to a fixed point**, incremental: a trial only re-solves the
  lines its change touches.
- **Full probing at every search node.** Each unknown cell is tried both
  ways with propagation; a value that contradicts is ruled out, and cells
  both trials agree on are forced. This is what cracks the competition's
  random planted puzzles, where line solving alone stalls almost immediately.
- **Depth-first search branching on whole line placements**: the line with
  the fewest consistent placements is fixed one placement at a time, with a
  single-cell fallback when a line has too many placements to enumerate.
- **Deterministic.** No clock, no randomness. The wall budget is enforced by
  counting line solves (300k per puzzle, 750k for the whole set), so two runs
  on the same set write byte-identical answers.

## Usage

```
# local run on the kit's practice set
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

The grader runs `node /bot/main.ts` with `/input` and `/output`. Each
instance's answer is written as `/output/<id>/solution.txt` (`#` filled,
`.` empty, one line per row). Every instance is always answered in format,
even if the search budget runs out (then with the best partial grid).

## Results on the kit's practice set

| instance | size | result |
|----------|------|--------|
| i001–i004 | 17–30 a side | solved in <10 ms each |
| i005 | 44×43 | solved in ~1.2 s |
| i006 | 49×40 | solved in ~0.9 s |
| i007–i010 | 60–70 a side | not solved within budget |

Score **600,000 / 1,000,000** (6 of 10 puzzles, all 10 answered in format),
vs the house baseline line-guess 1.0.0's 200,000 on the same set. Total
runtime ~21 s for the set (wall budget 60 s). The 60–70 puzzles resist
this solver class even at 5M line solves, so the budget is spent on the
puzzles it can win instead of chasing them.

## License

MIT — see `LICENSE`.
