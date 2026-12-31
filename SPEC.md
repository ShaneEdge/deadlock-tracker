# Deadlock Improvement Tracker: Version 1 Spec

## Purpose

Stat sites show Deadlock players what happened. This app answers a narrower question: **where do my matches get decided, and what should I work on next?**

A player finds their profile, sees recent matches and how their mid game goes together with winning, sets one goal, and tracks progress on it using only matches played after the goal was set.

## Version 1 scope

**Included**

1. Find a player by Steam name.
2. Show recent matches with souls per minute and deaths per 10 minutes.
3. Show separate standard and ranked win rates.
4. Show how souls earned from 20 to 30 minutes go together with winning.
5. Set one active goal on one stat.
6. Show progress from a starting baseline toward the target.
7. Automated tests, CI, and a public deployment.

**Not included**

- User accounts or Steam login
- Leaderboards, player comparisons, or build advice
- Stats at a point within a match, other than the mid game
- Goals for the mid game
- Scheduled syncing or the Raspberry Pi display

## Metrics

| Metric | Formula | Better |
| --- | --- | --- |
| Souls per minute (SPM) | `net_worth / (match_duration_s / 60)` | Higher |
| Deaths per 10 minutes | `player_deaths / (match_duration_s / 600)` | Lower |

Example: 42,000 souls and 7 deaths in a 35-minute match is 1,200 SPM and 2.0 deaths per 10 minutes.

Decisions:

- **Deaths are shown per 10 minutes.** It is deaths per minute times 10. "2.0" is easier to read than "0.2".
- **SPM uses final net worth.** This is the souls figure in match history. Label it "based on final net worth", because it may differ from total souls collected.
- **Averages across matches are pooled.** Divide total souls by total minutes; do not average each match's SPM. This stops short matches from counting as much as long ones.
  - Match A: 30,000 souls in 25 minutes (1,200 SPM)
  - Match B: 60,000 souls in 40 minutes (1,500 SPM)
  - Correct: 90,000 / 65 = 1,385 SPM. Averaging the two rates would give 1,350.

### Which matches count

Both standard and ranked matches count. Exclude a match from averages and goals when any of these is true:

- Its mode is not standard or ranked (see the table below)
- `match_duration_s` is under 600
- `abandoned_time_s` is above 0. This means **this player** abandoned, at that many seconds into the match. 0 or null means they did not; another player abandoning does not set it.
- `player_match_outcome` is not 1 (win) or 2 (loss)

A match can have several reasons. Excluded matches still appear in the list, with every reason shown.

| Mode | `game_mode` | `match_mode` | Counts |
| --- | --- | --- | --- |
| Standard | 1 (normal) | 1 (unranked) | Yes |
| Ranked | 1 (normal) | 4 (ranked) | Yes |
| Street Brawl | 4 (street brawl) | 1 (unranked) | No |

Both fields must be checked, because Street Brawl shares `match_mode` 1 with standard.

`player_match_outcome` values: 0 invalid, 1 win, 2 loss, 3 penalized, 4 penalized party, 5 not scored.

### Win rates

The player page shows two win rates, standard and ranked, using the modes in the table above.

- **Formula:** `wins / (wins + losses)`, shown with 1 decimal next to the wins and losses, such as "54.2% (13 wins, 11 losses)".
- **Matches used:** all saved matches in that mode with `player_match_outcome` 1 or 2, not only the ones shown on the page. Unlike averages and goals, short and abandoned matches are not excluded.
- Matches with any other outcome are left out, and the page says how many there were in each mode. The game usually records matches the player left early this way, so they are usually left out.
- A mode with no matches says "No ranked matches yet", not 0%. If it has matches but none with a win or loss, it says "No ranked wins or losses recorded yet".
- With fewer than 20 results, the page says it is a small sample.
- The server calculates them from the matches it has already loaded, with no extra Deadlock API calls.
- The page always shows "All saved matches with a recorded win or loss." The other rules are behind "How this is counted".

### Mid game, 20 to 30 minutes

The player page compares matches where the player kept up with the average enemy's souls in this stretch with matches where they fell behind.

- **Matches used:** the newest 100 counted matches that lasted at least 30:00, standard and ranked together. Win or loss comes from the saved match.
- **Souls in the stretch:** net worth at 30:00 minus net worth at 20:00. The enemy figure is the average of all six enemies. It is not adjusted for heroes: in the analysis behind this section, adjusting changed almost nothing.
- **Fell behind** means more than 10% below the average enemy. Exactly 10% below counts as kept up.
- **Usable** means 12 players, 6 on each side, this player among them, both samples for the player and every enemy, and enemies who earned more than 0. Other matches are left out, and the page says how many.
- Standard and ranked are always separate, and are never added together.
- Each group shows its win rate, its wins and matches, and how many of the mode's matches it holds.
- **With fewer than 20 matches in either group,** only wins and matches are shown, with no percentages and no conclusion.
- **A difference is named only when it is clear:** at least 10 points, with a 95% likely range (Newcombe) that excludes zero. Otherwise the page says there is no clear difference.
- The wording describes and never promises. A match already going badly can cause low souls, so this can't show that more souls cause wins.
- Anyone can open any player's page, so this section says "this player", never "you".

