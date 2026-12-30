# Deadlock Tracker

## Commands
```
npm run build     # compile packages/metrics and apps/api to dist/
npm test          # run all unit tests
npm run typecheck # type-check all packages
npm run lint      # lint all packages
npm run start:api # build, then serve GraphQL at http://localhost:4000/graphql
```

## Rules

**packages/metrics is pure functions only** — no `fetch`, no database, no side effects.

**Modes need both fields.** Standard is `game_mode` 1 + `match_mode` 1; ranked is
`game_mode` 1 + `match_mode` 4. Street Brawl (`game_mode` 4) also has `match_mode` 1.
Use `CONFIRMED_FILTER_CONFIG` from `filtering.ts`.

**`abandoned_time_s` of 0 or null means not abandoned.** Above 0 means this player abandoned.

**Tests never call the live API.** Use `apps/api/tests/fixtures`. Never commit real account
IDs, match IDs, names or dates in fixtures.

**Never send `force_refetch`** to the Deadlock API.

**Return raw floats** from metric functions; round only in the display layer.

**Minimum new matches for goal progress: 4.**
`computeBaseline` still requires 5 matches per spec.

**Progress formula works for deaths via sign cancellation** — see the comment in
`goals.ts:computeGoalProgress`. Do not "fix" the formula; it is intentional.

**NodeNext module resolution** — relative imports use `.js` extensions in TypeScript
source (e.g. `'./formulas.js'`). This is required for Node.js ESM. Vitest resolves
`.js` to `.ts` automatically.

## Architecture (milestone 2 scope)
```
packages/metrics/src/
  formulas.ts   SPM, deaths per 10, pooled averages
  filtering.ts  which matches count and why (FilterConfig, RawMatch)
  goals.ts      baseline, progress, goal-complete logic
  index.ts      re-exports everything
apps/api/src/
  deadlock/schema.ts  runtime validation of API matches (zod)
  deadlock/client.ts  fetches match history; timeouts, 429s, bad data
  matchHistory.ts     turns API matches into what GraphQL returns
  graphql.ts          schema, input checks, error codes
  requestGuards.ts    JSON POST only; one matchHistory per query
  server.ts           local HTTP server
```
