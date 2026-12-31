import { GraphQLError, visit } from 'graphql';
import type { ASTVisitor, ValidationContext } from 'graphql';
import type { Plugin } from 'graphql-yoga';

/**
 * Browsers let any website send some requests here without asking first: links, images,
 * forms and plain text. The site cannot read the answer, but the query would still run
 * and use up our Deadlock API allowance.
 *
 * Only accepting JSON sent by POST closes that gap. Browsers must ask permission before
 * another site can send JSON, and `cors: false` means we never give it.
 *
 * Opening /graphql in a browser still works, because Yoga serves that page before this runs.
 */
export const jsonPostOnly: Plugin = {
  onRequestParse({ request }) {
    if (request.method !== 'POST') {
      throw refuse('Send GraphQL queries with POST.', 405, { allow: 'POST' });
    }
    const contentType = request.headers.get('content-type') ?? '';
    // Compare the exact type: "text/plain; application/json" must not pass.
    if (contentType.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      throw refuse('Send GraphQL queries as application/json.', 415);
    }
  },
};

/**
 * A second lock on the same door. Browsers say where a request came from, and a page cannot
 * fake it. "same-site" is refused too: cookies ignore port numbers, so another app running on
 * localhost would otherwise send this browser's goal cookie along.
 */
export const ownPagesOnly: Plugin = {
  onRequestParse({ request }) {
    const from = request.headers.get('sec-fetch-site');
    if (from === 'cross-site' || from === 'same-site') {
      throw refuse('Not for other websites.', 403);
    }
  },
};

function refuse(message: string, status: number, headers: Record<string, string> = {}) {
  return new GraphQLError(message, {
    extensions: { code: 'BAD_REQUEST', http: { status, headers } },
  });
}

/** Each of these fields can call the Deadlock API every time it appears in a query. */
const ONCE_PER_QUERY = [
  'matchHistory',
  'searchPlayers',
  'player',
  'midGame',
  'goalStart',
  'goal',
  'setGoal',
  'endGoal',
];

/**
 * Aliases let a single query repeat a field hundreds of times, and each repeat would call
 * the Deadlock API. Checked before the query runs, so no calls are made.
 */
export const eachLookupOncePerQuery: Plugin = {
  onValidate({ addValidationRule }) {
    addValidationRule(eachLookupOnceRule);
  },
};

function eachLookupOnceRule(context: ValidationContext): ASTVisitor {
  return {
    OperationDefinition(operation) {
      // Include fragments, or repeats could hide inside them.
      const parts = [operation, ...context.getRecursivelyReferencedFragments(operation)];
      const counts = new Map<string, number>();
      for (const part of parts) {
        visit(part, {
          Field(field) {
            counts.set(field.name.value, (counts.get(field.name.value) ?? 0) + 1);
          },
        });
      }
      for (const name of ONCE_PER_QUERY) {
        if ((counts.get(name) ?? 0) <= 1) continue;
        context.reportError(
          new GraphQLError(`Ask for ${name} only once per query.`, {
            nodes: operation,
            extensions: { code: 'BAD_USER_INPUT' },
          }),
        );
      }
    },
  };
}
