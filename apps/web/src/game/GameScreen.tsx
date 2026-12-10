import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { TIMER, type Puzzle, type PuzzleMode } from '@ascend/engine';
import { AscentScene } from '../scene/index.ts';
import { useServices } from '../app/services.tsx';
import { useProfile } from '../features/account/useProfile.ts';
import { currentStreak } from '../features/streaks/streak.ts';
import { formatLongDate } from '../lib/dates.ts';
import { useVisualViewport } from '../lib/hooks.ts';
import { AnswerInput, type AnswerInputHandle } from './AnswerInput.tsx';
import { CategoryCard } from './CategoryCard.tsx';
import { announcementFor, type PopupSpec } from './format.ts';
import { AltitudeStat, ScoreStat, Timer } from './Hud.tsx';
import { Popups } from './Popups.tsx';
import { ResultsScreen } from './ResultsScreen.tsx';
import { useRun } from './useRun.ts';
import './game.css';

interface Props {
  puzzle: Puzzle;
  mode: PuzzleMode;
  /** Lets the route hold back a midnight puzzle switch while a run is in progress. */
  onRunningChange?: (running: boolean) => void;
}

/** Pause between the clock hitting zero and the results sliding in. */
const RESULTS_DELAY_MS = 1200;

const isTimePopup = (p: PopupSpec) => p.tone === 'time-plus' || p.tone === 'time-minus';
const isPointsPopup = (p: PopupSpec) => !isTimePopup(p);

export function GameScreen({ puzzle, mode, onRunningChange }: Props) {
  const { store, env, data } = useServices();
  const run = useRun(puzzle, mode);
  const { state, result } = run;
  const { profile } = useProfile();
  const viewport = useVisualViewport();
  const inputRef = useRef<AnswerInputHandle>(null);

  const status = result ? 'ended' : state.status;
  const running = status === 'running';

  useEffect(() => {
    onRunningChange?.(running);
  }, [running, onRunningChange]);

  // Results appear straight away on a revisit, after a short beat when the clock just ran out.
  const [showResults, setShowResults] = useState(result !== null);
  useEffect(() => {
    if (!result || showResults) return;
    const t = setTimeout(() => setShowResults(true), RESULTS_DELAY_MS);
    return () => clearTimeout(t);
  }, [result, showResults]);

  // Rejections: shake + reason. A rejection that runs the clock out still shakes.
  const [rejectSeq, setRejectSeq] = useState(0);
  const [rejectMessage, setRejectMessage] = useState<string | null>(null);
  const [acceptSeq, setAcceptSeq] = useState(0);
  const [announcement, setAnnouncement] = useState('');
  const lastSeq = useRef(state.eventSeq);
  const lastAttempts = useRef(state.attempts.length);
  useEffect(() => {
    if (state.eventSeq === lastSeq.current) return;
    lastSeq.current = state.eventSeq;
    const ev = state.lastEvent;
    const attemptsGrew = state.attempts.length > lastAttempts.current;
    lastAttempts.current = state.attempts.length;
    if (ev?.kind === 'accepted') {
      setRejectMessage(null);
      setAcceptSeq((n) => n + 1);
    } else if (ev?.kind === 'rejected') {
      setRejectSeq((n) => n + 1);
      setRejectMessage(ev.message);
    } else if (ev?.kind === 'ended' && attemptsGrew) {
      setRejectSeq((n) => n + 1);
    }
    setAnnouncement(announcementFor(ev, state.score));
  }, [state]);

  useEffect(() => {
    if (!rejectMessage) return;
    const t = setTimeout(() => setRejectMessage(null), 2600);
    return () => clearTimeout(t);
  }, [rejectMessage, rejectSeq]);

  const start = () => {
    // Render the running UI synchronously so the input can take focus inside the tap
    // (iOS only opens the keyboard for focus() called during a user gesture).
    flushSync(() => run.start());
    inputRef.current?.focus();
  };

  const onUrgent = useCallback(() => setAnnouncement('5 seconds left'), []);

  const stored = store.read();
  const streak = currentStreak(stored, data.puzzles.calendar.todayNumber());

  const last = state.chain[state.chain.length - 1];
  const altitude = result ? result.altitude : state.chain.length;

  const phase = showResults && result ? 'results' : status === 'ready' ? 'ready' : 'play';

  return (
    <div className={`game is-${phase}`} data-testid="game-screen" data-status={status}>
      <AscentScene altitude={altitude} status={status} lastEvent={state.lastEvent} eventSeq={state.eventSeq} />

      <div className="game__overlay" style={{ top: viewport.offsetTop, height: viewport.height }}>
        {phase === 'ready' && (
          <div className="prerun" data-testid="pre-run">
            <div className="card prerun__card">
              <p className="prerun__wordmark" aria-hidden="true">
                Ascend
              </p>
              <h1 className="prerun__title">
                <span className="sr-only">Ascend </span>Puzzle #{puzzle.number}
              </h1>
              <p className="prerun__date">{formatLongDate(puzzle.date)}</p>
              <p className="prerun__rules">
                Name things in a hidden category, each one following the rule. You have{' '}
                {TIMER.startMs / 1000} seconds: every answer adds {TIMER.perCorrectMs / 1000}, every miss costs{' '}
                {TIMER.wrongPenaltyMs / 1000}.
              </p>
              <button type="button" className="btn btn--amber btn--big" onClick={start} data-testid="start-button">
                Start
              </button>
              {streak > 0 && (
                <p className="prerun__streak" data-testid="prerun-streak">
                  {streak}-day streak. Keep it going.
                </p>
              )}
            </div>
          </div>
        )}

        {phase === 'play' && (
          <div className="play">
            <div className="hud">
              <ScoreStat score={state.score} />
              <div className="hud__center">
                <Timer running={running} timeLeftMs={run.timeLeftMs} onUrgent={onUrgent} />
                <Popups className="popups--timer" event={state.lastEvent} eventSeq={state.eventSeq} filter={isTimePopup} />
              </div>
              <AltitudeStat altitude={altitude} />
            </div>

            <div className="play__spacer" />
            <div className="play__stack">
              <div className="play__card">
                <Popups className="popups--points" event={state.lastEvent} eventSeq={state.eventSeq} filter={isPointsPopup} />
                <CategoryCard puzzle={puzzle} last={last} acceptSeq={acceptSeq} />
              </div>
              <div className="play__input">
                <AnswerInput
                  ref={inputRef}
                  disabled={!running}
                  onSubmit={run.submit}
                  rejectSeq={rejectSeq}
                  rejectMessage={rejectMessage}
                  categoryName={puzzle.category.name}
                />
              </div>
              {status === 'ended' && (
                <p className="play__over" role="status">
                  Time’s up
                </p>
              )}
            </div>
          </div>
        )}

        {phase === 'results' && result && (
          <ResultsScreen
            puzzle={puzzle}
            result={result}
            streak={streak}
            profile={profile}
            publicUrl={env.publicUrl}
            revisit={run.wasLocked}
          />
        )}
      </div>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </div>
  );
}
