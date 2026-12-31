import { Link } from 'react-router';
import { getMatchHistory, getPlayer } from './api.js';
import type { MatchHistory, RecentAverages, UpdateProblem, WinRate, WinRates } from './api.js';
import { Avatar } from './Avatar.js';
import {
  averagesTitle,
  formatDate,
  formatOneDecimal,
  formatWhole,
  noResultText,
  noWinRateText,
  plural,
  roundUpToMinute,
  winLossText,
} from './format.js';
import { GoalSection } from './GoalSection.js';
import { MatchList } from './MatchList.js';
import { MidGameSection } from './MidGameSection.js';
import { PageHeading } from './PageHeading.js';
import { ErrorMessage, Loading, StatusMessage } from './StatusMessage.js';
import { useRequest } from './useRequest.js';

export function PlayerPage({ accountId }: { accountId: string }) {
  const [profile, retryProfile] = useRequest(getPlayer, accountId);
  const [history, retry] = useRequest(getMatchHistory, accountId);

  // The profile is an extra. Without it, the page still works under the account ID.
  const player = profile.status === 'done' ? profile.value : null;
  const name = player?.name.trim() || `Player ${accountId}`;
  function tryAgain() {
    retry();
    if (profile.status !== 'done') retryProfile();
  }

  const badLink = history.status === 'failed' && history.error.code === 'BAD_USER_INPUT';

  if (badLink) {
    return (
      <>
        <PageHeading title="Player not found">That player link isn&rsquo;t valid</PageHeading>
        <p>The number in the address isn&rsquo;t a Deadlock account ID.</p>
        <p>
          <Link to="/">Find a player</Link>
        </p>
      </>
    );
  }

  return (
    <>
      <div className="player-header">
        <Avatar url={player?.avatarUrl ?? null} name={name} />
        <PageHeading title={name}>{name}</PageHeading>
        <p className="player-id">ID {accountId}</p>
        <Link to="/" className="find-another">
          Find a player
        </Link>
      </div>
      <div role="status">
        {history.status === 'loading' && <Loading label="Loading matches..." />}
        {history.status === 'failed' && <ErrorMessage error={history.error} onRetry={tryAgain} />}
        {history.status === 'done' && <Notices history={history.value} />}
      </div>
      {history.status === 'done' && history.value.totalMatches > 0 && (
        <>
          <Averages averages={history.value.recentAverages} />
          <WinRatesSection rates={history.value.winRates} />
          <MidGameSection key={accountId} accountId={accountId} />
          <GoalSection accountId={accountId} />
          <section aria-labelledby="matches-heading">
            <h2 id="matches-heading">Matches</h2>
            <p className="muted">{countText(history.value)} Times are in your local time.</p>
            <p className="muted">{updatedText(history.value)}</p>
            <MatchList matches={history.value.matches} />
          </section>
        </>
      )}
    </>
  );
}

function countText({ totalMatches, matches }: MatchHistory): string {
  return totalMatches > matches.length
    ? `The newest ${formatWhole(matches.length)} of ${formatWhole(totalMatches)} matches.`
    : `${plural(totalMatches, 'match', 'matches')}, newest first.`;
}

/** Stays true even if the Deadlock API never sends the absent matches again. */
function updatedText({ lastUpdatedAt, missingFromLastUpdate }: MatchHistory): string {
  const updated =
    lastUpdatedAt === null
      ? 'These matches have not been fully updated yet.'
      : `Last updated ${formatDate(lastUpdatedAt)}.`;
  if (missingFromLastUpdate === 0) return updated;
  const absent = plural(missingFromLastUpdate, 'saved match that wasn’t', 'saved matches that weren’t');
  return `${updated} Includes ${absent} in the latest update.`;
}

