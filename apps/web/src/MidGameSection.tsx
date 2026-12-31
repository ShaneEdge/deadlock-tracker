import { useCallback, useEffect, useRef, useState } from 'react';
import { getMidGame } from './api.js';
import type { MidGame, MidGameGroup, MidGameMode } from './api.js';
import {
  formatWhole,
  midGameConclusion,
  midGameMatchesText,
  midGameNotLoadedText,
  midGameShares,
  midGameWithoutDataText,
  plural,
} from './format.js';

/**
 * Gets the saved numbers first, then asks for new matches if there are any. Unlike useRequest,
 * it keeps the last numbers while loading and after a failure. Use one per player.
 */
function useMidGame(accountId: string) {
  const [attempt, setAttempt] = useState(0);
  const [midGame, setMidGame] = useState<MidGame | null>(null);
  const [status, setStatus] = useState<'loading' | 'done' | 'failed'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const saved = await getMidGame(accountId, true, signal);
      if (signal.aborted) return;
      setMidGame(saved);
      if (saved.canLoadMore) {
        const latest = await getMidGame(accountId, false, signal);
        if (signal.aborted) return;
        setMidGame(latest);
      }
      setStatus('done');
    }
    load().catch(() => {
      if (!signal.aborted) setStatus('failed');
    });
    return () => controller.abort();
  }, [accountId, attempt]);

  const retry = useCallback(() => {
    setStatus('loading');
    setAttempt((n) => n + 1);
  }, []);
  return { midGame, status, retry };
}

/** Anyone can open any player's page, so nothing here says "you". */
export function MidGameSection({ accountId }: { accountId: string }) {
  const { midGame, status, retry } = useMidGame(accountId);
  const heading = useRef<HTMLHeadingElement>(null);
  const hasNumbers =
    midGame !== null &&
    (midGame.notLoaded === 0 ||
      midGame.standard.conclusion !== 'NO_MATCHES' ||
      midGame.ranked.conclusion !== 'NO_MATCHES');
  const isFirstLoad = status === 'loading' && !hasNumbers;
  const problem =
    status === 'failed'
      ? hasNumbers
        ? 'The newest matches could not be loaded.'
        : 'The mid game could not be loaded.'
      : status === 'done' && midGame && midGame.notLoaded > 0
        ? midGameNotLoadedText(midGame)
        : null;

  function tryAgain() {
    // The button is about to disappear, so give keyboard users somewhere to be.
    heading.current?.focus();
    retry();
  }

  return (
    <section
      className={isFirstLoad ? 'mid-game loading' : 'mid-game'}
      aria-labelledby="mid-game-heading"
    >
      <h2 id="mid-game-heading" ref={heading} tabIndex={-1}>
        Mid game, 20 to 30 minutes
      </h2>
      <p>Souls this player earned in this stretch, compared with the average enemy.</p>
      <div role="status">
        {isFirstLoad && (
          <p className="muted">Loading mid game... The first visit can take up to 30 seconds.</p>
        )}
        {status === 'loading' && hasNumbers && midGame.notLoaded > 0 && (
          <p className="muted">
            Loading {plural(midGame.notLoaded, 'more match', 'more matches')}...
          </p>
        )}
        {problem && <p>{problem}</p>}
      </div>
      {problem && (
        <button type="button" className="quiet" onClick={tryAgain}>
          Try again
        </button>
      )}
      {hasNumbers && <Results midGame={midGame} />}
    </section>
  );
}

function Results({ midGame }: { midGame: MidGame }) {
  const { matchesChecked, withoutData, standard, ranked } = midGame;
  if (matchesChecked === 0) return <p>No counted matches have reached 30 minutes yet.</p>;
  return (
    <>
      <Mode name="Standard" mode={standard} />
      <Mode name="Ranked" mode={ranked} />
      <p className="muted">
        {midGameMatchesText(matchesChecked)}
        {withoutData > 0 && ` ${midGameWithoutDataText(midGame)}`}
      </p>
      <details>
        <summary>How this is counted</summary>
        <ul>
          <li>
            Fell behind means earning over 10% fewer souls than the average enemy from 20:00 to
            30:00. Everything else is kept up.
          </li>
          <li>Matches that ended before 30:00 are left out, and so are matches that don&rsquo;t count.</li>
          <li>Some heroes normally earn more souls than others. This isn&rsquo;t adjusted for.</li>
          <li>A difference is only described when it is too big to be likely by chance.</li>
          <li>This shows what went together, not what caused a win or loss.</li>
        </ul>
      </details>
    </>
  );
}

function Mode({ name, mode }: { name: string; mode: MidGameMode }) {
  const { keptUp, fellBehind, conclusion } = mode;
  const shares = midGameShares(mode);
  const showPercent = conclusion !== 'TOO_FEW';
  return (
    <>
      <h3>{name}</h3>
      {conclusion !== 'NO_MATCHES' && (
        <dl>
          <Group title="Kept up" group={keptUp} share={showPercent ? shares.keptUp : null} />
          <Group
            title="Fell more than 10% behind"
            group={fellBehind}
            share={showPercent ? shares.fellBehind : null}
          />
        </dl>
      )}
      <p>{midGameConclusion(name.toLowerCase(), conclusion)}</p>
    </>
  );
}

/** `share` is null when there are too few matches for any percentage. */
function Group({ title, group, share }: { title: string; group: MidGameGroup; share: string | null }) {
  const counts = `${plural(group.wins, 'win', 'wins')} in ${plural(group.matches, 'match', 'matches')}`;
  return (
    <div>
      <dt>{title}</dt>
      {share !== null && <dd className="big">{formatWhole(group.winPercent)}% wins</dd>}
      <dd>{counts}</dd>
      {share !== null && <dd>{share}</dd>}
    </div>
  );
}
