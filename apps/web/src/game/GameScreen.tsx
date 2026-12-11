import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { TIMER, type Puzzle, type PuzzleMode } from '@ascend/engine';
import { AscentScene } from '../scene/index.ts';
import { useServices } from '../app/services.tsx';
import { useAuth } from '../features/auth/AuthProvider.tsx';
import { currentStreak } from '../features/streaks/streak.ts';
import { TopBar } from '../app/TopBar.tsx';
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
  listVersion?: number;
  /** Admin preview of a future puzzle (never saved). */
  preview?: boolean;
  /**
   * Lets the route hold back a midnight puzzle switch while the screen is busy: a run in
   * progress, or the results of a run finished on this visit (until the player navigates).
   */
  onBusyChange?: (busy: boolean) => void;
}

/** Pause between the clock hitting zero and the results sliding in. */
const RESULTS_DELAY_MS = 1200;

/**
 * Visible heights below these switch the play screen to its compact layouts (game.css): the
 * input pinned to the bottom of the visible area, the HUD in one short row, the card clamped.
 * Short landscape phones (360px and less) and portrait phones with the keyboard up land here.
 */
const COMPACT_BELOW_PX = 520;
const TINY_BELOW_PX = 340;

const isTimePopup = (p: PopupSpec) => p.tone === 'time-plus' || p.tone === 'time-minus';
const isPointsPopup = (p: PopupSpec) => !isTimePopup(p);

export function GameScreen({ puzzle, mode, listVersion, preview, onBusyChange }: Props) {
  const { store, env, data } = useServices();
  const auth = useAuth();
  const { profile, owner } = auth;
  const onStats = useCallback(() => void auth.refreshProfile(), [auth]);
  const run = useRun(puzzle, mode, { owner, ...(listVersion !== undefined ? { listVersion } : {}), ...(preview ? { preview } : {}), onStats });
  const { state, result } = run;
  const viewport = useVisualViewport();
  const inputRef = useRef<AnswerInputHandle>(null);

  const status = result ? 'ended' : state.status;
  const running = status === 'running';
  const busy = running || (result !== null && !run.wasLocked);

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  // Resumed after a reload: put the cursor back. Touch browsers (iOS) only open the keyboard
  // for a focus() inside a tap, so they get a "Tap to continue" button instead.
  const [needsTap, setNeedsTap] = useState(false);
  useEffect(() => {
    if (!run.resumed) return;
    inputRef.current?.focus();
    const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    if (coarse) setNeedsTap(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!running) setNeedsTap(false);
  }, [running]);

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

  // Signed in: the server profile is the truth. Guests: the local store.
  const todayNumber = data.puzzles.calendar.todayNumber();
  const streak = profile ? currentStreak(profile, todayNumber) : currentStreak(store.read(), todayNumber);

  const last = state.chain[state.chain.length - 1];
  const altitude = result ? result.altitude : state.chain.length;

  const phase = showResults && result ? 'results' : status === 'ready' ? 'ready' : 'play';
  const compact = viewport.keyboard || viewport.height < COMPACT_BELOW_PX;

  return (
    <div className={`game is-${phase}`} data-testid="game-screen" data-status={status}>
      <AscentScene altitude={altitude} status={status} lastEvent={state.lastEvent} eventSeq={state.eventSeq} />

      <div
        className={`game__overlay${viewport.keyboard ? ' is-keyboard' : ''}${compact ? ' is-compact' : ''}${compact && viewport.height < TINY_BELOW_PX ? ' is-tiny' : ''}`}
        // --vvh: the visible height, for height-based type sizes (vh units ignore the iOS keyboard).
        style={{ top: viewport.offsetTop, height: viewport.height, '--vvh': `${viewport.height}px` } as CSSProperties}
      >
        {phase !== 'play' && <TopBar />}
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
              {preview && <p className="prerun__preview">Admin preview: this run won’t be saved.</p>}
            </div>
          </div>
        )}

        {phase === 'play' && (
          <div className="play">
            <h1 className="sr-only">
              Ascend #{puzzle.number}
              {preview ? ' (preview)' : ''}
            </h1>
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
                  disabled={!running || run.attemptLimitReached}
                  onSubmit={run.submit}
                  rejectSeq={rejectSeq}
                  rejectMessage={run.attemptLimitReached && running ? 'Attempt limit reached' : rejectMessage}
                  categoryName={puzzle.category.name}
                />
                {needsTap && running && (
                  <button
                    type="button"
                    className="btn btn--amber play__tap"
                    data-testid="tap-to-continue"
                    onClick={() => {
                      inputRef.current?.focus();
                      setNeedsTap(false);
                    }}
                  >
                    Tap to continue
                  </button>
                )}
              </div>
              {/* Announced once, by the live region below. */}
              {status === 'ended' && <p className="play__over">Time’s up</p>}
            </div>
          </div>
        )}

        {phase === 'results' && result && (
          <ResultsScreen
            puzzle={puzzle}
            result={result}
            streak={streak}
            authStatus={auth.status}
            authAvailable={auth.authAvailable}
            publicUrl={env.publicUrl}
            revisit={run.wasLocked}
            syncSeq={run.syncSeq}
          />
        )}
      </div>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </div>
  );
}
