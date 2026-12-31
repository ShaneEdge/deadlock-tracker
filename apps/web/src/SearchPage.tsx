import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { searchPlayers } from './api.js';
import type { Player } from './api.js';
import { Avatar } from './Avatar.js';
import { plural } from './format.js';
import { PageHeading } from './PageHeading.js';
import { ErrorMessage, Loading, StatusMessage } from './StatusMessage.js';
import { useRequest } from './useRequest.js';
import { useShowMore } from './useShowMore.js';

const PAGE_SIZE = 20;

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const query = (params.get('q') ?? '').trim();
  const input = useRef<HTMLInputElement>(null);
  const [isBlank, setIsBlank] = useState(false);
  const [submits, setSubmits] = useState(0);

  // Refill the box when Back or Forward changes the search.
  useEffect(() => {
    if (input.current) input.current.value = query;
  }, [query]);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const text = input.current?.value.trim() ?? '';
    setIsBlank(text === '');
    if (text === '') {
      input.current?.focus();
      return;
    }
    // The same text leaves the address alone, so ask for a fresh search instead.
    if (text === query) setSubmits(submits + 1);
    else setParams({ q: text });
  }

  return (
    <>
      <PageHeading title={query ? `Search: ${query}` : 'Find a player'}>Find a player</PageHeading>
      <form role="search" onSubmit={onSubmit}>
        <label htmlFor="player-search">Steam name, account ID or profile link</label>
        <div className="search-row">
          <input
            ref={input}
            id="player-search"
            type="search"
            defaultValue={query}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={isBlank}
            aria-describedby={isBlank ? 'search-problem' : undefined}
          />
          <button type="submit">Search</button>
        </div>
        {isBlank && (
          <p id="search-problem" role="alert">
            Type a Steam name, account ID or profile link first.
          </p>
        )}
      </form>
      {query && <Results key={`${submits}:${query}`} query={query} />}
    </>
  );
}

function Results({ query }: { query: string }) {
  const [state, retry] = useRequest(searchPlayers, query);
  return (
    <section aria-label="Search results">
      <div role="status">
        {state.status === 'loading' && <Loading label="Searching..." />}
        {state.status === 'failed' && <ErrorMessage error={state.error} onRetry={retry} />}
        {state.status === 'done' && state.value.length === 0 && <NoResults query={query} />}
        {state.status === 'done' && state.value.length > 0 && (
          <p>
            {plural(state.value.length, 'player', 'players')} for &ldquo;{query}&rdquo;
          </p>
        )}
      </div>
      {state.status === 'done' && state.value.length > 0 && <PlayerList players={state.value} />}
    </section>
  );
}

function NoResults({ query }: { query: string }) {
  return (
    <StatusMessage title={`No players found for “${query}”`}>
      <InactiveHelp />
      {/^\d{1,10}$/.test(query) && (
        <p>
          <Link to={`/players/${query}`}>Open account ID {query} anyway</Link>
        </p>
      )}
    </StatusMessage>
  );
}

function InactiveHelp() {
  return (
    <p>
      Name search misses players with no matches in the last 30 days. To find them, paste their
      account ID or their steamcommunity.com/profiles/ link.
    </p>
  );
}

function PlayerList({ players }: { players: Player[] }) {
  const { visible, nextCount, showMore, container } = useShowMore<Player, HTMLUListElement>(
    players,
    PAGE_SIZE,
  );
  return (
    <>
      <ul className="player-list" ref={container}>
        {visible.map((player, index) => {
          const name = player.name.trim() || `Player ${player.accountId}`;
          return (
            <li key={player.accountId}>
              <Link to={`/players/${player.accountId}`} data-index={index}>
                <Avatar url={player.avatarUrl} name={name} />
                <span className="player-name">{name}</span>
                <span className="player-id">ID {player.accountId}</span>
                <span className="player-activity">
                  {plural(player.matchesLast30Days, 'match', 'matches')} in the last 30 days
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {nextCount > 0 && (
        <button type="button" className="show-more" onClick={showMore}>
          Show {nextCount} more
        </button>
      )}
      <div className="help">
        <h2>Not here?</h2>
        <InactiveHelp />
      </div>
    </>
  );
}
