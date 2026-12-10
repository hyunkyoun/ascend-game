import { PageShell } from '../app/PageShell.tsx';
import { BackHome } from './PuzzleGate.tsx';

/** Placeholder until phase 2 (sign-up / sign-in, profile, friends). */
export function AccountRoute() {
  return (
    <PageShell testId="account-placeholder">
      <h1 className="page__title">Accounts are on their way</h1>
      <p className="page__text">
        Soon you’ll be able to keep your streak across devices, add friends and compare climbs. Your streak is saved on
        this device in the meantime.
      </p>
      <BackHome />
    </PageShell>
  );
}
