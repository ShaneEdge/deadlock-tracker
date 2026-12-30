import { createServer } from 'node:http';
import { createGraphqlApp } from './graphql.js';

const HOST = '127.0.0.1'; // reachable from this computer only
const PORT = 4000;

createServer(createGraphqlApp()).listen(PORT, HOST, () => {
  console.log(`GraphQL server ready at http://localhost:${PORT}/graphql (Ctrl+C to stop)`);
});
