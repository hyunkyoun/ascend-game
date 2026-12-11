import { useEffect, useState } from 'react';
import { useServices } from '../../app/services.tsx';
import type { FriendToday } from '../../data/types.ts';
import { formatScore } from '../../game/format.ts';

interface Props {
  puzzleId: string;
  /** Re-fetch when this changes (e.g. after finishing the puzzle). */
  refreshKey?: unknown;
}

/**
 * Friends on one puzzle (friends_today). Until you finish it yourself the server only says
 * "Finished" / "Not played yet"; afterwards it adds score, altitude and the full chain.
 */
export function FriendsToday({ puzzleId, refreshKey }: Props) {
  const { data } = useServices();
  const [rows, setRows] = useState<FriendToday[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  // Another puzzle: never show the previous puzzle's rows while the new ones load.
  const [rowsFor, setRowsFor] = useState(puzzleId);
  if (rowsFor !== puzzleId) {
    setRowsFor(puzzleId);
    setRows(null);
    setOpen(null);
  }

  useEffect(() => {
    let alive = true;
    setFailed(false);
    data.friends
      .today(puzzleId)
      .then((r) => alive && setRows(r))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [data, puzzleId, refreshKey]);

  if (failed) return <p className="friends__empty">Couldn’t load friends right now.</p>;
  if (!rows) return <p className="friends__empty" aria-busy="true">Loading friends…</p>;
  if (rows.length === 0) return <p className="friends__empty" data-testid="friends-today-empty">No friends yet. Invite someone to compare climbs.</p>;

  const sorted = [...rows].sort((a, b) => Number(b.finished) - Number(a.finished) || (b.score ?? -1) - (a.score ?? -1));
  return (
    <ul className="friends-today" data-testid="friends-today">
      {sorted.map((f) => (
        <li key={f.userId} className="friends-today__row" data-testid="friends-today-row" data-username={f.username ?? ''}>
          <div className="friends-today__line">
            <span className="friends-today__name">{f.username ?? 'Unnamed climber'}</span>
            {f.score !== null ? (
              <>
                <span className="friends-today__score" data-testid="friend-score">
                  {formatScore(f.score)}
                </span>
                <span className="friends-today__alt">alt {f.altitude ?? 0}</span>
                {f.chain && f.chain.length > 0 && (
                  <button
                    type="button"
                    className="btn btn--link"
                    aria-expanded={open === f.userId}
                    onClick={() => setOpen((o) => (o === f.userId ? null : f.userId))}
                    data-testid="friend-chain-toggle"
                  >
                    {open === f.userId ? 'Hide climb' : 'See climb'}
                  </button>
                )}
              </>
            ) : (
              <span className="friends-today__status" data-testid="friend-status">
                {f.finished ? 'Finished' : 'Not played yet'}
              </span>
            )}
          </div>
          {open === f.userId && f.chain && (
            <ol className="friends-today__chain" data-testid="friend-chain">
              {f.chain.map((c, i) => (
                <li key={`${c.itemId}-${i}`}>
                  {c.form}
                  {c.tight ? ' (tight)' : ''}
                </li>
              ))}
            </ol>
          )}
        </li>
      ))}
    </ul>
  );
}
