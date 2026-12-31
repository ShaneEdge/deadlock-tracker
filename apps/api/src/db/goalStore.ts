import type { Metric } from '@deadlock-tracker/metrics';
import type { Database, Row } from './database.js';

export interface NewGoal {
  ownerId: string;
  accountId: number;
  /** Null means all heroes. */
  heroId: number | null;
  metric: Metric;
  target: number;
  baseline: number;
  baselineMatches: number;
  createdAt: Date;
}

export interface SavedGoal extends NewGoal {
  id: string;
  status: 'active' | 'met' | 'ended';
  metAt: Date | null;
  metValue: number | null;
}

/**
 * All the SQL about goals. Every lookup and change includes the owner, so one browser can never
 * reach another's goal. Nothing here changes a baseline.
 */
export function createGoalStore(db: Database) {
  return {
    /** The database's clock, which every saved time comes from. */
    async now(): Promise<Date> {
      const [row] = await db.query('SELECT now() AS now');
      return row?.now as Date;
    },

    /** Null when there is already an active goal, even if both were saved at the same moment. */
    async create(goal: NewGoal): Promise<SavedGoal | null> {
      const [row] = await db.query(
        `INSERT INTO goals
           (owner_id, account_id, hero_id, metric, target, baseline, baseline_matches, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (owner_id, account_id) WHERE status = 'active' DO NOTHING
         RETURNING *`,
        [
          goal.ownerId,
          goal.accountId,
          goal.heroId,
          goal.metric,
          goal.target,
          goal.baseline,
          goal.baselineMatches,
          goal.createdAt,
        ],
      );
      return row ? toGoal(row) : null;
    },

    /** The newest goal, unless it was ended. An older met goal does not come back. */
    async load(ownerId: string, accountId: number): Promise<SavedGoal | null> {
      const [row] = await db.query(
        `SELECT * FROM goals WHERE owner_id = $1 AND account_id = $2
         ORDER BY status = 'active' DESC, created_at DESC LIMIT 1`,
        [ownerId, accountId],
      );
      const goal = row ? toGoal(row) : null;
      return goal?.status === 'ended' ? null : goal;
    },

    /** Only changes an active goal, so the first result is kept for good. */
    async markMet(ownerId: string, id: string, metAt: Date, metValue: number): Promise<void> {
      await db.query(
        `UPDATE goals SET status = 'met', met_at = $3, met_value = $4
         WHERE owner_id = $1 AND id = $2 AND status = 'active'`,
        [ownerId, id, metAt, metValue],
      );
    },

    async end(ownerId: string, id: string): Promise<void> {
      await db.query(
        `UPDATE goals SET status = 'ended', ended_at = now()
         WHERE owner_id = $1 AND id = $2 AND status = 'active'`,
        [ownerId, id],
      );
    },
  };
}

export type GoalStore = ReturnType<typeof createGoalStore>;

function toGoal(row: Row): SavedGoal {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    accountId: Number(row.account_id),
    heroId: row.hero_id === null ? null : Number(row.hero_id),
    metric: row.metric as Metric,
    target: Number(row.target),
    baseline: Number(row.baseline),
    baselineMatches: Number(row.baseline_matches),
    createdAt: row.created_at as Date,
    status: row.status as SavedGoal['status'],
    metAt: row.met_at as Date | null,
    metValue: row.met_value === null ? null : Number(row.met_value),
  };
}
