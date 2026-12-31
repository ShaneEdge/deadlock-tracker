# Deadlock Tracker

## Commands
```
npm run dev       # start the server and the web page: http://localhost:5173
npm run build     # compile packages/metrics, apps/api and apps/web to dist/
npm run db:up     # start the development database (needs Docker and .env; see .env.example)
npm run db:down   # stop it; the data is kept
npm test          # start the test database and run all tests
npm run test:unit # only the tests that need no database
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
IDs, match IDs, names, avatars, friends or dates in fixtures.

**Database tests are named `*.db.test.ts`** and use the throwaway Postgres on port 5433. They must
never read `.env` or touch the development database.

**Never delete saved matches, and never contact the Deadlock API for matches without a
reservation** (`store.ts:reserveSync`, or `midGameStore.ts:reserve` for the mid game). The timing
rules are in SPEC.md. Never ask again for a mid game match that was already answered.

**Never edit a released migration** in `migrations.ts`; add a new one to the end.

**Never send `force_refetch`** to the Deadlock API.

**The browser only talks to our server**, avatars included. Every new GraphQL field that calls
the Deadlock API must be added to `ONCE_PER_QUERY` in `requestGuards.ts`.

**The server only answers to addresses in `ALLOWED_HOSTS`** (default `localhost,127.0.0.1`; see
`allowedHosts.ts`). Set it to the real web address when deploying; it replaces the default.

**Goals belong to a browser cookie.** All goal SQL is in `goalStore.ts` and always includes the
owner. Never return or log the cookie or `owner_id`, never save a goal without the cookie, and never
change a saved `baseline`.

**The mid game section describes, it never promises.** Don't say that more souls cause wins, never
add standard and ranked together, and say "this player", never "you".

**Averages come from the server**, using the pooled functions. The web page never averages rows.

**Return raw floats** from metric functions; round only in the display layer.

**Minimum new matches for goal progress: 4.**
`computeBaseline` still requires 5 matches per spec.

**Progress formula works for deaths via sign cancellation** — see the comment in
`goals.ts:computeGoalProgress`. Do not "fix" the formula; it is intentional.

**NodeNext module resolution** — relative imports use `.js` extensions in TypeScript
source (e.g. `'./formulas.js'`). This is required for Node.js ESM. Vitest resolves
`.js` to `.ts` automatically.

## Architecture (milestone 6 scope)
```
packages/metrics/src/
  formulas.ts   SPM, deaths per 10, pooled averages
  filtering.ts  which matches count and why (FilterConfig, RawMatch)
  goals.ts      baseline, progress, when a goal was met
  midGame.ts    souls from 20 to 30 minutes, and how they go together with winning
  winRates.ts   standard and ranked win rates; keeps short and abandoned matches
  index.ts      re-exports everything
apps/api/src/
  deadlock/schema.ts  runtime validation of API matches (zod)
  deadlock/client.ts  every Deadlock API request; timeouts, 429s, bad data
  db/database.ts      Postgres connection, transactions, "database is off" errors
  db/migrations.ts    creates and changes the tables
  db/store.ts         all SQL for players and matches
  db/goalStore.ts     all SQL for goals
  db/midGameStore.ts  all SQL for the mid game, with its own reservation
  goals.ts            starting averages; sets, checks and ends goals
  ownerCookie.ts      the cookie that goals belong to
  syncMatches.ts      updates a player if allowed, then gives the saved matches
  midGame.ts          fetches matches with no answer yet, then gives the mid game
  matchHistory.ts     turns saved matches into what GraphQL returns; recent averages
  playerSearch.ts     reads a name, account ID, SteamID64 or profile link
  heroNames.ts        hero names, kept in memory for an hour
  avatars.ts          serves Steam avatars from our own address
  graphql.ts          schema, input checks, error codes
  allowedHosts.ts     which web addresses the server answers to
  requestGuards.ts    JSON POST only; our own pages only; each lookup once per query
  server.ts           local HTTP server
apps/web/src/
  api.ts              requests to our server
  useRequest.ts       loading, errors, retry; ignores late answers
  format.ts           all rounding, dates and wording
  SearchPage.tsx      /?q=name
  PlayerPage.tsx      /players/:accountId
  MidGameSection.tsx  the mid game; loads on its own and fails on its own
  GoalSection.tsx     the goal and its progress; ending it
  GoalForm.tsx        setting a goal, and checking the cookie was kept
  MatchList.tsx       table on wide screens, cards on phones
```
