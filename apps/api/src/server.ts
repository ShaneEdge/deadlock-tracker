import { createServer } from 'node:http';
import { createDatabase, DatabaseUnavailableError } from './db/database.js';
import { createGoalStore } from './db/goalStore.js';
import { createMidGameStore } from './db/midGameStore.js';
import { createStore } from './db/store.js';
import { createGoals } from './goals.js';
import { createGraphqlApp } from './graphql.js';
import { createMidGame } from './midGame.js';
import { createMatchSync } from './syncMatches.js';

const HOST = '127.0.0.1'; // reachable from this computer only
const PORT = 4000;

const database = createDatabase();
const store = createStore(database);
const getHistory = createMatchSync(store);
const goals = createGoals(createGoalStore(database), getHistory);
const getMidGame = createMidGame(createMidGameStore(database), getHistory);
const app = createGraphqlApp({ getHistory, getMidGame, profiles: store, goals });

createServer(app).listen(PORT, HOST, () => {
  console.log(`GraphQL server ready at http://localhost:${PORT}/graphql (Ctrl+C to stop)`);
});

// Only a check, so a problem shows up here straight away. The server works without it, and
// connects by itself once the database is on.
database.query('SELECT 1').then(
  () => console.log('Database ready.'),
  (error: unknown) =>
    console.warn(
      error instanceof DatabaseUnavailableError && error.code === 'DATABASE_LOGIN_FAILED'
        ? 'Player pages need the database. Check PGPASSWORD in .env, then restart the app.'
        : 'Player pages need the database. Start it with: npm run db:up',
    ),
);