## Goal rules

- A goal has a metric, a target, an optional hero, and a creation time.
- **Baseline:** pooled average of up to 20 counted matches before the goal was created. At least 5 are required. Calculated once when the goal is created and stored; never recalculated as new matches are played.
- **Current value:** pooled average of the latest 10 counted matches started after the goal was created.
- The target must be better than the baseline.
- With fewer than 4 new matches, show "Not enough matches yet" and the count.
- **Progress:** `(current - baseline) / (target - baseline)`, limited to 0-100%. This works for both metrics.
- The goal is met when the current value reaches the target with 10 new matches played.
- **Once met, a goal stays met.** Every run of 10 new matches is checked in order, so a goal is met even if the player slipped back before anyone opened the page. The page keeps showing the average that met it until a new goal is set.
- Progress stops at 0%, so the page also says when the player is doing worse than at the start.
- A match being played when the goal is saved counts in neither average, because it started earlier.
- If the starting average changed after the player saw it, nothing is saved and the new one is shown.
- One active goal per player page in each browser. It can be ended, and then another can be set.
- Targets are whole numbers for SPM, and have up to 2 decimals for deaths. Goals show deaths with 2 decimals.

SPM varies by hero, so the form should suggest choosing a hero.

## Data source

Base URL: `https://api.deadlock-api.com` (community-run, not endorsed by Valve)

| Need | Endpoint |
| --- | --- |
| Find a player | `GET /v1/players/steam-search?search_query=...` |
| Match history | `GET /v1/players/{account_id}/match-history` |
| Look up a player by ID | `GET /v1/players/steam?account_ids=...` |
| Hero names | `GET /v1/assets/heroes` |
| Souls over time in many matches | `GET /v1/matches/metadata?match_ids=...` |

- `account_id` is a SteamID3 number, not the longer SteamID64.
- Do not use `force_refetch`. It is limited to 1 request per hour per IP.
- Search defaults to players with at least 5 matches in the last 30 days. Lower `min_matches_played_last_30d` to include less active players. Name search still leaves out anyone with no matches in the last 30 days, so search also accepts an account ID, SteamID64 or `steamcommunity.com/profiles/` link.
- Match history can return 429. The API documents that a 429 may still contain its stored matches: use them and mark them stale. Otherwise show our saved matches and when they were last updated.
- `start_time` is in Unix seconds.
- An unknown player returns an empty list, not an error.
- Validate every response at runtime; the API can change without notice.

## Architecture

```text
React + TypeScript  ->  Node + GraphQL  ->  Postgres
                              |
                              v
                        Deadlock API
```

- `apps/web`: React, Vite, TypeScript
- `apps/api`: Node, TypeScript, GraphQL
- `packages/metrics`: pure functions for metrics and goal rules, with no network or database code

The browser never calls the Deadlock API directly. The server saves matches and answers from the database.

### When a player is refreshed

A refresh only happens when someone opens the player's page, and only once `next_sync_at` has passed:

| Event | `next_sync_at` becomes |
| --- | --- |
| Sync starts | 1 minute from now, so a crash cannot block the player for longer |
| Success | 10 minutes after the sync started |
| Failure | 1 minute after it failed, or the API's wait time if longer, up to 1 hour |

- One database statement checks and moves this time, so requests arriving together cause one API call, even across several servers.
- A sync that outlives its minute saves nothing if another sync has started.
- Saved matches are never deleted. A match absent from an answer is kept, and the page mentions how many were absent. This still counts as a success. A damaged match is not absent. If its ID is unreadable it could be any saved match, so the count of absent matches is lowered by one for each.
- These count as failures and do not change `last_synced_at`: an error, unusable data, a 429 (even with stored matches, which only fill gaps), and an empty answer for a player with saved matches.
- With the database off, the API is not asked for matches, because this rule could not be kept.

### When the mid game is loaded

The page asks for this on its own, after the matches are shown, so it can never hold up or break the rest. It shows the saved numbers straight away, then asks for new matches and keeps the numbers on screen meanwhile. The request to the Deadlock API is one bulk request, for at most 100 matches, with its own reservation (`next_mid_game_at`). It never changes `next_sync_at`.

| Event | What happens next |
| --- | --- |
| Request starts | Reserved for 1 minute. The request stops after 30 seconds |
| Success | The reservation ends. Only matches without an answer are asked for next time |
| Several matches asked for, some for the first time, and not one arrives usable | Probably a fault in the API. Wait 1 hour. No match uses up a try |
| 429, other error, timeout or an answer that is not a list | Wait 1 minute, or the API's wait time if longer, up to 1 hour. No match uses up a try |
| A match can be used | Saved, and never asked for again for this player |
| A match can never be used, such as when the player opted out of tracking | Saved as unusable, and never asked for again |
| A match is absent or damaged in the answer | Tried again after 1 hour, then after 1 day, then never |

