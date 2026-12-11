import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useServices } from '../../app/services.tsx';
import { copyText } from '../../lib/clipboard.ts';
import { useAuth } from '../auth/AuthProvider.tsx';

export function inviteUrl(publicUrl: string, referralCode: string): string {
  return `${publicUrl.replace(/\/+$/, '')}/i/${encodeURIComponent(referralCode)}`;
}

/** Touch devices with a share sheet share; everything else copies. */
export function prefersShareSheet(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

/** 'shared' | 'copied' | 'cancelled', or the URL itself when neither worked (shown for manual copy). */
export async function shareInvite(url: string, text: string): Promise<'shared' | 'copied' | 'cancelled' | { manual: string }> {
  if (prefersShareSheet()) {
    try {
      await navigator.share({ title: 'Ascend', text, url });
      return 'shared';
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') return 'cancelled';
    }
  }
  return (await copyText(url)) ? 'copied' : { manual: url };
}

interface Props {
  /** Compact: share button only (results screen); the email form sits behind a toggle. */
  compact?: boolean;
}

/**
 * Invite friends: share/copy the referral link, or email an invite (send-invite). Guests are
 * pointed at account creation instead.
 */
export function InvitePanel({ compact = false }: Props) {
  const { data, env } = useServices();
  const { status, profile, authAvailable } = useAuth();
  const [linkNote, setLinkNote] = useState<string | null>(null);
  const [manual, setManual] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(!compact);
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [formNote, setFormNote] = useState<{ text: string; ok: boolean } | null>(null);

  if (status === 'loading') return null;
  if (status !== 'signed-in' || !profile) {
    return (
      <div className="invite invite--guest" data-testid="invite-guest-note">
        <p>Create an account to invite friends.</p>
        {authAvailable && (
          <Link to="/account" className="btn btn--ghost" data-testid="invite-create-account">
            Create account
          </Link>
        )}
      </div>
    );
  }

  const url = inviteUrl(env.publicUrl, profile.referralCode);

  const share = async () => {
    setManual(null);
    const r = await shareInvite(url, 'Play Ascend with me: one hidden category a day.');
    if (r === 'copied') setLinkNote('Invite link copied');
    else if (r === 'shared') setLinkNote('Invite shared');
    else if (r === 'cancelled') setLinkNote(null);
    else {
      setLinkNote('Copy this link:');
      setManual(r.manual);
    }
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setSending(true);
    setFormNote(null);
    const r = await data.referrals.sendInvite(email.trim());
    setSending(false);
    if (r.ok) {
      setFormNote({ text: 'Invite sent', ok: true });
      setEmail('');
    } else if (r.reason === 'rate-limited') {
      setFormNote({ text: 'You’ve sent a lot of invites today. Try again tomorrow, or share your link instead.', ok: false });
    } else if (r.reason === 'invalid-email') {
      setFormNote({ text: 'That doesn’t look like an email address.', ok: false });
    } else if (r.reason === 'username-required') {
      setFormNote({ text: 'Pick a username first, so your friend knows who invited them.', ok: false });
    } else {
      setFormNote({ text: r.message, ok: false });
    }
  };

  return (
    <div className="invite" data-testid="invite-panel">
      <div className="invite__row">
        <button type="button" className="btn btn--ghost" onClick={share} data-testid="invite-friends">
          Invite friends
        </button>
        {compact && !showForm && (
          <button type="button" className="btn btn--link" onClick={() => setShowForm(true)} data-testid="invite-by-email">
            Invite by email
          </button>
        )}
      </div>
      <p className="invite__note" role="status" aria-live="polite" data-testid="invite-link-note">
        {linkNote}
      </p>
      {manual && (
        <input className="invite__manual" readOnly value={manual} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" />
      )}
      {showForm && (
        <form className="invite__form" onSubmit={send} data-testid="invite-form">
          <label htmlFor="invite-email">Invite by email</label>
          <div className="invite__row">
            <input
              id="invite-email"
              type="email"
              required
              autoComplete="off"
              placeholder="friend@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              data-testid="invite-email"
            />
            <button type="submit" className="btn btn--amber" disabled={sending} data-testid="invite-send">
              {sending ? 'Sending…' : 'Send'}
            </button>
          </div>
          <p className={`invite__note${formNote && !formNote.ok ? ' is-error' : ''}`} role="status" aria-live="polite" data-testid="invite-form-note">
            {formNote?.text}
          </p>
        </form>
      )}
    </div>
  );
}
