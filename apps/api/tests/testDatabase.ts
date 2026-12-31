import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createDatabase } from '../src/db/database.js';

/** Fixed on purpose. Tests never read .env, so they cannot reach the development data. */
export const TEST_SERVER = { host: '127.0.0.1', port: 5433, user: 'test', database: 'test' };

/** A new, empty database on the test server, so test files can run at the same time. */
export async function createTestDatabase() {
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  await onTestServer(`CREATE DATABASE ${name}`);
  const settings = { ...TEST_SERVER, database: name };
  const db = createDatabase(settings);
  return {
    db,
    settings,
    async drop() {
      await db.close();
      await onTestServer(`DROP DATABASE ${name} WITH (FORCE)`);
    },
  };
}

async function onTestServer(sql: string) {
  const client = new pg.Client(TEST_SERVER);
  try {
    await client.connect();
  } catch (cause) {
    throw new Error('The test database is not running. Use "npm test", which starts it.', { cause });
  }
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}
