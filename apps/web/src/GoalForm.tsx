import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, getGoal, getGoalStart, saveGoal } from './api.js';
import type { Goal, GoalStart, GoalStartOption, Metric } from './api.js';
import { formatDay, formatGoalValue, isBetterTarget, METRIC_NAMES, parseTarget, plural } from './format.js';
import { GoalHeading } from './GoalHeading.js';
import { ErrorMessage, StatusMessage } from './StatusMessage.js';
import { useRequest } from './useRequest.js';

interface GoalFormProps {
  accountId: string;
  moveFocus: boolean;
  /** A goal was saved, but loading it again found nothing. */
  cookieLost: boolean;
  onSaved: (goal: Goal) => void;
  onLoadAgain: () => void;
  /** The goal was saved, but the check that it can be loaded failed. */
  onUnconfirmed: () => void;
}

export function GoalForm(props: GoalFormProps) {
  const [start, retry] = useRequest(getGoalStart, props.accountId);
  return (
    <section className="goal" aria-labelledby="goal-heading">
      <GoalHeading moveFocus={props.moveFocus}>Set a goal</GoalHeading>
      {start.status === 'loading' && <p>Loading your averages...</p>}
      {start.status === 'failed' && <ErrorMessage error={start.error} onRetry={retry} />}
      {start.status === 'done' && <Fields {...props} firstStart={start.value} />}
    </section>
  );
}

type Problem =
  | { kind: 'target'; text: string }
  | { kind: 'cookie'; wasSaved: boolean }
  | { kind: 'changed'; before: number }
  | { kind: 'already-set' }
  | { kind: 'error'; error: ApiError };

