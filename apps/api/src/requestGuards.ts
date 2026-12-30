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

function refuse(message: string, status: number, headers: Record<string, string> = {}) {
  return new GraphQLError(message, {
    extensions: { code: 'BAD_REQUEST', http: { status, headers } },
  });
}

/**
 * Each matchHistory field makes one Deadlock API call, and aliases let a single query
 * repeat it hundreds of times. Checked before the query runs, so no calls are made.
 */
export const oneMatchHistoryPerQuery: Plugin = {
  onValidate({ addValidationRule }) {
    addValidationRule(oneMatchHistoryRule);
  },
};

function oneMatchHistoryRule(context: ValidationContext): ASTVisitor {
  return {
    OperationDefinition(operation) {
      // Include fragments, or repeats could hide inside them.
      const parts = [operation, ...context.getRecursivelyReferencedFragments(operation)];
      let count = 0;
      for (const part of parts) {
        visit(part, {
          Field(field) {
            if (field.name.value === 'matchHistory') count += 1;
          },
        });
      }
      if (count > 1) {
        context.reportError(
          new GraphQLError('Ask for matchHistory only once per query.', {
            nodes: operation,
            extensions: { code: 'BAD_USER_INPUT' },
          }),
        );
      }
    },
  };
}
