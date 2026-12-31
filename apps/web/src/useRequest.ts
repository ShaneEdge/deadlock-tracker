import { useCallback, useEffect, useState } from 'react';
import { ApiError } from './api.js';

export type RequestState<T> =
  | { status: 'loading' }
  | { status: 'done'; value: T }
  | { status: 'failed'; error: ApiError };

type Finished<T> = Exclude<RequestState<T>, { status: 'loading' }>;

/**
 * Loads something for `input` and loads again when it changes. An answer to an earlier
 * input is thrown away, so a slow old request can never replace a newer one.
 * `load` must be the same function every time, not one written inline.
 */
export function useRequest<T>(
  load: (input: string, signal: AbortSignal) => Promise<T>,
  input: string,
): [RequestState<T>, retry: () => void] {
  const [attempt, setAttempt] = useState(0);
  const [latest, setLatest] = useState<{ key: string; result: Finished<T> } | null>(null);
  const key = `${attempt}:${input}`;

  useEffect(() => {
    const controller = new AbortController();
    const finish = (result: Finished<T>) => {
      if (!controller.signal.aborted) setLatest({ key, result });
    };
    load(input, controller.signal).then(
      (value) => finish({ status: 'done', value }),
      (cause: unknown) =>
        finish({
          status: 'failed',
          error: cause instanceof ApiError ? cause : new ApiError('UNKNOWN', String(cause)),
        }),
    );
    return () => controller.abort();
  }, [load, input, key]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return [latest?.key === key ? latest.result : { status: 'loading' }, retry];
}
