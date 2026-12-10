import { PageShell } from '../app/PageShell.tsx';
import { BackHome } from './PuzzleGate.tsx';

export function ArchiveComingSoon({ number }: { number: number }) {
  return (
    <PageShell testId="archive-coming-soon">
      <p className="page__kicker">Puzzle #{number}</p>
      <h1 className="page__title">Archive coming soon</h1>
      <p className="page__text">Past puzzles will be playable here. For now, today’s climb is waiting.</p>
      <BackHome />
    </PageShell>
  );
}
