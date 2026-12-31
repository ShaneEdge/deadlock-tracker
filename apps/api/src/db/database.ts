import pg from 'pg';
import { migrate } from './migrations.js';

const CONNECT_TIMEOUT_MS = 3_000;
/** Both are far below the 1-minute sync reservation. Postgres enforces the first; we enforce the second. */
const STATEMENT_TIMEOUT_MS = 10_000;
const NO_ANSWER_TIMEOUT_MS = 12_000;

const MESSAGES = {
  DATABASE_UNAVAILABLE: "This app's database is not available right now.",
  DATABASE_LOGIN_FAILED: 'This app could not log in to its database.',
};

/** The message is safe to show to users. The real reason is in `cause` and the server log. */
export class DatabaseUnavailableError extends Error {
  readonly code: keyof typeof MESSAGES;

  constructor(cause: unknown) {
    const code = isLoginFailure(cause) ? 'DATABASE_LOGIN_FAILED' : 'DATABASE_UNAVAILABLE';
    super(MESSAGES[code], { cause });
    this.name = 'DatabaseUnavailableError';
    this.code = code;
  }
}

/** The database is running, but refused the username or password. */
function isLoginFailure(error: unknown): boolean {
  return error instanceof pg.DatabaseError && (error.code ?? '').startsWith('28');
}

export type Row = Record<string, unknown>;
export type Query = (sql: string, values?: unknown[]) => Promise<Row[]>;

export interface Database {
  /** Runs several statements as one unit: all of them are saved, or none. */
  transaction<T>(work: (query: Query) => Promise<T>): Promise<T>;
  query: Query;
  close(): Promise<void>;
}

/**
 * Without settings, `pg` reads PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE.
 *
 * Nothing connects until the first use, so the server can start before the database does.
 * The tables are set up on that first use, and tried again later if that fails.
 */
export function createDatabase(settings: pg.PoolConfig = {}): Database {
  const pool = new pg.Pool({
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    query_timeout: NO_ANSWER_TIMEOUT_MS,
    ...settings,
    // With no password, `pg` gives up halfway through logging in and leaves the connection
    // open. Sending a wrong one instead makes Postgres refuse and close it.
    password: settings.password || process.env.PGPASSWORD || 'not-set',
  });
  // Without this listener, losing an unused connection would stop the whole server.
  pool.on('error', logLostConnection);

  let tablesReady: Promise<void> | null = null;
  function setUpTables(): Promise<void> {
    tablesReady ??= runTransaction(migrate).catch((error: unknown) => {
      tablesReady = null;
      throw error;
    });
    return tablesReady;
  }

  async function withConnection<T>(work: (query: Query) => Promise<T>): Promise<T> {
    let client: pg.PoolClient;
    try {
      client = await pool.connect();
    } catch (error) {
      throw unavailable(error);
    }
    // The pool stops listening while a connection is in use, so listen here as well.
    client.on('error', logLostConnection);
    let failed = true;
    try {
      const result = await work(async (sql, values) => {
        try {
          return (await client.query(sql, values)).rows as Row[];
        } catch (error) {
          throw isOutage(error) ? unavailable(error) : error;
        }
      });
      failed = false;
      return result;
    } finally {
      client.off('error', logLostConnection);
      // Closing the connection after a failure also undoes any unfinished transaction.
      client.release(failed);
    }
  }

  function runTransaction<T>(work: (query: Query) => Promise<T>): Promise<T> {
    return withConnection(async (query) => {
      await query('BEGIN');
      const result = await work(query);
      await query('COMMIT');
      return result;
    });
  }

  return {
    async transaction(work) {
      await setUpTables();
      return runTransaction(work);
    },
    async query(sql, values) {
      await setUpTables();
      return withConnection((query) => query(sql, values));
    },
    close: () => pool.end(),
  };
}

/** True for lost connections, shutdowns and timeouts. False for mistakes in our own SQL. */
function isOutage(error: unknown): boolean {
  if (!(error instanceof pg.DatabaseError)) return true; // did not come from Postgres itself
  return /^(08|57)/.test(error.code ?? '');
}

function unavailable(cause: unknown): DatabaseUnavailableError {
  console.warn('Database unavailable:', reason(cause));
  return new DatabaseUnavailableError(cause);
}

function logLostConnection(error: Error) {
  console.warn('Lost a database connection:', reason(error));
}

function reason(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  return error.message || (error as NodeJS.ErrnoException).code || error.name;
}
