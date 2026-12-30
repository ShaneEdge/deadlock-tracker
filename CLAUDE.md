# Deadlock Tracker

## Commands
```
npm run build     # compile packages/metrics to dist/ (required before Node import)
npm test          # run all unit tests
npm run typecheck # type-check all packages
npm run lint      # lint all packages
```

## Rules

**packages/metrics is pure functions only** — no `fetch`, no database, no side effects.

**Mode field values are TBD until milestone 2.** Both standard and ranked matches count.
The API has both `game_mode` and `match_mode`; it is not yet confirmed which field (or
both) carries the standard/ranked distinction. Pass `FilterConfig.validMatchModes: null`
to skip match_mode checking until values are confirmed. See `filtering.ts`.

**Return raw floats** from metric functions; round only in the display layer.

**Minimum new matches for goal progress: 4.**
`computeBaseline` still requires 5 matches per spec.

**Progress formula works for deaths via sign cancellation** — see the comment in
`goals.ts:computeGoalProgress`. Do not "fix" the formula; it is intentional.

**NodeNext module resolution** — relative imports use `.js` extensions in TypeScript
source (e.g. `'./formulas.js'`). This is required for Node.js ESM. Vitest resolves
`.js` to `.ts` automatically.

## Architecture (milestone 1 scope)
```
packages/metrics/src/
  formulas.ts   SPM, deaths per 10, pooled averages
  filtering.ts  which matches count and why (FilterConfig, RawMatch)
  goals.ts      baseline, progress, goal-complete logic
  index.ts      re-exports everything
```
