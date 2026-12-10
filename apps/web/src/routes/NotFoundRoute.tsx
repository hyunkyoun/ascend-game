import { PageShell } from '../app/PageShell.tsx';
import { BackHome } from './PuzzleGate.tsx';

export function NotFound() {
  return (
    <PageShell testId="not-found">
      <h1 className="page__title">Nothing up here</h1>
      <p className="page__text">That page or puzzle doesn’t exist (yet).</p>
      <BackHome />
    </PageShell>
  );
}