const PROBLEMS: Record<UpdateProblem, string> = {
  RATE_LIMITED: 'The Deadlock API is busy',
  UPSTREAM_TIMEOUT: 'The Deadlock API did not answer in time',
  UPSTREAM_UNAVAILABLE: 'The Deadlock API isn’t working right now',
  UPSTREAM_BAD_DATA: 'The Deadlock API sent data we could not use',
  STALE_COPY: 'The Deadlock API is busy and sent an older list',
  EMPTY_ANSWER: 'The Deadlock API sent no matches this time',
};

function Notices({ history }: { history: MatchHistory }) {
  const problem = history.updateProblem && PROBLEMS[history.updateProblem];
  const nextCheck =
    history.nextUpdateAt &&
    ` Reload after ${formatDate(roundUpToMinute(history.nextUpdateAt))} to check again.`;
  return (
    <>
      {history.totalMatches === 0 && (
        <StatusMessage title="No matches found for this player">
          <p>
            They may not have played Deadlock, or the Deadlock API may not have their matches.
          </p>
          {problem && (
            <p>
              The latest check failed: {problem}.{nextCheck}
            </p>
          )}
          {history.lastUpdatedAt && (
            <p>Last successful check: {formatDate(history.lastUpdatedAt)}.</p>
          )}
        </StatusMessage>
      )}
      {problem && history.totalMatches > 0 && (
        <StatusMessage title="These matches may be out of date">
          <p>
            {problem}, so this page shows saved matches.{nextCheck}
          </p>
        </StatusMessage>
      )}
      {history.skippedInvalid > 0 && (
        <StatusMessage title="Some matches could not be read">
          <p>
            {plural(history.skippedInvalid, 'match', 'matches')} in the last answer from the Deadlock
            API had damaged data and could not be saved.
          </p>
        </StatusMessage>
      )}
    </>
  );
}

function Averages({ averages }: { averages: RecentAverages }) {
  if (averages.matchesUsed === 0) {
    return (
      <section className="averages" aria-labelledby="averages-heading">
        <h2 id="averages-heading">Recent average</h2>
        <p>No counted matches yet, so there is no average to show.</p>
      </section>
    );
  }
  return (
    <section className="averages" aria-labelledby="averages-heading">
      <h2 id="averages-heading">{averagesTitle(averages)}</h2>
      <dl>
        <div>
          <dt>Souls per minute</dt>
          <dd>{formatWhole(averages.spm)}</dd>
        </div>
        <div>
          <dt>Deaths per 10 minutes</dt>
          <dd>{formatOneDecimal(averages.deathsPer10)}</dd>
        </div>
      </dl>
      <p className="muted">Souls per minute is based on final net worth.</p>
    </section>
  );
}

function WinRatesSection({ rates }: { rates: WinRates }) {
  return (
    <section className="averages win-rates" aria-labelledby="win-rates-heading">
      <h2 id="win-rates-heading">Win rates</h2>
      <dl>
        <ModeWinRate mode="Standard" rate={rates.standard} />
        <ModeWinRate mode="Ranked" rate={rates.ranked} />
      </dl>
      <p className="muted">All saved matches with a recorded win or loss.</p>
      <details>
        <summary>How this is counted</summary>
        <ul>
          <li>Short matches count.</li>
          <li>Street Brawl and other modes don&rsquo;t count.</li>
          <li>
            The game usually records matches the player left early without a win or loss, so
            they&rsquo;re usually left out.
          </li>
          <li>{noResultText(rates)}</li>
        </ul>
      </details>
    </section>
  );
}

function ModeWinRate({ mode, rate }: { mode: string; rate: WinRate }) {
  return (
    <div>
      <dt>{mode}</dt>
      {rate.winPercent === null ? (
        <dd className="note">{noWinRateText(mode.toLowerCase(), rate)}</dd>
      ) : (
        <>
          <dd>{formatOneDecimal(rate.winPercent)}%</dd>
          <dd className="note">{winLossText(rate)}</dd>
          {rate.smallSample && <dd className="note">Small sample: fewer than 20 results</dd>}
        </>
      )}
    </div>
  );
}
