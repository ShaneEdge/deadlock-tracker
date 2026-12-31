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
