import type { ReactNode } from 'react';
import type { ApiError } from './api.js';
import { formatWait } from './format.js';

export function StatusMessage({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="message">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

export function Loading({ label }: { label: string }) {
  return (
    <div>
      <p>{label}</p>
      <div className="placeholders" aria-hidden="true">
        <div />
        <div />
        <div />
        <div />
      </div>
    </div>
  );
}

export function ErrorMessage({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  const { title, body, canRetry } = describe(error);
  return (
    <StatusMessage title={title}>
      <p>{body}</p>
      {canRetry && (
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      )}
    </StatusMessage>
  );
}

function describe(error: ApiError): { title: string; body: ReactNode; canRetry: boolean } {
  switch (error.code) {
    case 'RATE_LIMITED':
      return {
        title: 'Too many requests right now',
        body:
          error.retryAfterSeconds === null
            ? 'The Deadlock API asked us to slow down. Wait a minute, then try again.'
            : `The Deadlock API asked us to slow down. Try again in ${formatWait(error.retryAfterSeconds)}.`,
        canRetry: true,
      };
    case 'UPSTREAM_TIMEOUT':
    case 'UPSTREAM_UNAVAILABLE':
    case 'UPSTREAM_BAD_DATA':
      return {
        title: "The Deadlock API isn't working right now",
        body: `This isn't a problem with your search. Try again in ${
          error.retryAfterSeconds === null ? 'a few minutes' : formatWait(error.retryAfterSeconds)
        }.`,
        canRetry: true,
      };
    case 'SYNC_IN_PROGRESS':
      return {
        title: "This player's matches are still loading",
        body: 'They are being fetched for the first time. Try again in a few seconds.',
        canRetry: true,
      };
    case 'DATABASE_UNAVAILABLE':
      return {
        title: "This app's database isn't running",
        body: (
          <>
            Check that Docker Desktop is open and run <code>npm run db:up</code>, then try again.
          </>
        ),
        canRetry: true,
      };
    case 'DATABASE_LOGIN_FAILED':
      return {
        title: "This app can't log in to its database",
        body: (
          <>
            The database is running but refused the login. Check <code>PGPASSWORD</code> in{' '}
            <code>.env</code>. It must be the password the database was first started with. Then
            restart the app.
          </>
        ),
        canRetry: true,
      };
    case 'SERVER_OFF':
      return {
        title: "Can't reach this app's server",
        body: (
          <>
            Check that <code>npm run dev</code> is still running, then try again.
          </>
        ),
        canRetry: true,
      };
    case 'BAD_USER_INPUT':
      return { title: "That search won't work", body: error.message, canRetry: false };
    default:
      return {
        title: 'Something went wrong in this app',
        body: 'This is our fault, not yours. Trying again may help.',
        canRetry: true,
      };
  }
}
