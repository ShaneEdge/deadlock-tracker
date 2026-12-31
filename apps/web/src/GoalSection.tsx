import { useState } from 'react';
import { ApiError, endGoal, getGoal } from './api.js';
import type { Goal } from './api.js';
import { formatDay, formatGoalValue, formatPercent, METRIC_NAMES, plural } from './format.js';
import { GoalForm } from './GoalForm.js';
import { GoalHeading } from './GoalHeading.js';
import { ErrorMessage } from './StatusMessage.js';
import { useRequest } from './useRequest.js';

/** This browser's goal for the player, or the form to set one. */
export function GoalSection({ accountId }: { accountId: string }) {
  const [state, retry] = useRequest(getGoal, accountId);
  // What saving or ending gave us, until the goal is loaded again.
  const [changed, setChanged] = useState<{ goal: Goal | null } | null>(null);
  const [wantsNew, setWantsNew] = useState(false);
  // A goal was saved, but the check afterwards failed. Only matters until a load works.
  const [unconfirmed, setUnconfirmed] = useState(false);

  function show(goal: Goal | null) {
    setChanged({ goal });
    setWantsNew(false);
    setUnconfirmed(false);
  }
  function loadAgain() {
    setChanged(null);
    setWantsNew(false);
    setUnconfirmed(false);
    retry();
  }

  if (!changed && state.status === 'loading') {
    return (
      <section className="goal" aria-label="Goal">
        <p>Loading goal...</p>
      </section>
    );
  }
  if (!changed && state.status === 'failed') {
    return (
      <section className="goal" aria-label="Goal">
        <ErrorMessage error={state.error} onRetry={retry} />
      </section>
    );
  }

  const goal = changed ? changed.goal : state.status === 'done' ? state.value : null;
  // After a change the old buttons are gone, so move keyboard users to the new heading.
  const moveFocus = changed !== null || wantsNew;
  if (goal && !wantsNew) {
    return (
      <GoalView
        key={goal.id}
        accountId={accountId}
        goal={goal}
        moveFocus={moveFocus}
        onChange={show}
        onLoadAgain={loadAgain}
        onSetNew={() => setWantsNew(true)}
      />
    );
  }
  return (
    <GoalForm
      accountId={accountId}
      moveFocus={moveFocus}
      cookieLost={unconfirmed && goal === null}
      onSaved={show}
      onLoadAgain={loadAgain}
      onUnconfirmed={() => {
        loadAgain();
        setUnconfirmed(true);
      }}
    />
  );
}

interface GoalViewProps {
  accountId: string;
  goal: Goal;
  moveFocus: boolean;
  onChange: (goal: Goal | null) => void;
  onLoadAgain: () => void;
  onSetNew: () => void;
}

function GoalView({ accountId, goal, moveFocus, onChange, onLoadAgain, onSetNew }: GoalViewProps) {
  const { metric, current, progressPercent } = goal;
  const show = (value: number) => formatGoalValue(metric, value);
  const hero = goal.heroId === null ? 'all heroes' : (goal.heroName ?? `Hero ${goal.heroId}`);
  const isMet = goal.status === 'MET';
  return (
    <section className="goal" aria-labelledby="goal-heading">
      <GoalHeading moveFocus={moveFocus}>
        Your goal: {show(goal.target)} {METRIC_NAMES[metric]}, {hero}
      </GoalHeading>
      <dl>
        <div>
          <dt>Start</dt>
          <dd>{show(goal.baseline)}</dd>
        </div>
        <div className="current">
          <dt>{isMet ? 'Average when met' : 'Current'}</dt>
          <dd>{current === null ? '–' : show(current)}</dd>
        </div>
        <div>
          <dt>Target</dt>
          <dd>{show(goal.target)}</dd>
        </div>
      </dl>
      {progressPercent !== null && (
        <div className="goal-progress">
          <progress aria-label="Progress" max={100} value={Math.floor(progressPercent)} />
          <span>{formatPercent(progressPercent)}</span>
        </div>
      )}
      {isMet ? <MetText goal={goal} /> : <ActiveText goal={goal} />}
      {metric === 'SPM' && <p className="muted">Souls per minute is based on final net worth.</p>}
      {isMet ? (
        <div className="buttons">
          <button type="button" onClick={onSetNew}>
            Set a new goal
          </button>
        </div>
      ) : (
        <EndGoal
          accountId={accountId}
          goalId={goal.id}
          onChange={onChange}
          onLoadAgain={onLoadAgain}
        />
      )}
    </section>
  );
}

