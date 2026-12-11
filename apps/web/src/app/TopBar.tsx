import { Link } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthProvider.tsx';

/** Friends and account links, shown on the home and results screens (never mid-run). */
export function TopBar() {
  const { status, profile, authAvailable } = useAuth();
  if (!authAvailable && status !== 'signed-in') return null;
  return (
    <nav className="topbar" aria-label="Main">
      <Link to="/friends" className="topbar__link" data-testid="nav-friends">
        Friends
      </Link>
      <Link to="/account" className="topbar__link" data-testid="nav-account">
        {status === 'signed-in' ? (profile?.username ?? 'Account') : status === 'loading' ? 'Account' : 'Sign in'}
      </Link>
    </nav>
  );
}
