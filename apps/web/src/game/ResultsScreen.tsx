import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { buildShareText, comboMultiplier, getAxis, zoneForAltitude, type Puzzle, type RunResult } from '@ascend/engine';
import { copyText } from '../lib/clipboard.ts';
import type { Profile } from '../data/types.ts';
import { formatMultiplier, formatScore } from './format.ts';

interface Props {
  puzzle: Puzzle;
  result: RunResult;
  streak: number;
  profile: Profile | null;
  publicUrl: string;
  /** True when the puzzle was finished on an earlier visit. */
  revisit: boolean;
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

export function ResultsScreen({ puzzle, result, streak, profile, publicUrl, revisit }: Props) {
  const zone = zoneForAltitude(result.altitude);
  const axis = getAxis(puzzle.axisId);
  const [copyFb, setCopyFb] = useFeedback();
  const [inviteFb, setInviteFb] = useFeedback();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const copy = async () => {
    const ok = await copyText(buildShareText(result, { url: publicUrl }));
    setCopyFb(ok ? { text: 'Copied', ok: true } : { text: 'Copy failed. Select and copy manually.', ok: false });
  };

  const invite = async () => {
    if (!profile) return;
    const url = `${publicUrl}/i/${encodeURIComponent(profile.referralCode)}`;
    const text = `Play Ascend with me. Today's puzzle is #${result.puzzleNumber}.`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'Ascend', text, url });
        return;
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return;
      }
    }
    const ok = await copyText(url);
    setInviteFb(ok ? { text: 'Invite link copied', ok: true } : { text: url, ok: false });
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
          {profile ? (
            <button type="button" className="btn btn--ghost" onClick={invite} data-testid="invite-friends">
              Invite friends
            </button>
          ) : null}
        </div>
        <p className="results__feedback" role="status" aria-live="polite">
          {copyFb && !copyFb.ok ? copyFb.text : ''}
          {inviteFb ? inviteFb.text : ''}
        </p>
        {!profile && (
          <p className="results__guest-invite" data-testid="invite-guest-note">
            Create an account to invite friends
          </p>
        )}
        <p className="results__next">
          {revisit ? 'You’ve played today’s puzzle. ' : ''}A new puzzle arrives at midnight.
        </p>
      </header>

      {!profile && (
        <section className="card card--paper results__account" data-testid="account-prompt">
          <p>Create an account to keep your streak, add friends, and more.</p>
          <Link to="/account" className="btn btn--ink">
            Create account
          </Link>
        </section>
      )}

      <section className="card results__chain" aria-labelledby="chain-heading">
        <h2 id="chain-heading" className="results__chain-title">
          Your climb
          <span>
            {puzzle.category.name}, {axis.name.toLowerCase()}
          </span>
        </h2>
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
