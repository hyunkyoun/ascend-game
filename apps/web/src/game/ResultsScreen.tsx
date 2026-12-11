import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { buildShareText, comboMultiplier, getAxis, zoneForAltitude, type Puzzle, type RunResult } from '@ascend/engine';
import { copyText } from '../lib/clipboard.ts';
import { FriendsToday } from '../features/friends/FriendsToday.tsx';
import { InvitePanel } from '../features/invites/InvitePanel.tsx';
import { formatMultiplier, formatScore } from './format.ts';

interface Props {
  puzzle: Puzzle;
  result: RunResult;
  streak: number;
  /** 'loading' hides the account prompt so signed-in players never see it flash. */
  authStatus: 'loading' | 'guest' | 'signed-in';
  /** False in fixture mode: no account prompt at all. */
  authAvailable: boolean;
  publicUrl: string;
  /** True when the puzzle was finished on an earlier visit. */
  revisit: boolean;
  /** Changes when the server confirms the result: re-fetch friends' scores then. */
  syncSeq?: number;
}

type Feedback = { text: string; ok: boolean } | null;

function useFeedback(): [Feedback, (f: Feedback) => void] {
  const [fb, setFb] = useState<Feedback>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [
    fb,
    (f) => {
      clearTimeout(timer.current);
      setFb(f);
      if (f) timer.current = setTimeout(() => setFb(null), 2200);
    },
  ];
}

export function ResultsScreen({ puzzle, result, streak, authStatus, authAvailable, publicUrl, revisit, syncSeq = 0 }: Props) {
  const zone = zoneForAltitude(result.altitude);
  const axis = getAxis(puzzle.axisId);
  const [copyFb, setCopyFb] = useFeedback();
  const [manualText, setManualText] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const signedIn = authStatus === 'signed-in';
  const isGuest = authStatus === 'guest';

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const copy = async () => {
    const text = buildShareText(result, { url: publicUrl });
    const ok = await copyText(text);
    setCopyFb(ok ? { text: 'Copied', ok: true } : { text: 'Copy failed. Select the text below and copy it.', ok: false });
    setManualText(ok ? null : text);
  };

  const best = result.bestComboStreak;

  return (
    <div className="results" data-testid="results-screen">
      <header className="card results__hero">
        <p className="results__eyebrow">
          Ascend #{result.puzzleNumber}
          {result.mode === 'archive' ? ' (archive)' : ''}
        </p>
        <h1 className="results__zone" ref={headingRef} tabIndex={-1}>
          {result.altitude === 0 ? 'You stayed at Street Level' : `You reached ${zone.phrase}`}
        </h1>
        <p className="results__score">
          <span data-testid="results-score">{formatScore(result.score)}</span>
          <span className="results__score-unit">points</span>
        </p>
        <dl className="results__stats">
          <div>
            <dt>Altitude</dt>
            <dd data-testid="results-altitude">{result.altitude}</dd>
          </div>
          <div>
            <dt>Best combo</dt>
            <dd data-testid="results-combo">
              {best > 0 ? formatMultiplier(comboMultiplier(best)) : '—'}
              {best > 0 && <small>{best === 1 ? '1 tight step' : `${best} tight in a row`}</small>}
            </dd>
          </div>
          <div>
            <dt>Streak</dt>
            <dd data-testid="streak">
              {streak}
              <small>{streak === 1 ? 'day' : 'days'}</small>
            </dd>
          </div>
        </dl>
        <div className="results__actions">
          <button type="button" className="btn btn--amber" onClick={copy} data-testid="copy-result">
            {copyFb?.ok ? 'Copied' : 'Copy result'}
          </button>
          {signedIn && (
            <Link to="/friends" className="btn btn--ghost" data-testid="results-friends">
              Friends
            </Link>
          )}
        </div>
        <p className="results__feedback" role="status" aria-live="polite">
          {copyFb && !copyFb.ok ? copyFb.text : ''}
        </p>
        {manualText && (
          <textarea
            className="results__manual"
            readOnly
            rows={5}
            value={manualText}
            onFocus={(e) => e.currentTarget.select()}
            aria-label="Your result to share"
            data-testid="share-text-fallback"
          />
        )}
        {signedIn && <InvitePanel compact />}
        {isGuest && !authAvailable && (
          <p className="results__guest-invite" data-testid="invite-guest-note">
            Create an account to invite friends
          </p>
        )}
        <p className="results__next">
          {revisit ? 'You’ve played today’s puzzle. ' : ''}A new puzzle arrives at midnight.
        </p>
      </header>

      {isGuest && authAvailable && (
        <section className="card card--paper results__account" data-testid="account-prompt">
          <p>Create an account to keep your streak, add friends, and more.</p>
          <Link to="/account" className="btn btn--ink" data-testid="results-create-account">
            Create account
          </Link>
          <p className="results__guest-invite" data-testid="invite-guest-note">
            Create an account to invite friends
          </p>
        </section>
      )}

      {signedIn && result.mode === 'daily' && (
        <section className="card results__friends" aria-labelledby="friends-today-h">
          <h2 id="friends-today-h" className="results__chain-title">
            Friends today
          </h2>
          <FriendsToday puzzleId={result.puzzleId} refreshKey={syncSeq} />
        </section>
      )}

      <section className="card results__chain" aria-labelledby="chain-heading">
        <div className="results__chain-head">
          <h2 id="chain-heading" className="results__chain-title">
            Your climb
          </h2>
          <p className="results__chain-sub">
            {puzzle.category.name}, {axis.name.toLowerCase()}
          </p>
        </div>
        {result.chain.length === 0 ? (
          <p className="results__empty">No answers this time. Tomorrow’s another climb.</p>
        ) : (
          // Listed summit-first, like the climb itself: the last answer is at the top.
          <ol className="chain" data-testid="chain-list" reversed>
            {[...result.chain].reverse().map((c, k) => {
              const n = result.chain.length - k;
              return (
              <li key={`${c.itemId}-${n}`} className={`chain__row${c.tight ? ' is-tight' : ''}`} data-testid="chain-item">
                <span className="chain__n">{n}</span>
                <span className="chain__form">{c.form}</span>
                {c.tight && (
                  <span className="chain__tight" title={`Tight step, combo ${formatMultiplier(c.points.comboMultiplier)}`}>
                    tight{c.points.comboMultiplier > 1 ? ` ${formatMultiplier(c.points.comboMultiplier)}` : ''}
                  </span>
                )}
                {c.points.speed > 0 && <span className="chain__fast">fast</span>}
                <span className="chain__pts">+{c.points.total}</span>
              </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
}