Saved numbers are always shown, whatever happens to the request.

### Tables

- `players`: account_id, name, avatar_url, last_synced_at (last success), next_sync_at, last_problem, last_skipped_invalid, last_missing, next_mid_game_at, mid_game_problem
- `matches`: account_id + match_id (unique together), hero_id, start_time_s, duration_s, net_worth, deaths, outcome, game_mode, match_mode, abandoned_time_s
- `mid_game`: account_id + match_id (unique together), status (ready, unusable or missing), own_souls, enemy_souls_total, tries, next_try_at. Holds nothing that identifies other players
- `goals`: id, owner_id, account_id, hero_id (empty means all heroes), metric, target, baseline, baseline_matches, created_at, status (active, met or ended), met_at, met_value, ended_at

Without accounts, a goal belongs to a random secret in a cookie (`HttpOnly`, `Secure`, `SameSite=Strict`). `owner_id` is a SHA-256 hash of it, so reading the database is not enough to take over a goal. Only that browser can see or change the goal, and clearing cookies loses access to it. This is an accepted version 1 limit.

The cookie is sent only when someone presses Save, in a request of its own. Tabs take turns asking for it, so they all end up with the same one. If it does not come back with the goal, nothing is saved, so no goal is left that nobody can reach. After saving, the page loads the goal again and says so if this browser did not keep the cookie.

- Safari may reject `Secure` cookies on `http://localhost`, so goals may not work there during development. A deployed site must use HTTPS.
- `localhost` and `127.0.0.1` are different addresses to a browser, so a goal set on one does not show on the other.

## Milestones

Each milestone is a separate branch and pull request.

1. **Metrics package.** Formulas, match filtering, and goal rules, with unit tests.
2. **One real player.** The server fetches and validates match history and returns it through GraphQL.
3. **Match page.** Player search, match list, and loading, empty, and error states.
4. **Database.** Save matches, avoid duplicates, and apply the refresh rule.
5. **Goals.** Create a goal and show its progress.
6. **Mid game.** Souls from 20 to 30 minutes, and how they go together with winning.
7. **Release.** One end-to-end test, CI, deployment, and a README. Set `ALLOWED_HOSTS` to the real web address when deploying; it replaces the default, and without it the server refuses every visitor.

### After launch

- Trend charts for both stats over time, with an optional hero filter.

## Done when

- [ ] A new visitor can go from search to a saved goal without instructions.
- [ ] The worked examples above exist as passing tests.
- [ ] Syncing the same player twice creates no duplicate matches.
- [ ] If the Deadlock API is down, saved matches still load with a clear notice.
- [ ] If the mid game cannot be loaded, the rest of the player page still works.
- [ ] A different browser cannot edit the goal.
- [ ] Type checks, linting, and tests pass in CI on every pull request.
- [ ] The README links to the live app and explains two technical decisions.

## Confirmed in milestone 2

Checked on 2026-12-30 against one real account with 447 matches.

- **Modes:** the values above match Valve's published enums. Rank changes appeared only on `match_mode` 4, and Street Brawl scores only on `game_mode` 4. The match metadata endpoint gave the same modes by name for one match of each type.
- **`start_time`:** Unix seconds. The metadata endpoint shows the same times as dates.
- **`abandoned_time_s`:** 0 when the player did not abandon. In all 3 non-zero matches it equalled that player's own `abandon_match_time_s` in the match metadata. In 4 matches where only someone else abandoned, it was 0.
- **`net_worth`:** matches the souls shown in the game for the 5 matches compared.
- **History:** recent matches are present and current.

Still unconfirmed:

- Whether older history is complete. Only recent matches were compared with the game.
- Matches before about March 2025 had `player_match_outcome` 0 on this account, so they do not count.

## Confirmed in milestone 3

Checked on 2026-12-30 against the live API.

- **Name search and inactive players:** a minimum of 0 gave the same results as 1. Of 12 players with no matches in the last 30 days, none were found by name and all 12 were found by account ID.
- **No results:** name search answers HTTP 404. This is an empty result, not an outage.
- **Personal data:** search results include real names, countries and friend lists. The server drops them.
- **Heroes:** the list has 65 entries, including disabled heroes, and is about 1.2 MB.

## Confirmed in milestone 6

Checked on 2026-12-30 with one live bulk request for 100 matches.

- **Cost:** 3 seconds, 5.3 MB unpacked, and 76 of the 26,000 units allowed each minute per IP address.
- **Data:** all 100 matches came back, and all 1,200 players had the same souls at 20:00 and 30:00 as in the single-match endpoint.
- **Opted-out players** are documented to have an `account_id` of 0. None were in these matches.