function Fields({
  accountId,
  cookieLost,
  onSaved,
  onLoadAgain,
  onUnconfirmed,
  firstStart,
}: GoalFormProps & { firstStart: GoalStart }) {
  const [start, setStart] = useState(firstStart);
  const [metric, setMetric] = useState<Metric>('SPM');
  const [heroId, setHeroId] = useState<number | null>(null);
  const [typed, setTyped] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(
    cookieLost ? { kind: 'cookie', wasSaved: true } : null,
  );
  const target = useRef<HTMLInputElement>(null);

  const option = findOption(start, heroId);
  const average = averageOf(option, metric);
  const suggested = start.options.find((o) => o.heroId !== null && o.heroId === start.suggestedHeroId);
  const direction = metric === 'SPM' ? 'higher' : 'lower';

  async function save() {
    if (average === null || isSaving) return;
    const value = parseTarget(metric, typed);
    const text =
      value === null
        ? metric === 'SPM'
          ? 'Type a whole number from 1 to 10,000, such as 1400.'
          : 'Type a number from 0 to 100, with up to 2 decimals, such as 1.25.'
        : isBetterTarget(metric, value, average)
          ? null
          : `Your target must be ${direction} than your starting average of ${formatGoalValue(metric, average)}.`;
    if (value === null || text !== null) {
      setProblem({ kind: 'target', text: text ?? '' });
      target.current?.focus();
      return;
    }

    setIsSaving(true);
    setProblem(null);
    try {
      const saved = await saveGoal({ accountId, metric, heroId, target: value, expectedBaseline: average });
      // Load it again, to prove that this browser kept the cookie and can still reach the goal.
      let loaded: Goal | null;
      try {
        loaded = await getGoal(accountId);
      } catch {
        onUnconfirmed();
        return;
      }
      if (loaded?.id === saved.id) onSaved(loaded);
      else setProblem({ kind: 'cookie', wasSaved: true });
    } catch (cause) {
      setProblem(await explain(cause, average));
    } finally {
      setIsSaving(false);
    }
  }

  async function explain(cause: unknown, before: number): Promise<Problem> {
    const error = cause instanceof ApiError ? cause : new ApiError('UNKNOWN', String(cause));
    if (error.code === 'COOKIE_NOT_KEPT') return { kind: 'cookie', wasSaved: false };
    if (error.code === 'GOAL_ALREADY_SET') return { kind: 'already-set' };
    if (['START_CHANGED', 'NOT_ENOUGH_MATCHES', 'TARGET_NOT_BETTER'].includes(error.code)) {
      // The matches changed after this form was opened, so show the new averages.
      try {
        setStart(await getGoalStart(accountId));
        return { kind: 'changed', before };
      } catch (second) {
        if (second instanceof ApiError) return { kind: 'error', error: second };
      }
    }
    return { kind: 'error', error };
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void save();
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <fieldset className="field">
        <legend>Stat</legend>
        <div className="choices">
          {(['SPM', 'DEATHS_PER_10'] as const).map((choice) => (
            <label key={choice}>
              <input
                type="radio"
                name="goal-metric"
                checked={metric === choice}
                onChange={() => {
                  setMetric(choice);
                  setProblem(null);
                }}
              />
              {sentence(METRIC_NAMES[choice])}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="field">
        <label htmlFor="goal-hero">Hero</label>
        <select
          id="goal-hero"
          aria-describedby="goal-hero-tip"
          value={heroId ?? ''}
          onChange={(event) => {
            setHeroId(event.target.value === '' ? null : Number(event.target.value));
            setProblem(null);
          }}
        >
          {start.options.map((o) => (
            <option key={o.heroId ?? 'all'} value={o.heroId ?? ''}>
              {heroLabel(o)} ({plural(o.countedMatches, 'match', 'matches')})
            </option>
          ))}
        </select>
        <p id="goal-hero-tip" className="muted">
          Tip: averages differ between heroes, so choosing one is a fairer test.
          {suggested && ` You’ve played ${heroLabel(suggested)} the most lately.`}
        </p>
      </div>

      <div className="field" aria-live="polite">
        {average === null ? (
          <p>
            You need {start.matchesNeeded} counted matches{heroId !== null && ` on ${heroLabel(option)}`} to
            set this goal. You have {option?.countedMatches ?? 0}.{' '}
            {heroId === null ? 'Play a few more, then come back.' : 'Choose another hero or all heroes.'}
          </p>
        ) : (
          <>
            Your starting average:{' '}
            <span className="start-value">{formatGoalValue(metric, average)}</span> {METRIC_NAMES[metric]}
            <p className="muted">
              {basis(option)} It is saved once and won&rsquo;t change.
              {metric === 'SPM' && ' Based on final net worth.'}
            </p>
          </>
        )}
      </div>

      {average !== null && (
        <div className="field">
          <label htmlFor="goal-target">Target</label>
          <input
            ref={target}
            id="goal-target"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            aria-invalid={problem?.kind === 'target'}
            aria-describedby={problem?.kind === 'target' ? 'goal-target-problem' : 'goal-target-help'}
          />
          {problem?.kind === 'target' ? (
            <p id="goal-target-problem" role="alert">
              {problem.text}
            </p>
          ) : (
            <p id="goal-target-help" className="muted">
              Must be {direction} than {formatGoalValue(metric, average)}.
            </p>
          )}
        </div>
      )}

      <p>Only matches you start after saving will count.</p>
      <p>
        This goal is kept in this browser with a cookie. If you clear your cookies, you lose access
        to it, and it can&rsquo;t be recovered.
      </p>

      {problem && problem.kind !== 'target' && (
        <div role="alert">
          <ProblemMessage
            problem={problem}
            metric={metric}
            average={average}
            onRetry={() => void save()}
            onLoadAgain={onLoadAgain}
          />
        </div>
      )}
      {average !== null && (
        <button type="submit" disabled={isSaving}>
          {isSaving ? 'Saving...' : 'Save goal'}
        </button>
      )}
    </form>
  );
}

function ProblemMessage({
  problem,
  metric,
  average,
  onRetry,
  onLoadAgain,
}: {
  problem: Exclude<Problem, { kind: 'target' }>;
  metric: Metric;
  average: number | null;
  onRetry: () => void;
  onLoadAgain: () => void;
}) {
  switch (problem.kind) {
    case 'cookie':
      return (
        <StatusMessage title="This browser didn’t keep the cookie">
          <p>
            Your goal can&rsquo;t be shown here.{!problem.wasSaved && ' Nothing was saved.'} Check
            your cookie settings or try another browser.
          </p>
        </StatusMessage>
      );
    case 'changed':
      return (
        <StatusMessage title="Your starting average changed">
          <p>
            {average === null
              ? 'Your matches were updated, and too few of them count now.'
              : `It was ${formatGoalValue(metric, problem.before)} and is now ${formatGoalValue(metric, average)}, because your matches were updated.`}{' '}
            Nothing was saved. {average !== null && 'Check your target and save again.'}
          </p>
        </StatusMessage>
      );
    case 'already-set':
      return (
        <StatusMessage title="You already have a goal for this player">
          <p>It may have been set in another tab. End it before setting a new one.</p>
          <button type="button" onClick={onLoadAgain}>
            Show my goal
          </button>
        </StatusMessage>
      );
    case 'error':
      return <ErrorMessage error={problem.error} onRetry={onRetry} />;
  }
}

function findOption(start: GoalStart, heroId: number | null): GoalStartOption | undefined {
  return start.options.find((option) => option.heroId === heroId);
}

function averageOf(option: GoalStartOption | undefined, metric: Metric): number | null {
  return (metric === 'SPM' ? option?.spm : option?.deathsPer10) ?? null;
}

function heroLabel(option: GoalStartOption | undefined): string {
  if (!option) return 'this hero';
  return option.heroId === null ? 'All heroes' : (option.heroName ?? `Hero ${option.heroId}`);
}

function basis(option: GoalStartOption | undefined): string {
  if (!option?.firstMatchAt || !option.lastMatchAt) return '';
  const [first, last] = [formatDay(option.firstMatchAt), formatDay(option.lastMatchAt)];
  const dates = first === last ? first : `${first} – ${last}`;
  return `From your latest ${plural(option.matchesUsed, 'counted match', 'counted matches')}, ${dates}.`;
}

function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
