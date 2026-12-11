import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useServices } from '../../app/services.tsx';
import { RepoError, type Friend, type FriendHistoryRow, type FriendRequest } from '../../data/types.ts';
import { formatScore } from '../../game/format.ts';

const SEND_MESSAGES: Record<string, string> = {
  sent: 'Request sent',
  pending: 'Request already sent',
  accepted: 'You’re now friends',
  already_friends: 'You’re already friends',
};

function errorText(err: unknown): string {
  if (err instanceof RepoError) return err.message;
  return 'Something went wrong. Try again.';
}

/** Friend requests (send / accept / decline / cancel), the friends list, history and removal. */
export function FriendsPanel() {
  const { data } = useServices();
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [requests, setRequests] = useState<FriendRequest[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [name, setName] = useState('');
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<{ friendId: string; rows: FriendHistoryRow[] | null } | null>(null);

  const reload = useCallback(async () => {
    try {
      const [f, r] = await Promise.all([data.friends.list(), data.friends.requests()]);
      setFriends(f);
      setRequests(r);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [data]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) setNote({ text: ok, ok: true });
    } catch (err) {
      setNote({ text: errorText(err), ok: false });
    } finally {
      setBusy(false);
      void reload();
    }
  };

  const send = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    void act(async () => {
      const status = await data.friends.send(n);
      setNote({ text: SEND_MESSAGES[status] ?? 'Request sent', ok: true });
      setName('');
    });
  };

  const showHistory = (friendId: string) => {
    if (history?.friendId === friendId) return setHistory(null);
    setHistory({ friendId, rows: null });
    data.friends
      .history(friendId, 14)
      .then((rows) => setHistory((h) => (h?.friendId === friendId ? { friendId, rows } : h)))
      .catch(() => setHistory((h) => (h?.friendId === friendId ? { friendId, rows: [] } : h)));
  };

  const incoming = requests.filter((r) => r.direction === 'incoming');
  const outgoing = requests.filter((r) => r.direction === 'outgoing');

  return (
    <div className="friends" data-testid="friends-panel">
      <form className="friends__add" onSubmit={send}>
        <label htmlFor="friend-username">Add a friend by username</label>
        <div className="invite__row">
          <input
            id="friend-username"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={20}
            value={name}
            onChange={(e) => setName(e.target.value)}
            data-testid="friend-username"
          />
          <button type="submit" className="btn btn--amber" disabled={busy || !name.trim()} data-testid="friend-send">
            Add
          </button>
        </div>
        <p className={`invite__note${note && !note.ok ? ' is-error' : ''}`} role="status" aria-live="polite" data-testid="friend-note">
          {note?.text}
        </p>
      </form>

      {loadError && (
        <p className="friends__empty">
          Couldn’t load your friends.{' '}
          <button type="button" className="btn btn--link" onClick={() => void reload()}>
            Try again
          </button>
        </p>
      )}

      {incoming.length > 0 && (
        <section aria-labelledby="incoming-h">
          <h3 id="incoming-h" className="friends__h">
            Requests
          </h3>
          <ul className="friends__list" data-testid="incoming-requests">
            {incoming.map((r) => (
              <li key={r.id} className="friends__row" data-testid="incoming-request" data-username={r.username ?? ''}>
                <span className="friends__name">
                  {r.origin === 'invite' ? `${r.username ?? 'Someone'} invited you to Ascend` : (r.username ?? 'Someone')}
                </span>
                <button type="button" className="btn btn--amber btn--small" disabled={busy} onClick={() => act(() => data.friends.respond(r.id, true), 'Friend added')} data-testid="request-accept">
                  Accept
                </button>
                <button type="button" className="btn btn--link" disabled={busy} onClick={() => act(() => data.friends.respond(r.id, false))} data-testid="request-decline">
                  Decline
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {outgoing.length > 0 && (
        <section aria-labelledby="outgoing-h">
          <h3 id="outgoing-h" className="friends__h">
            Sent
          </h3>
          <ul className="friends__list" data-testid="outgoing-requests">
            {outgoing.map((r) => (
              <li key={r.id} className="friends__row" data-testid="outgoing-request" data-username={r.username ?? ''}>
                <span className="friends__name">{r.username ?? 'Someone'}</span>
                <span className="friends__muted">Waiting</span>
                <button type="button" className="btn btn--link" disabled={busy} onClick={() => act(() => data.friends.cancel(r.id))} data-testid="request-cancel">
                  Cancel
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="friends-h">
        <h3 id="friends-h" className="friends__h">
          Friends{friends ? ` (${friends.length})` : ''}
        </h3>
        {friends && friends.length === 0 && <p className="friends__empty">No friends yet.</p>}
        {friends && friends.length > 0 && (
          <ul className="friends__list" data-testid="friends-list">
            {friends.map((f) => (
              <li key={f.userId} className="friends__item" data-testid="friend-row" data-username={f.username ?? ''}>
                <div className="friends__row">
                  <span className="friends__name">{f.username ?? 'Unnamed climber'}</span>
                  <button type="button" className="btn btn--link" aria-expanded={history?.friendId === f.userId} onClick={() => showHistory(f.userId)} data-testid="friend-history-toggle">
                    History
                  </button>
                  <button
                    type="button"
                    className="btn btn--link friends__remove"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Remove ${f.username ?? 'this friend'}?`)) void act(() => data.friends.remove(f.userId), 'Friend removed');
                    }}
                    data-testid="friend-remove"
                  >
                    Remove
                  </button>
                </div>
                {history?.friendId === f.userId && (
                  <div className="friends__history" data-testid="friend-history">
                    {history.rows === null ? (
                      <p className="friends__muted">Loading…</p>
                    ) : history.rows.length === 0 ? (
                      <p className="friends__muted">No puzzles in common yet.</p>
                    ) : (
                      <table>
                        <thead>
                          <tr>
                            <th scope="col">#</th>
                            <th scope="col">You</th>
                            <th scope="col">{f.username ?? 'Friend'}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {history.rows.map((h) => (
                            <tr key={h.puzzleId}>
                              <td>{h.puzzleNumber}</td>
                              <td className={h.myScore >= h.friendScore ? 'is-win' : ''}>{formatScore(h.myScore)}</td>
                              <td className={h.friendScore >= h.myScore ? 'is-win' : ''}>{formatScore(h.friendScore)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
