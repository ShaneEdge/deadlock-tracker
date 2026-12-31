import type { Query } from './database.js';

/**
 * Changes to the tables, oldest first. Each runs once per database. Never edit one that has
 * been released; add a new one to the end instead.
 */
const MIGRATIONS = [
  `CREATE TABLE players (
    account_id bigint PRIMARY KEY,
    name text,
    avatar_url text,
    last_synced_at timestamptz,
    next_sync_at timestamptz,
    last_problem text,
    last_skipped_invalid integer NOT NULL DEFAULT 0,
    last_missing integer NOT NULL DEFAULT 0
  );
  CREATE TABLE matches (
    account_id bigint NOT NULL REFERENCES players,
    match_id bigint NOT NULL,
    hero_id integer NOT NULL,
    start_time_s bigint NOT NULL,
    duration_s integer NOT NULL,
    net_worth integer NOT NULL,
    deaths integer NOT NULL,
    outcome bigint NOT NULL,
    game_mode integer NOT NULL,
    match_mode integer NOT NULL,
    abandoned_time_s integer,
    PRIMARY KEY (account_id, match_id)
  );`,
  // owner_id is a hash of the browser's cookie, never the cookie itself.
  `CREATE TABLE goals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id text NOT NULL,
    account_id bigint NOT NULL REFERENCES players,
    hero_id integer,
    metric text NOT NULL CHECK (metric IN ('spm', 'deaths_per_10')),
    target double precision NOT NULL,
    baseline double precision NOT NULL,
    baseline_matches integer NOT NULL,
    created_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'met', 'ended')),
    met_at timestamptz,
    met_value double precision,
    ended_at timestamptz,
    CHECK ((status = 'met') = (met_at IS NOT NULL AND met_value IS NOT NULL))
  );
  CREATE UNIQUE INDEX one_active_goal ON goals (owner_id, account_id) WHERE status = 'active';
  CREATE INDEX goals_by_owner ON goals (owner_id, account_id, created_at);`,
  // Holds only the player's own numbers and a total for the enemies, never who they were.
  `ALTER TABLE players ADD COLUMN next_mid_game_at timestamptz, ADD COLUMN mid_game_problem text;
  CREATE TABLE mid_game (
    account_id bigint NOT NULL,
    match_id bigint NOT NULL,
    status text NOT NULL CHECK (status IN ('ready', 'unusable', 'missing')),
    own_souls integer,
    enemy_souls_total integer,
    tries integer NOT NULL,
    next_try_at timestamptz,
    PRIMARY KEY (account_id, match_id),
    FOREIGN KEY (account_id, match_id) REFERENCES matches,
    CHECK ((status = 'ready') = (own_souls IS NOT NULL AND enemy_souls_total IS NOT NULL))
  );`,
];

/** Any fixed number works; it only has to be the same in every copy of the server. */
const LOCK_ID = 7_301_004;

/** Run inside a transaction. The lock makes a second server wait instead of clashing. */
export async function migrate(query: Query): Promise<void> {
  await query('SELECT pg_advisory_xact_lock($1)', [LOCK_ID]);
  await query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY)');
  const [row] = await query('SELECT coalesce(max(version), 0) AS version FROM schema_migrations');
  const done = Number(row?.version);
  for (const [index, sql] of MIGRATIONS.entries()) {
    const version = index + 1;
    if (version <= done) continue;
    await query(sql);
    await query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
  }
}
