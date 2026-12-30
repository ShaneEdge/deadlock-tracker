# Deadlock Tracker

## Commands
```
npm test          # run all unit tests
npm run typecheck # type-check all packages
npm run lint      # lint all packages
```

## Rules

**packages/metrics is pure functions only** — no `fetch`, no database, no side effects.

**game_mode values are TBD until milestone 2.** Both standard and ranked modes are
valid. The actual numeric values must be confirmed against the API, then passed as a
`Set<number>` to `classifyMatch` / `classifyMatches`.

**Return raw floats** from metric functions; round only in the display layer.

**Minimum new matches for goal progress: 4** (spec said 5; owner confirmed > 3 is enough).
`computeBaseline` still requires 5 matches per spec.

**Progress formula works for deaths via sign cancellation** — see the comment in
`goals.ts:computeGoalProgress`. Do not "fix" the formula; it is intentional.

## Architecture (milestone 1 scope)
```
packages/metrics/src/
  formulas.ts   SPM, deaths per 10, pooled averages
  filtering.ts  which matches count and why
  goals.ts      baseline, progress, goal-complete logic
  index.ts      re-exports everything
```
