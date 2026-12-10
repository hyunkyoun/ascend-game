import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useServices } from '../app/services.tsx';
import { PageShell } from '../app/PageShell.tsx';
import type { PuzzleLoadResult, PuzzleSelector } from '../data/types.ts';
import { GameScreen } from '../game/GameScreen.tsx';
import { formatLongDate } from '../lib/dates.ts';
import { AscentScene } from '../scene/index.ts';
import { ArchiveComingSoon } from './ArchiveComingSoon.tsx';
import { NotFound } from './NotFoundRoute.tsx';

interface Props {
  selector: PuzzleSelector;
  onRunningChange?: (running: boolean) => void;
}

/** Loads a puzzle through the PuzzleSource and shows the game, or the right placeholder. */
export function PuzzleGate({ selector, onRunningChange }: Props) {
  const { data } = useServices();
  const [loaded, setLoaded] = useState<PuzzleLoadResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = selector.kind === 'today' ? 'today' : `n${selector.number}`;

  useEffect(() => {
    let alive = true;
    setLoaded(null);
    data.puzzles
      .loadPuzzle(selector.kind === 'today' ? { kind: 'today' } : { kind: 'number', number: selector.number })
      .then((r) => alive && setLoaded(r))
      .catch(() => alive && setLoaded({ ok: false, reason: 'offline' }));
    return () => {
      alive = false;
    };
    // `key` captures the selector; `attempt` re-runs it on retry.
  }, [data, key, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  if (!loaded) {
    return (
      <div className="game is-loading" data-testid="puzzle-loading">
        <AscentScene altitude={0} status="ready" lastEvent={null} eventSeq={0} />
        <p className="loading-note" role="status">
          Loading today’s puzzle…
        </p>
      </div>
    );
  }

  if (loaded.ok) return <GameScreen key={loaded.puzzle.id} puzzle={loaded.puzzle} mode={loaded.mode} onRunningChange={onRunningChange} />;

  if (loaded.reason === 'archive-locked' && selector.kind === 'number') return <ArchiveComingSoon number={selector.number} />;

  if (loaded.reason === 'offline') {
    return (
      <PageShell testId="puzzle-offline">
        <h1 className="page__title">Couldn’t load the puzzle</h1>
        <p className="page__text">Check your connection, then try again.</p>
        <button type="button" className="btn btn--amber" onClick={retry}>
          Try again
        </button>
      </PageShell>
    );
  }

  const cal = data.puzzles.calendar;
  if (selector.kind === 'today' && cal.todayNumber() < 1) {
    return (
      <PageShell testId="prelaunch">
        <h1 className="page__title">Ascend starts soon</h1>
        <p className="page__text">Puzzle #1 arrives on {formatLongDate(cal.launchDate)}.</p>
      </PageShell>
    );
  }
  return <NotFound />;
}

export function BackHome() {
  return (
    <Link to="/" className="btn btn--amber">
      Play today’s puzzle
    </Link>
  );
}