function MetText({ goal }: { goal: Goal }) {
  return (
    <p>
      <strong>Goal met{goal.metAt && ` on ${formatDay(goal.metAt)}`}.</strong> You averaged{' '}
      {goal.current !== null && formatGoalValue(goal.metric, goal.current)} over{' '}
      {plural(goal.matchesToMeet, 'match', 'matches')}. It stays met, whatever happens next.
    </p>
  );
}

function ActiveText({ goal }: { goal: Goal }) {
  const { matchesNeeded } = goal;
  const newMatches = goal.newMatches ?? 0;
  const setOn = `Set on ${formatDay(goal.createdAt)}.`;
  if (goal.current === null) {
    return (
      <>
        <p>
          <strong>Not enough matches yet:</strong> {newMatches} of {matchesNeeded} new matches
          played.
        </p>
        <p className="muted">{setOn} Only counted matches started after that are included.</p>
      </>
    );
  }
  return (
    <>
      <p>
        <strong>{describeProgress(goal, goal.current, newMatches)}</strong>
      </p>
      <p>
        {plural(newMatches, 'new match counts', 'new matches count')} so far.{' '}
        {newMatches > goal.matchesToMeet && `Current uses the latest ${goal.matchesToMeet}. `}
        <span className="muted">{setOn}</span>
      </p>
    </>
  );
}

function describeProgress(goal: Goal, current: number, newMatches: number): string | null {
  const show = (value: number) => formatGoalValue(goal.metric, value);
  if (goal.atTarget) {
    const left = Math.max(0, goal.matchesToMeet - newMatches);
    return `At your target. ${plural(left, 'more match', 'more matches')} to confirm it.`;
  }
  if (show(current) === show(goal.target)) return 'Just short of your target.';
  if (show(current) === show(goal.baseline)) return 'About the same as when you started.';
  if (goal.comparedToStart === 'WORSE') {
    return `You’re doing worse than when you started: ${show(current)} now, ${show(goal.baseline)} then.`;
  }
  return 'Better than when you started.';
}

interface EndGoalProps {
  accountId: string;
  goalId: string;
  onChange: (goal: Goal | null) => void;
  onLoadAgain: () => void;
}

function EndGoal({ accountId, goalId, onChange, onLoadAgain }: EndGoalProps) {
  const [isAsking, setIsAsking] = useState(false);
  const [isEnding, setIsEnding] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function end() {
    setIsEnding(true);
    setError(null);
    try {
      onChange(await endGoal(accountId, goalId));
    } catch (cause) {
      const problem = cause instanceof ApiError ? cause : new ApiError('UNKNOWN', String(cause));
      // Probably ended in another tab. Show whatever is true now.
      if (problem.code === 'GOAL_NOT_FOUND') onLoadAgain();
      else setError(problem);
      setIsEnding(false);
    }
  }

  if (!isAsking) {
    return (
      <div className="buttons">
        <button type="button" className="quiet" onClick={() => setIsAsking(true)}>
          End goal
        </button>
      </div>
    );
  }
  return (
    <div role="group" aria-labelledby="end-question">
      <p id="end-question">End this goal? You can&rsquo;t bring it back.</p>
      {error && (
        <div role="alert">
          <ErrorMessage error={error} onRetry={() => void end()} />
        </div>
      )}
      <div className="buttons">
        <button type="button" disabled={isEnding} onClick={() => void end()}>
          End goal
        </button>
        <button type="button" className="quiet" autoFocus onClick={() => setIsAsking(false)}>
          Keep it
        </button>
      </div>
    </div>
  );
}
