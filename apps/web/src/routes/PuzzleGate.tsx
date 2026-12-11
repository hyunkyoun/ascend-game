import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useServices } from '../app/services.tsx';
import { PageShell } from '../app/PageShell.tsx';
import type { PuzzleLoadResult, PuzzleSelector } from '../data/types.ts';
import { hasEntitlement } from '../entitlements/hasEntitlement.ts';
import { useAuth } from '../features/auth/AuthProvider.tsx';
import { GameScreen } from '../game/GameScreen.tsx';
import { formatLongDate } from '../lib/dates.ts';
import { AscentScene } from '../scene/index.ts';
import { putServerResult, resultsFor } from '../storage/localStore.ts';
import { ArchiveComingSoon } from './ArchiveComingSoon.tsx';
import { NotFound } from './NotFoundRoute.tsx';
import { decidePuzzleRoute } from './routeParams.ts';
import { settleWithin } from '../lib/async.ts';

/** Longest wait for the post-sign-in guest claim before showing the puzzle anyway. */
const CLAIM_WAIT_MS = 8000;

interface Props {
  selector: PuzzleSelector;
  /** See GameScreen: true while a run or its fresh results are on screen. */
  onBusyChange?: (busy: boolean) => void;
}

type Loaded = { load: PuzzleLoadResult; entitled: boolean };

/**
 * Loads a puzzle through the PuzzleSource and shows the game, or the right placeholder.
 * Signed in: the server's stored result (if any) is copied locally first, so a run already
 * played on another device shows its result instead of a fresh start.
 */
export function PuzzleGate({ selector, onBusyChange }: Props) {
  const { data, store } = useServices();
  const auth = useAuth();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = selector.kind === 'today' ? 'today' : `n${selector.number}`;
  const userId = auth.user?.id ?? null;

  useEffect(() => {
    if (auth.status === 'loading') return;
    let alive = true;
    setLoaded(null);
    (async (): Promise<Loaded> => {
      const load = await data.puzzles.loadPuzzle(selector.kind === 'today' ? { kind: 'today' } : { kind: 'number', number: selector.number });
      let entitled = false;
      if (load.ok && load.mode === 'archive' && !load.preview) entitled = await hasEntitlement(auth.user, 'archive', data.profiles);
      // Just signed in after a guest run: let the guest claim land first, so the screen shows
      // the claimed result instead of offering a fresh start (bounded, so offline never blocks).
      if (load.ok && userId && !load.preview) await settleWithin(auth.whenClaimed(), CLAIM_WAIT_MS);
      if (load.ok && userId && !load.preview && !resultsFor(store.read(), userId)[load.puzzle.id]) {
        // One run per day across devices: the server copy wins. Offline: play on, the submit decides.
        const server = await data.profiles.getMyDailyResult(load.puzzle).catch(() => null);
        if (server) store.update((s) => putServerResult(s, userId, server));
      }
      return { load, entitled };
    })()
      .then((r) => alive && setLoaded(r))
      .catch(() => alive && setLoaded({ load: { ok: false, reason: 'offline' }, entitled: false }));
    return () => {
      alive = false;
    };
    // `key` captures the selector; `attempt` re-runs it on retry; `userId` on sign-in/out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, key, attempt, userId, auth.status]);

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

  const view = decidePuzzleRoute(loaded.load, loaded.entitled);
  const { load } = loaded;

  if ((view.kind === 'play' || view.kind === 'preview') && load.ok) {
    return (
      <GameScreen
        key={`${load.puzzle.id}:${auth.owner}`}
        puzzle={load.puzzle}
        mode={load.mode}
        {...(load.listVersion !== undefined ? { listVersion: load.listVersion } : {})}
        {...(view.kind === 'preview' ? { preview: true } : {})}
        {...(onBusyChange ? { onBusyChange } : {})}
      />
    );
  }

  // The archive UI isn't built yet: entitled or not, past puzzles show the placeholder.
  if (view.kind === 'archive' && selector.kind === 'number') return <ArchiveComingSoon number={selector.number} />;

  if (view.kind === 'offline') {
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
