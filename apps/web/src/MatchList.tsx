import type { Match } from './api.js';
import {
  exclusionReasons,
  formatDate,
  formatLength,
  formatOneDecimal,
  formatWhole,
  modeName,
  OUTCOMES,
} from './format.js';
import { useShowMore } from './useShowMore.js';

const PAGE_SIZE = 50;
const COLUMNS = [
  'Hero',
  'Date',
  'Mode',
  'Result',
  'Length',
  'Souls',
  'Souls/min',
  'Deaths',
  'Deaths/10 min',
];

/**
 * A table on wide screens; CSS turns each match into a card on phones. The roles repeat
 * what the elements already mean, because browsers drop that when CSS changes the layout.
 */
export function MatchList({ matches }: { matches: Match[] }) {
  const { visible, nextCount, showMore, container } = useShowMore<Match, HTMLTableElement>(
    matches,
    PAGE_SIZE,
  );
  return (
    <>
      <table className="matches" role="table" aria-labelledby="matches-heading" ref={container}>
        <thead role="rowgroup">
          <tr role="row">
            {COLUMNS.map((column, index) => (
              <th key={column} role="columnheader" scope="col" className={index > 3 ? 'number' : ''}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        {visible.map((match, index) => (
          <MatchRows key={match.id} match={match} index={index} />
        ))}
      </table>
      {nextCount > 0 && (
        <button type="button" className="show-more" onClick={showMore}>
          Show {nextCount} more
        </button>
      )}
    </>
  );
}

function MatchRows({ match, index }: { match: Match; index: number }) {
  const outcome = OUTCOMES[match.outcome];
  return (
    <tbody role="rowgroup" className={match.counted ? 'match' : 'match excluded'}>
      <tr role="row" tabIndex={-1} data-index={index}>
        <td role="cell" className="hero">
          {match.heroName ?? `Hero ${match.heroId}`}
        </td>
        <td role="cell" className="date">
          <time dateTime={match.startedAt}>{formatDate(match.startedAt)}</time>
        </td>
        <td role="cell" className="mode">
          {modeName(match)}
        </td>
        <td role="cell" className={`result ${match.outcome.toLowerCase()}`}>
          <span aria-hidden="true">{outcome.symbol}</span> {outcome.label}
        </td>
        <td role="cell" className="length number">
          {formatLength(match.durationSeconds)}
        </td>
        <td role="cell" className="souls number">
          {formatWhole(match.netWorth)}
          <Unit>souls</Unit>
        </td>
        <td role="cell" className="spm number key-stat">
          {formatWhole(match.spm)}
          <Unit>souls/min</Unit>
        </td>
        <td role="cell" className="deaths number">
          {formatWhole(match.deaths)}
          <Unit>{match.deaths === 1 ? 'death' : 'deaths'}</Unit>
        </td>
        <td role="cell" className="deaths-per-10 number key-stat">
          {formatOneDecimal(match.deathsPer10)}
          <Unit>deaths/10 min</Unit>
        </td>
      </tr>
      {!match.counted && (
        <tr role="row" className="reason">
          <td role="cell" colSpan={COLUMNS.length}>
            <strong>Not counted:</strong> {exclusionReasons(match).join('; ')}
          </td>
        </tr>
      )}
    </tbody>
  );
}

/** Shown only on phone cards, where the column headings are hidden. */
function Unit({ children }: { children: string }) {
  return <span className="unit"> {children}</span>;
}
